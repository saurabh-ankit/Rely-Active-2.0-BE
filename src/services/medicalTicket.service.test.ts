import { describe, expect, it } from 'vitest'
import { newMedicalTicketNumber } from './medicalTicket.service.js'

describe('newMedicalTicketNumber', () => {
  it('is MED-YYMMDD-XXXX in Indian time, without look-alike characters', () => {
    // 2026-12-18 20:00 UTC is already 19 Dec in India
    const ref = newMedicalTicketNumber(new Date('2026-12-18T20:00:00Z'))
    expect(ref).toMatch(/^MED-261219-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}$/)
  })

  it('varies between calls', () => {
    const refs = new Set(Array.from({ length: 50 }, () => newMedicalTicketNumber()))
    expect(refs.size).toBeGreaterThan(45)
  })
})
