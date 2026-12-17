import { describe, expect, it } from 'vitest'
import {
  newBookingRef,
  newQrToken,
  normalizeBookingRef,
  qrPayloadOf,
  qrTokenFromScan,
} from './amenityBookingCode.util.js'
import { flowOf } from './departmentFlow.util.js'

describe('amenity booking codes', () => {
  it('makes booking numbers from the day and four unambiguous characters', () => {
    const ref = newBookingRef(new Date(2026, 11, 16))
    expect(ref).toMatch(/^AMN-261216-[A-HJKMNP-Z2-9]{4}$/)
  })

  it('reads typed booking numbers loosely', () => {
    expect(normalizeBookingRef('amn 261216 4k7q')).toBe('AMN-261216-4K7Q')
    expect(normalizeBookingRef(' AMN-261216-4K7Q ')).toBe('AMN-261216-4K7Q')
    expect(normalizeBookingRef('261216-4K7Q')).toBeNull()
    expect(normalizeBookingRef('')).toBeNull()
  })

  it('round-trips QR codes and rejects other QR codes', () => {
    const token = newQrToken()
    expect(token).toMatch(/^[a-f0-9]{32}$/)
    expect(qrTokenFromScan(qrPayloadOf(token))).toBe(token)
    expect(qrTokenFromScan(token.toUpperCase())).toBe(token)
    expect(qrTokenFromScan('GATEPASS:1234')).toBeNull()
    expect(qrPayloadOf(null)).toBeNull()
  })

  it('treats the Amenities department as the AMN flow', () => {
    expect(flowOf({ code: 'AMN', flowCode: 'AMN', name: 'Amenities' })).toBe('AMN')
    expect(flowOf({ code: 'POOL_CREW', flowCode: 'AMN', name: 'Pool Crew' })).toBe('AMN')
    expect(flowOf({ code: 'X1', flowCode: null, name: 'Amenity Desk' })).toBe('AMN')
  })
})
