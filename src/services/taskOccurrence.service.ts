import { Op, UniqueConstraintError, type Transaction, type WhereOptions } from 'sequelize'
import sequelize from '../config/db/index.js'
import {
  OPEN_OCCURRENCE_STATUSES,
  TaskChecklistStatus,
  TaskCompletionMode,
  TaskItemStatus,
  TaskOccurrenceLogAction,
  TaskOccurrenceStatus,
} from '../enums/taskChecklist.enum.js'
import { HttpError } from '../middlewares/error/http-error.js'
import { uploadFileToS3 } from '../middlewares/s3/index.js'
import {
  Department,
  TaskChecklist,
  TaskChecklistAssignment,
  TaskChecklistItem,
  TaskOccurrence,
  TaskOccurrenceItem,
  TaskOccurrenceLog,
  User,
  UserDetail,
  type TaskEvidencePhoto,
} from '../models/index.js'
import {
  notifyTaskCompleted,
  notifyTaskDueSoon,
  notifyTaskHandedOff,
  notifyTaskOverdue,
} from './notifications/taskChecklistNotification.service.js'
import {
  departmentAdminIds,
  departmentMembers,
  isAssignmentMember,
  reportingToOf,
  resolveAssigneeIds,
  userDepartmentIds,
} from './taskChecklistPeople.service.js'
import { addDays, localToUtc, occurrencesForDay } from '../utils/taskSchedule.util.js'
import type { ListOccurrencesQuery, SubmitOccurrenceInput } from '../validations/taskChecklist.validation.js'

/** Who is looking at tasks, and how much of the property's they may see. */
export interface TaskViewer {
  userId: string
  /** Every task at the property (Super Admin, or granted Checklists access). */
  seeAll: boolean
  /** Otherwise the tasks of these departments (a department admin). */
  departmentIds: string[]
}

const MAX_PHOTOS_PER_ITEM = 10
const ALLOWED_EVIDENCE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf']

const OPEN = [...OPEN_OCCURRENCE_STATUSES]
const CLOSED = [TaskOccurrenceStatus.COMPLETED, TaskOccurrenceStatus.MISSED, TaskOccurrenceStatus.CANCELLED]

const clock = (value: Date) =>
  value.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  })

async function displayName(userId: string): Promise<string | null> {
  const user = await User.findByPk(userId, {
    attributes: ['id', 'username', 'email'],
    include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'], required: false }],
  })
  if (!user) return null
  const profile = (user as User & { profile?: { firstName?: string; lastName?: string | null } }).profile
  const name = [profile?.firstName, profile?.lastName].filter(Boolean).join(' ').trim()
  return name || user.username || user.email || null
}

// ── Generation ────────────────────────────────────────────────────────────────

export interface GenerateOptions {
  /** The calendar day (IST) to generate tasks for. */
  ymd: string
  checklistId?: string
  locationId?: string
  /** Now, for tests. Windows that have already closed (or are past due) are not generated. */
  now?: Date
}

/**
 * Creates the tasks that come due on a day for every active checklist. Safe to run any number of
 * times: a task already generated is skipped (unique per assignment, person and period). A slot that is
 * already past due when a checklist is created is not generated, so a new checklist never starts overdue.
 */
export async function generateOccurrences(options: GenerateOptions): Promise<number> {
  const { ymd } = options
  const now = options.now ?? new Date()
  const checklists = await TaskChecklist.findAll({
    where: {
      isDeleted: false,
      isActive: true,
      status: TaskChecklistStatus.ACTIVE,
      startDate: { [Op.lte]: ymd },
      [Op.and]: [{ [Op.or]: [{ endDate: null }, { endDate: { [Op.gte]: ymd } }] }],
      ...(options.checklistId ? { id: options.checklistId } : {}),
      ...(options.locationId ? { locationId: options.locationId } : {}),
    },
    include: [
      { model: TaskChecklistItem, as: 'items', where: { isDeleted: false, isActive: true }, required: true },
      {
        model: TaskChecklistAssignment,
        as: 'assignments',
        where: { isDeleted: false, isActive: true },
        required: true,
      },
    ],
  })

  let created = 0
  for (const checklist of checklists) {
    const planned = occurrencesForDay(checklist, ymd).filter((p) => p.dueAt.getTime() > now.getTime())
    if (planned.length === 0) continue

    for (const assignment of checklist.assignments ?? []) {
      const people = await resolveAssigneeIds(assignment, checklist.locationId)
      if (people.length === 0) continue
      const assignees: Array<string | null> = assignment.completionMode === TaskCompletionMode.SHARED ? [null] : people

      const existing = await TaskOccurrence.findAll({
        where: { assignmentId: assignment.id, periodKey: { [Op.in]: planned.map((p) => p.periodKey) } },
        attributes: ['assigneeUserId', 'periodKey'],
      })
      const have = new Set(existing.map((o) => `${o.assigneeUserId ?? ''}|${o.periodKey}`))

      for (const plan of planned) {
        for (const assigneeUserId of assignees) {
          if (have.has(`${assigneeUserId ?? ''}|${plan.periodKey}`)) continue
          try {
            await sequelize.transaction(async (transaction) => {
              const occurrence = await TaskOccurrence.create(
                {
                  checklistId: checklist.id,
                  assignmentId: assignment.id,
                  locationId: checklist.locationId,
                  departmentId: checklist.departmentId,
                  assigneeUserId,
                  periodKey: plan.periodKey,
                  scheduledFor: plan.scheduledFor,
                  dueAt: plan.dueAt,
                  missedAt: plan.missedAt,
                },
                { transaction },
              )
              await TaskOccurrenceItem.bulkCreate(
                (checklist.items ?? []).map((item) => ({ occurrenceId: occurrence.id, checklistItemId: item.id })),
                { transaction },
              )
              await TaskOccurrenceLog.create(
                {
                  occurrenceId: occurrence.id,
                  action: TaskOccurrenceLogAction.GENERATED,
                  toStatus: TaskOccurrenceStatus.PENDING,
                },
                { transaction },
              )
            })
            created += 1
          } catch (error) {
            // Another run created it first: fine
            if (!(error instanceof UniqueConstraintError)) throw error
          }
        }
      }
    }
  }
  return created
}

// ── Overdue / missed / reminders ──────────────────────────────────────────────

async function logTransitions(
  rows: Array<{ id: string; status: string }>,
  action: TaskOccurrenceLogAction,
  toStatus: TaskOccurrenceStatus,
  transaction: Transaction,
): Promise<void> {
  await TaskOccurrenceLog.bulkCreate(
    rows.map((row) => ({ occurrenceId: row.id, action, fromStatus: row.status, toStatus })),
    { transaction },
  )
}

const activeChecklist = {
  model: TaskChecklist,
  as: 'checklist',
  attributes: ['id', 'title', 'locationId', 'reminderMinutesBefore'],
  where: { status: TaskChecklistStatus.ACTIVE, isDeleted: false },
  required: true,
}

export interface SweepResult {
  missed: number
  overdue: number
  overdueNotified: number
  dueSoonNotified: number
}

/**
 * Moves tasks along with the clock: past the window = missed, past the deadline = overdue, then sends the
 * one-time overdue and due-soon notices. Paused and archived checklists are left alone.
 */
export async function sweepOccurrences(now = new Date()): Promise<SweepResult> {
  const result: SweepResult = { missed: 0, overdue: 0, overdueNotified: 0, dueSoonNotified: 0 }

  // 1. Missed: the window closed and it is still undone
  const toMiss = await TaskOccurrence.findAll({
    where: { status: { [Op.in]: OPEN }, missedAt: { [Op.lte]: now } },
    attributes: ['id', 'status'],
    include: [{ ...activeChecklist, attributes: [] }],
  })
  if (toMiss.length > 0) {
    await sequelize.transaction(async (transaction) => {
      await TaskOccurrence.update(
        { status: TaskOccurrenceStatus.MISSED },
        { where: { id: { [Op.in]: toMiss.map((o) => o.id) } }, transaction },
      )
      await logTransitions(toMiss, TaskOccurrenceLogAction.MARKED_MISSED, TaskOccurrenceStatus.MISSED, transaction)
    })
    result.missed = toMiss.length
  }

  // 2. Overdue: past the deadline, window still open
  const toOverdue = await TaskOccurrence.findAll({
    where: {
      status: { [Op.in]: [TaskOccurrenceStatus.PENDING, TaskOccurrenceStatus.IN_PROGRESS] },
      dueAt: { [Op.lte]: now },
      missedAt: { [Op.gt]: now },
    },
    attributes: ['id', 'status'],
    include: [{ ...activeChecklist, attributes: [] }],
  })
  if (toOverdue.length > 0) {
    await sequelize.transaction(async (transaction) => {
      await TaskOccurrence.update(
        { status: TaskOccurrenceStatus.OVERDUE },
        { where: { id: { [Op.in]: toOverdue.map((o) => o.id) } }, transaction },
      )
      await logTransitions(toOverdue, TaskOccurrenceLogAction.MARKED_OVERDUE, TaskOccurrenceStatus.OVERDUE, transaction)
    })
    result.overdue = toOverdue.length
  }

  // 3. Overdue notices (once each)
  const needOverdueNotice = await TaskOccurrence.findAll({
    where: { status: TaskOccurrenceStatus.OVERDUE, overdueNotifiedAt: null, dueAt: { [Op.lte]: now } },
    include: [activeChecklist, { model: TaskChecklistAssignment, as: 'assignment' }],
    limit: 500,
  })
  for (const occurrence of needOverdueNotice) {
    const assigneeUserIds = await recipientsOf(occurrence)
    const escalate =
      occurrence.assigneeUserId !== null
        ? [
            // A handed-off task stays the assignee's responsibility, so they hear about it too
            occurrence.handedOffToUserId ? occurrence.assigneeUserId : null,
            await reportingToOf(occurrence.assigneeUserId, occurrence.locationId),
          ]
        : occurrence.departmentId
          ? await departmentAdminIds(occurrence.locationId, occurrence.departmentId)
          : []
    await notifyTaskOverdue({
      checklist: occurrence.checklist!,
      occurrence,
      assigneeUserIds,
      escalateToUserIds: escalate,
      assigneeName: occurrence.assigneeUserId
        ? await displayName(occurrence.handedOffToUserId ?? occurrence.assigneeUserId)
        : null,
    })
    await occurrence.update({ overdueNotifiedAt: now })
    result.overdueNotified += 1
  }

  // 4. Due-soon notices (once each, within the checklist's reminder lead time)
  const soon = await TaskOccurrence.findAll({
    where: {
      status: { [Op.in]: [TaskOccurrenceStatus.PENDING, TaskOccurrenceStatus.IN_PROGRESS] },
      dueSoonNotifiedAt: null,
      scheduledFor: { [Op.lte]: now },
      dueAt: { [Op.gt]: now, [Op.lte]: new Date(now.getTime() + 24 * 60 * 60_000) },
    },
    include: [activeChecklist, { model: TaskChecklistAssignment, as: 'assignment' }],
    limit: 500,
  })
  for (const occurrence of soon) {
    const lead = occurrence.checklist!.reminderMinutesBefore
    if (lead <= 0 || occurrence.dueAt.getTime() - lead * 60_000 > now.getTime()) continue
    await notifyTaskDueSoon({
      checklist: occurrence.checklist!,
      occurrence,
      recipientUserIds: await recipientsOf(occurrence),
    })
    await occurrence.update({ dueSoonNotifiedAt: now })
    result.dueSoonNotified += 1
  }

  return result
}

/** Who does a task: the person it was handed off to, else its assignee, or the whole group for a shared task. */
async function recipientsOf(occurrence: TaskOccurrence): Promise<string[]> {
  if (occurrence.handedOffToUserId) return [occurrence.handedOffToUserId]
  if (occurrence.assigneeUserId) return [occurrence.assigneeUserId]
  const assignment = occurrence.assignment ?? (await TaskChecklistAssignment.findByPk(occurrence.assignmentId))
  return assignment ? resolveAssigneeIds(assignment, occurrence.locationId) : []
}

// ── Reads ─────────────────────────────────────────────────────────────────────

/** Shared tasks this person can take: their assignments of the group kind, found without resolving the group. */
async function sharedAssignmentIdsFor(userId: string, locationId: string): Promise<string[]> {
  const assignments = await TaskChecklistAssignment.findAll({
    where: { completionMode: TaskCompletionMode.SHARED, isDeleted: false, isActive: true },
    include: [
      {
        model: TaskChecklist,
        as: 'checklist',
        attributes: [],
        where: { locationId, isDeleted: false },
        required: true,
      },
    ],
  })
  if (assignments.length === 0) return []
  const [departmentIds, reportingToId] = await Promise.all([
    userDepartmentIds(userId, locationId),
    reportingToOf(userId, locationId),
  ])
  return assignments
    .filter((a) => {
      if (a.departmentId) return departmentIds.includes(a.departmentId)
      if (a.managerUserId) return a.managerUserId === reportingToId
      return a.userId === userId
    })
    .map((a) => a.id)
}

/** The tasks that are mine: assigned to me, or shared with a group I am in. */
async function mineCondition(userId: string, locationId: string): Promise<WhereOptions> {
  const shared = await sharedAssignmentIdsFor(userId, locationId)
  return {
    [Op.or]: [
      // What I was given, and what I was handed; what I handed on is tracked, not worked, by me
      { assigneeUserId: userId, handedOffToUserId: null },
      { handedOffToUserId: userId },
      ...(shared.length ? [{ assigneeUserId: null, handedOffToUserId: null, assignmentId: { [Op.in]: shared } }] : []),
    ],
  }
}

export interface MyTaskSummary {
  open: number
  overdue: number
  completedToday: number
}

/** The numbers on the staff app's home card. */
export async function getMyTaskSummary(locationId: string, userId: string, todayYmd: string): Promise<MyTaskSummary> {
  const mine = await mineCondition(userId, locationId)
  const base = { [Op.and]: [{ locationId }, mine] }
  const [open, overdue, completedToday] = await Promise.all([
    TaskOccurrence.count({ where: { ...base, status: { [Op.in]: OPEN } } }),
    TaskOccurrence.count({ where: { ...base, status: TaskOccurrenceStatus.OVERDUE } }),
    TaskOccurrence.count({
      where: {
        ...base,
        status: TaskOccurrenceStatus.COMPLETED,
        completedAt: { [Op.gte]: fromBound(todayYmd), [Op.lt]: toBound(todayYmd) },
      },
    }),
  ])
  return { open, overdue, completedToday }
}

function personInclude(as: 'handedOffTo') {
  return {
    model: User,
    as,
    attributes: ['id', 'username', 'email'],
    required: false,
    include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'], required: false }],
  }
}

const listInclude = [
  {
    model: TaskChecklist,
    as: 'checklist',
    attributes: ['id', 'title', 'description', 'scheduleType', 'status'],
  },
  { model: Department, as: 'department', attributes: ['id', 'name', 'code'], required: false },
  {
    model: User,
    as: 'assignee',
    attributes: ['id', 'username', 'email'],
    required: false,
    include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'], required: false }],
  },
  { model: TaskOccurrenceItem, as: 'items', attributes: ['id', 'status', 'checklistItemId'], required: false },
  personInclude('handedOffTo'),
]

const fromBound = (ymd: string) => localToUtc(ymd, '00:00')
const toBound = (ymd: string) => localToUtc(addDays(ymd, 1), '00:00')

export async function listOccurrences(
  locationId: string,
  query: ListOccurrencesQuery,
  viewer: TaskViewer,
  options: { mineOnly?: boolean } = {},
) {
  const and: WhereOptions[] = [{ locationId }]

  const mine = options.mineOnly || query.mine === 'true'
  if (mine) and.push(await mineCondition(viewer.userId, locationId))
  else if (!viewer.seeAll) and.push({ departmentId: { [Op.in]: viewer.departmentIds } })

  if (query.status?.length) and.push({ status: { [Op.in]: query.status } })
  else if (query.bucket === 'open') and.push({ status: { [Op.in]: OPEN } })
  else if (query.bucket === 'history') and.push({ status: { [Op.in]: CLOSED } })

  if (query.from) and.push({ scheduledFor: { [Op.gte]: fromBound(query.from) } })
  if (query.to) and.push({ scheduledFor: { [Op.lt]: toBound(query.to) } })
  if (query.departmentId) and.push({ departmentId: query.departmentId })
  if (query.userId) and.push({ [Op.or]: [{ assigneeUserId: query.userId }, { handedOffToUserId: query.userId }] })
  if (query.checklistId) and.push({ checklistId: query.checklistId })

  const { rows, count } = await TaskOccurrence.findAndCountAll({
    where: { [Op.and]: and },
    include: listInclude,
    distinct: true,
    order: [
      ['scheduledFor', 'DESC'],
      ['createdAt', 'DESC'],
    ],
    limit: query.limit,
    offset: (query.page - 1) * query.limit,
  })
  return {
    items: rows,
    pagination: { page: query.page, limit: query.limit, total: count, totalPages: Math.ceil(count / query.limit) },
  }
}

async function loadOccurrence(id: string, locationId: string | null, transaction?: Transaction) {
  const occurrence = await TaskOccurrence.findOne({
    where: { id, ...(locationId ? { locationId } : {}) },
    include: [
      { model: TaskChecklist, as: 'checklist' },
      { model: TaskChecklistAssignment, as: 'assignment' },
      { model: Department, as: 'department', attributes: ['id', 'name', 'code'], required: false },
      {
        model: User,
        as: 'assignee',
        attributes: ['id', 'username', 'email'],
        required: false,
        include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'], required: false }],
      },
      personInclude('handedOffTo'),
      {
        model: TaskOccurrenceItem,
        as: 'items',
        required: false,
        include: [{ model: TaskChecklistItem, as: 'checklistItem' }],
      },
    ],
    order: [
      [
        { model: TaskOccurrenceItem, as: 'items' },
        { model: TaskChecklistItem, as: 'checklistItem' },
        'sortOrder',
        'ASC',
      ],
    ],
    ...(transaction ? { transaction } : {}),
  })
  if (!occurrence) throw new HttpError(404, 'Task not found')
  return occurrence
}

/** Is this person the one doing the task: whoever it was handed off to, else its assignee or a member of its group? */
async function isTaskWorker(occurrence: TaskOccurrence, userId: string): Promise<boolean> {
  if (occurrence.handedOffToUserId) return occurrence.handedOffToUserId === userId
  if (occurrence.assigneeUserId) return occurrence.assigneeUserId === userId
  const assignment = occurrence.assignment ?? (await TaskChecklistAssignment.findByPk(occurrence.assignmentId))
  return !!assignment && (await isAssignmentMember(assignment, userId, occurrence.locationId))
}

/** May this person see the task: the one doing it, or the assignee who handed it off. */
const isTaskMember = async (occurrence: TaskOccurrence, userId: string) =>
  occurrence.assigneeUserId === userId || (await isTaskWorker(occurrence, userId))

const canViewAsAdmin = (occurrence: TaskOccurrence, viewer: TaskViewer) =>
  viewer.seeAll || (!!occurrence.departmentId && viewer.departmentIds.includes(occurrence.departmentId))

/** A task with its items, evidence and history, for someone it is assigned to or an admin of its department. */
export async function getOccurrence(locationId: string | null, id: string, viewer: TaskViewer) {
  const occurrence = await loadOccurrence(id, locationId)
  if (!canViewAsAdmin(occurrence, viewer) && !(await isTaskMember(occurrence, viewer.userId))) {
    throw new HttpError(403, 'This task is not assigned to you')
  }
  const logs = await TaskOccurrenceLog.findAll({
    where: { occurrenceId: occurrence.id },
    include: [
      {
        model: User,
        as: 'performedBy',
        attributes: ['id', 'username', 'email'],
        required: false,
        include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'], required: false }],
      },
    ],
    order: [['createdAt', 'ASC']],
  })
  return { ...occurrence.toJSON(), logs: logs.map((l) => l.toJSON()) }
}

// ── Doing the task ────────────────────────────────────────────────────────────

async function loadActionable(locationId: string | null, id: string, userId: string, transaction?: Transaction) {
  const occurrence = await loadOccurrence(id, locationId, transaction)
  if (!(await isTaskWorker(occurrence, userId))) {
    throw new HttpError(
      403,
      occurrence.handedOffToUserId && occurrence.assigneeUserId === userId
        ? 'You handed this task off. Take it back to work on it yourself.'
        : 'This task is not assigned to you',
    )
  }
  if (occurrence.checklist?.status !== TaskChecklistStatus.ACTIVE) {
    throw new HttpError(409, 'This checklist is not active right now')
  }
  switch (occurrence.status) {
    case TaskOccurrenceStatus.COMPLETED:
      throw new HttpError(409, 'This task is already completed')
    case TaskOccurrenceStatus.MISSED:
      throw new HttpError(409, 'This task has closed: its time window is over')
    case TaskOccurrenceStatus.CANCELLED:
      throw new HttpError(409, 'This task was cancelled')
    default:
  }
  if (occurrence.scheduledFor.getTime() > Date.now()) {
    throw new HttpError(400, `This task opens at ${clock(occurrence.scheduledFor)}`)
  }
  return occurrence
}

/** Marks a task as started (the assignee opened it to work on it). */
export async function startOccurrence(locationId: string | null, id: string, userId: string) {
  const occurrence = await loadActionable(locationId, id, userId)
  if (occurrence.status === TaskOccurrenceStatus.PENDING) {
    await sequelize.transaction(async (transaction) => {
      await occurrence.update(
        { status: TaskOccurrenceStatus.IN_PROGRESS, startedAt: new Date(), updatedBy: userId },
        { transaction },
      )
      await TaskOccurrenceLog.create(
        {
          occurrenceId: occurrence.id,
          action: TaskOccurrenceLogAction.STARTED,
          fromStatus: TaskOccurrenceStatus.PENDING,
          toStatus: TaskOccurrenceStatus.IN_PROGRESS,
          performedByUserId: userId,
          createdBy: userId,
        },
        { transaction },
      )
    })
  }
  return loadOccurrence(id, locationId)
}

/** Photos uploaded for the task, keyed by the id of the task item they belong to. */
export type EvidenceFiles = Record<string, Express.Multer.File[]>

async function uploadEvidence(files: Express.Multer.File[], folder: string): Promise<TaskEvidencePhoto[]> {
  const photos: TaskEvidencePhoto[] = []
  for (const file of files) {
    if (!ALLOWED_EVIDENCE_TYPES.includes(file.mimetype)) {
      throw new HttpError(400, 'Evidence must be an image (JPEG, PNG, WebP, HEIC) or a PDF')
    }
    const uploaded = await uploadFileToS3(file, folder)
    photos.push({
      url: uploaded.location,
      key: uploaded.key,
      contentType: uploaded.contentType,
      size: uploaded.size,
      originalName: file.originalname,
      uploadedAt: new Date().toISOString(),
    })
  }
  return photos
}

/** What has to be true of an item before it can be marked done. Throws a 400 saying what is missing. */
function assertItemCanBeDone(
  item: { status: TaskItemStatus; completedCount: number | null; attachments: { photos: unknown[] } | null },
  def: TaskChecklistItem,
): void {
  if (def.targetCount) {
    const done = item.completedCount ?? 0
    if (done < def.targetCount) {
      throw new HttpError(
        400,
        `"${def.title}": ${done} of ${def.targetCount}${def.unitLabel ? ` ${def.unitLabel}` : ''} covered. Cover all of them to mark it done.`,
      )
    }
  }
  if (def.requiresEvidence && !(item.attachments?.photos.length ?? 0)) {
    throw new HttpError(400, `"${def.title}" needs a photo as evidence`)
  }
}

/**
 * Saves a person's work on a task. `finalize` = false saves progress (the task goes in progress);
 * true finishes it: every mandatory item has to be done, with its count and evidence.
 */
export async function submitOccurrence(
  locationId: string | null,
  id: string,
  userId: string,
  input: SubmitOccurrenceInput,
  files: EvidenceFiles,
  finalize: boolean,
) {
  const occurrence = await loadActionable(locationId, id, userId)
  const byId = new Map((occurrence.items ?? []).map((item) => [item.id, item]))
  for (const update of input.items) {
    if (!byId.has(update.id)) throw new HttpError(400, 'One of the items does not belong to this task')
  }

  // Upload first, so a failed upload leaves the task untouched
  const folder = `locations/${occurrence.locationId}/task-checklists/${occurrence.id}`
  const uploaded = new Map<string, TaskEvidencePhoto[]>()
  for (const [itemId, itemFiles] of Object.entries(files)) {
    if (!byId.has(itemId)) throw new HttpError(400, 'Evidence was sent for an item that is not on this task')
    if (itemFiles.length) uploaded.set(itemId, await uploadEvidence(itemFiles, folder))
  }

  const now = new Date()
  const wasStatus = occurrence.status

  await sequelize.transaction(async (transaction) => {
    for (const update of input.items) {
      const row = byId.get(update.id)!
      const def = row.checklistItem!
      const existingPhotos = row.attachments?.photos ?? []
      const kept = update.keepPhotoUrls
        ? existingPhotos.filter((p) => update.keepPhotoUrls!.includes(p.url))
        : existingPhotos
      const photos = [...kept, ...(uploaded.get(row.id) ?? [])]
      if (photos.length > MAX_PHOTOS_PER_ITEM) {
        throw new HttpError(400, `"${def.title}": at most ${MAX_PHOTOS_PER_ITEM} photos`)
      }
      const next = {
        status: update.status,
        completedCount: def.targetCount ? (update.completedCount ?? row.completedCount) : null,
        attachments: photos.length ? { photos } : null,
      }
      if (def.targetCount && next.completedCount !== null && next.completedCount > def.targetCount) {
        throw new HttpError(400, `"${def.title}": the target is ${def.targetCount}`)
      }
      if (update.status === TaskItemStatus.DONE) assertItemCanBeDone(next, def)
      await row.update(
        {
          ...next,
          remarks: update.remarks !== undefined ? update.remarks : row.remarks,
          completedAt: update.status === TaskItemStatus.DONE ? now : null,
          completedBy: update.status === TaskItemStatus.DONE ? userId : null,
          updatedBy: userId,
        },
        { transaction },
      )
    }

    if (finalize) {
      for (const row of occurrence.items ?? []) {
        const def = row.checklistItem!
        if (def.isMandatory && row.status !== TaskItemStatus.DONE) {
          throw new HttpError(400, `"${def.title}" has to be completed`)
        }
        // Optional items left alone count as skipped
        if (row.status === TaskItemStatus.PENDING) {
          await row.update({ status: TaskItemStatus.SKIPPED, updatedBy: userId }, { transaction })
        }
      }
      await occurrence.update(
        {
          status: TaskOccurrenceStatus.COMPLETED,
          startedAt: occurrence.startedAt ?? now,
          completedAt: now,
          completedBy: userId,
          completedOnTime: now.getTime() <= occurrence.dueAt.getTime(),
          remarks: input.remarks ?? occurrence.remarks,
          updatedBy: userId,
        },
        { transaction },
      )
      await TaskOccurrenceLog.create(
        {
          occurrenceId: occurrence.id,
          action: TaskOccurrenceLogAction.COMPLETED,
          fromStatus: wasStatus,
          toStatus: TaskOccurrenceStatus.COMPLETED,
          performedByUserId: userId,
          note: now.getTime() <= occurrence.dueAt.getTime() ? null : 'Completed after the deadline',
          createdBy: userId,
        },
        { transaction },
      )
    } else {
      const becomesInProgress = wasStatus === TaskOccurrenceStatus.PENDING
      await occurrence.update(
        {
          ...(becomesInProgress ? { status: TaskOccurrenceStatus.IN_PROGRESS, startedAt: now } : {}),
          remarks: input.remarks ?? occurrence.remarks,
          updatedBy: userId,
        },
        { transaction },
      )
      await TaskOccurrenceLog.create(
        {
          occurrenceId: occurrence.id,
          action: becomesInProgress ? TaskOccurrenceLogAction.STARTED : TaskOccurrenceLogAction.ITEM_UPDATED,
          fromStatus: wasStatus,
          toStatus: becomesInProgress ? TaskOccurrenceStatus.IN_PROGRESS : wasStatus,
          performedByUserId: userId,
          note: `${input.items.length} item(s) updated`,
          createdBy: userId,
        },
        { transaction },
      )
    }
  })

  if (finalize && occurrence.handedOffByUserId && occurrence.handedOffByUserId !== userId) {
    await notifyTaskCompleted({
      checklist: occurrence.checklist!,
      occurrence,
      recipientUserIds: [occurrence.handedOffByUserId, occurrence.assigneeUserId],
      completedByName: await displayName(userId),
    })
  }
  return loadOccurrence(id, locationId)
}

/** An admin opens a completed task again (e.g. it was marked done by mistake). */
export async function reopenOccurrence(locationId: string, id: string, viewer: TaskViewer, note: string | null) {
  const occurrence = await loadOccurrence(id, locationId)
  if (!canViewAsAdmin(occurrence, viewer)) throw new HttpError(403, 'You can only reopen tasks of your own department')
  if (occurrence.status !== TaskOccurrenceStatus.COMPLETED) {
    throw new HttpError(409, 'Only a completed task can be reopened')
  }
  const now = new Date()
  if (now.getTime() > occurrence.missedAt.getTime()) {
    throw new HttpError(409, 'The time window of this task is over, so it cannot be reopened')
  }
  const next =
    now.getTime() > occurrence.dueAt.getTime() ? TaskOccurrenceStatus.OVERDUE : TaskOccurrenceStatus.IN_PROGRESS
  await sequelize.transaction(async (transaction) => {
    await occurrence.update(
      {
        status: next,
        completedAt: null,
        completedBy: null,
        completedOnTime: null,
        updatedBy: viewer.userId,
      },
      { transaction },
    )
    await TaskOccurrenceLog.create(
      {
        occurrenceId: occurrence.id,
        action: TaskOccurrenceLogAction.REOPENED,
        fromStatus: TaskOccurrenceStatus.COMPLETED,
        toStatus: next,
        performedByUserId: viewer.userId,
        note,
        createdBy: viewer.userId,
      },
      { transaction },
    )
  })
  return loadOccurrence(id, locationId)
}

// ── Hand-off ──────────────────────────────────────────────────────────────────

/** Who may hand a task on: its assignee, or an admin of its department (a Super Admin, any). */
function assertCanHandOff(occurrence: TaskOccurrence, viewer: TaskViewer): void {
  const isDelegate = occurrence.handedOffToUserId === viewer.userId && occurrence.assigneeUserId !== viewer.userId
  if (isDelegate || (!canViewAsAdmin(occurrence, viewer) && occurrence.assigneeUserId !== viewer.userId)) {
    throw new HttpError(403, 'Only the assignee or an admin of the department can hand this task off')
  }
  if (!(OPEN as TaskOccurrenceStatus[]).includes(occurrence.status)) {
    throw new HttpError(409, 'Only a task that is still open can be handed off')
  }
  if (!occurrence.departmentId) throw new HttpError(400, 'This task has no department to hand it off within')
}

/** The people of the task's department it can be handed to: everyone but whoever has it now. */
export async function listHandoffCandidates(locationId: string, id: string, viewer: TaskViewer) {
  const occurrence = await loadOccurrence(id, locationId)
  assertCanHandOff(occurrence, viewer)
  const members = await departmentMembers(occurrence.locationId, occurrence.departmentId!)
  return members.filter((m) => m.id !== (occurrence.handedOffToUserId ?? occurrence.assigneeUserId))
}

/**
 * The assignee (or a department admin) gives the work to another person of the department. The assignee
 * stays accountable and keeps seeing it; the new person gets it in My Tasks. `userId` null takes it back.
 */
export async function handOffOccurrence(
  locationId: string,
  id: string,
  viewer: TaskViewer,
  input: { userId: string | null; note: string | null },
) {
  const occurrence = await loadOccurrence(id, locationId)
  assertCanHandOff(occurrence, viewer)
  const now = new Date()

  if (input.userId === null) {
    if (!occurrence.handedOffToUserId) throw new HttpError(409, 'This task has not been handed off')
    const previous = await displayName(occurrence.handedOffToUserId)
    await sequelize.transaction(async (transaction) => {
      await occurrence.update(
        { handedOffToUserId: null, handedOffByUserId: null, handedOffAt: null, updatedBy: viewer.userId },
        { transaction },
      )
      await TaskOccurrenceLog.create(
        {
          occurrenceId: occurrence.id,
          action: TaskOccurrenceLogAction.HANDOFF_REVOKED,
          fromStatus: occurrence.status,
          toStatus: occurrence.status,
          performedByUserId: viewer.userId,
          note: input.note ?? `Taken back from ${previous ?? 'the person it was handed to'}`,
          createdBy: viewer.userId,
        },
        { transaction },
      )
    })
    return loadOccurrence(id, locationId)
  }

  if (input.userId === occurrence.handedOffToUserId) throw new HttpError(409, 'They already have this task')
  if (input.userId === occurrence.assigneeUserId) {
    throw new HttpError(400, 'This task is already assigned to them. Use "Take back" instead.')
  }
  const members = await departmentMembers(occurrence.locationId, occurrence.departmentId!)
  if (!members.some((m) => m.id === input.userId)) {
    throw new HttpError(400, "A task can only be handed off to someone in the task's department")
  }

  const toName = await displayName(input.userId)
  await sequelize.transaction(async (transaction) => {
    await occurrence.update(
      { handedOffToUserId: input.userId, handedOffByUserId: viewer.userId, handedOffAt: now, updatedBy: viewer.userId },
      { transaction },
    )
    await TaskOccurrenceLog.create(
      {
        occurrenceId: occurrence.id,
        action: TaskOccurrenceLogAction.HANDED_OFF,
        fromStatus: occurrence.status,
        toStatus: occurrence.status,
        performedByUserId: viewer.userId,
        note: [`Handed off to ${toName ?? 'a colleague'}`, input.note].filter(Boolean).join(' — '),
        createdBy: viewer.userId,
      },
      { transaction },
    )
  })

  await notifyTaskHandedOff({
    checklist: occurrence.checklist!,
    occurrence,
    toUserId: input.userId,
    byName: await displayName(viewer.userId),
    note: input.note,
    handedOffAt: now,
  })
  return loadOccurrence(id, locationId)
}
