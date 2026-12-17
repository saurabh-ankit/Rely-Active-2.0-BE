import { describe, expect, it } from 'vitest'
import { recurringAmount } from './recurringAmount.js'
import type { RecurringItem } from './types.js'

const base: RecurringItem = {
  sourceId: 's',
  residentId: 'r',
  name: 'x',
  monthlyPrice: 0,
  activeFrom: null,
  activeTo: null,
}

describe('recurringAmount', () => {
  const daily = { ...base, dailyPrice: 1000 }

  it('charges a daily item for every billed day, end day included', () => {
    expect(recurringAmount(daily, '2026-12-15', '2026-12-15')).toBe(1000)
    expect(recurringAmount(daily, '2026-12-15', '2026-12-20')).toBe(6000)
  })

  it('does not prorate a daily item by month length', () => {
    expect(recurringAmount(daily, '2026-02-01', '2026-02-28')).toBe(28000)
    expect(recurringAmount(daily, '2026-12-01', '2026-12-31')).toBe(31000)
    expect(recurringAmount(daily, '2026-12-30', '2027-01-02')).toBe(4000)
  })

  it('rounds to paise', () => {
    expect(recurringAmount({ ...base, dailyPrice: 333.333 }, '2026-12-01', '2026-12-03')).toBe(1000)
  })

  it('still prorates a monthly item by the days of each month', () => {
    const monthly = { ...base, monthlyPrice: 31000 }
    expect(recurringAmount(monthly, '2026-10-17', '2026-10-31')).toBe(15000)
    expect(recurringAmount(monthly, '2026-10-01', '2026-10-31')).toBe(31000)
  })
})
