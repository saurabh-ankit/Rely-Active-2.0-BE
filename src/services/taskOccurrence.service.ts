import { Op, type Transaction, type WhereOptions } from 'sequelize'
import sequelize from '../config/db/index.js'
import {
  OPEN_OCCURRENCE_STATUSES,
  TaskChecklistStatus,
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
  notifyTaskItemRejected,
  notifyTaskNeedsApproval,
  notifyTaskOverdue,
} from './notifications/taskChecklistNotification.service.js'
import {
  departmentAdminIds,
  departmentMembers,
  isAssignmentMember,
  reportingToOf,
  resolveAssigneeIds,
  superAdminIds,
  userDepartmentIds,
} from './taskChecklistPeople.service.js'
import { departmentsOf, inDepartments, nameDepartments, sharesDepartment } from './taskChecklistDepartments.js'
import { heldBy, holdersOf } from './taskChecklistHolders.js'
import {
  addDays,
  localToUtc,
  occurrencesForDay,
  upcomingDueOn,
  upcomingRunning,
  type PlannedOccurrence,
} from '../utils/taskSchedule.util.js'
import { approvalState } from '../utils/taskApproval.util.js'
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
/** Open and still with staff: what the clock can turn into missed. */
const WITH_STAFF = [TaskOccurrenceStatus.PENDING, TaskOccurrenceStatus.IN_PROGRESS, TaskOccurrenceStatus.OVERDUE]
const REDO_AFTER_REJECT_MS = 24 * 60 * 60_000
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

const namesOf = async (userIds: string[]) => (await Promise.all(userIds.map(displayName))).filter(Boolean).join(', ')

/** Makes `handedOffTo` name everyone a task was handed to, when that is more than one. */
async function nameHolders(rows: TaskOccurrence[]): Promise<void> {
  for (const row of rows) {
    const holders = holdersOf(row)
    if (holders.length < 2 || !row.handedOffTo) continue
    row.handedOffTo.setDataValue('username', await namesOf(holders))
    row.handedOffTo.setDataValue('profile' as never, null as never)
  }
}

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
 * times: there is one task per checklist and period, shared by everyone the checklist is assigned to. A slot that is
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

    const assignments = checklist.assignments ?? []
    const anchor = await firstWithPeople(assignments, checklist.locationId)
    if (!anchor) continue

    for (const plan of planned) {
      await sequelize.transaction(async (transaction) => {
        // MySQL does not enforce the unique index on a null assignee: the lock stops two runs creating one each
        await TaskChecklist.findByPk(checklist.id, { transaction, lock: transaction.LOCK.UPDATE })
        const existing = await TaskOccurrence.count({
          where: {
            checklistId: checklist.id,
            periodKey: plan.periodKey,
            status: { [Op.ne]: TaskOccurrenceStatus.CANCELLED },
          },
          transaction,
        })
        if (existing > 0) return

        const occurrence = await TaskOccurrence.create(
          {
            checklistId: checklist.id,
            assignmentId: anchor.id,
            locationId: checklist.locationId,
            departmentId: checklist.departmentId,
            departmentIds: departmentsOf(checklist),
            assigneeUserId: null,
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
        created += 1
      })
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
    where: { status: { [Op.in]: WITH_STAFF }, missedAt: { [Op.lte]: now } },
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
        : [
            ...(await adminsOfTask(occurrence)),
            ...(await Promise.all(assigneeUserIds.map((id) => reportingToOf(id, occurrence.locationId)))),
          ]
    await notifyTaskOverdue({
      checklist: occurrence.checklist!,
      occurrence,
      assigneeUserIds,
      escalateToUserIds: escalate,
      assigneeName: occurrence.assigneeUserId
        ? await namesOf(occurrence.handedOffToUserId ? holdersOf(occurrence) : [occurrence.assigneeUserId])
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

/** Who does a task: the person it was handed off to, else its assignee, or everyone on a shared task. */
async function recipientsOf(occurrence: TaskOccurrence): Promise<string[]> {
  if (occurrence.handedOffToUserId) return holdersOf(occurrence)
  if (occurrence.assigneeUserId) return [occurrence.assigneeUserId]
  return checklistPeople(occurrence.checklistId, occurrence.locationId)
}

/** The admins of every department of the task, each once. */
async function adminsOfTask(occurrence: TaskOccurrence): Promise<string[]> {
  const admins = await Promise.all(departmentsOf(occurrence).map((d) => departmentAdminIds(occurrence.locationId, d)))
  return [...new Set(admins.flat())]
}

/** The people of every department of the task, each once. */
async function peopleOfTask(occurrence: TaskOccurrence) {
  const members = await Promise.all(departmentsOf(occurrence).map((d) => departmentMembers(occurrence.locationId, d)))
  return [...new Map(members.flat().map((m) => [m.id, m])).values()]
}

const activeAssignments = (checklistId: string) =>
  TaskChecklistAssignment.findAll({
    where: { checklistId, isDeleted: false, isActive: true },
    order: [['createdAt', 'ASC']],
  })

/** Everyone a checklist is assigned to, each once. */
export async function checklistPeople(checklistId: string, locationId: string): Promise<string[]> {
  const assignments = await activeAssignments(checklistId)
  const people = await Promise.all(assignments.map((a) => resolveAssigneeIds(a, locationId)))
  return [...new Set(people.flat())]
}

async function firstWithPeople(assignments: TaskChecklistAssignment[], locationId: string) {
  for (const assignment of assignments) {
    if ((await resolveAssigneeIds(assignment, locationId)).length > 0) return assignment
  }
  return null
}

// ── Reads ─────────────────────────────────────────────────────────────────────

/** Checklists this person is assigned to (by name or through a group), found without resolving the groups. */
async function myChecklistIds(userId: string, locationId: string): Promise<string[]> {
  const assignments = await TaskChecklistAssignment.findAll({
    where: { isDeleted: false, isActive: true },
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
  const mine = assignments.filter((a) => {
    if (a.departmentId) return departmentIds.includes(a.departmentId)
    if (a.managerUserId) return a.managerUserId === reportingToId
    return a.userId === userId
  })
  return [...new Set(mine.map((a) => a.checklistId))]
}

/** The tasks that are mine: shared tasks of my checklists, and any given or handed to me alone. */
async function mineCondition(userId: string, locationId: string): Promise<WhereOptions> {
  const shared = await myChecklistIds(userId, locationId)
  return {
    [Op.or]: [
      // What I was given, and what I was handed; what I handed on is tracked, not worked, by me
      { assigneeUserId: userId, handedOffToUserId: null },
      heldBy(userId),
      // A shared task stays visible to everyone on it, also while one person has been handed it
      ...(shared.length ? [{ assigneeUserId: null, checklistId: { [Op.in]: shared } }] : []),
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

function personInclude(as: 'handedOffTo' | 'completedByUser' | 'reviewedByUser') {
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
  /** dateField: the task date that `from` / `to` filter and sort on. */
  options: { mineOnly?: boolean; dateField?: 'scheduledFor' | 'dueAt' } = {},
) {
  const dateField = options.dateField ?? 'scheduledFor'
  // A task running on a day has opened by its end and is not due before its start
  const running = query.dateField === 'active'
  const and: WhereOptions[] = [{ locationId }]

  const mine = options.mineOnly || query.mine === 'true'
  if (mine) and.push(await mineCondition(viewer.userId, locationId))
  else if (!viewer.seeAll) and.push(inDepartments('TaskOccurrence', viewer.departmentIds))

  if (query.status?.length) and.push({ status: { [Op.in]: query.status } })
  else if (query.bucket === 'open') and.push({ status: { [Op.in]: OPEN } })
  else if (query.bucket === 'history') and.push({ status: { [Op.in]: CLOSED } })

  if (query.from) and.push({ [running ? 'dueAt' : dateField]: { [Op.gte]: fromBound(query.from) } })
  if (query.to) and.push({ [dateField]: { [Op.lt]: toBound(query.to) } })
  if (query.departmentId) and.push(inDepartments('TaskOccurrence', [query.departmentId]))
  if (query.userId) and.push({ [Op.or]: [{ assigneeUserId: query.userId }, heldBy(query.userId)] })
  if (query.checklistId) and.push({ checklistId: query.checklistId })

  const { rows, count } = await TaskOccurrence.findAndCountAll({
    where: { [Op.and]: and },
    include: listInclude,
    distinct: true,
    order: [
      [dateField, 'DESC'],
      ['createdAt', 'DESC'],
    ],
    limit: query.limit,
    offset: (query.page - 1) * query.limit,
  })
  await nameDepartments(rows)
  await nameHolders(rows)
  const names = await sharedNames(rows)
  return {
    items: rows.map((row) => ({
      ...row.toJSON(),
      sharedWith: row.assigneeUserId ? [] : (names.get(row.checklistId) ?? []),
    })),
    pagination: { page: query.page, limit: query.limit, total: count, totalPages: Math.ceil(count / query.limit) },
  }
}

/** Active checklists that will create tasks matching `plan`, with when each opens and is due. */
async function upcomingChecklists(where: WhereOptions, plan: (checklist: TaskChecklist) => PlannedOccurrence[]) {
  const checklists = await TaskChecklist.findAll({
    where: { [Op.and]: [where, { isDeleted: false, isActive: true, status: TaskChecklistStatus.ACTIVE }] },
    include: [
      // Required, as in generation: a checklist with no items makes no tasks
      {
        model: TaskChecklistItem,
        as: 'items',
        attributes: ['id'],
        where: { isDeleted: false, isActive: true },
        required: true,
      },
      {
        model: TaskChecklistAssignment,
        as: 'assignments',
        where: { isDeleted: false, isActive: true },
        required: true,
      },
      { model: Department, as: 'department', attributes: ['id', 'name'], required: false },
    ],
  })
  await nameDepartments(checklists)
  return checklists.flatMap((checklist) => {
    const planned = plan(checklist)
    if (planned.length === 0) return []
    const { department } = checklist as TaskChecklist & { department?: Department | null }
    return [{ checklist, planned, department: department ? { id: department.id, name: department.name } : null }]
  })
}

const byDueAt = (a: { dueAt: Date }, b: { dueAt: Date }) => a.dueAt.getTime() - b.dueAt.getTime()

/**
 * My tasks due on a future day, worked out from the schedules. A preview only: the tasks themselves are
 * created by generateOccurrences on the day they open.
 */
export async function listUpcomingTasks(locationId: string, userId: string, dueYmd: string, todayYmd: string) {
  if (dueYmd <= todayYmd) return []
  const upcoming = []
  const found = await upcomingChecklists({ locationId }, (c) => upcomingDueOn(c, dueYmd, todayYmd))
  for (const { checklist, planned, department } of found) {
    if (!(await isOnChecklist(checklist.assignments ?? [], userId, locationId))) continue
    upcoming.push(
      ...planned.map((plan) => ({
        id: `${checklist.id}|${plan.periodKey}`,
        scheduledFor: plan.scheduledFor,
        dueAt: plan.dueAt,
        checklist: { id: checklist.id, title: checklist.title },
        department,
      })),
    )
  }
  return upcoming.sort(byDueAt)
}

/** The same preview for an admin: one row per checklist and time slot, with how many tasks it will create. */
export async function listUpcomingForAdmin(
  locationId: string,
  viewer: TaskViewer,
  query: { date: string; departmentId?: string | undefined },
  todayYmd: string,
) {
  const where: WhereOptions[] = [{ locationId }]
  if (!viewer.seeAll) where.push(inDepartments('TaskChecklist', viewer.departmentIds))
  if (query.departmentId) where.push(inDepartments('TaskChecklist', [query.departmentId]))

  if (query.date <= todayYmd) return []
  const day = { from: query.date, to: query.date }
  const upcoming = []
  const found = await upcomingChecklists({ [Op.and]: where }, (c) => upcomingRunning(c, day, todayYmd))
  for (const { checklist, planned, department } of found) {
    if (!(await firstWithPeople(checklist.assignments ?? [], locationId))) continue
    upcoming.push(
      ...planned.map((plan) => ({
        id: `${checklist.id}|${plan.periodKey}`,
        scheduledFor: plan.scheduledFor,
        dueAt: plan.dueAt,
        checklist: { id: checklist.id, title: checklist.title, scheduleType: checklist.scheduleType },
        department,
        tasks: 1,
      })),
    )
  }
  return upcoming.sort(byDueAt)
}

/** The names of everyone on each shared task's checklist. */
async function sharedNames(occurrences: TaskOccurrence[]): Promise<Map<string, string[]>> {
  const names = new Map<string, string[]>()
  for (const { checklistId, locationId, assigneeUserId } of occurrences) {
    if (assigneeUserId || names.has(checklistId)) continue
    const people = await checklistPeople(checklistId, locationId)
    const found = await Promise.all(people.map(displayName))
    names.set(
      checklistId,
      found.filter((n): n is string => !!n),
    )
  }
  return names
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
        include: [
          { model: TaskChecklistItem, as: 'checklistItem' },
          personInclude('completedByUser'),
          personInclude('reviewedByUser'),
        ],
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
  if (occurrence.handedOffToUserId) return holdersOf(occurrence).includes(userId)
  if (occurrence.assigneeUserId) return occurrence.assigneeUserId === userId
  return isOnChecklist(await activeAssignments(occurrence.checklistId), userId, occurrence.locationId)
}

async function isOnChecklist(assignments: TaskChecklistAssignment[], userId: string, locationId: string) {
  for (const assignment of assignments) {
    if (await isAssignmentMember(assignment, userId, locationId)) return true
  }
  return false
}

/** May this person see the task: the one doing it, the assignee who handed it off, or anyone sharing it. */
async function isTaskMember(occurrence: TaskOccurrence, userId: string): Promise<boolean> {
  if (occurrence.assigneeUserId === userId || (await isTaskWorker(occurrence, userId))) return true
  if (occurrence.assigneeUserId) return false
  return isOnChecklist(await activeAssignments(occurrence.checklistId), userId, occurrence.locationId)
}

const canViewAsAdmin = (occurrence: TaskOccurrence, viewer: TaskViewer) =>
  viewer.seeAll || sharesDepartment(occurrence, viewer.departmentIds)

/** Who is asked to approve what `doerId` did: their reporting admin, else the department's admins, else Super Admins. */
async function approversOf(occurrence: TaskOccurrence, doerId: string): Promise<string[]> {
  const manager = await reportingToOf(doerId, occurrence.locationId)
  if (manager && manager !== doerId) return [manager]
  const others = (ids: string[]) => ids.filter((id) => id !== doerId)
  const admins = others(await adminsOfTask(occurrence))
  return admins.length ? admins : others(await superAdminIds())
}

/**
 * May this person approve or reject what `doerId` did: a Super Admin (or Checklists access), else the
 * doer's reporting admin, else (nobody to report to) an admin of the task's department. Never their own
 * work, unless there is nobody else who could.
 */
async function canReview(occurrence: TaskOccurrence, doerId: string | null, viewer: TaskViewer): Promise<boolean> {
  if (doerId === viewer.userId) return viewer.seeAll && (await approversOf(occurrence, doerId)).length === 0
  if (viewer.seeAll) return true
  if (!doerId) return false
  const manager = await reportingToOf(doerId, occurrence.locationId)
  return manager ? manager === viewer.userId : canViewAsAdmin(occurrence, viewer)
}

const awaitsReview = (item: TaskOccurrenceItem) =>
  item.status === TaskItemStatus.DONE && item.approvalStatus !== 'APPROVED'

/**
 * A task with its items, evidence and history, for someone it is assigned to, an admin of its department, or
 * the reporting admin of someone who did an item.
 */
export async function getOccurrence(locationId: string | null, id: string, viewer: TaskViewer) {
  const occurrence = await loadOccurrence(id, locationId)
  const closed = occurrence.status === TaskOccurrenceStatus.CANCELLED
  const reviewable = new Set<string>()
  let reviewer = false
  for (const item of occurrence.items ?? []) {
    if (!(await canReview(occurrence, item.completedBy, viewer))) continue
    reviewer = true
    if (!closed && occurrence.status !== TaskOccurrenceStatus.COMPLETED && awaitsReview(item)) reviewable.add(item.id)
  }
  if (!reviewer && !canViewAsAdmin(occurrence, viewer) && !(await isTaskMember(occurrence, viewer.userId))) {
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
  await nameDepartments([occurrence])
  await nameHolders([occurrence])
  const sharedWith = (await sharedNames([occurrence])).get(occurrence.checklistId) ?? []
  const open = (OPEN as TaskOccurrenceStatus[]).includes(occurrence.status)
  const allowed = {
    canWork: await isTaskWorker(occurrence, viewer.userId),
    canHandOff:
      open &&
      occurrence.status !== TaskOccurrenceStatus.AWAITING_APPROVAL &&
      departmentsOf(occurrence).length > 0 &&
      (canViewAsAdmin(occurrence, viewer) || occurrence.assigneeUserId === viewer.userId),
    canReopen:
      occurrence.status === TaskOccurrenceStatus.COMPLETED &&
      canViewAsAdmin(occurrence, viewer) &&
      Date.now() <= occurrence.missedAt.getTime(),
  }
  const json = occurrence.toJSON() as unknown as { items?: Array<{ id: string }> }
  const items = (json.items ?? []).map((item) => ({ ...item, canReview: reviewable.has(item.id) }))
  return { ...json, ...allowed, items, sharedWith, logs: logs.map((l) => l.toJSON()) }
}

// ── Doing the task ────────────────────────────────────────────────────────────

async function loadActionable(locationId: string | null, id: string, userId: string, transaction?: Transaction) {
  const occurrence = await loadOccurrence(id, locationId, transaction)
  if (!(await isTaskWorker(occurrence, userId))) {
    throw new HttpError(
      403,
      !occurrence.handedOffToUserId
        ? 'This task is not assigned to you'
        : occurrence.assigneeUserId === userId
          ? 'You handed this task off. Take it back to work on it yourself.'
          : 'This task has been handed to someone else',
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
  // Submitted work only changes through a review: a rejection gives it back
  if (occurrence.status === TaskOccurrenceStatus.AWAITING_APPROVAL) {
    throw new HttpError(409, 'This task is waiting for approval')
  }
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
  const newlyDone: string[] = []

  await sequelize.transaction(async (transaction) => {
    for (const update of input.items) {
      const row = byId.get(update.id)!
      const def = row.checklistItem!
      // An approved item is settled
      if (row.approvalStatus === 'APPROVED') {
        throw new HttpError(409, `"${def.title}" is already approved and cannot be changed`)
      }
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
      // One already done keeps the person and time that ticked it. Newly done goes to review; a rejection
      // stays on show until the item is done again
      const stamp =
        update.status !== TaskItemStatus.DONE
          ? {
              completedAt: null,
              completedBy: null,
              approvalStatus: row.approvalStatus === 'REJECTED' ? ('REJECTED' as const) : null,
            }
          : row.status === TaskItemStatus.DONE
            ? {}
            : {
                completedAt: now,
                completedBy: userId,
                approvalStatus: 'PENDING' as const,
                reviewedBy: null,
                reviewedAt: null,
                rejectionReason: null,
              }
      if (update.status === TaskItemStatus.DONE && row.status !== TaskItemStatus.DONE) newlyDone.push(def.title)
      await row.update(
        {
          ...next,
          remarks: update.remarks !== undefined ? update.remarks : row.remarks,
          ...stamp,
          updatedBy: userId,
        },
        { transaction },
      )
    }

    if (finalize) {
      if (!(occurrence.items ?? []).some((row) => row.status === TaskItemStatus.DONE)) {
        const mandatory = (occurrence.items ?? []).find((row) => row.checklistItem!.isMandatory)
        throw new HttpError(
          400,
          mandatory ? `"${mandatory.checklistItem!.title}" has to be completed` : 'Tick at least one item first',
        )
      }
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
    }

    const state = approvalState(occurrence.items ?? [])
    const remarks = input.remarks ?? occurrence.remarks
    const startedAt = occurrence.startedAt ?? now
    if (state === TaskOccurrenceStatus.COMPLETED) {
      await occurrence.update({ remarks, startedAt }, { transaction })
      await markCompleted(occurrence, userId, transaction)
      return
    }
    const next = state ?? (wasStatus === TaskOccurrenceStatus.PENDING ? openStatus(occurrence, now) : wasStatus)
    await occurrence.update({ status: next, remarks, startedAt, updatedBy: userId }, { transaction })
    await TaskOccurrenceLog.create(
      {
        occurrenceId: occurrence.id,
        action:
          next === TaskOccurrenceStatus.AWAITING_APPROVAL
            ? TaskOccurrenceLogAction.SUBMITTED
            : wasStatus === TaskOccurrenceStatus.PENDING
              ? TaskOccurrenceLogAction.STARTED
              : TaskOccurrenceLogAction.ITEM_UPDATED,
        fromStatus: wasStatus,
        toStatus: next,
        performedByUserId: userId,
        note: newlyDone.length
          ? `Done: ${newlyDone.join(', ')} — waiting for approval`
          : `${input.items.length} item(s) updated`,
        createdBy: userId,
      },
      { transaction },
    )
  })

  if (newlyDone.length) {
    await notifyTaskNeedsApproval({
      checklist: occurrence.checklist!,
      occurrence,
      recipientUserIds: await approversOf(occurrence, userId),
      doneByName: await displayName(userId),
      items: newlyDone,
      at: now,
    })
  }
  return loadOccurrence(id, locationId)
}

/** An open task that is with staff again: overdue past its deadline, else in progress. */
const openStatus = (occurrence: TaskOccurrence, now: Date) =>
  now.getTime() > occurrence.dueAt.getTime() ? TaskOccurrenceStatus.OVERDUE : TaskOccurrenceStatus.IN_PROGRESS

/**
 * Closes a task whose items are all approved. It counts as done when the last item was done, not when it was
 * approved, so a slow review does not make staff late.
 */
async function markCompleted(occurrence: TaskOccurrence, performedBy: string, transaction: Transaction) {
  const last = (occurrence.items ?? [])
    .filter((i) => i.status === TaskItemStatus.DONE && i.completedAt)
    .sort((a, b) => b.completedAt!.getTime() - a.completedAt!.getTime())[0]
  const completedAt = last?.completedAt ?? new Date()
  const onTime = completedAt.getTime() <= occurrence.dueAt.getTime()
  const fromStatus = occurrence.status
  await occurrence.update(
    {
      status: TaskOccurrenceStatus.COMPLETED,
      completedAt,
      completedBy: last?.completedBy ?? performedBy,
      completedOnTime: onTime,
      updatedBy: performedBy,
    },
    { transaction },
  )
  await TaskOccurrenceLog.create(
    {
      occurrenceId: occurrence.id,
      action: TaskOccurrenceLogAction.COMPLETED,
      fromStatus,
      toStatus: TaskOccurrenceStatus.COMPLETED,
      performedByUserId: performedBy,
      note: onTime ? null : 'Completed after the deadline',
      createdBy: performedBy,
    },
    { transaction },
  )
}

/** After items are taken off an open task: one with nothing left to do moves on, as if staff had submitted it. */
export async function settleOccurrence(id: string, userId: string, transaction?: Transaction) {
  const occurrence = await loadOccurrence(id, null, transaction)
  const state = approvalState(occurrence.items ?? [])
  if (!state || state === occurrence.status) return
  const run = async (tx: Transaction) => {
    if (state === TaskOccurrenceStatus.COMPLETED) return markCompleted(occurrence, userId, tx)
    const fromStatus = occurrence.status
    await occurrence.update({ status: state, updatedBy: userId }, { transaction: tx })
    await TaskOccurrenceLog.create(
      {
        occurrenceId: occurrence.id,
        action: TaskOccurrenceLogAction.SUBMITTED,
        fromStatus,
        toStatus: state,
        performedByUserId: userId,
        note: 'Checklist items removed — waiting for approval',
        createdBy: userId,
      },
      { transaction: tx },
    )
  }
  await (transaction ? run(transaction) : sequelize.transaction(run))
}

async function notifyHandedOffDone(occurrence: TaskOccurrence) {
  const { handedOffByUserId, completedBy } = occurrence
  if (!handedOffByUserId || !completedBy || handedOffByUserId === completedBy) return
  await notifyTaskCompleted({
    checklist: occurrence.checklist!,
    occurrence,
    recipientUserIds: [handedOffByUserId, occurrence.assigneeUserId],
    completedByName: await displayName(completedBy),
  })
}

/** An admin approves one done item, or rejects it with a reason so it has to be done again. */
export async function reviewOccurrenceItem(
  locationId: string,
  id: string,
  itemId: string,
  viewer: TaskViewer,
  input: { decision: 'APPROVE' | 'REJECT'; reason: string | null },
) {
  const now = new Date()
  const outcome = await sequelize.transaction(async (transaction) => {
    // Locked, so that two approvals at once cannot each leave the task waiting for the other
    await TaskOccurrence.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE })
    const occurrence = await loadOccurrence(id, locationId, transaction)
    const item = (occurrence.items ?? []).find((i) => i.id === itemId)
    if (!item) throw new HttpError(404, 'Item not found on this task')
    if (!(await canReview(occurrence, item.completedBy, viewer))) {
      throw new HttpError(403, "Only the employee's reporting admin can review this item")
    }
    const closed: string[] = [TaskOccurrenceStatus.CANCELLED, TaskOccurrenceStatus.COMPLETED]
    if (closed.includes(occurrence.status) || !awaitsReview(item)) {
      throw new HttpError(409, 'This item is not waiting for approval')
    }
    const title = item.checklistItem!.title
    const doneBy = item.completedBy!
    const doneByName = (await displayName(doneBy)) ?? 'staff'
    const wasStatus = occurrence.status
    const review = { reviewedBy: viewer.userId, reviewedAt: now, updatedBy: viewer.userId }
    const approved = input.decision === 'APPROVE'

    await item.update(
      approved
        ? { ...review, approvalStatus: 'APPROVED' }
        : {
            ...review,
            approvalStatus: 'REJECTED',
            rejectionReason: input.reason,
            status: TaskItemStatus.PENDING,
            completedAt: null,
            completedBy: null,
          },
      { transaction },
    )
    let next: string = wasStatus
    if (!approved) {
      // The window may already be over: give another day to redo it
      const extend = now.getTime() >= occurrence.missedAt.getTime()
      next = openStatus(occurrence, now)
      await occurrence.update(
        {
          status: next as TaskOccurrenceStatus,
          ...(extend ? { missedAt: new Date(now.getTime() + REDO_AFTER_REJECT_MS) } : {}),
          updatedBy: viewer.userId,
        },
        { transaction },
      )
    }
    await TaskOccurrenceLog.create(
      {
        occurrenceId: occurrence.id,
        action: approved ? TaskOccurrenceLogAction.APPROVED : TaskOccurrenceLogAction.REJECTED,
        fromStatus: wasStatus,
        toStatus: next,
        performedByUserId: viewer.userId,
        note: approved
          ? `"${title}" done by ${doneByName}`
          : `"${title}" done by ${doneByName}. Reason: ${input.reason}`,
        createdBy: viewer.userId,
      },
      { transaction },
    )
    const completed = approved && approvalState(occurrence.items ?? []) === TaskOccurrenceStatus.COMPLETED
    if (completed) await markCompleted(occurrence, viewer.userId, transaction)
    return { occurrence, completed, approved, doneBy, title }
  })

  if (outcome.completed) await notifyHandedOffDone(outcome.occurrence)
  if (!outcome.approved) {
    await notifyTaskItemRejected({
      checklist: outcome.occurrence.checklist!,
      occurrence: outcome.occurrence,
      recipientUserIds: [outcome.doneBy],
      item: outcome.title,
      reason: input.reason ?? '',
      at: now,
    })
  }
  return getOccurrence(locationId, id, viewer)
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
  await sequelize.transaction(async (transaction) => {
    // Its items go back to review, so any of them can be rejected
    for (const item of occurrence.items ?? []) {
      if (item.status === TaskItemStatus.DONE) await item.update({ approvalStatus: 'PENDING' }, { transaction })
    }
    const next = approvalState(occurrence.items ?? []) ?? openStatus(occurrence, now)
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
  // An admin who handed it to themselves may still take it back; anyone else who was handed it may not pass it on
  if (!canViewAsAdmin(occurrence, viewer) && occurrence.assigneeUserId !== viewer.userId) {
    throw new HttpError(403, 'Only the assignee or an admin of the department can hand this task off')
  }
  if (!(OPEN as TaskOccurrenceStatus[]).includes(occurrence.status)) {
    throw new HttpError(409, 'Only a task that is still open can be handed off')
  }
  if (!departmentsOf(occurrence).length) throw new HttpError(400, 'This task has no department to hand it off within')
}

/** Who already has the task: everyone on a shared one, else its assignee, and whoever it was handed to. */
async function alreadyHave(occurrence: TaskOccurrence): Promise<Set<string>> {
  const assigned = occurrence.assigneeUserId
    ? [occurrence.assigneeUserId]
    : await checklistPeople(occurrence.checklistId, occurrence.locationId)
  return new Set([...assigned, ...holdersOf(occurrence)])
}

/** The people of the task's departments it can be handed to: those who do not have it yet. */
export async function listHandoffCandidates(locationId: string, id: string, viewer: TaskViewer) {
  const occurrence = await loadOccurrence(id, locationId)
  assertCanHandOff(occurrence, viewer)
  const [members, taken] = await Promise.all([peopleOfTask(occurrence), alreadyHave(occurrence)])
  return members.filter((m) => !taken.has(m.id))
}

/**
 * The assignee (or a department admin) gives the work to other people of the department. The assignee stays
 * accountable and keeps seeing it; the chosen people get it in My Tasks, next to anyone it was handed to
 * before. `userId` null takes it back from all of them.
 */
export async function handOffOccurrence(
  locationId: string,
  id: string,
  viewer: TaskViewer,
  input: { userId?: string | null | undefined; userIds?: string[] | undefined; note: string | null },
) {
  const occurrence = await loadOccurrence(id, locationId)
  assertCanHandOff(occurrence, viewer)
  const now = new Date()
  const holders = holdersOf(occurrence)

  if (!input.userIds && input.userId === null) {
    if (!holders.length) throw new HttpError(409, 'This task has not been handed off')
    const previous = await namesOf(holders)
    await sequelize.transaction(async (transaction) => {
      await occurrence.update(
        {
          handedOffToUserId: null,
          handedOffToUserIds: null,
          handedOffByUserId: null,
          handedOffAt: null,
          updatedBy: viewer.userId,
        },
        { transaction },
      )
      await TaskOccurrenceLog.create(
        {
          occurrenceId: occurrence.id,
          action: TaskOccurrenceLogAction.HANDOFF_REVOKED,
          fromStatus: occurrence.status,
          toStatus: occurrence.status,
          performedByUserId: viewer.userId,
          note: input.note ?? `Taken back from ${previous || 'the people it was handed to'}`,
          createdBy: viewer.userId,
        },
        { transaction },
      )
    })
    return loadOccurrence(id, locationId)
  }

  const chosen = [...new Set(input.userIds ?? (input.userId ? [input.userId] : []))]
  const [members, taken] = await Promise.all([peopleOfTask(occurrence), alreadyHave(occurrence)])
  if (chosen.some((u) => taken.has(u))) {
    throw new HttpError(409, 'One of the chosen people already has this task')
  }
  if (!chosen.every((u) => members.some((m) => m.id === u))) {
    throw new HttpError(400, "A task can only be handed off to someone in the task's department")
  }

  const everyone = [...holders, ...chosen]
  const toNames = await namesOf(chosen)
  await sequelize.transaction(async (transaction) => {
    await occurrence.update(
      {
        handedOffToUserId: everyone[0]!,
        handedOffToUserIds: everyone,
        handedOffByUserId: viewer.userId,
        handedOffAt: now,
        updatedBy: viewer.userId,
      },
      { transaction },
    )
    await TaskOccurrenceLog.create(
      {
        occurrenceId: occurrence.id,
        action: TaskOccurrenceLogAction.HANDED_OFF,
        fromStatus: occurrence.status,
        toStatus: occurrence.status,
        performedByUserId: viewer.userId,
        note: [`Handed off to ${toNames || 'a colleague'}`, input.note].filter(Boolean).join(' — '),
        createdBy: viewer.userId,
      },
      { transaction },
    )
  })

  await notifyTaskHandedOff({
    checklist: occurrence.checklist!,
    occurrence,
    toUserIds: chosen,
    byName: await displayName(viewer.userId),
    note: input.note,
    handedOffAt: now,
  })
  return loadOccurrence(id, locationId)
}
