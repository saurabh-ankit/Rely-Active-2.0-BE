import { PausableServiceType } from '../../enums/residentServicePause.enum.js'
import { ResidentServicePause } from '../../models/index.js'
import { addDays, localDay, localDayBounds, maxDay, minDay, todayDay } from '../../utils/billing/dates.js'

/** One pause of one service, with its days in local (IST) time. */
export interface PauseWindow {
  pausedAt: Date
  resumedAt: Date | null
  pausedDay: string
  resumedDay: string | null
}

export interface DayRange {
  from: string
  to: string
}

/** `${PausableServiceType}:${sourceId}` → that item's pauses. */
export type PauseMap = Map<string, PauseWindow[]>

export const toPauseWindow = (pausedAt: Date, resumedAt: Date | null): PauseWindow => ({
  pausedAt,
  resumedAt,
  pausedDay: localDay(pausedAt) as string,
  resumedDay: resumedAt ? localDay(resumedAt) : null,
})

export async function loadPauses(residentIds: string[]): Promise<PauseMap> {
  const map: PauseMap = new Map()
  if (!residentIds.length) return map
  const rows = await ResidentServicePause.findAll({
    where: { residentId: residentIds },
    order: [['pausedAt', 'ASC']],
  })
  for (const row of rows) {
    const key = `${row.serviceType}:${row.sourceId}`
    map.set(key, [...(map.get(key) ?? []), toPauseWindow(row.pausedAt, row.resumedAt)])
  }
  return map
}

export const pausesOf = (pauses: PauseMap, type: PausableServiceType, sourceId: string): PauseWindow[] =>
  pauses.get(`${type}:${sourceId}`) ?? []

/**
 * Days a recurring service is not charged for a pause: from the pause day up to the day before it
 * was resumed (the resume day is charged). For a pause still open only days already over count
 * (today may be the resume day). Overlapping and adjoining ranges are merged.
 */
export function fullPausedDays(windows: PauseWindow[], today: string = todayDay()): DayRange[] {
  const ranges = windows
    .map((w) => ({ from: w.pausedDay, to: addDays(w.resumedDay ?? today, -1) }))
    .filter((r) => r.from <= r.to)
    .sort((a, b) => a.from.localeCompare(b.from))
  const merged: DayRange[] = []
  for (const range of ranges) {
    const last = merged[merged.length - 1]
    if (last && range.from <= addDays(last.to, 1)) last.to = maxDay(last.to, range.to)
    else merged.push({ ...range })
  }
  return merged
}

/** The parts of `ranges` that fall inside [from, to]. */
export const clipRanges = (ranges: DayRange[], from: string, to: string): DayRange[] =>
  ranges.map((r) => ({ from: maxDay(r.from, from), to: minDay(r.to, to) })).filter((r) => r.from <= r.to)

/** A date-only booking (event, order) is held when its day falls while paused; resumed by then, it is billed. */
export const isDayHeld = (windows: PauseWindow[], day: string): boolean =>
  windows.some((w) => day >= w.pausedDay && (w.resumedDay === null || day < w.resumedDay))

/** A timed booking or session is held when that moment falls while paused. */
export const isMomentHeld = (windows: PauseWindow[], at: Date): boolean =>
  windows.some((w) => at >= w.pausedAt && (w.resumedAt === null || at < w.resumedAt))

/** The instant of `minutes` after local midnight on `day`. */
export const momentOn = (day: string, minutes: number): Date =>
  new Date(localDayBounds(day, day)[0].getTime() + minutes * 60 * 1000)
