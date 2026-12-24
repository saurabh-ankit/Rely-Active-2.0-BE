import { Op, QueryTypes } from 'sequelize'
import sequelize from '../config/db/index.js'
import { Department } from '../models/index.js'
import { addDays, localToUtc } from '../utils/taskSchedule.util.js'
import { todayYmdLocal } from '../utils/roster.util.js'
import { localDaySql, num, pct, userNameSql, type Row } from './dashboardQuery.service.js'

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
  COALESCE(SUM(${t}.status IN ('PENDING', 'IN_PROGRESS')), 0) AS pending,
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

/** The WHERE clause (over task_occurrences `o`) and its replacements shared by every dashboard query. */
function buildFilter(scope: DashboardScope, filters: DashboardFilters, period: { from: string; to: string }) {
  const replacements: Record<string, unknown> = {
    from: localToUtc(period.from, '00:00'),
    to: localToUtc(addDays(period.to, 1), '00:00'),
    now: new Date(),
    loc: scope.locationId,
    deptIds: scope.departmentIds ?? [],
    dept: filters.departmentId ?? null,
    user: filters.userId ?? null,
  }
  const where = [
    "o.status <> 'CANCELLED'",
    'o.scheduledFor >= :from',
    'o.scheduledFor < :to',
    'o.scheduledFor <= :now',
    scope.locationId ? 'o.locationId = :loc' : '1=1',
    scope.departmentIds ? 'o.departmentId IN (:deptIds)' : '1=1',
    filters.departmentId ? 'o.departmentId = :dept' : '1=1',
    filters.userId ? 'COALESCE(o.handedOffToUserId, o.assigneeUserId) = :user' : '1=1',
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
  const q = <T extends Row = Row>(sql: string) => sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT })

  const group = (rows: Row[], fallbackName: string): DashboardGroup[] =>
    rows.map((row) => ({
      id: row.id ? String(row.id) : null,
      name: row.name ? String(row.name) : fallbackName,
      ...toStats(row),
    }))

  const [summaryRows, deptRows, checklistRows, staffRows, teamRows, trendRows, attentionRows] = await Promise.all([
    q(`SELECT ${statColumns('t')} FROM (SELECT o.* FROM task_occurrences o WHERE ${where}) t`),
    q(`
      SELECT t.departmentId AS id, d.name AS name, ${statColumns('t')}
      FROM (SELECT o.* FROM task_occurrences o WHERE ${where}) t
      LEFT JOIN departments d ON d.id = t.departmentId
      GROUP BY t.departmentId, d.name
      ORDER BY SUM(t.status = 'COMPLETED') / COUNT(*) ASC, COUNT(*) DESC`),
    q(`
      SELECT t.checklistId AS id, c.title AS name, ${statColumns('t')}
      FROM (SELECT o.* FROM task_occurrences o WHERE ${where}) t
      JOIN task_checklists c ON c.id = t.checklistId
      GROUP BY t.checklistId, c.title
      ORDER BY SUM(t.status = 'COMPLETED') / COUNT(*) ASC, COUNT(*) DESC
      LIMIT 25`),
    q(`
      SELECT t.workerId AS id, ${userNameSql('t.workerId')} AS name, ${statColumns('t')}
      FROM (SELECT o.*, COALESCE(o.handedOffToUserId, o.assigneeUserId) AS workerId FROM task_occurrences o WHERE ${where}) t
      GROUP BY t.workerId
      ORDER BY SUM(t.status = 'COMPLETED') / COUNT(*) ASC, COUNT(*) DESC
      LIMIT 200`),
    q(`
      SELECT t.managerId AS id, ${userNameSql('t.managerId')} AS name, ${statColumns('t')}
      FROM (
        SELECT o.*, (
          SELECT ul.reportingToId FROM user_locations ul
          WHERE ul.userId = COALESCE(o.handedOffToUserId, o.assigneeUserId) AND ul.locId = o.locationId
            AND ul.reportingToId IS NOT NULL AND ul.isDeleted = 0 AND ul.isActive = 1
          LIMIT 1) AS managerId
        FROM task_occurrences o WHERE ${where}
      ) t
      WHERE t.assigneeUserId IS NOT NULL
      GROUP BY t.managerId
      ORDER BY SUM(t.status = 'COMPLETED') / COUNT(*) ASC, COUNT(*) DESC
      LIMIT 100`),
    q(`
      SELECT ${localDaySql('t.scheduledFor')} AS d, COUNT(*) AS total, SUM(t.status = 'COMPLETED') AS completed
      FROM (SELECT o.* FROM task_occurrences o WHERE ${where}) t
      GROUP BY d
      ORDER BY d ASC`),
    q(`
      SELECT o.id, c.title AS checklistTitle, d.name AS departmentName, o.status, o.dueAt, o.locationId,
        CASE WHEN o.assigneeUserId IS NULL THEN NULL ELSE ${userNameSql('COALESCE(o.handedOffToUserId, o.assigneeUserId)')} END AS assigneeName
      FROM task_occurrences o
      JOIN task_checklists c ON c.id = o.checklistId
      LEFT JOIN departments d ON d.id = o.departmentId
      WHERE ${where} AND o.status IN ('OVERDUE', 'PENDING', 'IN_PROGRESS')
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
    byDepartment: group(deptRows, 'No department'),
    byChecklist: group(checklistRows, 'Checklist'),
    byStaff: group(staffRows, 'Group tasks'),
    byTeam: group(teamRows, 'No reporting admin'),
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
  const q = <T extends Row = Row>(sql: string) => sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT })
  const toRows = (rows: Row[], kind: AllocationKind, fallback: string): AllocationRow[] =>
    rows.map((row) => ({
      id: row.id ? String(row.id) : null,
      name: row.name ? String(row.name) : fallback,
      kind,
      ...toStats(row),
    }))

  const [staffRows, teamRows] = await Promise.all([
    query.kind === 'Team'
      ? Promise.resolve([] as Row[])
      : q(`
          SELECT t.workerId AS id, ${userNameSql('t.workerId')} AS name, ${statColumns('t')}
          FROM (SELECT o.*, COALESCE(o.handedOffToUserId, o.assigneeUserId) AS workerId FROM task_occurrences o WHERE ${where}) t
          GROUP BY t.workerId`),
    query.kind === 'Individual'
      ? Promise.resolve([] as Row[])
      : q(`
          SELECT t.managerId AS id, ${userNameSql('t.managerId')} AS name, ${statColumns('t')}
          FROM (
            SELECT o.*, (
              SELECT ul.reportingToId FROM user_locations ul
              WHERE ul.userId = COALESCE(o.handedOffToUserId, o.assigneeUserId) AND ul.locId = o.locationId
                AND ul.reportingToId IS NOT NULL AND ul.isDeleted = 0 AND ul.isActive = 1
              LIMIT 1) AS managerId
            FROM task_occurrences o WHERE ${where}
          ) t
          WHERE t.assigneeUserId IS NOT NULL
          GROUP BY t.managerId`),
  ])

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
