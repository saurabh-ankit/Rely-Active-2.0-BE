import { describe, expect, it, vi } from 'vitest'
import { ServiceType } from '../../enums/billing.enum.js'
import { invoiceTotals, type SaveInvoiceInput } from './invoice.service.js'
import { PAUSE_REFUND } from './pauseRefunds.js'
import type { ServiceLine } from './types.js'

vi.mock('./tax.service.js', () => ({
  getTaxConfig: async () => ({ gstEnabled: true, rate: 18, cgstRate: 9, sgstRate: 9, gstNumber: '' }),
}))

const line = (total: number, extra: Partial<ServiceLine> = {}) =>
  ({ serviceType: ServiceType.FOOD_PACKAGE, total, ...extra }) as ServiceLine
const refund = (total: number) => line(-total, { adjustmentReason: PAUSE_REFUND })
const credit = (total: number) => line(-total, { serviceType: ServiceType.CREDIT_FORWARD })
const totals = (lines: ServiceLine[], input: Partial<SaveInvoiceInput> = {}) =>
  invoiceTotals(lines, [], { billingMode: 'MONTHLY', selectedServices: [], ...input } as SaveInvoiceInput)

describe('invoice totals with pause refunds and credit', () => {
  it('does not let a percentage discount shrink a refund', async () => {
    const t = await totals([line(1000), refund(300)], { discountType: 'percentage', discountValue: 10 })
    expect(t).toMatchObject({ discount: 100, taxableAmount: 600, creditAmount: 0, discountedAmount: 708 })
  })

  it('limits a fixed discount to the charges, leaving the refund whole', async () => {
    const t = await totals([line(1000), refund(300)], { discountType: 'amount', discountValue: 5000 })
    expect(t).toMatchObject({ discount: 1000, taxableAmount: 0, creditAmount: 300, discountedAmount: 0 })
  })

  it('turns refunds beyond the bill into credit, with no GST', async () => {
    const t = await totals([line(1000), refund(2500)])
    expect(t).toMatchObject({ subtotal: -1500, creditAmount: 1500, tax: 0, discountedAmount: 0 })
  })

  it('rolls what is left on again when the next bill is still smaller than the credit', async () => {
    expect(await totals([line(1000), credit(1500)])).toMatchObject({ creditAmount: 500, discountedAmount: 0 })
    expect(await totals([line(1000), credit(500)])).toMatchObject({ creditAmount: 0, discountedAmount: 590 })
  })

  it('keeps a carried balance payable while the credit rolls on', async () => {
    const t = await totals([line(100), refund(300), line(750, { serviceType: ServiceType.CARRY_FORWARD })])
    expect(t).toMatchObject({ creditAmount: 200, discountedAmount: 750 })
  })
})
