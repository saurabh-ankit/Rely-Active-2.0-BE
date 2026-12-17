import { describe, expect, it } from 'vitest'
import { ResidentType } from '../enums/resident.enum.js'
import { addMonthsYmd, resolveStayPeriod } from './stayPeriod.util.js'

describe('addMonthsYmd', () => {
  it('adds months and clamps to the last day of a shorter month', () => {
    expect(addMonthsYmd('2026-01-15', 11)).toBe('2026-12-15')
    expect(addMonthsYmd('2026-03-31', 11)).toBe('2027-02-28')
    expect(addMonthsYmd('2026-12-01', 3)).toBe('2027-03-01')
  })
})

describe('resolveStayPeriod', () => {
  it('gives Right To Live no end date', () => {
    expect(resolveStayPeriod(ResidentType.RIGHT_TO_LIVE, '2026-01-01', '2026-02-01')).toEqual({
      ok: true,
      moveOutDate: null,
    })
  })

  it('defaults a rental to 11 months and rejects longer or earlier ends', () => {
    expect(resolveStayPeriod(ResidentType.RENTAL, '2026-01-15', undefined)).toEqual({
      ok: true,
      moveOutDate: '2026-12-15',
    })
    expect(resolveStayPeriod(ResidentType.RENTAL, '2026-01-15', '2026-12-16').ok).toBe(false)
    expect(resolveStayPeriod(ResidentType.RENTAL, '2026-01-15', '2026-01-15').ok).toBe(false)
    expect(resolveStayPeriod(ResidentType.RENTAL, '2026-01-15', '2026-06-01')).toEqual({
      ok: true,
      moveOutDate: '2026-06-01',
    })
  })

  it('requires a short stay of 1 day (end = move-in) to 3 months', () => {
    expect(resolveStayPeriod(ResidentType.SHORT_STAY, '2026-01-10', undefined).ok).toBe(false)
    expect(resolveStayPeriod(ResidentType.SHORT_STAY, '2026-01-10', '2026-01-09').ok).toBe(false)
    // the end day counts as a stay day, so a one-day stay ends the day it starts
    expect(resolveStayPeriod(ResidentType.SHORT_STAY, '2026-01-10', '2026-01-10').ok).toBe(true)
    expect(resolveStayPeriod(ResidentType.SHORT_STAY, '2026-01-10', '2026-01-11').ok).toBe(true)
    expect(resolveStayPeriod(ResidentType.SHORT_STAY, '2026-01-10', '2026-04-10').ok).toBe(true)
    expect(resolveStayPeriod(ResidentType.SHORT_STAY, '2026-01-10', '2026-04-11').ok).toBe(false)
  })

  it('rejects a malformed date', () => {
    expect(resolveStayPeriod(ResidentType.SHORT_STAY, '2026-01-10', '10/02/2026').ok).toBe(false)
  })
})
