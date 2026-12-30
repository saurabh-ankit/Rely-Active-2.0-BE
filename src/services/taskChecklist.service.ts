import { Op, QueryTypes, type Transaction, type WhereOptions } from 'sequelize'
import sequelize from '../config/db/index.js'
import {
  OPEN_OCCURRENCE_STATUSES,
  TaskScheduleType,
  TaskAssignmentTarget,
  TaskChecklistStatus,
  TaskOccurrenceLogAction,
  TaskOccurrenceStatus,
} from '../enums/taskChecklist.enum.js'
import { HttpError } from '../middlewares/error/http-error.js'
import {
  Department,
  Property,
  TaskChecklist,
  TaskChecklistAssignment,
  TaskChecklistItem,
  TaskOccurrence,
  TaskOccurrenceLog,
  User,
  UserDetail,
  TaskOccurrenceItem,
} from '../models/index.js'
import { NotificationActorType } from '../enums/notification.enum.js'
import { getPermissionSet } from './permission.service.js'
import { notifyTaskAssigned } from './notifications/taskChecklistNotification.service.js'
import { generateOccurrences, settleOccurrence } from './taskOccurrence.service.js'
import {
  isAssignmentMember,
  resolveAssigneeIds,
  userDepartmentIds,
  usersPostedAt,
} from './taskChecklistPeople.service.js'
import type {
  AssignmentInput,
  ChecklistItemInput,
  CreateChecklistInput,
  UpdateChecklistInput,
} from '../validations/taskChecklist.validation.js'
import { todayYmdLocal } from '../utils/roster.util.js'
import { addDays, localToUtc, occurrencesForDay, upcomingRunning } from '../utils/taskSchedule.util.js'
import { sqlUtc } from './dashboardQuery.service.js'
import {
  departmentsInclude,
  departmentsOf,
  inDepartments,
  nameDepartments,
  setChecklistDepartments,
  setOccurrenceDepartments,
  sharesDepartment,
  withoutDepartment,
  type Departmental,
} from './taskChecklistDepartments.js'

export const CHECKLISTS_RESOURCE = 'TASK_CHECKLIST.CHECKLISTS' as const

/** Who is acting, and how much of the property's checklists they may see and manage. */
export interface TaskActor {
  userId: string
  /** Super Admin: every checklist at every property. */
  seeAll: boolean
  /** Everyone else, whatever they have been granted, works only with the checklists of their own departments. */
  departmentIds: string[]
}

export async function buildTaskActor(userId: string, locationId: string): Promise<TaskActor> {
  const perms = await getPermissionSet(userId, locationId)
  const seeAll = perms.isSuperAdmin
  return { userId, seeAll, departmentIds: seeAll ? [] : await userDepartmentIds(userId, locationId) }
}

/** What the person may work with: every department (Super Admin) or just their own. */
export async function getTaskScope(actor: TaskActor): Promise<{
  all: boolean
  departments: Array<{ id: string; name: string }>
}> {
  if (actor.seeAll) return { all: true, departments: [] }
  const rows = actor.departmentIds.length
    ? await Department.findAll({
        where: { id: { [Op.in]: actor.departmentIds }, isActive: true },
        attributes: ['id', 'name'],
        order: [['name', 'ASC']],
      })
    : []
  return { all: false, departments: rows.map((d) => ({ id: d.id, name: d.name })) }
}

const canSee = (actor: TaskActor, checklist: Departmental): boolean =>
  actor.seeAll || sharesDepartment(checklist, actor.departmentIds)

/** The departments a request names: the list, else the single one; undefined when it names neither. */
const requestedDepartments = (input: {
  departmentId?: string | null | undefined
  departmentIds?: string[] | undefined
}): string[] | undefined => {
  if (input.departmentIds) return [...new Set(input.departmentIds)]
  if (input.departmentId === undefined) return undefined
  return input.departmentId ? [input.departmentId] : []
}

/** A non-Super-Admin may only manage checklists of their own departments. */
function assertCanManage(actor: TaskActor, checklist: Departmental): void {
  if (!canSee(actor, checklist)) throw new HttpError(403, 'You can only manage checklists of your own department')
}

/** What a department admin assigns stays inside their own departments among the checklist's. */
async function assertAssignmentsInDepartment(
  inputs: AssignmentInput[],
  departmentIds: string[],
  locationId: string,
): Promise<void> {
  for (const a of inputs) {
    const inside =
      a.targetType === TaskAssignmentTarget.DEPARTMENT
        ? departmentIds.includes(a.departmentId)
        : (
            await userDepartmentIds(a.targetType === TaskAssignmentTarget.TEAM ? a.managerUserId : a.userId, locationId)
          ).some((id) => departmentIds.includes(id))
    if (!inside) throw new HttpError(403, 'You can only assign to people of your own department')
  }
}

/** A fresh include per alias: Sequelize mutates include objects, so a shared nested `profile` include breaks the SQL. */
const userInclude = (as: string) => ({
  model: User,
  as,
  required: false,
  attributes: ['id', 'username', 'email'],
  include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'], required: false }],
})

const checklistInclude = [
  departmentsInclude(),
  {
    model: TaskChecklistItem,
    as: 'items',
    where: { isDeleted: false },
    required: false,
  },
  {
    model: TaskChecklistAssignment,
    as: 'assignments',
    where: { isDeleted: false, isActive: true },
    required: false,
    include: [
      { model: Department, as: 'department', attributes: ['id', 'name', 'code'], required: false },
      userInclude('user'),
      userInclude('manager'),
    ],
  },
]

const actorOf = (userId: string) => ({ actorType: NotificationActorType.USER, actorUserId: userId })

// ── Reads ─────────────────────────────────────────────────────────────────────

export interface ListChecklistsQuery {
  page: number
  limit: number
  status?: string | undefined
  scheduleType?: string | undefined
  taskStatus?: string | undefined
  taskFrom?: string | undefined
  taskTo?: string | undefined
  departmentId?: string | undefined
  search?: string | undefined
}

export async function listChecklists(locationId: string, actor: TaskActor, query: ListChecklistsQuery) {
  const where: WhereOptions = {
    locationId,
    isDeleted: false,
    ...(query.status ? { status: query.status } : {}),
    ...(query.scheduleType ? { scheduleType: query.scheduleType } : {}),
    ...(query.search ? { title: { [Op.like]: `%${query.search}%` } } : {}),
  }
  const range = query.taskFrom || query.taskTo ? { from: query.taskFrom, to: query.taskTo } : undefined
  const narrow: WhereOptions[] = [where]
  if (query.departmentId) narrow.push(inDepartments('TaskChecklist', [query.departmentId]))
  if (!actor.seeAll) narrow.push(inDepartments('TaskChecklist', actor.departmentIds))
  if (range) narrow.push({ id: { [Op.in]: await checklistsRunningIn(where, range) } })
  if (query.taskStatus) {
    // The status of the latest task is worked out from the tasks, so find the matching checklists first
    const candidates = await TaskChecklist.findAll({ where: { [Op.and]: narrow }, attributes: ['id'] })
    const progress = await progressOf(
      candidates.map((c) => c.id),
      range,
    )
    const matching = candidates
      .filter((c) => (progress.get(c.id)?.latest?.status ?? 'NONE') === query.taskStatus)
      .map((c) => c.id)
    narrow.push({ id: { [Op.in]: matching } })
  }
  const finalWhere: WhereOptions = { [Op.and]: narrow }
  const { rows, count } = await TaskChecklist.findAndCountAll({
    where: finalWhere,
    include: checklistInclude,
    distinct: true,
    order: [
      ['createdAt', 'DESC'],
      [{ model: TaskChecklistItem, as: 'items' }, 'sortOrder', 'ASC'],
    ],
    limit: query.limit,
    offset: (query.page - 1) * query.limit,
  })
  nameDepartments(rows)
  const ids = rows.map((r) => r.id)
  const progress = await progressOf(ids)
  // The totals cover the whole run; "latest" follows the chosen days
  const inRange = range ? await progressOf(ids, range) : progress
  return {
    items: rows.map((row) => {
      const p = progress.get(row.id) ?? null
      // The list already holds the numbers, so no extra query: done = a one-time checklist with nothing left open
      const completed =
        row.scheduleType === TaskScheduleType.ONCE && !!p && p.completed > 0 && p.open === 0 && p.overdue === 0
      const latest = inRange.get(row.id)?.latest ?? null
      return { ...row.toJSON(), progress: p && { ...p, latest }, completed }
    }),
    pagination: { page: query.page, limit: query.limit, total: count, totalPages: Math.ceil(count / query.limit) },
  }
}

const LOCKED_MESSAGE = 'This one-time checklist is completed, so it can no longer be changed'

/** A one-time checklist whose task has been completed (and none is still open): it is done for good. */
async function isCompletedOneTime(checklist: Pick<TaskChecklist, 'id' | 'scheduleType'>): Promise<boolean> {
  if (checklist.scheduleType !== TaskScheduleType.ONCE) return false
  const [completed, open] = await Promise.all([
    TaskOccurrence.count({ where: { checklistId: checklist.id, status: TaskOccurrenceStatus.COMPLETED } }),
    TaskOccurrence.count({ where: { checklistId: checklist.id, status: { [Op.in]: [...OPEN_OCCURRENCE_STATUSES] } } }),
  ])
  return completed > 0 && open === 0
}

async function assertNotCompleted(checklist: Pick<TaskChecklist, 'id' | 'scheduleType'>): Promise<void> {
  if (await isCompletedOneTime(checklist)) throw new HttpError(409, LOCKED_MESSAGE)
}

/** How a checklist's tasks are going: totals so far, and how its latest round of tasks stands. */
export interface ChecklistProgress {
  total: number
  completed: number
  missed: number
  overdue: number
  open: number
  latest: {
    status: TaskOccurrenceStatus
    scheduledFor: Date
    dueAt: Date
    completedAt: Date | null
    total: number
    completed: number
  } | null
}

type DayRange = { from?: string | undefined; to?: string | undefined }

/** The bounds of a task running on a day of the range: opened before `end`, due from `start`. */
const rangeBounds = ({ from, to }: DayRange) => ({
  start: from ? localToUtc(from, '00:00') : null,
  end: to ? localToUtc(addDays(to, 1), '00:00') : null,
})

/**
 * Checklists with a task running on a day of the range: one that was generated, or one an active
 * checklist will generate on a later day.
 */
async function checklistsRunningIn(where: WhereOptions, range: DayRange): Promise<string[]> {
  const candidates = await TaskChecklist.findAll({
    where,
    include: [
      {
        model: TaskChecklistItem,
        as: 'items',
        attributes: ['id'],
        where: { isDeleted: false, isActive: true },
        required: false,
      },
      {
        model: TaskChecklistAssignment,
        as: 'assignments',
        attributes: ['id'],
        where: { isDeleted: false, isActive: true },
        required: false,
      },
    ],
  })
  if (candidates.length === 0) return []

  const { start, end } = rangeBounds(range)
  const generated = await TaskOccurrence.findAll({
    where: {
      checklistId: { [Op.in]: candidates.map((c) => c.id) },
      status: { [Op.ne]: TaskOccurrenceStatus.CANCELLED },
      ...(start ? { dueAt: { [Op.gte]: start } } : {}),
      ...(end ? { scheduledFor: { [Op.lt]: end } } : {}),
    },
    attributes: ['checklistId'],
    group: ['checklistId'],
  })
  const ids = new Set(generated.map((o) => o.checklistId))

  const today = todayYmdLocal()
  for (const c of candidates) {
    const willGenerate =
      c.status === TaskChecklistStatus.ACTIVE && c.isActive && !!c.items?.length && !!c.assignments?.length
    if (willGenerate && upcomingRunning(c, range, today).length > 0) ids.add(c.id)
  }
  return [...ids]
}

/** `range` limits `latest` to the tasks running on those days. */
async function progressOf(checklistIds: string[], range?: DayRange): Promise<Map<string, ChecklistProgress>> {
  const result = new Map<string, ChecklistProgress>()
  if (checklistIds.length === 0) return result
  const { start, end } = rangeBounds(range ?? {})
  const replacements = {
    ids: checklistIds,
    now: sqlUtc(new Date()),
    start: start && sqlUtc(start),
    end: end && sqlUtc(end),
  }
  const opened = `o.checklistId IN (:ids) AND o.status <> 'CANCELLED' AND o.scheduledFor <= :now`
  const within = (t: string) =>
    `${start ? ` AND ${t}.dueAt >= :start` : ''}${end ? ` AND ${t}.scheduledFor < :end` : ''}`
  const [totals, latestRows] = await Promise.all([
    sequelize.query<Record<string, string | number>>(
      `SELECT o.checklistId, COUNT(*) AS total,
         SUM(o.status = 'COMPLETED') AS completed, SUM(o.status = 'MISSED') AS missed,
         SUM(o.status = 'OVERDUE') AS overdue, SUM(o.status IN ('PENDING', 'IN_PROGRESS', 'AWAITING_APPROVAL')) AS open
       FROM task_occurrences o WHERE ${opened} GROUP BY o.checklistId`,
      { replacements, type: QueryTypes.SELECT },
    ),
    // The latest round: the tasks of the most recent period that has opened (one per person it was given to)
    sequelize.query<{
      checklistId: string
      status: TaskOccurrenceStatus
      scheduledFor: Date
      dueAt: Date
      completedAt: Date | null
    }>(
      `SELECT o.checklistId, o.status, o.scheduledFor, o.dueAt, o.completedAt
       FROM task_occurrences o
       WHERE ${opened}${within('o')} AND o.scheduledFor = (
         SELECT MAX(x.scheduledFor) FROM task_occurrences x
         WHERE x.checklistId = o.checklistId AND x.status <> 'CANCELLED' AND x.scheduledFor <= :now${within('x')})`,
      { replacements, type: QueryTypes.SELECT },
    ),
  ])
  for (const row of totals) {
    result.set(String(row.checklistId), {
      total: Number(row.total),
      completed: Number(row.completed),
      missed: Number(row.missed),
      overdue: Number(row.overdue),
      open: Number(row.open),
      latest: null,
    })
  }
  const grouped = new Map<string, typeof latestRows>()
  for (const row of latestRows) grouped.set(row.checklistId, [...(grouped.get(row.checklistId) ?? []), row])
  for (const [checklistId, group] of grouped) {
    const entry = result.get(checklistId)
    if (!entry) continue
    const has = (status: TaskOccurrenceStatus) => group.some((g) => g.status === status)
    const completed = group.filter((g) => g.status === TaskOccurrenceStatus.COMPLETED)
    const status =
      completed.length === group.length
        ? TaskOccurrenceStatus.COMPLETED
        : has(TaskOccurrenceStatus.AWAITING_APPROVAL)
          ? TaskOccurrenceStatus.AWAITING_APPROVAL
          : has(TaskOccurrenceStatus.OVERDUE)
            ? TaskOccurrenceStatus.OVERDUE
            : has(TaskOccurrenceStatus.IN_PROGRESS)
              ? TaskOccurrenceStatus.IN_PROGRESS
              : has(TaskOccurrenceStatus.PENDING)
                ? TaskOccurrenceStatus.PENDING
                : TaskOccurrenceStatus.MISSED
    const finishedAt = completed.map((g) => g.completedAt?.getTime() ?? 0)
    entry.latest = {
      status,
      scheduledFor: group[0]!.scheduledFor,
      dueAt: group[0]!.dueAt,
      completedAt: completed.length === group.length && finishedAt.length ? new Date(Math.max(...finishedAt)) : null,
      total: group.length,
      completed: completed.length,
    }
  }
  return result
}

async function loadChecklist(locationId: string, id: string, transaction?: Transaction): Promise<TaskChecklist> {
  const checklist = await TaskChecklist.findOne({
    where: { id, locationId, isDeleted: false },
    include: checklistInclude,
    order: [[{ model: TaskChecklistItem, as: 'items' }, 'sortOrder', 'ASC']],
    ...(transaction ? { transaction } : {}),
  })
  if (!checklist) throw new HttpError(404, 'Checklist not found')
  nameDepartments([checklist])
  return checklist
}

export async function getChecklist(locationId: string, id: string, actor: TaskActor): Promise<TaskChecklist> {
  const checklist = await loadChecklist(locationId, id)
  if (!canSee(actor, checklist)) throw new HttpError(403, 'You can only see checklists of your own department')
  return checklist
}

// ── Validation helpers ────────────────────────────────────────────────────────

async function assertDepartment(departmentId: string): Promise<void> {
  const department = await Department.findOne({ where: { id: departmentId, isActive: true }, attributes: ['id'] })
  if (!department) throw new HttpError(400, 'Department not found')
}

/** Every person and department an assignment names has to exist at the property. */
async function assertAssignmentsFit(
  assignments: AssignmentInput[],
  locationId: string,
  propertyName: string,
): Promise<void> {
  const people = new Set<string>()
  for (const a of assignments) {
    if (a.targetType === TaskAssignmentTarget.DEPARTMENT) await assertDepartment(a.departmentId)
    else if (a.targetType === TaskAssignmentTarget.TEAM) people.add(a.managerUserId)
    else people.add(a.userId)
  }
  const posted = await usersPostedAt([...people], locationId)
  const missing = [...people].filter((id) => !posted.has(id))
  if (missing.length > 0) {
    throw new HttpError(400, `${missing.length} selected person(s) do not work at ${propertyName}`)
  }
}

const assignmentRow = (
  checklistId: string,
  a: AssignmentInput,
  userId: string,
  parentAssignmentId?: string | null,
) => ({
  checklistId,
  targetType: a.targetType,
  departmentId: a.targetType === TaskAssignmentTarget.DEPARTMENT ? a.departmentId : null,
  userId: a.targetType === TaskAssignmentTarget.ADMIN || a.targetType === TaskAssignmentTarget.USER ? a.userId : null,
  managerUserId: a.targetType === TaskAssignmentTarget.TEAM ? a.managerUserId : null,
  completionMode: a.completionMode,
  parentAssignmentId: parentAssignmentId ?? null,
  assignedBy: userId,
  createdBy: userId,
  updatedBy: userId,
})

const itemValues = (item: ChecklistItemInput, index: number, userId: string) => ({
  title: item.title,
  description: item.description ?? null,
  sortOrder: index,
  isMandatory: item.isMandatory,
  requiresEvidence: item.requiresEvidence,
  targetCount: item.targetCount ?? null,
  unitLabel: item.targetCount ? (item.unitLabel ?? null) : null,
  updatedBy: userId,
})

// ── Create ────────────────────────────────────────────────────────────────────

/** What makes two assignments the same: a person counts once, whether picked as admin or staff. */
const assignmentKey = (a: { departmentId?: string | null; userId?: string | null; managerUserId?: string | null }) =>
  a.departmentId ? `d:${a.departmentId}` : a.managerUserId ? `t:${a.managerUserId}` : `u:${a.userId}`

const uniqueAssignments = (inputs: AssignmentInput[]) => [
  ...new Map(inputs.map((a) => [assignmentKey(a as Parameters<typeof assignmentKey>[0]), a])).values(),
]

/** A new checklist cannot start in the past, and a one-time one must still be possible. */
function assertCanStillRun(input: CreateChecklistInput): void {
  const today = todayYmdLocal()
  if (input.startDate < today) throw new HttpError(400, 'Start date cannot be in the past')
  if (input.scheduleType !== TaskScheduleType.ONCE || input.startDate !== today) return
  const planned = occurrencesForDay(input, today)
  if (planned.every((p) => p.dueAt.getTime() <= Date.now())) {
    throw new HttpError(400, 'The due time has already passed today')
  }
}

/** Creates the checklist at each chosen property (one checklist per property). */
export async function createChecklists(
  input: CreateChecklistInput,
  defaultLocationId: string,
  actor: TaskActor,
): Promise<TaskChecklist[]> {
  const userId = actor.userId
  assertCanStillRun(input)
  const assignments = uniqueAssignments(input.assignments)
  const departmentIds = requestedDepartments(input) ?? []
  if (!actor.seeAll) {
    if (!departmentIds.length || !departmentIds.every((id) => actor.departmentIds.includes(id))) {
      throw new HttpError(403, 'You can only create checklists for your own department')
    }
    if (input.locationIds?.some((id) => id !== defaultLocationId)) {
      throw new HttpError(403, 'Only a Super Admin can create a checklist at other properties')
    }
    await assertAssignmentsInDepartment(input.assignments, departmentIds, defaultLocationId)
  }
  const locationIds = [...new Set(input.locationIds ?? [defaultLocationId])]
  const properties = await Property.findAll({
    where: { id: { [Op.in]: locationIds } },
    attributes: ['id', 'property_name'],
  })
  if (properties.length !== locationIds.length) throw new HttpError(400, 'One of the selected properties was not found')
  for (const id of departmentIds) await assertDepartment(id)
  for (const property of properties) await assertAssignmentsFit(input.assignments, property.id, property.property_name)

  const created: TaskChecklist[] = []
  for (const locationId of locationIds) {
    const checklist = await sequelize.transaction(async (transaction) => {
      const row = await TaskChecklist.create(
        {
          locationId,
          title: input.title,
          description: input.description ?? null,
          scheduleType: input.scheduleType,
          scheduleConfig: input.scheduleConfig,
          startDate: input.startDate,
          endDate: input.endDate ?? null,
          status: input.status as TaskChecklistStatus,
          reminderMinutesBefore: input.reminderMinutesBefore,
          createdBy: userId,
          updatedBy: userId,
        },
        { transaction },
      )
      await setChecklistDepartments(row.id, departmentIds, transaction)
      await TaskChecklistItem.bulkCreate(
        input.items.map((item, index) => ({
          checklistId: row.id,
          ...itemValues(item, index, userId),
          createdBy: userId,
        })),
        { transaction },
      )
      await TaskChecklistAssignment.bulkCreate(
        assignments.map((a) => assignmentRow(row.id, a, userId)),
        { transaction },
      )
      return row
    })
    await afterChecklistChange(checklist, userId)
    created.push(await loadChecklist(locationId, checklist.id))
  }
  return created
}

/** Generates today's tasks for an active checklist and tells the people it reaches (once per assignment). */
async function afterChecklistChange(checklist: TaskChecklist, userId: string): Promise<void> {
  if (checklist.status !== TaskChecklistStatus.ACTIVE) return
  try {
    await generateOccurrences({ ymd: todayYmdLocal(), checklistId: checklist.id })
    const assignments = await TaskChecklistAssignment.findAll({
      where: { checklistId: checklist.id, isDeleted: false, isActive: true },
    })
    for (const assignment of assignments) {
      const recipients = (await resolveAssigneeIds(assignment, checklist.locationId)).filter((id) => id !== userId)
      await notifyTaskAssigned({
        checklist,
        assignmentId: assignment.id,
        recipientUserIds: recipients,
        actor: actorOf(userId),
      })
    }
  } catch (error) {
    // The checklist is saved; the daily run will generate its tasks
    console.error('[TASK CHECKLIST] Post-save generation failed:', error)
  }
}

// ── Update ────────────────────────────────────────────────────────────────────

async function syncItems(checklistId: string, items: ChecklistItemInput[], userId: string, transaction: Transaction) {
  const existing = await TaskChecklistItem.findAll({ where: { checklistId, isDeleted: false }, transaction })
  const byId = new Map(existing.map((row) => [row.id, row]))
  const kept = new Set<string>()
  for (const [index, item] of items.entries()) {
    if (item.id) {
      const row = byId.get(item.id)
      if (!row) throw new HttpError(400, 'One of the items does not belong to this checklist')
      await row.update(itemValues(item, index, userId), { transaction })
      kept.add(row.id)
    } else {
      const row = await TaskChecklistItem.create(
        { checklistId, ...itemValues(item, index, userId), createdBy: userId },
        { transaction },
      )
      kept.add(row.id)
    }
  }
  for (const row of existing) {
    // Removed items stay on tasks already generated; they just stop appearing in new ones
    if (!kept.has(row.id)) await row.update({ isDeleted: true, isActive: false, updatedBy: userId }, { transaction })
  }
}

/**
 * Makes the tasks still open (pending, in progress, overdue) match the checklist's current items: a new item is
 * added to them, and an item that was removed is taken off unless someone has already worked on it. Finished,
 * missed and cancelled tasks keep the items they had, so history does not change.
 */
export async function syncOpenOccurrenceItems(
  checklistId: string,
  userId: string,
  transaction?: Transaction,
): Promise<void> {
  const current = await TaskChecklistItem.findAll({
    where: { checklistId, isDeleted: false, isActive: true },
    attributes: ['id'],
    ...(transaction ? { transaction } : {}),
  })
  const wanted = new Set(current.map((item) => item.id))
  const open = await TaskOccurrence.findAll({
    where: { checklistId, status: { [Op.in]: [...OPEN_OCCURRENCE_STATUSES] } },
    attributes: ['id', 'dueAt', 'updatedBy'],
    include: [{ model: TaskOccurrenceItem, as: 'items', required: false }],
    ...(transaction ? { transaction } : {}),
  })
  for (const occurrence of open) {
    const rows = occurrence.items ?? []
    const have = new Set(rows.map((row) => row.checklistItemId))
    const missing = [...wanted].filter((id) => !have.has(id))
    if (missing.length > 0) {
      await TaskOccurrenceItem.bulkCreate(
        missing.map((checklistItemId) => ({ occurrenceId: occurrence.id, checklistItemId })),
        { ...(transaction ? { transaction } : {}) },
      )
      // There is something left to do again
      await TaskOccurrence.update(
        {
          status:
            occurrence.dueAt.getTime() < Date.now() ? TaskOccurrenceStatus.OVERDUE : TaskOccurrenceStatus.IN_PROGRESS,
        },
        {
          where: { id: occurrence.id, status: TaskOccurrenceStatus.AWAITING_APPROVAL },
          ...(transaction ? { transaction } : {}),
        },
      )
    }
    const untouchedRemoved = rows
      .filter((row) => !wanted.has(row.checklistItemId))
      .filter((row) => row.status === 'PENDING' && !row.remarks && row.completedCount == null)
      .filter((row) => !(row.attachments?.photos?.length ?? 0))
    if (untouchedRemoved.length > 0) {
      await TaskOccurrenceItem.destroy({
        where: { id: { [Op.in]: untouchedRemoved.map((row) => row.id) } },
        ...(transaction ? { transaction } : {}),
      })
      // What is left may all be done already
      await settleOccurrence(occurrence.id, userId, transaction)
    }
  }
}

export async function updateChecklist(
  locationId: string,
  id: string,
  input: UpdateChecklistInput,
  actor: TaskActor,
): Promise<TaskChecklist> {
  const checklist = await loadChecklist(locationId, id)
  assertCanManage(actor, checklist)
  await assertNotCompleted(checklist)
  const current = departmentsOf(checklist)
  const requested = requestedDepartments(input)
  // The first department stays the first for as long as it is still chosen
  const departmentIds = requested && [
    ...current.filter((d) => requested.includes(d)),
    ...requested.filter((d) => !current.includes(d)),
  ]
  if (departmentIds && !actor.seeAll) {
    // A department admin adds and removes only their own departments, and keeps at least one
    const changed = [
      ...current.filter((d) => !departmentIds.includes(d)),
      ...departmentIds.filter((d) => !current.includes(d)),
    ]
    if (
      !changed.every((d) => actor.departmentIds.includes(d)) ||
      !departmentIds.some((d) => actor.departmentIds.includes(d))
    ) {
      throw new HttpError(403, 'You can only add or remove your own department')
    }
  }
  for (const d of departmentIds ?? []) await assertDepartment(d)

  const startDate = input.startDate ?? checklist.startDate
  const endDate = input.endDate === undefined ? checklist.endDate : input.endDate
  if (endDate && endDate < startDate) throw new HttpError(400, 'End date cannot be before the start date')

  await sequelize.transaction(async (transaction) => {
    await checklist.update(
      {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.scheduleType !== undefined ? { scheduleType: input.scheduleType } : {}),
        ...(input.scheduleConfig !== undefined ? { scheduleConfig: input.scheduleConfig } : {}),
        startDate,
        endDate,
        ...(input.reminderMinutesBefore !== undefined ? { reminderMinutesBefore: input.reminderMinutesBefore } : {}),
        updatedBy: actor.userId,
      },
      { transaction },
    )
    if (input.items) {
      await syncItems(checklist.id, input.items, actor.userId, transaction)
      await syncOpenOccurrenceItems(checklist.id, actor.userId, transaction)
    }
    // A task keeps a snapshot of the department it was generated under, so reports survive reorganisation. When the
    // checklist is moved to another department, its still-open tasks (and any that never had a department) follow it;
    // finished tasks keep the department they were done under.
    if (departmentIds) {
      await setChecklistDepartments(checklist.id, departmentIds, transaction)
      const moved = await TaskOccurrence.findAll({
        where: {
          checklistId: checklist.id,
          [Op.or]: [{ status: { [Op.in]: [...OPEN_OCCURRENCE_STATUSES] } }, withoutDepartment()],
        },
        attributes: ['id'],
        transaction,
      })
      const ids = moved.map((o) => o.id)
      await TaskOccurrence.update({ updatedBy: actor.userId }, { where: { id: { [Op.in]: ids } }, transaction })
      await setOccurrenceDepartments(ids, departmentIds, transaction)
    }
  })
  if (input.status !== undefined && input.status !== checklist.status) {
    await setChecklistStatus(locationId, id, input.status as TaskChecklistStatus, actor)
  } else {
    await afterChecklistChange(await loadChecklist(locationId, id), actor.userId)
  }
  return loadChecklist(locationId, id)
}

/** Closes every open task of the checklist (or of one assignment) that nobody has started. */
async function cancelOpenOccurrences(
  where: { checklistId: string; assignmentId?: string },
  userId: string,
  note: string,
  onlyUnstarted: boolean,
): Promise<number> {
  const open = await TaskOccurrence.findAll({
    where: {
      ...where,
      status: onlyUnstarted ? TaskOccurrenceStatus.PENDING : { [Op.in]: [...OPEN_OCCURRENCE_STATUSES] },
      ...(onlyUnstarted ? { startedAt: null } : {}),
    },
    attributes: ['id', 'status'],
  })
  if (open.length === 0) return 0
  await sequelize.transaction(async (transaction) => {
    await TaskOccurrence.update(
      { status: TaskOccurrenceStatus.CANCELLED, updatedBy: userId },
      { where: { id: { [Op.in]: open.map((o) => o.id) } }, transaction },
    )
    await TaskOccurrenceLog.bulkCreate(
      open.map((o) => ({
        occurrenceId: o.id,
        action: TaskOccurrenceLogAction.CANCELLED,
        fromStatus: o.status,
        toStatus: TaskOccurrenceStatus.CANCELLED,
        performedByUserId: userId,
        note,
        createdBy: userId,
      })),
      { transaction },
    )
  })
  return open.length
}

const ARCHIVE_NOTE = 'Checklist archived'

/**
 * Brings back the tasks an archive cancelled, as long as their window has not ended: archiving cancels open tasks,
 * and a cancelled task would otherwise block its period from being generated again. Tasks cancelled for other
 * reasons (an assignment removed, say) and tasks whose window has closed stay cancelled.
 */
async function reinstateArchivedOccurrences(checklistId: string, userId: string, now = new Date()): Promise<number> {
  const cancelled = await TaskOccurrence.findAll({
    where: { checklistId, status: TaskOccurrenceStatus.CANCELLED, missedAt: { [Op.gt]: now } },
    attributes: ['id', 'dueAt', 'startedAt'],
  })
  if (cancelled.length === 0) return 0
  const archivedIds = new Set(
    (
      await TaskOccurrenceLog.findAll({
        where: {
          occurrenceId: { [Op.in]: cancelled.map((o) => o.id) },
          action: TaskOccurrenceLogAction.CANCELLED,
          note: ARCHIVE_NOTE,
        },
        attributes: ['occurrenceId'],
      })
    ).map((log) => log.occurrenceId),
  )
  const restorable = cancelled.filter((o) => archivedIds.has(o.id))
  if (restorable.length === 0) return 0

  const nextStatus = (o: TaskOccurrence) =>
    o.dueAt.getTime() <= now.getTime()
      ? TaskOccurrenceStatus.OVERDUE
      : o.startedAt
        ? TaskOccurrenceStatus.IN_PROGRESS
        : TaskOccurrenceStatus.PENDING
  await sequelize.transaction(async (transaction) => {
    for (const o of restorable) {
      await o.update({ status: nextStatus(o), updatedBy: userId }, { transaction })
    }
    await TaskOccurrenceLog.bulkCreate(
      restorable.map((o) => ({
        occurrenceId: o.id,
        action: TaskOccurrenceLogAction.REOPENED,
        fromStatus: TaskOccurrenceStatus.CANCELLED,
        toStatus: nextStatus(o),
        performedByUserId: userId,
        note: 'Checklist restored',
        createdBy: userId,
      })),
      { transaction },
    )
  })
  return restorable.length
}

export async function setChecklistStatus(
  locationId: string,
  id: string,
  status: TaskChecklistStatus,
  actor: TaskActor,
): Promise<TaskChecklist> {
  const checklist = await loadChecklist(locationId, id)
  assertCanManage(actor, checklist)
  // A completed one-time checklist can still be archived, but not paused, resumed or restored
  if (status !== TaskChecklistStatus.ARCHIVED) await assertNotCompleted(checklist)
  const wasArchived = checklist.status === TaskChecklistStatus.ARCHIVED
  await checklist.update({ status, updatedBy: actor.userId })
  if (status === TaskChecklistStatus.ARCHIVED) {
    await cancelOpenOccurrences({ checklistId: checklist.id }, actor.userId, ARCHIVE_NOTE, false)
  } else if (status === TaskChecklistStatus.ACTIVE) {
    if (wasArchived) await reinstateArchivedOccurrences(checklist.id, actor.userId)
    await afterChecklistChange(checklist, actor.userId)
  }
  return loadChecklist(locationId, id)
}

export async function deleteChecklist(locationId: string, id: string, actor: TaskActor): Promise<void> {
  const checklist = await loadChecklist(locationId, id)
  assertCanManage(actor, checklist)
  await cancelOpenOccurrences({ checklistId: checklist.id }, actor.userId, 'Checklist deleted', false)
  await checklist.update({
    isDeleted: true,
    isActive: false,
    status: TaskChecklistStatus.ARCHIVED,
    updatedBy: actor.userId,
  })
}

// ── Assignments ───────────────────────────────────────────────────────────────

/**
 * Adds assignments. A Super Admin (or anyone with Checklists access) assigns to anyone. A department
 * admin passes a checklist of their department on to people of that department only.
 */
export async function addAssignments(
  locationId: string,
  checklistId: string,
  inputs: AssignmentInput[],
  actor: TaskActor,
): Promise<TaskChecklist> {
  const checklist = await loadChecklist(locationId, checklistId)
  if (!canSee(actor, checklist)) throw new HttpError(403, 'You can only assign checklists of your own department')
  await assertNotCompleted(checklist)
  const property = await Property.findByPk(locationId, { attributes: ['id', 'property_name'] })
  await assertAssignmentsFit(inputs, locationId, property?.property_name ?? 'this property')

  let parentAssignmentId: string | null = null
  if (!actor.seeAll) {
    await assertAssignmentsInDepartment(
      inputs,
      departmentsOf(checklist).filter((d) => actor.departmentIds.includes(d)),
      locationId,
    )
    // Remember which assignment made this checklist theirs
    for (const parent of checklist.assignments ?? []) {
      if (await isAssignmentMember(parent, actor.userId, locationId)) {
        parentAssignmentId = parent.id
        break
      }
    }
  }

  const taken = new Set((checklist.assignments ?? []).map(assignmentKey))
  await TaskChecklistAssignment.bulkCreate(
    uniqueAssignments(inputs)
      .filter((a) => !taken.has(assignmentKey(a as Parameters<typeof assignmentKey>[0])))
      .map((a) => assignmentRow(checklist.id, a, actor.userId, parentAssignmentId)),
  )
  await afterChecklistChange(await loadChecklist(locationId, checklistId), actor.userId)
  return loadChecklist(locationId, checklistId)
}

export async function removeAssignment(locationId: string, assignmentId: string, actor: TaskActor): Promise<void> {
  const assignment = await TaskChecklistAssignment.findOne({
    where: { id: assignmentId, isDeleted: false },
    include: [
      {
        model: TaskChecklist,
        as: 'checklist',
        where: { locationId, isDeleted: false },
        required: true,
        include: [departmentsInclude()],
      },
    ],
  })
  if (!assignment?.checklist) throw new HttpError(404, 'Assignment not found')
  if (!canSee(actor, assignment.checklist))
    throw new HttpError(403, 'You can only change checklists of your own department')
  await assertNotCompleted(assignment.checklist)
  // A department admin can only take back what they passed on
  if (!actor.seeAll && assignment.assignedBy !== actor.userId) {
    throw new HttpError(403, 'You can only remove assignments you made')
  }
  await assignment.update({ isDeleted: true, isActive: false, updatedBy: actor.userId })
  // The shared tasks stay with whoever else is on the checklist
  const remaining = await TaskChecklistAssignment.findOne({
    where: { checklistId: assignment.checklistId, isDeleted: false, isActive: true },
    order: [['createdAt', 'ASC']],
  })
  if (remaining) {
    await TaskOccurrence.update(
      { assignmentId: remaining.id },
      {
        where: {
          assignmentId: assignment.id,
          assigneeUserId: null,
          status: { [Op.in]: [...OPEN_OCCURRENCE_STATUSES] },
        },
      },
    )
  }
  await cancelOpenOccurrences(
    { checklistId: assignment.checklistId, assignmentId: assignment.id },
    actor.userId,
    'Assignment removed',
    true,
  )
}
