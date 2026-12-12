/** Parse "HH:mm" into minutes from midnight. Returns null if invalid. */
export function parseTimeToMinutes(hhmm: string | null | undefined): number | null {
  if (!hhmm || typeof hhmm !== 'string') return null
  const parts = hhmm.trim().split(':')
  if (parts.length !== 2) return null
  const h = Number(parts[0])
  const m = Number(parts[1])
  if (Number.isNaN(h) || Number.isNaN(m) || h < 0 || h > 23 || m < 0 || m > 59) return null
  return h * 60 + m
}

/** Format minutes-from-midnight (may be >= 1440) back to "HH:mm". */
export function minutesToHHmm(totalMinutes: number): string {
  const m = ((Math.floor(totalMinutes) % 1440) + 1440) % 1440
  const h = Math.floor(m / 60)
  const min = m % 60
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`
}

/**
 * Absolute duty window on a roster day. Overnight ends (end <= start) spill past 1440.
 */
export function toAbsoluteDutyWindow(
  startHHmm: string | null | undefined,
  endHHmm: string | null | undefined,
): { startAbs: number; endAbs: number } | null {
  const start = parseTimeToMinutes(startHHmm)
  const end = parseTimeToMinutes(endHHmm)
  if (start === null || end === null) return null
  return { startAbs: start, endAbs: end <= start ? end + 1440 : end }
}

/**
 * Break between two consecutive duties, overnight-aware.
 * Prevents false gaps like Night 20:00–01:00 → next Night 20:00–01:00 becoming "01:00–20:00".
 */
export function resolveBreakBetweenDuties(
  prevStartHHmm: string | null | undefined,
  prevEndHHmm: string | null | undefined,
  nextStartHHmm: string | null | undefined,
): { startTime: string; endTime: string; timeRange: string } | null {
  const prev = toAbsoluteDutyWindow(prevStartHHmm, prevEndHHmm)
  const nextStart = parseTimeToMinutes(nextStartHHmm)
  if (!prev || nextStart === null) return null

  // If next clock time is earlier than previous start, it belongs after midnight on the same roster day.
  const nextStartAbs = nextStart < prev.startAbs ? nextStart + 1440 : nextStart
  if (nextStartAbs <= prev.endAbs) return null

  const startTime = minutesToHHmm(prev.endAbs)
  const endTime = minutesToHHmm(nextStartAbs)
  return {
    startTime,
    endTime,
    timeRange: `${startTime} - ${endTime}`,
  }
}

function intervalsFor(start: string | null | undefined, end: string | null | undefined): [number, number][] {
  const s = parseTimeToMinutes(start)
  const e = parseTimeToMinutes(end)
  if (s === null || e === null) return []
  return s <= e
    ? [[s, e]]
    : [
        [s, 1440],
        [0, e],
      ]
}

function rangesOverlap(
  aS: string | null | undefined,
  aE: string | null | undefined,
  bS: string | null | undefined,
  bE: string | null | undefined,
): boolean {
  const A = intervalsFor(aS, aE)
  const B = intervalsFor(bS, bE)
  if (A.length === 0 || B.length === 0) return false
  return A.some(([as, ae]) => B.some(([bs, be]) => Math.max(as, bs) < Math.min(ae, be)))
}

/**
 * Check whether two slot ranges overlap.
 * Accepts either "HH:mm - HH:mm" strings or { start, end } objects.
 */
export function doSlotRangesOverlap(
  range1: string | { start?: string | null; end?: string | null },
  range2: string | { start?: string | null; end?: string | null },
): boolean {
  const parseRange = (
    range: string | { start?: string | null; end?: string | null },
  ): { start: string | null; end: string | null } => {
    if (typeof range === 'string') {
      const parts = range.split('-').map((p) => p.trim())
      if (parts.length !== 2) return { start: null, end: null }
      return { start: parts[0] ?? null, end: parts[1] ?? null }
    }
    return { start: range.start ?? null, end: range.end ?? null }
  }

  const a = parseRange(range1)
  const b = parseRange(range2)
  return rangesOverlap(a.start, a.end, b.start, b.end)
}

/** Parse "HH:mm - HH:mm" slot ranges into minutes-from-midnight. */
export const parseSlotTimeRange = (slotTimeRange: string): { startMinutes: number; endMinutes: number } | null => {
  const parts = slotTimeRange.split('-')
  if (parts.length !== 2) return null

  const startStr = parts[0]?.trim()
  const endStr = parts[1]?.trim()
  if (!startStr || !endStr) return null

  const startMinutes = parseTimeToMinutes(startStr)
  const endMinutes = parseTimeToMinutes(endStr)

  if (startMinutes === null || endMinutes === null || endMinutes <= startMinutes) {
    return null
  }

  return { startMinutes, endMinutes }
}

const parseYmd = (date: string): Date | null => {
  const parts = date.split('-').map(Number)
  const y = parts[0]
  const m = parts[1]
  const day = parts[2]
  if (y === undefined || m === undefined || day === undefined) return null
  if (Number.isNaN(y) || Number.isNaN(m) || Number.isNaN(day)) return null
  return new Date(Date.UTC(y, m - 1, day))
}

/** Iterate every calendar day in [startDate, endDate] (inclusive). */
export function* eachDay(start: string, end: string): Generator<string> {
  const cur = parseYmd(start)
  const last = parseYmd(end)
  if (!cur || !last) return

  while (cur <= last) {
    const y = cur.getUTCFullYear()
    const m = String(cur.getUTCMonth() + 1).padStart(2, '0')
    const d = String(cur.getUTCDate()).padStart(2, '0')
    yield `${y}-${m}-${d}`
    cur.setUTCDate(cur.getUTCDate() + 1)
  }
}

/** Coerce Express route param to a single string. */
export const asParamString = (value: string | string[] | undefined): string => {
  if (Array.isArray(value)) return value[0] || ''
  return value || ''
}

export const SHIFT_CODE_REGEX = /^[A-Z0-9-]{2,20}$/

/** Shift code from name initials (max 3 words) + 4 random digits, e.g. "Morning Shift" -> "MS-4821". */
export function generateShiftCode(name: string): string {
  const initials =
    (name || '')
      .trim()
      .split(/[^A-Za-z0-9]+/)
      .filter(Boolean)
      .slice(0, 3)
      .map((word) => word.charAt(0).toUpperCase())
      .join('') || 'SH'
  const digits = String(Math.floor(Math.random() * 10000)).padStart(4, '0')
  return `${initials}-${digits}`
}

/** Properties run on Indian time; servers may not (dev/prod run in UTC). */
const BUSINESS_TIME_ZONE = 'Asia/Kolkata'
const businessClockFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: BUSINESS_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  weekday: 'long',
  hourCycle: 'h23',
})

/**
 * The wall clock in India at `now` — calendar day, minutes since midnight and weekday —
 * whatever time zone the server runs in. Use it for "today" and "is it within the shift".
 */
export function businessClock(now = new Date()): { ymd: string; minutes: number; weekday: string } {
  const p = Object.fromEntries(businessClockFormat.formatToParts(now).map((x) => [x.type, x.value]))
  return {
    ymd: `${p.year}-${p.month}-${p.day}`,
    minutes: Number(p.hour) * 60 + Number(p.minute),
    weekday: String(p.weekday).toLowerCase(),
  }
}

/** Today's date (YYYY-MM-DD) in Indian time. */
export const todayYmdLocal = (now = new Date()): string => businessClock(now).ymd

/** Whether slot "HH:mm - HH:mm" sits inside shift start/end (overnight-aware). */
export function isSlotWithinShift(slotTimeRange: string, shiftStart: string, shiftEnd: string): boolean {
  const parsed = parseSlotTimeRange(slotTimeRange)
  const sStart = parseTimeToMinutes(shiftStart)
  const sEnd = parseTimeToMinutes(shiftEnd)
  if (!parsed || sStart === null || sEnd === null) return false

  const overnight = sEnd <= sStart
  const shiftEndAbs = overnight ? sEnd + 1440 : sEnd
  let slotStartAbs = parsed.startMinutes
  let slotEndAbs = parsed.endMinutes <= parsed.startMinutes ? parsed.endMinutes + 1440 : parsed.endMinutes
  if (overnight && slotStartAbs < sStart) {
    slotStartAbs += 1440
    slotEndAbs += 1440
  }
  return slotStartAbs >= sStart && slotEndAbs <= shiftEndAbs
}

/**
 * True when the window start (HH:mm) has already passed on dateYmd in local time.
 */
export function hasWindowStartPassedOnDate(dateYmd: string, startHHmm: string, now = new Date()): boolean {
  const today = todayYmdLocal(now)
  if (dateYmd < today) return true
  if (dateYmd > today) return false
  const startMin = parseTimeToMinutes(startHHmm)
  if (startMin === null) return false
  return businessClock(now).minutes >= startMin
}

/** Day number for comparing calendar dates without timezone drift. */
function ymdToDayNumber(ymd: string): number {
  const parts = ymd.split('-').map(Number)
  const y = parts[0]
  const m = parts[1]
  const d = parts[2]
  if (y === undefined || m === undefined || d === undefined) return 0
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000)
}

/**
 * True when the duty/slot window has ended for dateYmd (overnight-aware) in business time.
 */
export function hasWindowEndPassedOnDate(
  dateYmd: string,
  startHHmm: string | null | undefined,
  endHHmm: string | null | undefined,
  now = new Date(),
): boolean {
  if (!endHHmm) return dateYmd < todayYmdLocal(now)
  if (!startHHmm) return hasWindowStartPassedOnDate(dateYmd, endHHmm, now)
  return resolveTimeBasedShiftStatus(dateYmd, startHHmm, endHHmm, now) === 'completed'
}

/**
 * Minutes past the scheduled window end at `at` (0 if still before/at end). Overnight-aware.
 */
export function minutesPastWindowEnd(
  dateYmd: string,
  startHHmm: string | null | undefined,
  endHHmm: string | null | undefined,
  at: Date = new Date(),
): number {
  if (!endHHmm) return 0
  const endMin = parseTimeToMinutes(endHHmm)
  if (endMin === null) return 0
  const startMin = startHHmm ? parseTimeToMinutes(startHHmm) : null
  const overnight = startMin !== null && endMin <= startMin
  const endDateYmd = overnight ? addDaysYmd(dateYmd, 1) : dateYmd
  const clock = businessClock(at)
  const atTotal = ymdToDayNumber(clock.ymd) * 1440 + clock.minutes
  const endTotal = ymdToDayNumber(endDateYmd) * 1440 + endMin
  return Math.max(0, atTotal - endTotal)
}

/** Add (or subtract) whole days from a YYYY-MM-DD local calendar date. */
export function addDaysYmd(dateYmd: string, days: number): string {
  const parts = dateYmd.split('-').map(Number)
  const y = parts[0]
  const m = parts[1]
  const d = parts[2]
  if (y === undefined || m === undefined || d === undefined) return dateYmd
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

export type TimeBasedShiftStatus = 'upcoming' | 'on_duty' | 'completed'

/**
 * Derive upcoming / on_duty / completed from roster date + duty window (Indian time).
 * Overnight windows (end <= start) spill into the next calendar day.
 */
export function resolveTimeBasedShiftStatus(
  dateYmd: string,
  startHHmm: string,
  endHHmm: string,
  now = new Date(),
): TimeBasedShiftStatus {
  const today = todayYmdLocal(now)
  const startMin = parseTimeToMinutes(startHHmm)
  const endMin = parseTimeToMinutes(endHHmm)

  if (startMin === null || endMin === null) {
    if (dateYmd < today) return 'completed'
    return 'upcoming'
  }

  const overnight = endMin <= startMin
  const endDateYmd = overnight ? addDaysYmd(dateYmd, 1) : dateYmd
  const nowMin = businessClock(now).minutes

  if (today < dateYmd) return 'upcoming'
  if (today > endDateYmd) return 'completed'

  if (!overnight) {
    if (nowMin < startMin) return 'upcoming'
    if (nowMin >= endMin) return 'completed'
    return 'on_duty'
  }

  // Overnight: still on start day after start → on_duty; on end day until end → on_duty
  if (today === dateYmd) {
    if (nowMin < startMin) return 'upcoming'
    return 'on_duty'
  }
  if (nowMin >= endMin) return 'completed'
  return 'on_duty'
}

/**
 * Advance only time-driven statuses (upcoming / on_duty).
 * Leaves covered, day_off, absent alone.
 * Housekeeping task status can force completed / on_duty / overdue.
 */
export function resolveLifecycleRosterStatus(
  currentStatus: string,
  dateYmd: string,
  startHHmm: string | null | undefined,
  endHHmm: string | null | undefined,
  now = new Date(),
  taskStatus?: string | null,
): string {
  if (taskStatus === 'COMPLETED') return 'completed'
  if (taskStatus === 'OVERDUE') return 'overdue'
  if (currentStatus === 'overdue') return 'overdue'
  if (currentStatus !== 'upcoming' && currentStatus !== 'on_duty' && taskStatus !== 'IN_PROGRESS') {
    return currentStatus
  }
  if (!startHHmm || !endHHmm) {
    if (dateYmd < todayYmdLocal(now)) {
      if (taskStatus === 'PENDING' || taskStatus === 'IN_PROGRESS') return 'overdue'
      return 'completed'
    }
    if (taskStatus === 'IN_PROGRESS') return 'on_duty'
    return currentStatus
  }
  const next = resolveTimeBasedShiftStatus(dateYmd, startHHmm, endHHmm, now)
  if (taskStatus === 'IN_PROGRESS') {
    // Past end without completion → overdue; otherwise stay on_duty (even before window start).
    return next === 'completed' ? 'overdue' : 'on_duty'
  }
  if (next === 'completed' && taskStatus === 'PENDING') {
    return 'overdue'
  }
  return next
}

import type { WeekDay } from '../enums/roster.enum.js'

const ALL_WEEK_DAYS: WeekDay[] = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']

/**
 * Return weekdays from `workingDays` that fall on the employee's configured weekoffs.
 * Empty/null workingDays means all weekdays (same semantics as ShiftAssignment.isWorkingOn).
 */
export function getWeekOffConflicts(
  workingDays: string[] | null | undefined,
  weekOffDays: string[] | null | undefined,
): string[] {
  if (!weekOffDays || weekOffDays.length === 0) return []
  const offs = new Set(weekOffDays.map((d) => d.toLowerCase()))
  const days = !workingDays || workingDays.length === 0 ? [...ALL_WEEK_DAYS] : workingDays.map((d) => d.toLowerCase())
  return days.filter((d) => offs.has(d))
}

/**
 * Remove employee weekoffs from selected working days.
 * Empty/null workingDays is treated as all weekdays for input.
 * Returns [] when no days remain (never collapses to "all days").
 */
export function subtractWeekOffDays(
  workingDays: string[] | null | undefined,
  weekOffDays: string[] | null | undefined,
): WeekDay[] {
  const days: WeekDay[] =
    !workingDays || workingDays.length === 0
      ? [...ALL_WEEK_DAYS]
      : (workingDays.map((d) => d.toLowerCase()) as WeekDay[])
  if (!weekOffDays || weekOffDays.length === 0) return days
  const offs = new Set(weekOffDays.map((d) => d.toLowerCase()))
  return days.filter((d) => !offs.has(d))
}

/**
 * Days from the selected working set where every employee is on weekoff
 * (no one available). Empty/null workingDays = all weekdays.
 */
export function getDaysUnavailableForAllEmployees(
  workingDays: string[] | null | undefined,
  employeesWeekOffs: Array<string[] | null | undefined>,
): string[] {
  if (!employeesWeekOffs.length) return []
  const days = !workingDays || workingDays.length === 0 ? [...ALL_WEEK_DAYS] : workingDays.map((d) => d.toLowerCase())
  const offSets = employeesWeekOffs.map((offs) => new Set((offs || []).map((d) => d.toLowerCase())))
  return days.filter((day) => offSets.every((offs) => offs.has(day)))
}

/**
 * Medical roster location assignment mode derived from employee role + job category.
 * - unit_only: Nurse / Caregiver / In-house Doctor — Unit hierarchy required, Area forbidden. They see the
 *   residents on their care team ("Manage residents") who live in that hierarchy.
 * - none: Visiting Doctor — no Area or Unit
 * - null: not a Medical special-case role (unrestricted)
 */
export type MedicalRosterLocationMode = 'unit_only' | 'none'

export function resolveMedicalRosterLocationMode(params: {
  roleCode?: string | null
  roleName?: string | null
  jobCategoryCode?: string | null
  jobCategoryName?: string | null
}): MedicalRosterLocationMode | null {
  const role = `${params.roleCode || ''} ${params.roleName || ''}`.toUpperCase()
  const jcCode = (params.jobCategoryCode || '').toUpperCase()
  const jcName = (params.jobCategoryName || '').toLowerCase()
  const isVisiting = jcCode === 'MED_VISITING' || jcName.includes('visiting')
  const isInhouse =
    jcCode === 'MED_INHOUSE' || jcName.includes('inhouse') || jcName.includes('in-house') || jcName.includes('in house')

  if (role.includes('NURSE')) return 'unit_only'
  // Caregiver works like a Nurse: their care team inside the rostered unit hierarchy.
  if (role.includes('CAREGIVER')) return 'unit_only'

  const isDoctor = role.includes('DOCTOR') || /\bDR\b/.test(role)
  if (isDoctor) {
    if (isVisiting) return 'none'
    if (isInhouse) return 'unit_only'
  }

  return null
}

/**
 * Validate location targets against Medical roster rules for the given modes.
 * Returns an error message when invalid; null when ok.
 */
export function validateMedicalRosterLocationTargets(params: {
  modes: Array<MedicalRosterLocationMode | null>
  hasArea: boolean
  hasUnitHierarchy: boolean
  hasAmenity?: boolean
}): string | null {
  const active = params.modes.filter((m): m is MedicalRosterLocationMode => m === 'unit_only' || m === 'none')
  if (active.length === 0) return null

  const hasUnitOnly = active.includes('unit_only')
  const hasNone = active.includes('none')
  const hasAmenity = !!params.hasAmenity

  if (hasUnitOnly && hasNone) {
    return 'Cannot mix Visiting Doctor with Nurse/In-house Doctor in the same roster assignment'
  }

  if (hasNone) {
    if (params.hasArea || params.hasUnitHierarchy || hasAmenity) {
      return 'Visiting Doctor roster cannot be assigned to Area, Amenity or Unit'
    }
    return null
  }

  // unit_only
  if (params.hasArea || hasAmenity) {
    return 'Nurse and In-house Doctor must be assigned to Unit (Area/Amenity is not allowed)'
  }
  if (!params.hasUnitHierarchy) {
    return 'Nurse and In-house Doctor require a Unit assignment (select at least one block)'
  }
  return null
}
