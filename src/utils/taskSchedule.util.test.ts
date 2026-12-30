import { describe, expect, it } from 'vitest'
import { TaskScheduleType } from '../enums/taskChecklist.enum.js'
import {
  addDays,
  localToUtc,
  occurrencesForDay,
  validateSchedule,
  type ChecklistSchedule,
  upcomingDueOn,
  upcomingRunning,
} from './taskSchedule.util.js'

const schedule = (over: Partial<ChecklistSchedule> & Pick<ChecklistSchedule, 'scheduleType'>): ChecklistSchedule => ({
  scheduleConfig: {},
  startDate: '2026-01-01',
  ...over,
})

describe('localToUtc / addDays', () => {
  it('reads clock times as Indian time', () => {
    expect(localToUtc('2026-12-23', '06:00').toISOString()).toBe('2026-12-23T00:30:00.000Z')
    // 00:10 IST is still the previous day in UTC
    expect(localToUtc('2026-12-23', '00:10').toISOString()).toBe('2026-12-22T18:40:00.000Z')
  })

  it('adds days across month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
  })
})

describe('occurrencesForDay', () => {
  it('gives a multiple-daily checklist one occurrence per time, each closing when the next opens', () => {
    const planned = occurrencesForDay(
      schedule({
        scheduleType: TaskScheduleType.MULTIPLE_DAILY,
        scheduleConfig: { times: ['18:00', '06:00', '12:00'], dueAfterMinutes: 120 },
      }),
      '2026-12-23',
    )
    expect(planned.map((p) => p.periodKey)).toEqual(['2026-12-23#06:00', '2026-12-23#12:00', '2026-12-23#18:00'])
    expect(planned[0]!.dueAt).toEqual(localToUtc('2026-12-23', '08:00'))
    expect(planned[0]!.missedAt).toEqual(localToUtc('2026-12-23', '12:00'))
    // The last slot closes at the end of the day
    expect(planned[2]!.missedAt).toEqual(localToUtc('2026-12-24', '00:00'))
  })

  it('never lets a slot be due after it has closed', () => {
    const [first] = occurrencesForDay(
      schedule({
        scheduleType: TaskScheduleType.MULTIPLE_DAILY,
        scheduleConfig: { times: ['06:00', '07:00'], dueAfterMinutes: 180 },
      }),
      '2026-12-23',
    )
    expect(first!.dueAt).toEqual(first!.missedAt)
  })

  it('opens a daily checklist every day and keeps it open until the end of the day', () => {
    const s = schedule({ scheduleType: TaskScheduleType.DAILY, scheduleConfig: { dueTime: '18:00' } })
    const [o] = occurrencesForDay(s, '2026-12-23')
    expect(o!.periodKey).toBe('2026-12-23')
    expect(o!.scheduledFor).toEqual(localToUtc('2026-12-23', '00:00'))
    expect(o!.dueAt).toEqual(localToUtc('2026-12-23', '18:00'))
    expect(o!.missedAt).toEqual(localToUtc('2026-12-24', '00:00'))
  })

  it('keeps a window open for several days, due on the last', () => {
    const [o] = occurrencesForDay(
      schedule({ scheduleType: TaskScheduleType.DAILY, scheduleConfig: { windowDays: 3 } }),
      '2026-12-23',
    )
    expect(o!.dueAt).toEqual(localToUtc('2026-12-25', '23:59'))
    expect(o!.missedAt).toEqual(localToUtc('2026-12-26', '00:00'))
  })

  it('runs a one-time checklist only on its start date', () => {
    const once = schedule({
      scheduleType: TaskScheduleType.ONCE,
      startDate: '2026-12-23',
      scheduleConfig: { time: '09:00', dueTime: '17:00' },
    })
    const [planned] = occurrencesForDay(once, '2026-12-23')
    expect(planned?.periodKey).toBe('O2026-12-23')
    expect(planned?.dueAt.toISOString()).toBe(localToUtc('2026-12-23', '17:00').toISOString())
    expect(occurrencesForDay(once, '2026-12-22')).toEqual([])
    expect(occurrencesForDay(once, '2026-12-24')).toEqual([])
  })

  it('runs a weekly checklist only on its weekdays (default Monday)', () => {
    const monday = schedule({ scheduleType: TaskScheduleType.WEEKLY })
    expect(occurrencesForDay(monday, '2026-12-21')).toHaveLength(1) // Monday
    expect(occurrencesForDay(monday, '2026-12-22')).toHaveLength(0)
    const wedFri = schedule({ scheduleType: TaskScheduleType.WEEKLY, scheduleConfig: { daysOfWeek: [3, 5] } })
    expect(occurrencesForDay(wedFri, '2026-12-23')).toHaveLength(1) // Wednesday
    expect(occurrencesForDay(wedFri, '2026-12-25')).toHaveLength(1) // Friday
    expect(occurrencesForDay(wedFri, '2026-12-24')).toHaveLength(0)
    expect(occurrencesForDay(wedFri, '2026-12-23')[0]!.periodKey).toBe('W2026-12-23')
  })

  it('runs a monthly checklist on its day, using the last day of a short month', () => {
    const on31 = schedule({ scheduleType: TaskScheduleType.MONTHLY, scheduleConfig: { dayOfMonth: 31 } })
    expect(occurrencesForDay(on31, '2026-01-31')).toHaveLength(1)
    expect(occurrencesForDay(on31, '2026-02-28')).toHaveLength(1)
    expect(occurrencesForDay(on31, '2026-02-27')).toHaveLength(0)
    expect(occurrencesForDay(on31, '2026-04-30')[0]!.periodKey).toBe('M2026-04')
    const last = schedule({ scheduleType: TaskScheduleType.MONTHLY, scheduleConfig: { dayOfMonth: 'LAST' } })
    expect(occurrencesForDay(last, '2028-02-29')).toHaveLength(1) // leap year
    expect(occurrencesForDay(last, '2028-02-28')).toHaveLength(0)
  })

  it('runs a quarterly checklist once per calendar quarter', () => {
    const first = schedule({ scheduleType: TaskScheduleType.QUARTERLY })
    const hits = ['2026-01-01', '2026-04-01', '2026-07-01', '2026-10-01']
    for (const day of hits) expect(occurrencesForDay(first, day)).toHaveLength(1)
    expect(occurrencesForDay(first, '2026-02-01')).toHaveLength(0)
    expect(occurrencesForDay(first, '2026-10-01')[0]!.periodKey).toBe('Q2026-4')
    const secondMonth = schedule({
      scheduleType: TaskScheduleType.QUARTERLY,
      scheduleConfig: { monthInQuarter: 2, dayOfMonth: 15 },
    })
    expect(occurrencesForDay(secondMonth, '2026-11-15')).toHaveLength(1)
    expect(occurrencesForDay(secondMonth, '2026-10-15')).toHaveLength(0)
  })

  it('runs a yearly checklist once a year, moving Feb 29 to Feb 28 in other years', () => {
    const s = schedule({ scheduleType: TaskScheduleType.YEARLY, scheduleConfig: { month: 2, dayOfMonth: 29 } })
    expect(occurrencesForDay(s, '2027-02-28')).toHaveLength(1)
    expect(occurrencesForDay(s, '2028-02-29')).toHaveLength(1)
    expect(occurrencesForDay(s, '2028-02-28')).toHaveLength(0)
    expect(occurrencesForDay(s, '2028-03-01')).toHaveLength(0)
  })

  it('respects the start and end dates', () => {
    const s = schedule({ scheduleType: TaskScheduleType.DAILY, startDate: '2026-12-10', endDate: '2026-12-20' })
    expect(occurrencesForDay(s, '2026-12-09')).toHaveLength(0)
    expect(occurrencesForDay(s, '2026-12-10')).toHaveLength(1)
    expect(occurrencesForDay(s, '2026-12-20')).toHaveLength(1)
    expect(occurrencesForDay(s, '2026-12-21')).toHaveLength(0)
  })

  it('returns nothing for a malformed day', () => {
    expect(occurrencesForDay(schedule({ scheduleType: TaskScheduleType.DAILY }), 'not-a-date')).toEqual([])
  })
})

describe('validateSchedule', () => {
  it('needs times for a multiple-daily checklist', () => {
    expect(validateSchedule(TaskScheduleType.MULTIPLE_DAILY, {})).toMatch(/at least one time/i)
    expect(validateSchedule(TaskScheduleType.MULTIPLE_DAILY, { times: ['6:00'] })).toMatch(/HH:mm/)
    expect(validateSchedule(TaskScheduleType.MULTIPLE_DAILY, { times: ['06:00', '06:00'] })).toMatch(
      /only be added once/,
    )
    expect(validateSchedule(TaskScheduleType.MULTIPLE_DAILY, { times: ['06:00', '18:00'] })).toBeNull()
  })

  it('rejects out-of-range settings', () => {
    expect(validateSchedule(TaskScheduleType.WEEKLY, { daysOfWeek: [7] })).toMatch(/Sunday/)
    expect(validateSchedule(TaskScheduleType.MONTHLY, { dayOfMonth: 32 })).toMatch(/1 to 31/)
    expect(validateSchedule(TaskScheduleType.QUARTERLY, { monthInQuarter: 4 })).toMatch(/1, 2 or 3/)
    expect(validateSchedule(TaskScheduleType.YEARLY, { month: 13 })).toMatch(/1 to 12/)
    expect(validateSchedule(TaskScheduleType.DAILY, { windowDays: 0 })).toMatch(/1 to 366/)
    expect(validateSchedule(TaskScheduleType.DAILY, { dueTime: '25:00' })).toMatch(/HH:mm/)
    expect(validateSchedule(TaskScheduleType.DAILY, {})).toBeNull()
  })
})

describe('upcomingDueOn', () => {
  const daily = {
    scheduleType: 'DAILY' as const,
    scheduleConfig: { time: '13:30', dueTime: '18:00' },
    startDate: '2026-12-28',
    endDate: '2026-12-31',
  }
  const keys = (dueYmd: string, schedule = daily) =>
    upcomingDueOn(schedule, dueYmd, '2026-12-28').map((p) => p.periodKey)

  it('previews each later day up to the end date', () => {
    expect(keys('2026-12-29')).toEqual(['2026-12-29'])
    expect(keys('2026-12-31')).toEqual(['2026-12-31'])
    expect(keys('2027-01-01')).toEqual([])
  })

  it('leaves out days whose tasks are already generated', () => {
    expect(keys('2026-12-28')).toEqual([])
  })

  it('finds a multi-day task by its due day', () => {
    const windowed = { ...daily, scheduleConfig: { windowDays: 2 } }
    expect(keys('2026-12-30', windowed)).toEqual(['2026-12-29'])
    // Opened today, so it is a real task, not a preview
    expect(keys('2026-12-29', windowed)).toEqual([])
  })
})

describe('upcomingRunning', () => {
  const daily = {
    scheduleType: 'DAILY' as const,
    scheduleConfig: { time: '13:30', dueTime: '18:00' },
    startDate: '2026-12-28',
    endDate: '2026-12-31',
  }
  const keys = (range: { from?: string; to?: string }, schedule: Parameters<typeof upcomingRunning>[0] = daily) =>
    upcomingRunning(schedule, range, '2026-12-28').map((p) => p.periodKey)

  it('lists the future days inside the range', () => {
    expect(keys({ from: '2026-12-29', to: '2026-12-29' })).toEqual(['2026-12-29'])
    expect(keys({ from: '2027-01-01', to: '2027-01-05' })).toEqual([])
    expect(keys({ from: '2026-12-28', to: '2026-12-28' })).toEqual([])
  })

  it('accepts a range with one end open', () => {
    expect(keys({ from: '2026-12-30' })).toEqual(['2026-12-30', '2026-12-31'])
    expect(keys({ to: '2026-12-30' })).toEqual(['2026-12-29', '2026-12-30'])
  })

  it('counts every day of a multi-day window', () => {
    const windowed = { ...daily, scheduleConfig: { windowDays: 3 } }
    expect(keys({ from: '2027-01-02', to: '2027-01-02' }, windowed)).toEqual(['2026-12-31'])
  })

  it('finds a one-time task on its day', () => {
    const once = { ...daily, scheduleType: 'ONCE' as const, startDate: '2026-12-30', endDate: null }
    expect(keys({ from: '2026-12-30', to: '2026-12-30' }, once)).toEqual(['O2026-12-30'])
    expect(keys({ from: '2026-12-31', to: '2026-12-31' }, once)).toEqual([])
  })
})
