import { describe, expect, it } from 'vitest'
import { ServiceType } from '../../enums/billing.enum.js'
import { PausableServiceType } from '../../enums/residentServicePause.enum.js'
import { pauseRefundLines, refundKey, type PackageCharge } from './pauseRefunds.js'
import { fullPausedDays, isDayHeld, isMomentHeld, momentOn, toPauseWindow, type PauseMap } from './pauses.js'
import { billableTaskAmount } from './sources/usage.sources.js'
import type { RecurringItem } from './types.js'

/** A pause from / to an IST date-time; null `to` means still paused. */
const pause = (from: string, to: string | null = null) =>
  toPauseWindow(new Date(`${from}+05:30`), to ? new Date(`${to}+05:30`) : null)

const food = (total = 4500, extra: Partial<PackageCharge> = {}): PackageCharge => ({
  serviceType: ServiceType.FOOD_PACKAGE,
  sourceId: 'food',
  name: 'Food Package',
  residentId: 'r1',
  familyMemberId: null,
  from: '2026-12-01',
  to: '2026-12-31',
  total,
  discountRatio: 0,
  ...extra,
})

const foodPauses = (...windows: ReturnType<typeof pause>[]): PauseMap =>
  new Map([[`${PausableServiceType.FOOD_PACKAGE}:food`, windows]])

const refunds = (params: Partial<Parameters<typeof pauseRefundLines>[0]> & { pauses: PauseMap }) =>
  pauseRefundLines({ charges: [food()], refunded: new Map(), items: new Map(), today: '2027-01-05', ...params })

const midMonth = pause('2026-12-10T13:00:00', '2026-12-20T09:00:00')

describe('paused days', () => {
  it('charges the pause day and the resume day', () => {
    expect(fullPausedDays([midMonth], '2027-01-05')).toEqual([{ from: '2026-12-11', to: '2026-12-19' }])
  })

  it('has no full day when resumed the same or the next day', () => {
    expect(fullPausedDays([pause('2026-12-10T09:00:00', '2026-12-11T18:00:00')], '2027-01-05')).toEqual([])
  })

  it('counts only days already over while still paused', () => {
    expect(fullPausedDays([pause('2026-12-10T09:00:00')], '2026-12-15')).toEqual([
      { from: '2026-12-11', to: '2026-12-14' },
    ])
  })

  it('merges overlapping pauses', () => {
    const windows = [midMonth, pause('2026-12-15T09:00:00', '2026-12-25T09:00:00')]
    expect(fullPausedDays(windows, '2027-01-05')).toEqual([{ from: '2026-12-11', to: '2026-12-24' }])
  })
})

describe('package pause refunds', () => {
  it('refunds the paused share of the month', () => {
    const [line] = refunds({ pauses: foodPauses(midMonth) })
    expect(line?.total).toBe(-1306.45) // 9 of 31 days of ₹4,500
    expect(line?.adjustmentReason).toBe('PAUSE_REFUND')
  })

  it('reduces the refund by the discount of the bill that charged the days', () => {
    const [line] = refunds({ charges: [food(4500, { discountRatio: 0.1 })], pauses: foodPauses(midMonth) })
    expect(line?.total).toBe(-1175.81)
  })

  it('adds several pauses of a month into one line', () => {
    const pauses = foodPauses(
      pause('2026-12-01T09:00:00', '2026-12-03T09:00:00'),
      pause('2026-12-10T09:00:00', '2026-12-13T09:00:00'),
    )
    expect(refunds({ pauses })[0]?.total).toBe(-435.48) // 1 + 2 days
  })

  it('refunds each billed month of a pause that crosses months', () => {
    const lines = refunds({
      charges: [food(), food(4500, { from: '2027-01-01', to: '2027-01-31' })],
      pauses: foodPauses(pause('2026-12-29T09:00:00', '2027-01-04T09:00:00')),
    })
    expect(lines.map((l) => l.total)).toEqual([-290.32, -435.48]) // 30–31 Dec, 1–3 Jan
  })

  it('never refunds the same days twice, and picks up later days', () => {
    const key = refundKey(ServiceType.FOOD_PACKAGE, 'food', '2026-12-01')
    expect(refunds({ pauses: foodPauses(midMonth), refunded: new Map([[key, 1306.45]]) })).toEqual([])
    expect(refunds({ pauses: foodPauses(midMonth), refunded: new Map([[key, 435.48]]) })[0]?.total).toBe(-870.97)
  })

  it('leaves days after the package ended to the package adjustment', () => {
    const item: RecurringItem = {
      sourceId: 'food',
      residentId: 'r1',
      name: 'Food Package',
      monthlyPrice: 4500,
      activeFrom: '2026-12-01',
      activeTo: '2026-12-15',
    }
    const items = new Map([[`${ServiceType.FOOD_PACKAGE}:food`, item]])
    expect(refunds({ pauses: foodPauses(midMonth), items })[0]?.total).toBe(-725.81) // 11–15 Dec
  })
})

describe('held bookings', () => {
  it('waives a day or moment inside the pause only', () => {
    expect(isDayHeld([midMonth], '2026-12-15')).toBe(true)
    expect(isDayHeld([midMonth], '2026-12-20')).toBe(false)
    expect(isDayHeld([pause('2026-12-10T09:00:00')], '2026-12-30')).toBe(true)
    expect(isMomentHeld([midMonth], momentOn('2026-12-10', 17 * 60))).toBe(true)
    expect(isMomentHeld([midMonth], momentOn('2026-12-10', 9 * 60))).toBe(false)
    expect(isMomentHeld([midMonth], momentOn('2026-12-20', 10 * 60))).toBe(false)
  })
})

describe('care task charges', () => {
  const pauses: PauseMap = new Map([[`${PausableServiceType.CARE_TASK}:task`, [midMonth]]])
  const charge = (billingType: string, completedAt: string) =>
    ({
      price: 3100,
      taskAssignmentId: 'task',
      completedAt: new Date(`${completedAt}+05:30`),
      taskAssignment: { source: 'ADDON', billingType, startDate: '2026-12-01', endDate: null },
    }) as unknown as Parameters<typeof billableTaskAmount>[1]

  it('drops a session done while paused', () => {
    expect(billableTaskAmount({ pauses }, charge('SESSION', '2026-12-15T10:00:00'))).toBeNull()
    expect(billableTaskAmount({ pauses }, charge('SESSION', '2026-12-22T10:00:00'))?.total).toBe(3100)
  })

  it('takes paused days off a monthly add-on fee', () => {
    expect(billableTaskAmount({ pauses }, charge('MONTHLY', '2026-12-02T10:00:00'))?.total).toBe(2200) // 9 of 31
  })
})
