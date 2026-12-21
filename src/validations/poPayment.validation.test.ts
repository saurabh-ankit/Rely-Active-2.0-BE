import { describe, expect, it } from 'vitest'
import { recordPoPaymentSchema } from './poPayment.validation.js'

const base = {
  poAllocations: JSON.stringify([{ poId: '8f0b6d5e-6f1e-4d3a-9a57-3c2f4b1a7e10', amount: '250' }]),
  paymentMode: 'NET_BANKING',
}

describe('recordPoPaymentSchema payment status', () => {
  it('is optional, so older callers keep working', () => {
    expect(recordPoPaymentSchema.safeParse(base).success).toBe(true)
  })

  it.each(['PAID', 'PARTIALLY_PAID', 'UNDER_VERIFICATION'])('accepts %s', (paymentStatus) => {
    const parsed = recordPoPaymentSchema.safeParse({ ...base, paymentStatus })
    expect(parsed.success).toBe(true)
    expect(parsed.data?.paymentStatus).toBe(paymentStatus)
  })

  it('refuses UNPAID or anything else: a payment always pays something', () => {
    expect(recordPoPaymentSchema.safeParse({ ...base, paymentStatus: 'UNPAID' }).success).toBe(false)
    expect(recordPoPaymentSchema.safeParse({ ...base, paymentStatus: 'DONE' }).success).toBe(false)
  })
})
