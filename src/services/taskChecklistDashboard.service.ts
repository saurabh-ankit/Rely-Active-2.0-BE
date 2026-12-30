import { Op, QueryTypes } from 'sequelize'
import sequelize from '../config/db/index.js'
import { Department } from '../models/index.js'
import { addDays, localToUtc } from '../utils/taskSchedule.util.js'
import { todayYmdLocal } from '../utils/roster.util.js'
import { localDaySql, num, pct, sqlUtc, userNameSql, type Row } from './dashboardQuery.service.js'
import { checklistPeople } from './taskOccurrence.service.js'
import { heldBySql, holdersOf } from './taskChecklistHolders.js'
import { departmentNames, inDepartmentsSql } from './taskChecklistDepartments.js'
import { reportingToOf } from './taskChecklistPeople.service.js'

/**
 * Task checklist dashboards: how many tasks are done, pending, overdue and missed, by department, staff,
 * team and checklist. One query set serves both the Super Admin view (any property, all departments) and
 * the Department view (one property, the admin's department): the caller decides the scope.
 * Counted: tasks that have opened (scheduledFor up to now) in the period, cancelled ones left out.
 */

export const DEFAULT_PERIOD_DAYS = 14
export const MAX_PERIOD_DAYS = 92

export interface DashboardScope {
  /** One property, or null for every property. */
  locationId: string | null
  /** Limit to these departments; null = every department. */
  departmentIds: string[] | null
}

export interface DashboardFilters {
  /** First day (YYYY-MM-DD, IST). Default: 14 days ago. */
  from?: string | undefined
  /** Last day, inclusive. Default: today. */
  to?: string | undefined
  departmentId?: string | undefined
  userId?: string | undefined
}

export interface TaskStats {
  total: number
  completed: number
  completedOnTime: number
  completedLate: number
  /** Pending and in progress. */
  pending: number
  overdue: number
  missed: number
  /** completed / total, in percent. */
  completionRate: number
  /** completed on time / completed, in percent. */
  onTimeRate: number
}

export interface DashboardGroup extends TaskStats {
  id: string | null
  name: string
}

export interface AttentionItem {
  id: string
  checklistTitle: string
  departmentName: string | null
  assigneeName: string | null
  status: string
  dueAt: string
  locationId: string
}

export interface TaskDashboard {
  range: { from: string; to: string }
  /** The departments the view is limited to (a department admin's own); empty when it is not limited. */
  departments: Array<{ id: string; name: string }>
  generatedAt: string
  summary: TaskStats
  byDepartment: DashboardGroup[]
  byChecklist: DashboardGroup[]
  /** Individual performance: one row per person (plus "Group tasks" for shared ones). */
  byStaff: DashboardGroup[]
  /** Team performance: everyone reporting to the same admin. */
  byTeam: DashboardGroup[]
  trend: Array<{ date: string; total: number; completed: number; completionRate: number }>
  /** Overdue first, then pending: what needs chasing. */
  attention: AttentionItem[]
}

/** The counts every breakdown selects; `t` is the alias of the table the columns come from. */
const statColumns = (t: string) => `
  COUNT(*) AS total,
  COALESCE(SUM(${t}.status = 'COMPLETED'), 0) AS completed,
  COALESCE(SUM(${t}.status = 'COMPLETED' AND ${t}.completedOnTime = 1), 0) AS completedOnTime,
  COALESCE(SUM(${t}.status = 'COMPLETED' AND ${t}.completedOnTime = 0), 0) AS completedLate,
  COALESCE(SUM(${t}.status IN ('PENDING', 'IN_PROGRESS', 'AWAITING_APPROVAL')), 0) AS pending,
  COALESCE(SUM(${t}.status = 'OVERDUE'), 0) AS overdue,
  COALESCE(SUM(${t}.status = 'MISSED'), 0) AS missed`

const toStats = (row: Row | undefined): TaskStats => {
  const total = num(row?.total)
  const completed = num(row?.completed)
  const completedOnTime = num(row?.completedOnTime)
  return {
    total,
    completed,
    completedOnTime,
    completedLate: num(row?.completedLate),
    pending: num(row?.pending),
    overdue: num(row?.overdue),
    missed: num(row?.missed),
    completionRate: pct(completed, total),
    onTimeRate: pct(completedOnTime, completed),
  }
}

const emptyStats = (): TaskStats => toStats(undefined)

/** The period as IST days, kept within MAX_PERIOD_DAYS and in order. */
export function resolvePeriod(filters: DashboardFilters, today = todayYmdLocal()): { from: string; to: string } {
  const to = filters.to && filters.to <= today ? filters.to : today
  let from = filters.from ?? addDays(to, -(DEFAULT_PERIOD_DAYS - 1))
  if (from > to) from = to
  const earliest = addDays(to, -(MAX_PERIOD_DAYS - 1))
  return { from: from < earliest ? earliest : from, to }
}

/** The shared checklists this person is on, for the person filter. */
async function sharedChecklistsOf(userId: string): Promise<string[]> {
  const rows = await sequelize.query<{ checklistId: string; locationId: string }>(
    `SELECT DISTINCT checklistId, locationId FROM task_occurrences WHERE assigneeUserId IS NULL`,
    { type: QueryTypes.SELECT },
  )
  const mine = await Promise.all(
    rows.map(async (r) => ((await checklistPeople(r.checklistId, r.locationId)).includes(userId) ? r.checklistId : '')),
  )
  return ['', ...mine.filter(Boolean)]
}

interface WorkerTally {
  total: number
  completed: number
  completedOnTime: number
  completedLate: number
  pending: number
  overdue: number
  missed: number
}

function tally(into: Map<string | null, WorkerTally>, id: string | null, row: Row): void {
  const t = into.get(id) ?? {
    total: 0,
    completed: 0,
    completedOnTime: 0,
    completedLate: 0,
    pending: 0,
    overdue: 0,
    missed: 0,
  }
  const status = String(row.status)
  t.total += 1
  if (status === 'COMPLETED') {
    t.completed += 1
    if (row.completedOnTime != null) t[num(row.completedOnTime) ? 'completedOnTime' : 'completedLate'] += 1
  } else if (status === 'OVERDUE') t.overdue += 1
  else if (status === 'MISSED') t.missed += 1
  else t.pending += 1
  into.set(id, t)
}

/**
 * Stats per person and per reporting admin. A task one person was given or handed counts for them; a shared
 * task counts for everyone on its checklist and anyone who did part of it, and once for each of their teams.
 */
async function workerStats(
  where: string,
  replacements: Record<string, unknown>,
  onlyUserId: string | undefined,
): Promise<{ staff: Row[]; team: Row[] }> {
  const select = <T extends Row = Row>(sql: string, values = replacements) =>
    sequelize.query<T>(sql, { replacements: values, type: QueryTypes.SELECT })
  const [occurrences, doers] = await Promise.all([
    select(`SELECT o.id, o.checklistId, o.locationId, o.status, o.completedOnTime, o.completedBy,
        o.assigneeUserId, o.handedOffToUserId, o.handedOffToUserIds
      FROM task_occurrences o WHERE ${where}`),
    select(`SELECT i.occurrenceId, i.completedBy FROM task_occurrence_items i
      JOIN task_occurrences o ON o.id = i.occurrenceId
      WHERE ${where} AND i.completedBy IS NOT NULL`),
  ])

  const didPart = new Map<string, string[]>()
  for (const row of doers) {
    const key = String(row.occurrenceId)
    didPart.set(key, [...(didPart.get(key) ?? []), String(row.completedBy)])
  }
  const people = new Map<string, Promise<string[]>>()
  const managers = new Map<string, Promise<string | null>>()
  const staff = new Map<string | null, WorkerTally>()
  const team = new Map<string | null, WorkerTally>()

  for (const row of occurrences) {
    const locationId = String(row.locationId)
    let workers: string[]
    const holders = holdersOf(row as Parameters<typeof holdersOf>[0])
    if (holders.length) workers = holders
    else if (row.assigneeUserId) workers = [String(row.assigneeUserId)]
    else {
      const key = `${String(row.checklistId)}|${locationId}`
      if (!people.has(key)) people.set(key, checklistPeople(String(row.checklistId), locationId))
      const helpers = [...(didPart.get(String(row.id)) ?? []), ...(row.completedBy ? [String(row.completedBy)] : [])]
      workers = [...new Set([...(await people.get(key)!), ...helpers])]
    }
    if (workers.length === 0) {
      if (!onlyUserId) tally(staff, null, row)
      continue
    }
    const teams = new Set<string | null>()
    for (const worker of workers) {
      if (onlyUserId && worker !== onlyUserId) continue
      tally(staff, worker, row)
      const key = `${worker}|${locationId}`
      if (!managers.has(key)) managers.set(key, reportingToOf(worker, locationId))
      teams.add(await managers.get(key)!)
    }
    for (const managerId of teams) tally(team, managerId, row)
  }

  const ids = [...new Set([...staff.keys(), ...team.keys()])].filter((id): id is string => !!id)
  const names = new Map(
    ids.length
      ? (await select(`SELECT p.id, ${userNameSql('p.id')} AS name FROM users p WHERE p.id IN (:ids)`, { ids })).map(
          (r) => [String(r.id), r.name],
        )
      : [],
  )
  const rows = (stats: Map<string | null, WorkerTally>): Row[] =>
    worstFirst(stats).map(([id, t]) => ({ ...t, id, name: id ? (names.get(id) ?? null) : null }))
  return { staff: rows(staff), team: rows(team) }
}

/** Stats per department. A task of several departments counts in each; a limited view shows only its own. */
async function departmentStats(
  where: string,
  replacements: Record<string, unknown>,
  only: string[] | null,
): Promise<Row[]> {
  const links = await sequelize.query<Row>(
    `SELECT o.id, o.status, o.completedOnTime, l.departmentId
     FROM task_occurrences o LEFT JOIN task_occurrence_departments l ON l.occurrenceId = o.id WHERE ${where}`,
    { replacements, type: QueryTypes.SELECT },
  )
  const occurrences = new Map<string, { row: Row; departmentIds: string[] }>()
  for (const row of links) {
    const entry = occurrences.get(String(row.id)) ?? { row, departmentIds: [] }
    if (row.departmentId) entry.departmentIds.push(String(row.departmentId))
    occurrences.set(String(row.id), entry)
  }
  const stats = new Map<string | null, WorkerTally>()
  for (const { row, departmentIds: all } of occurrences.values()) {
    if (all.length === 0) tally(stats, null, row)
    else for (const id of all) if (!only || only.includes(id)) tally(stats, id, row)
  }
  const names = await departmentNames([...stats.keys()].filter((id): id is string => !!id))
  return worstFirst(stats).map(([id, t]) => ({ ...t, id, name: id ? (names.get(id) ?? null) : null }))
}

/** Worst completion rate first, so what needs chasing comes first. */
const worstFirst = (stats: Map<string | null, WorkerTally>) =>
  [...stats].sort(([, a], [, b]) => a.completed / a.total - b.completed / b.total || b.total - a.total)

/** The WHERE clause (over task_occurrences `o`) and its replacements shared by every dashboard query. */
function buildFilter(scope: DashboardScope, filters: DashboardFilters, period: { from: string; to: string }) {
  const replacements: Record<string, unknown> = {
    from: sqlUtc(localToUtc(period.from, '00:00')),
    to: sqlUtc(localToUtc(addDays(period.to, 1), '00:00')),
    now: sqlUtc(new Date()),
    loc: scope.locationId,
    deptIds: scope.departmentIds?.length ? scope.departmentIds : [''],
    dept: filters.departmentId ?? '',
    user: filters.userId ?? null,
    userChecklists: [''] as string[],
  }
  const where = [
    "o.status <> 'CANCELLED'",
    'o.scheduledFor >= :from',
    'o.scheduledFor < :to',
    'o.scheduledFor <= :now',
    scope.locationId ? 'o.locationId = :loc' : '1=1',
    scope.departmentIds ? inDepartmentsSql('TaskOccurrence', 'o', ':deptIds') : '1=1',
    filters.departmentId ? inDepartmentsSql('TaskOccurrence', 'o', ':dept') : '1=1',
    filters.userId
      ? `(${heldBySql('o', ':user')} OR (o.handedOffToUserId IS NULL AND (o.assigneeUserId = :user
          OR (o.assigneeUserId IS NULL AND (o.completedBy = :user OR o.checklistId IN (:userChecklists))))))`
      : '1=1',
  ].join(' AND ')
  return { where, replacements }
}

export async function getTaskDashboard(scope: DashboardScope, filters: DashboardFilters = {}): Promise<TaskDashboard> {
  const period = resolvePeriod(filters)
  const limitedTo = scope.departmentIds?.length
    ? await Department.findAll({
        where: { id: { [Op.in]: scope.departmentIds } },
        attributes: ['id', 'name'],
        order: [['name', 'ASC']],
      })
    : []
  const base = {
    range: period,
    generatedAt: new Date().toISOString(),
    departments: limitedTo.map((d) => ({ id: d.id, name: d.name })),
  }
  // A department admin without a department sees nothing
  if (scope.departmentIds && scope.departmentIds.length === 0) {
    return {
      ...base,
      summary: emptyStats(),
      byDepartment: [],
      byChecklist: [],
      byStaff: [],
      byTeam: [],
      trend: [],
      attention: [],
    }
  }

  const { where, replacements } = buildFilter(scope, filters, period)
  if (filters.userId) replacements.userChecklists = await sharedChecklistsOf(filters.userId)
  const q = <T extends Row = Row>(sql: string) => sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT })

  const group = (rows: Row[], fallbackName: string): DashboardGroup[] =>
    rows.map((row) => ({
      id: row.id ? String(row.id) : null,
      name: row.name ? String(row.name) : fallbackName,
      ...toStats(row),
    }))

  const [summaryRows, departments, checklistRows, workers, trendRows, attentionRows] = await Promise.all([
    q(`SELECT ${statColumns('t')} FROM (SELECT o.* FROM task_occurrences o WHERE ${where}) t`),
    departmentStats(where, replacements, scope.departmentIds),
    q(`
      SELECT t.checklistId AS id, c.title AS name, ${statColumns('t')}
      FROM (SELECT o.* FROM task_occurrences o WHERE ${where}) t
      JOIN task_checklists c ON c.id = t.checklistId
      GROUP BY t.checklistId, c.title
      ORDER BY SUM(t.status = 'COMPLETED') / COUNT(*) ASC, COUNT(*) DESC
      LIMIT 25`),
    workerStats(where, replacements, filters.userId),
    q(`
      SELECT ${localDaySql('t.scheduledFor')} AS d, COUNT(*) AS total, SUM(t.status = 'COMPLETED') AS completed
      FROM (SELECT o.* FROM task_occurrences o WHERE ${where}) t
      GROUP BY d
      ORDER BY d ASC`),
    q(`
      SELECT o.id, c.title AS checklistTitle,
        (SELECT GROUP_CONCAT(d.name ORDER BY d.name SEPARATOR ', ') FROM departments d
          JOIN task_occurrence_departments l ON l.departmentId = d.id WHERE l.occurrenceId = o.id) AS departmentName,
        o.status, o.dueAt, o.locationId,
        CASE WHEN o.assigneeUserId IS NULL THEN NULL ELSE ${userNameSql('COALESCE(o.handedOffToUserId, o.assigneeUserId)')} END AS assigneeName
      FROM task_occurrences o
      JOIN task_checklists c ON c.id = o.checklistId
      WHERE ${where} AND o.status IN ('OVERDUE', 'PENDING', 'IN_PROGRESS', 'AWAITING_APPROVAL')
      ORDER BY (o.status = 'OVERDUE') DESC, o.dueAt ASC
      LIMIT 25`),
  ])

  const trendByDay = new Map(trendRows.map((r) => [String(r.d).slice(0, 10), r]))
  const trend: TaskDashboard['trend'] = []
  for (let day = period.from; day <= period.to; day = addDays(day, 1)) {
    const row = trendByDay.get(day)
    const total = num(row?.total)
    const completed = num(row?.completed)
    trend.push({ date: day, total, completed, completionRate: pct(completed, total) })
  }

  return {
    ...base,
    summary: toStats(summaryRows[0]),
    byDepartment: group(departments, 'No department'),
    byChecklist: group(checklistRows, 'Checklist'),
    byStaff: group(workers.staff.slice(0, 200), 'Group tasks'),
    byTeam: group(workers.team.slice(0, 100), 'No reporting admin'),
    trend,
    attention: attentionRows.map((row) => ({
      id: String(row.id),
      checklistTitle: String(row.checklistTitle),
      departmentName: row.departmentName ? String(row.departmentName) : null,
      assigneeName: row.assigneeName ? String(row.assigneeName) : null,
      status: String(row.status),
      dueAt: new Date(String(row.dueAt)).toISOString(),
      locationId: String(row.locationId),
    })),
  }
}

export type AllocationKind = 'Team' | 'Individual'

export interface AllocationRow extends DashboardGroup {
  kind: AllocationKind
}

export interface AllocationQuery {
  page: number
  limit: number
  /** Teams only, individuals only, or both. */
  kind?: AllocationKind | undefined
  /** Part of a person's or team's name. */
  search?: string | undefined
}

export interface AllocationPage {
  items: AllocationRow[]
  pagination: { page: number; limit: number; total: number; totalPages: number }
}

/**
 * "Staff & team allocation", one page at a time: every individual and every team for the same filters as the
 * dashboard, worst completion rate first (so the people who need chasing come first).
 */
export async function getTaskAllocation(
  scope: DashboardScope,
  filters: DashboardFilters,
  query: AllocationQuery,
): Promise<AllocationPage> {
  const empty = { items: [], pagination: { page: query.page, limit: query.limit, total: 0, totalPages: 0 } }
  if (scope.departmentIds && scope.departmentIds.length === 0) return empty

  const { where, replacements } = buildFilter(scope, filters, resolvePeriod(filters))
  const toRows = (rows: Row[], kind: AllocationKind, fallback: string): AllocationRow[] =>
    rows.map((row) => ({
      id: row.id ? String(row.id) : null,
      name: row.name ? String(row.name) : fallback,
      kind,
      ...toStats(row),
    }))

  if (filters.userId) replacements.userChecklists = await sharedChecklistsOf(filters.userId)
  const workers = await workerStats(where, replacements, filters.userId)
  const staffRows = query.kind === 'Team' ? [] : workers.staff
  const teamRows = query.kind === 'Individual' ? [] : workers.team

  const needle = query.search?.trim().toLowerCase()
  const all = [...toRows(teamRows, 'Team', 'No reporting admin'), ...toRows(staffRows, 'Individual', 'Group tasks')]
    .filter((row) => !needle || row.name.toLowerCase().includes(needle))
    .sort((a, b) => a.completionRate - b.completionRate || b.total - a.total || a.name.localeCompare(b.name))

  const start = (query.page - 1) * query.limit
  return {
    items: all.slice(start, start + query.limit),
    pagination: {
      page: query.page,
      limit: query.limit,
      total: all.length,
      totalPages: Math.ceil(all.length / query.limit),
    },
  }
}
