import { describe, expect, it } from 'vitest'
import { recordServicePaymentSchema } from '../validations/assetServicePayment.validation.js'
import { isServicePayable } from './assetServicePayment.service.js'

const LOG_ID = '3f6c2d1e-8a4b-4c5d-9e7f-1a2b3c4d5e6f'

describe('isServicePayable', () => {
  it('needs a completed service, a vendor and a cost', () => {
    expect(isServicePayable({ completionStatus: 'completed', vendorId: 'v1' }, 500)).toBe(true)
    expect(isServicePayable({ completionStatus: 'pending', vendorId: 'v1' }, 500)).toBe(false)
    expect(isServicePayable({ completionStatus: 'completed', vendorId: null }, 500)).toBe(false)
    expect(isServicePayable({ completionStatus: 'completed', vendorId: 'v1' }, 0)).toBe(false)
  })
})

describe('recordServicePaymentSchema', () => {
  const base = { paymentMode: 'NET_BANKING' }

  it('reads the allocations of a multipart body, which arrive as a JSON string', () => {
    const parsed = recordServicePaymentSchema.parse({
      ...base,
      serviceAllocations: JSON.stringify([{ serviceLogId: LOG_ID, amount: '250.50' }]),
    })
    expect(parsed.serviceAllocations).toEqual([{ serviceLogId: LOG_ID, amount: 250.5 }])
    expect(parsed.fundingSource).toBe('BANK_EXTERNAL')
  })

  it('needs at least one service, each with a positive amount', () => {
    expect(recordServicePaymentSchema.safeParse({ ...base, serviceAllocations: '[]' }).success).toBe(false)
    expect(recordServicePaymentSchema.safeParse({ ...base }).success).toBe(false)
    expect(
      recordServicePaymentSchema.safeParse({ ...base, serviceAllocations: [{ serviceLogId: LOG_ID, amount: 0 }] })
        .success,
    ).toBe(false)
    expect(
      recordServicePaymentSchema.safeParse({ ...base, serviceAllocations: [{ serviceLogId: 'nope', amount: 10 }] })
        .success,
    ).toBe(false)
  })
})
