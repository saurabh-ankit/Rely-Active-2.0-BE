import { TaskScheduleType } from '../enums/taskChecklist.enum.js'

/**
 * Task checklists: which occurrences a checklist's schedule produces on a given calendar day.
 * Pure date logic (no database), so it is unit tested. Calendar days and clock times are Indian time
 * (the properties' time); the instants it returns are real UTC Dates.
 */

/** Asia/Kolkata has no daylight saving, so a fixed offset is exact. */
export const IST_OFFSET_MINUTES = 330

/** The shape stored in task_checklists.scheduleConfig. Which fields matter depends on the type. */
export interface TaskScheduleConfig {
  /** MULTIPLE_DAILY: the HH:mm times of the day the checklist is due. */
  times?: string[] | undefined
  /** MULTIPLE_DAILY: minutes allowed from each time (default 60). */
  dueAfterMinutes?: number | undefined
  /** Other types: HH:mm it opens at on its day (default 00:00). */
  time?: string | undefined
  /** Other types: HH:mm deadline on the last day of its window (default 23:59). */
  dueTime?: string | undefined
  /** Other types: days the occurrence stays open, counting its first day (see DEFAULT_WINDOW_DAYS). */
  windowDays?: number | undefined
  /** WEEKLY: days it opens on, 0 = Sunday … 6 = Saturday (default Monday). */
  daysOfWeek?: number[] | undefined
  /** MONTHLY / QUARTERLY / YEARLY: day of the month, or 'LAST' (default 1). A short month uses its last day. */
  dayOfMonth?: number | 'LAST' | undefined
  /** QUARTERLY: which month of each calendar quarter, 1-3 (default 1: Jan, Apr, Jul, Oct). */
  monthInQuarter?: number | undefined
  /** YEARLY: month 1-12 (default 1). */
  month?: number | undefined
}

export interface ChecklistSchedule {
  scheduleType: TaskScheduleType | `${TaskScheduleType}`
  scheduleConfig: TaskScheduleConfig | null | undefined
  /** First day the checklist runs (YYYY-MM-DD). */
  startDate: string
  /** Last day it runs, inclusive; null = no end. */
  endDate?: string | null | undefined
}

export interface PlannedOccurrence {
  /** Identifies the period: with the assignment and assignee it is unique, so generating twice is harmless. */
  periodKey: string
  scheduledFor: Date
  dueAt: Date
  /** When the window closes: still undone after this = missed. */
  missedAt: Date
}

/** How long (days) a non-daily occurrence stays open when the checklist does not say. */
export const DEFAULT_WINDOW_DAYS: Record<TaskScheduleType, number> = {
  [TaskScheduleType.ONCE]: 1,
  [TaskScheduleType.MULTIPLE_DAILY]: 1,
  [TaskScheduleType.DAILY]: 1,
  [TaskScheduleType.WEEKLY]: 7,
  [TaskScheduleType.MONTHLY]: 7,
  [TaskScheduleType.QUARTERLY]: 14,
  [TaskScheduleType.YEARLY]: 30,
}

export const DEFAULT_DUE_AFTER_MINUTES = 60

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/
const YMD = /^\d{4}-\d{2}-\d{2}$/

export const isValidHHmm = (value: unknown): value is string => typeof value === 'string' && HHMM.test(value)

const parseYmd = (ymd: string): { y: number; m: number; d: number } => {
  const [y, m, d] = ymd.split('-').map(Number)
  return { y: y!, m: m!, d: d! }
}

/** `ymd` plus whole days (negative to go back). */
export function addDays(ymd: string, days: number): string {
  const { y, m, d } = parseYmd(ymd)
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

/** The instant a local (IST) calendar day and HH:mm is. */
export function localToUtc(ymd: string, hhmm: string): Date {
  const { y, m, d } = parseYmd(ymd)
  const [h, min] = hhmm.split(':').map(Number)
  return new Date(Date.UTC(y, m - 1, d, h!, min!) - IST_OFFSET_MINUTES * 60_000)
}

const weekdayOf = (ymd: string): number => {
  const { y, m, d } = parseYmd(ymd)
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}

const daysInMonth = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate()

/** Does `ymd` fall on the configured day of its month (a short month uses its last day)? */
const isDayOfMonth = (ymd: string, dayOfMonth: number | 'LAST' | undefined): boolean => {
  const { y, m, d } = parseYmd(ymd)
  const last = daysInMonth(y, m)
  const wanted = dayOfMonth === 'LAST' ? last : Math.min(Math.max(Math.trunc(dayOfMonth ?? 1), 1), last)
  return d === wanted
}

/** One occurrence that opens on `ymd` and stays open `windowDays` days. */
function windowedOccurrence(ymd: string, config: TaskScheduleConfig, windowDays: number, periodKey: string) {
  const days = Math.max(1, Math.trunc(windowDays))
  return {
    periodKey,
    scheduledFor: localToUtc(ymd, config.time && isValidHHmm(config.time) ? config.time : '00:00'),
    dueAt: localToUtc(addDays(ymd, days - 1), config.dueTime && isValidHHmm(config.dueTime) ? config.dueTime : '23:59'),
    missedAt: localToUtc(addDays(ymd, days), '00:00'),
  }
}

/**
 * The occurrences a checklist has on one calendar day (IST), none when the day is outside its
 * start/end dates or the schedule does not fall on it.
 */
export function occurrencesForDay(schedule: ChecklistSchedule, ymd: string): PlannedOccurrence[] {
  if (!YMD.test(ymd) || !YMD.test(schedule.startDate)) return []
  if (ymd < schedule.startDate) return []
  if (schedule.endDate && ymd > schedule.endDate && schedule.scheduleType !== TaskScheduleType.ONCE) return []

  const config = schedule.scheduleConfig ?? {}
  const type = schedule.scheduleType as TaskScheduleType
  const windowDays = config.windowDays ?? DEFAULT_WINDOW_DAYS[type] ?? 1
  const { y, m } = parseYmd(ymd)

  switch (type) {
    case TaskScheduleType.MULTIPLE_DAILY: {
      const times = [...new Set((config.times ?? []).filter(isValidHHmm))].sort()
      const dayEnd = localToUtc(addDays(ymd, 1), '00:00')
      const allowed = Math.max(1, Math.trunc(config.dueAfterMinutes ?? DEFAULT_DUE_AFTER_MINUTES))
      return times.map((time, index) => {
        const scheduledFor = localToUtc(ymd, time)
        // A slot closes when the next one opens (the last one at the end of the day)
        const next = times[index + 1]
        const missedAt = next ? localToUtc(ymd, next) : dayEnd
        const dueAt = new Date(Math.min(scheduledFor.getTime() + allowed * 60_000, missedAt.getTime()))
        return { periodKey: `${ymd}#${time}`, scheduledFor, dueAt, missedAt }
      })
    }
    case TaskScheduleType.ONCE:
      // Only on the start date; the end date does not apply
      return ymd === schedule.startDate ? [windowedOccurrence(ymd, config, windowDays, `O${ymd}`)] : []
    case TaskScheduleType.DAILY:
      return [windowedOccurrence(ymd, config, windowDays, ymd)]
    case TaskScheduleType.WEEKLY: {
      const days = config.daysOfWeek?.length ? config.daysOfWeek : [1]
      return days.includes(weekdayOf(ymd)) ? [windowedOccurrence(ymd, config, windowDays, `W${ymd}`)] : []
    }
    case TaskScheduleType.MONTHLY:
      return isDayOfMonth(ymd, config.dayOfMonth)
        ? [windowedOccurrence(ymd, config, windowDays, `M${ymd.slice(0, 7)}`)]
        : []
    case TaskScheduleType.QUARTERLY: {
      const monthInQuarter = Math.min(Math.max(Math.trunc(config.monthInQuarter ?? 1), 1), 3)
      if ((m - 1) % 3 !== monthInQuarter - 1 || !isDayOfMonth(ymd, config.dayOfMonth)) return []
      return [windowedOccurrence(ymd, config, windowDays, `Q${y}-${Math.floor((m - 1) / 3) + 1}`)]
    }
    case TaskScheduleType.YEARLY: {
      const month = Math.min(Math.max(Math.trunc(config.month ?? 1), 1), 12)
      if (m !== month || !isDayOfMonth(ymd, config.dayOfMonth)) return []
      return [windowedOccurrence(ymd, config, windowDays, `Y${y}`)]
    }
    default:
      return []
  }
}

/**
 * The occurrences due on `dueYmd` that open after `todayYmd`, so have not been generated yet. A task
 * with a window of several days opens before the day it is due, so every such opening day is checked.
 */
export function upcomingDueOn(schedule: ChecklistSchedule, dueYmd: string, todayYmd: string): PlannedOccurrence[] {
  const dayStart = localToUtc(dueYmd, '00:00').getTime()
  const dayEnd = localToUtc(addDays(dueYmd, 1), '00:00').getTime()
  const planned: PlannedOccurrence[] = []
  // 366 is the longest window a schedule can have
  for (let back = 0; back < 366; back += 1) {
    const opens = addDays(dueYmd, -back)
    if (opens <= todayYmd) break
    planned.push(
      ...occurrencesForDay(schedule, opens).filter((p) => p.dueAt.getTime() >= dayStart && p.dueAt.getTime() < dayEnd),
    )
  }
  return planned
}

/**
 * The occurrences not generated yet (they open after `todayYmd`) that run on some day of `from`..`to`:
 * opened on or before `to` and due on or after `from`. Either end may be left open.
 */
export function upcomingRunning(
  schedule: ChecklistSchedule,
  range: { from?: string | undefined; to?: string | undefined },
  todayYmd: string,
): PlannedOccurrence[] {
  const { from, to } = range
  const latest = (a: string, b: string) => (a > b ? a : b)
  let opens = latest(addDays(todayYmd, 1), schedule.startDate)
  // 366 is the longest window a schedule can have, and no schedule repeats less often than yearly
  if (from) opens = latest(opens, addDays(from, -365))
  const last = to ?? addDays(latest(opens, from ?? opens), 366)
  const fromTime = from ? localToUtc(from, '00:00').getTime() : 0

  const planned: PlannedOccurrence[] = []
  for (; opens <= last; opens = addDays(opens, 1)) {
    planned.push(...occurrencesForDay(schedule, opens).filter((p) => p.dueAt.getTime() >= fromTime))
  }
  return planned
}

/** A problem with a schedule's settings, or null when they are usable. */
export function validateSchedule(
  type: TaskScheduleType | `${TaskScheduleType}`,
  config: TaskScheduleConfig | null | undefined,
): string | null {
  const c = config ?? {}
  if (type === TaskScheduleType.MULTIPLE_DAILY) {
    if (!c.times?.length) return 'Add at least one time of day'
    if (!c.times.every(isValidHHmm)) return 'Times must be HH:mm (24-hour)'
    if (new Set(c.times).size !== c.times.length) return 'Each time of day can only be added once'
  } else {
    if (c.time !== undefined && !isValidHHmm(c.time)) return 'Start time must be HH:mm (24-hour)'
    if (c.dueTime !== undefined && !isValidHHmm(c.dueTime)) return 'Due time must be HH:mm (24-hour)'
  }
  if (type === TaskScheduleType.WEEKLY && c.daysOfWeek?.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
    return 'Days of the week must be 0 (Sunday) to 6 (Saturday)'
  }
  if (c.dayOfMonth !== undefined && c.dayOfMonth !== 'LAST') {
    if (!Number.isInteger(c.dayOfMonth) || c.dayOfMonth < 1 || c.dayOfMonth > 31) return 'Day of month must be 1 to 31'
  }
  if (c.monthInQuarter !== undefined && ![1, 2, 3].includes(c.monthInQuarter)) {
    return 'Month in quarter must be 1, 2 or 3'
  }
  if (c.month !== undefined && (!Number.isInteger(c.month) || c.month < 1 || c.month > 12)) {
    return 'Month must be 1 to 12'
  }
  const oneDay = (c.windowDays ?? DEFAULT_WINDOW_DAYS[type as TaskScheduleType]) === 1
  if (type !== TaskScheduleType.MULTIPLE_DAILY && oneDay && c.time && c.dueTime && c.dueTime <= c.time) {
    return 'Due time must be after the opening time'
  }
  if (c.windowDays !== undefined && (!Number.isInteger(c.windowDays) || c.windowDays < 1 || c.windowDays > 366)) {
    return 'Days to complete must be 1 to 366'
  }
  if (c.dueAfterMinutes !== undefined && (!Number.isInteger(c.dueAfterMinutes) || c.dueAfterMinutes < 1)) {
    return 'Minutes to complete must be at least 1'
  }
  return null
}
