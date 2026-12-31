import { describe, expect, it } from 'vitest'
import { isSlotInPast } from './appointment.util.js'

describe('isSlotInPast', () => {
  // 31 Dec 2026, 02:00 in India; still 30 Dec in UTC.
  const now = new Date('2026-12-30T20:30:00Z')

  it('goes by the date in India, not on the server', () => {
    expect(isSlotInPast('2026-12-30', '23:00 - 23:30', now)).toBe(true)
    expect(isSlotInPast('2027-01-01', '00:00 - 00:30', now)).toBe(false)
  })

  it("goes by the time in India for today's slots", () => {
    expect(isSlotInPast('2026-12-31', '01:30 - 02:00', now)).toBe(true)
    expect(isSlotInPast('2026-12-31', '02:00 - 02:30', now)).toBe(true)
    expect(isSlotInPast('2026-12-31', '02:30 - 03:00', now)).toBe(false)
  })
})
