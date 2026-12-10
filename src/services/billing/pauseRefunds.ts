import { ServiceType } from '../../enums/billing.enum.js'
import { PausableServiceType } from '../../enums/residentServicePause.enum.js'
import { daysInclusive, endOfMonth, roundMoney, startOfMonth } from '../../utils/billing/dates.js'
import { clipRanges, fullPausedDays, pausesOf, type DayRange, type PauseMap } from './pauses.js'
import type { RecurringItem, ServiceLine } from './types.js'

export const PAUSE_REFUND = 'PAUSE_REFUND'

/** Refunds smaller than this are rounding noise. */
const REFUND_THRESHOLD = 1

/** Recurring bill types that can be paused, and the pause type of each. */
export const PAUSABLE_RECURRING: Partial<Record<ServiceType, PausableServiceType>> = {
  [ServiceType.CARE_PACKAGE]: PausableServiceType.CARE_PACKAGE,
  [ServiceType.FOOD_PACKAGE]: PausableServiceType.FOOD_PACKAGE,
}

/** Days of a package that were charged on a bill. */
export interface PackageCharge {
  serviceType: ServiceType
  sourceId: string
  name: string
  residentId: string | null
  familyMemberId: string | null
  from: string
  to: string
  total: number
  /** Share of that bill's discount (0–1): only what was actually paid for is refunded. */
  discountRatio: number
}

/** The charges that a bill's own package lines stand for. */
export const chargesOfLines = (lines: ServiceLine[]): PackageCharge[] =>
  lines.map((l) => ({
    serviceType: l.serviceType,
    sourceId: l.sourceId,
    name: l.name,
    residentId: l.residentId,
    familyMemberId: l.familyMemberId,
    from: l.serviceStartDate,
    to: l.serviceEndDate,
    total: l.total,
    discountRatio: 0,
  }))

/** Pause refund already on a bill, by `${serviceType}:${sourceId}:${yyyy-mm}`. */
export type RefundedAmounts = Map<string, number>

export const refundKey = (serviceType: string, sourceId: string, day: string) =>
  `${serviceType}:${sourceId}:${day.slice(0, 7)}`

const dmy = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`

const describeRanges = (ranges: DayRange[]) =>
  ranges.map((r) => (r.from === r.to ? dmy(r.from) : `${dmy(r.from)} to ${dmy(r.to)}`)).join(', ')

/**
 * What is still to be refunded for paused package days, one line per package and month: the paused
 * share of each charge (less that bill's discount), minus what earlier bills already refunded.
 * Days after a package ended are left to the package adjustment, so nothing is refunded twice.
 */
export function pauseRefundLines(params: {
  charges: PackageCharge[]
  refunded: RefundedAmounts
  pauses: PauseMap
  items: Map<string, RecurringItem>
  today?: string
}): ServiceLine[] {
  const { charges, refunded, pauses, items, today } = params
  const groups = new Map<string, { charge: PackageCharge; due: number; ranges: DayRange[]; discounted: number }>()

  for (const charge of charges) {
    const type = PAUSABLE_RECURRING[charge.serviceType]
    if (!type || charge.total <= 0) continue
    const item = items.get(`${charge.serviceType}:${charge.sourceId}`)
    const from = item?.activeFrom && item.activeFrom > charge.from ? item.activeFrom : charge.from
    const to = item?.activeTo && item.activeTo < charge.to ? item.activeTo : charge.to
    const ranges = clipRanges(fullPausedDays(pausesOf(pauses, type, charge.sourceId), today), from, to)
    if (!ranges.length) continue
    const pausedDays = ranges.reduce((sum, r) => sum + daysInclusive(r.from, r.to), 0)
    const gross = (charge.total * pausedDays) / daysInclusive(charge.from, charge.to)
    const key = refundKey(charge.serviceType, charge.sourceId, charge.from)
    const group = groups.get(key) ?? { charge, due: 0, ranges: [], discounted: 0 }
    group.due += gross * (1 - charge.discountRatio)
    group.discounted = Math.max(group.discounted, charge.discountRatio)
    group.ranges.push(...ranges)
    groups.set(key, group)
  }

  const lines: ServiceLine[] = []
  for (const [key, { charge, due, ranges, discounted }] of groups) {
    const amount = roundMoney(due - (refunded.get(key) ?? 0))
    if (amount < REFUND_THRESHOLD) continue
    ranges.sort((a, b) => a.from.localeCompare(b.from))
    const days = ranges.reduce((sum, r) => sum + daysInclusive(r.from, r.to), 0)
    const monthStart = startOfMonth(charge.from)
    const discountNote = discounted > 0 ? `, less ${roundMoney(discounted * 100)}% bill discount` : ''
    const balanceNote = refunded.get(key) ? ' (balance)' : ''
    lines.push({
      id: `${key}:pause`,
      serviceType: charge.serviceType,
      type: charge.serviceType,
      name: `${charge.name} – pause refund${balanceNote}`,
      description: `Paused ${describeRanges(ranges)} (${days} day(s))${discountNote}`,
      quantity: 1,
      price: -amount,
      total: -amount,
      residentId: charge.residentId,
      familyMemberId: charge.familyMemberId,
      consumerType: null,
      consumerName: null,
      sourceId: charge.sourceId,
      serviceStartDate: monthStart,
      serviceEndDate: endOfMonth(monthStart),
      date: monthStart,
      isAdjustment: true,
      adjustmentReason: PAUSE_REFUND,
      fromUnitId: null,
      fromUnitNumber: null,
    })
  }
  return lines
}
