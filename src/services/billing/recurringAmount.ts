import { daysInclusive, prorateMonthly, roundMoney } from '../../utils/billing/dates.js'
import type { RecurringItem } from './types.js'

/**
 * Cost of a recurring item over [from, to] (both billed days): a daily item is its rate × days,
 * a monthly one is prorated per calendar month.
 */
export const recurringAmount = (item: RecurringItem, from: string, to: string): number =>
  item.dailyPrice !== undefined
    ? roundMoney(item.dailyPrice * daysInclusive(from, to))
    : prorateMonthly(item.monthlyPrice, from, to)
