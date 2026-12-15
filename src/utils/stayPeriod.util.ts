import { ResidentType } from '../enums/resident.enum.js'

/** A rental is an 11-month contract; a short stay lasts 1 day to 3 months. */
export const RENTAL_MONTHS = 11
export const SHORT_STAY_MAX_MONTHS = 3

const YMD = /^\d{4}-\d{2}-\d{2}$/

/** YYYY-MM-DD part of a date or date string, or null when it isn't one. */
export function toYmd(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null
  const s = value instanceof Date ? value.toISOString() : String(value)
  const day = s.slice(0, 10)
  if (!YMD.test(day)) return null
  const [y, m, d] = day.split('-').map(Number)
  const parsed = new Date(Date.UTC(y!, m! - 1, d!))
  return parsed.getUTCMonth() === m! - 1 && parsed.getUTCDate() === d! ? day : null
}

/** `ymd` plus whole months; a day that doesn't exist in the target month (31 Jan + 1) lands on its last day. */
export function addMonthsYmd(ymd: string, months: number): string {
  const [y, m, d] = ymd.split('-').map(Number)
  const first = new Date(Date.UTC(y!, m! - 1 + months, 1))
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate()
  first.setUTCDate(Math.min(d!, lastDay))
  return first.toISOString().slice(0, 10)
}

export function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10)
}

export type StayPeriodResult = { ok: true; moveOutDate: string | null } | { ok: false; message: string }

/**
 * Planned end of stay (stored in residents.moveOutDate) for a new resident:
 * - OWNER (Right To Live): none.
 * - TENANT (Rental): defaults to move-in + 11 months; must be after move-in and within 11 months.
 * - SHORT_STAY: required; from the move-in day itself (a 1-day stay) to at most 3 months after move-in.
 *   The end day counts as a stay (and billed) day.
 */
export function resolveStayPeriod(type: ResidentType, moveInDate: unknown, moveOutDate: unknown): StayPeriodResult {
  if (type === ResidentType.RIGHT_TO_LIVE) return { ok: true, moveOutDate: null }

  const moveIn = toYmd(moveInDate)
  if (!moveIn) return { ok: false, message: 'Move-in date is required for a rental or short stay.' }

  const hasEnd = moveOutDate !== null && moveOutDate !== undefined && moveOutDate !== ''
  const end = toYmd(moveOutDate)
  if (hasEnd && !end) return { ok: false, message: 'End date must be a valid date (YYYY-MM-DD).' }

  if (type === ResidentType.RENTAL) {
    const latest = addMonthsYmd(moveIn, RENTAL_MONTHS)
    if (!end) return { ok: true, moveOutDate: latest }
    if (end <= moveIn) return { ok: false, message: 'Rental end date must be after the move-in date.' }
    if (end > latest) return { ok: false, message: `A rental contract is at most ${RENTAL_MONTHS} months.` }
    return { ok: true, moveOutDate: end }
  }

  // SHORT_STAY
  if (!end) return { ok: false, message: 'End date is required for a short stay.' }
  if (end < moveIn) return { ok: false, message: 'End date cannot be before the move-in date.' }
  if (end > addMonthsYmd(moveIn, SHORT_STAY_MAX_MONTHS)) {
    return { ok: false, message: `A short stay can last at most ${SHORT_STAY_MAX_MONTHS} months.` }
  }
  return { ok: true, moveOutDate: end }
}
