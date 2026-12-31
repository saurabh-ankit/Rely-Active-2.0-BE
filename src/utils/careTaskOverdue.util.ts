import { businessClock } from './roster.util.js'

export const DEFAULT_CARE_TASK_DURATION_MINUTES = 15

/** Parse "11:02 AM" / "14:30" style times into minutes since midnight. */
export function careTaskTimeToMinutes(t?: string | null): number {
  if (!t) return 0
  const m = t.match(/(\d{1,2}):(\d{2})\s*(AM|PM)?/i)
  if (!m || !m[1] || !m[2]) return 0
  let hrs = parseInt(m[1], 10)
  const mins = parseInt(m[2], 10)
  const mer = m[3]?.toUpperCase()
  if (mer === 'PM' && hrs < 12) hrs += 12
  if (mer === 'AM' && hrs === 12) hrs = 0
  return hrs * 60 + mins
}

export function getCareTaskSlotDurationMinutes(slot: {
  durationMinutes?: number | null
  rawAssignment?: { durationMinutes?: number | null } | null
}): number {
  const value = Number(
    slot.durationMinutes ?? slot.rawAssignment?.durationMinutes ?? DEFAULT_CARE_TASK_DURATION_MINUTES,
  )
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_CARE_TASK_DURATION_MINUTES
}

/**
 * Pending slot is overdue when Asia/Kolkata now is past scheduled time + durationMinutes.
 * Pending APIs already scope to the target day (`day`, YYYY-MM-DD; default today): every slot of a
 * past day is overdue, none of a future day is, and today's compare against business-clock minutes.
 */
export function isCareTaskSlotOverdue(
  slot: {
    time?: string | null
    durationMinutes?: number | null
    rawAssignment?: { durationMinutes?: number | null } | null
  },
  now = new Date(),
  day?: string,
): boolean {
  const clock = businessClock(now)
  if (day && day !== clock.ymd) return day < clock.ymd
  const scheduledMins = careTaskTimeToMinutes(slot.time)
  const deadlineMins = scheduledMins + getCareTaskSlotDurationMinutes(slot)
  return clock.minutes > deadlineMins
}

/**
 * Minutes past the slot deadline (scheduled time + duration) on the completion's business-clock day.
 * Null when the task was finished on time.
 */
export function careTaskExtraMinutes(
  slot: {
    time?: string | null
    durationMinutes?: number | null
    rawAssignment?: { durationMinutes?: number | null } | null
  },
  completedAt?: Date | string | null,
): number | null {
  if (!completedAt) return null
  const completed = completedAt instanceof Date ? completedAt : new Date(completedAt)
  if (Number.isNaN(completed.getTime())) return null
  const deadlineMins = careTaskTimeToMinutes(slot.time) + getCareTaskSlotDurationMinutes(slot)
  const extra = businessClock(completed).minutes - deadlineMins
  return extra > 0 ? extra : null
}

export function formatCareTaskExtraTimeLabel(extraMinutes: number | null | undefined): string | null {
  if (extraMinutes == null || extraMinutes <= 0) return null
  const hours = Math.floor(extraMinutes / 60)
  const minutes = extraMinutes % 60
  if (hours > 0 && minutes > 0) return `${hours}h ${minutes}m`
  if (hours > 0) return `${hours}h`
  return `${minutes} min`
}

type SlotLike = {
  /** Set while the slot is paused or the resident is in hospital: it is never overdue then. */
  availability?: unknown
  time?: string | null
  durationMinutes?: number | null
  rawAssignment?: { durationMinutes?: number | null } | null
}

/**
 * Keep only slots that match `overdue`, drop empty groups, and refresh totalSlots.
 */
export function partitionGroupedCareTasksByOverdue<
  TGroup extends { slots: SlotLike[]; totalSlots?: number | undefined },
>(groups: TGroup[], overdue: boolean, now = new Date(), day?: string): TGroup[] {
  const result: TGroup[] = []
  for (const group of groups) {
    const slots = (group.slots || []).filter(
      (slot) => (!slot.availability && isCareTaskSlotOverdue(slot, now, day)) === overdue,
    )
    if (slots.length === 0) continue
    result.push({ ...group, slots, totalSlots: slots.length })
  }
  return result
}

/** Groups with something staff can act on come first; the count leaves out the wholly unavailable ones. */
export const isActionableGroup = (group: { slots: SlotLike[] }) => group.slots.some((slot) => !slot.availability)

export const actionableFirst = <TGroup extends { slots: SlotLike[] }>(groups: TGroup[]) =>
  [...groups].sort((a, b) => Number(isActionableGroup(b)) - Number(isActionableGroup(a)))

/** Of two assignments at the same time, show the one staff can act on, then the package one. */
export const prefersSlot = (
  next: { availability?: unknown; source?: unknown },
  current: { availability?: unknown; source?: unknown },
) =>
  !next.availability !== !current.availability
    ? !next.availability
    : next.source === 'PACKAGE' && current.source !== 'PACKAGE'
