import { Op, type Transaction } from 'sequelize'
import { ShiftEmployeeDateStatus } from '../enums/roster.enum.js'
import { ShiftAssignment, ShiftDate } from '../models/index.js'
import { roleLabelOf } from '../services/userRoles.service.js'

/**
 * One rule for "is this person free?", used by every roster path (create, edit, cover, swap,
 * restoring a day off). A person is one person across all properties, so duty anywhere counts:
 *  - their own roster days at any location (minus days off and days someone else covers),
 *  - days they cover on someone else's roster, at any location.
 * Overnight shifts run into the next morning; back-to-back shifts (one ends 16:00, the next starts
 * 16:00) do not clash.
 *
 * The check is per person, never per role: someone with several roles (e.g. Operational Staff and
 * Driver) still does one duty at a time. Don't filter it by role, department or property.
 */

export interface DutyInterval {
  start: Date
  end: Date
}

export interface StaffClash {
  locationId: string
  locationName: string
  shiftName: string
  /** The role the clashing shift is for ("Driver"), or null for a shift covering all roles. */
  roleLabel: string | null
  /** Day the clashing duty starts on (YYYY-MM-DD). */
  date: string
  start: string
  end: string
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']

const at = (ymd: string, hhmm: string): Date => {
  const [y, m, d] = ymd.split('-').map(Number)
  const [hh, mm] = hhmm.split(':').map(Number)
  return new Date(Date.UTC(y!, (m ?? 1) - 1, d ?? 1, hh ?? 0, mm ?? 0))
}

export const addDaysYmd = (ymd: string, days: number): string => {
  const d = at(ymd, '00:00')
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

const ymdOf = (d: Date) => d.toISOString().slice(0, 10)

const worksOn = (workingDays: string[] | null | undefined, ymd: string): boolean => {
  if (!workingDays || workingDays.length === 0) return true
  return workingDays.includes(WEEKDAYS[at(ymd, '00:00').getUTCDay()]!)
}

/** The time a duty takes on one day; an end before the start runs past midnight. */
export function dutyInterval(dateYmd: string, start: string | null, end: string | null): DutyInterval {
  const s = start || '00:00'
  const e = end || '23:59'
  const interval = { start: at(dateYmd, s), end: at(dateYmd, e) }
  if (e <= s) interval.end.setUTCDate(interval.end.getUTCDate() + 1)
  return interval
}

/** One interval per working day of a roster between two dates. */
export function dutyIntervals(
  startYmd: string,
  endYmd: string,
  start: string | null,
  end: string | null,
  workingDays: string[] | null | undefined,
): DutyInterval[] {
  const out: DutyInterval[] = []
  for (let d = startYmd; d <= endYmd; d = addDaysYmd(d, 1)) {
    if (worksOn(workingDays, d)) out.push(dutyInterval(d, start, end))
  }
  return out
}

/** The working window of a roster row: its slot when set, else the shift's hours. */
export function rosterWindow(
  shift: { startTime?: string | null; endTime?: string | null } | null | undefined,
  slotTimeRange?: string | null,
): { start: string | null; end: string | null } {
  if (typeof slotTimeRange === 'string' && slotTimeRange.includes('-')) {
    const [s, e] = slotTimeRange.split('-').map((p) => p.trim())
    if (s && e) return { start: s, end: e }
  }
  return { start: shift?.startTime || null, end: shift?.endTime || null }
}

const overlaps = (a: DutyInterval, b: DutyInterval) =>
  Math.max(a.start.getTime(), b.start.getTime()) < Math.min(a.end.getTime(), b.end.getTime())

type RowWithRelations = ShiftAssignment & {
  shift?: { name?: string; startTime?: string; endTime?: string } | null
  location?: { id?: string; property_name?: string } | null
  userLocation?: { roleName?: string | null; role?: { name?: string | null } | null } | null
}

/** Joins the role a shift is for, for labels. */
const roleAssociation = {
  association: 'userLocation',
  required: false,
  attributes: ['id', 'roleName'],
  include: [{ association: 'role', attributes: ['name'] }],
}

const roleLabelOfRow = (row: RowWithRelations): string | null =>
  row.userLocation ? roleLabelOf(row.userLocation) || null : null

/**
 * First duty of `employeeId` (at any location) that overlaps one of `intervals`, or null.
 * `excludeAssignmentIds`: roster rows being edited or replaced. `excludeDateIds`: days being
 * handed over (cover / swap source) or restored.
 */
export async function findStaffClash(params: {
  employeeId: string
  intervals: DutyInterval[]
  excludeAssignmentIds?: string[]
  excludeDateIds?: string[]
  transaction?: Transaction
}): Promise<StaffClash | null> {
  const { employeeId, intervals, excludeAssignmentIds = [], excludeDateIds = [], transaction } = params
  if (intervals.length === 0) return null

  // Overnight duties from the day before can reach into the first interval.
  const from = addDaysYmd(ymdOf(new Date(Math.min(...intervals.map((i) => i.start.getTime())))), -1)
  const to = ymdOf(new Date(Math.max(...intervals.map((i) => i.end.getTime()))))
  const include = [
    { association: 'shift', required: false, attributes: ['id', 'name', 'startTime', 'endTime'] },
    { association: 'location', required: false, attributes: ['id', 'property_name'] },
    roleAssociation,
  ]

  const clashOf = (
    row: RowWithRelations,
    date: string,
    duty: DutyInterval,
    window: { start: string | null; end: string | null },
  ) =>
    intervals.some((i) => overlaps(i, duty))
      ? {
          locationId: row.locationId,
          locationName: row.location?.property_name || 'another property',
          shiftName: row.shift?.name || 'Shift',
          roleLabel: roleLabelOfRow(row),
          date,
          start: window.start || '00:00',
          end: window.end || '23:59',
        }
      : null

  // 1. Their own roster rows, at every location.
  const rows = (await ShiftAssignment.findAll({
    where: {
      employeeId,
      isDeleted: false,
      startDate: { [Op.lte]: to },
      endDate: { [Op.gte]: from },
      ...(excludeAssignmentIds.length ? { id: { [Op.notIn]: excludeAssignmentIds } } : {}),
    },
    include,
    ...(transaction ? { transaction } : {}),
  })) as RowWithRelations[]

  if (rows.length) {
    const freeDays = await ShiftDate.findAll({
      where: {
        employeeShiftAssignmentId: { [Op.in]: rows.map((r) => r.id) },
        date: { [Op.between]: [from, to] },
        isDeleted: false,
        [Op.or]: [
          { status: { [Op.in]: [ShiftEmployeeDateStatus.DAY_OFF, ShiftEmployeeDateStatus.COVERED] } },
          ...(excludeDateIds.length ? [{ id: { [Op.in]: excludeDateIds } }] : []),
        ],
      },
      attributes: ['employeeShiftAssignmentId', 'date'],
      ...(transaction ? { transaction } : {}),
    })
    const free = new Set(freeDays.map((d) => `${d.employeeShiftAssignmentId}|${String(d.date).slice(0, 10)}`))

    for (const row of rows) {
      const window = rosterWindow(row.shift, row.slotTimeRange)
      const first = String(row.startDate).slice(0, 10) > from ? String(row.startDate).slice(0, 10) : from
      const last = String(row.endDate).slice(0, 10) < to ? String(row.endDate).slice(0, 10) : to
      for (let d = first; d <= last; d = addDaysYmd(d, 1)) {
        if (!worksOn(row.workingDays, d) || free.has(`${row.id}|${d}`)) continue
        const clash = clashOf(row, d, dutyInterval(d, window.start, window.end), window)
        if (clash) return clash
      }
    }
  }

  // 2. Days they cover on someone else's roster, at every location.
  const covers = await ShiftDate.findAll({
    where: {
      coveredByEmployeeId: employeeId,
      status: ShiftEmployeeDateStatus.COVERED,
      isDeleted: false,
      date: { [Op.between]: [from, to] },
      ...(excludeDateIds.length ? { id: { [Op.notIn]: excludeDateIds } } : {}),
    },
    include: [{ model: ShiftAssignment, as: 'shiftAssignment', required: true, include }],
    ...(transaction ? { transaction } : {}),
  })
  for (const cover of covers) {
    const row = (cover as ShiftDate & { shiftAssignment?: RowWithRelations }).shiftAssignment
    if (!row || excludeAssignmentIds.includes(row.id)) continue
    const date = String(cover.date).slice(0, 10)
    const window = rosterWindow(row.shift, row.slotTimeRange)
    const clash = clashOf(row, date, dutyInterval(date, window.start, window.end), window)
    if (clash) return clash
  }

  return null
}

/**
 * Text for a clash. At another property it says only that the person is busy there, so admins of
 * one property don't see another property's roster details.
 */
export function clashMessage(clash: StaffClash, viewerLocationId: string | null | undefined, who?: string): string {
  const prefix = who ? `${who}: ` : ''
  if (viewerLocationId && clash.locationId !== viewerLocationId) {
    return `${prefix}Busy at another property on ${clash.date} (${clash.start}–${clash.end})`
  }
  const role = clash.roleLabel ? ` — ${clash.roleLabel}` : ''
  return `${prefix}Overlaps ${clash.shiftName}${role} (${clash.start}–${clash.end}) on ${clash.date}`
}

export interface StaffDuty extends DutyInterval {
  locationId: string
  locationName: string
  shiftName: string
  /** The role the shift is for, or null for a shift covering all of the person's roles. */
  roleLabel: string | null
}

/** Every duty of `employeeId` (any location) that starts between two dates: own rosters and covers. */
export async function listStaffDuties(employeeId: string, fromYmd: string, toYmd: string): Promise<StaffDuty[]> {
  const out: StaffDuty[] = []
  const include = [
    { association: 'shift', required: false, attributes: ['id', 'name', 'startTime', 'endTime'] },
    { association: 'location', required: false, attributes: ['id', 'property_name'] },
    roleAssociation,
  ]
  const rows = (await ShiftAssignment.findAll({
    where: { employeeId, isDeleted: false, startDate: { [Op.lte]: toYmd }, endDate: { [Op.gte]: fromYmd } },
    include,
  })) as RowWithRelations[]
  const free = new Set(
    rows.length
      ? (
          await ShiftDate.findAll({
            where: {
              employeeShiftAssignmentId: { [Op.in]: rows.map((r) => r.id) },
              date: { [Op.between]: [fromYmd, toYmd] },
              isDeleted: false,
              status: { [Op.in]: [ShiftEmployeeDateStatus.DAY_OFF, ShiftEmployeeDateStatus.COVERED] },
            },
            attributes: ['employeeShiftAssignmentId', 'date'],
          })
        ).map((d) => `${d.employeeShiftAssignmentId}|${String(d.date).slice(0, 10)}`)
      : [],
  )
  for (const row of rows) {
    const w = rosterWindow(row.shift, row.slotTimeRange)
    const first = String(row.startDate).slice(0, 10) > fromYmd ? String(row.startDate).slice(0, 10) : fromYmd
    const last = String(row.endDate).slice(0, 10) < toYmd ? String(row.endDate).slice(0, 10) : toYmd
    for (let d = first; d <= last; d = addDaysYmd(d, 1)) {
      if (!worksOn(row.workingDays, d) || free.has(`${row.id}|${d}`)) continue
      out.push({
        ...dutyInterval(d, w.start, w.end),
        locationId: row.locationId,
        locationName: row.location?.property_name || '',
        shiftName: row.shift?.name || 'Shift',
        roleLabel: roleLabelOfRow(row),
      })
    }
  }
  const covers = await ShiftDate.findAll({
    where: {
      coveredByEmployeeId: employeeId,
      status: ShiftEmployeeDateStatus.COVERED,
      isDeleted: false,
      date: { [Op.between]: [fromYmd, toYmd] },
    },
    include: [{ model: ShiftAssignment, as: 'shiftAssignment', required: true, include }],
  })
  for (const c of covers) {
    const row = (c as ShiftDate & { shiftAssignment?: RowWithRelations }).shiftAssignment
    if (!row) continue
    const w = rosterWindow(row.shift, row.slotTimeRange)
    out.push({
      ...dutyInterval(String(c.date).slice(0, 10), w.start, w.end),
      locationId: row.locationId,
      locationName: row.location?.property_name || '',
      shiftName: row.shift?.name || 'Shift',
      roleLabel: roleLabelOfRow(row),
    })
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime())
}

/** "Now" on the same wall-clock scale as duty intervals (business time zone). */
export function businessNow(clock: { ymd: string; minutes: number }): Date {
  const hh = String(Math.floor(clock.minutes / 60)).padStart(2, '0')
  const mm = String(clock.minutes % 60).padStart(2, '0')
  return at(clock.ymd, `${hh}:${mm}`)
}
