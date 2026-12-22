import { describe, expect, it } from 'vitest'
import { poTotalFromLines } from './poPayment.service.js'

describe('poTotalFromLines', () => {
  it('prices each line per pack: ordered units / pack size × agreed price', () => {
    expect(
      poTotalFromLines([
        { orderedQuantity: 20, packQuantity: 10, agreedPrice: '100.00' },
        { orderedQuantity: 10, packQuantity: 1, agreedPrice: 50 },
      ]),
    ).toBe(700)
  })
  it('rounds to paise and ignores lines with no pack size', () => {
    expect(poTotalFromLines([{ orderedQuantity: 1, packQuantity: 3, agreedPrice: 10 }])).toBe(3.33)
    expect(poTotalFromLines([{ orderedQuantity: 5, packQuantity: 0, agreedPrice: 10 }])).toBe(0)
    expect(poTotalFromLines([])).toBe(0)
  })
})
