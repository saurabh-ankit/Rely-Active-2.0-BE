import { describe, expect, it } from 'vitest'
import {
  attributeReceipts,
  buildAnalytics,
  departmentByFlow,
  flowForServiceType,
  sumMoneyRows,
  type MoneyRow,
} from './pettyCashAnalytics.js'

const money = (month: string, departmentId: string | null, amount: number): MoneyRow => ({
  month,
  departmentId,
  amount,
})

const total = (shares: { amount: number }[]) => shares.reduce((sum, s) => sum + s.amount, 0)

describe('flowForServiceType', () => {
  it('maps department services to their flow and everything else to General', () => {
    expect(flowForServiceType('FOOD_PACKAGE')).toBe('FNB')
    expect(flowForServiceType('LAB_TEST')).toBe('MED')
    expect(flowForServiceType('RENT')).toBeNull()
    expect(flowForServiceType('SOMETHING_NEW')).toBeNull()
  })
})

describe('departmentByFlow', () => {
  it('prefers the standard department of a flow, else the oldest', () => {
    const map = departmentByFlow([
      { id: 'custom', code: 'NIGHT_CREW', flowCode: 'FNB', createdAt: '2026-01-01' },
      { id: 'standard', code: 'FNB', flowCode: 'FNB', createdAt: '2026-06-01' },
      { id: 'b', code: 'B', flowCode: 'HK', createdAt: '2026-05-01' },
      { id: 'a', code: 'A', flowCode: 'HK', createdAt: '2026-02-01' },
      { id: 'none', code: 'X', flowCode: null, createdAt: '2026-02-01' },
    ])
    expect(map.get('FNB')).toBe('standard')
    expect(map.get('HK')).toBe('a')
    expect(map.size).toBe(2)
  })
})

describe('attributeReceipts', () => {
  const receipt = (id: string, invoiceId: string, amount: number) => ({ id, invoiceId, month: '2026-12', amount })

  it('credits a food-package payment to the food flow', () => {
    const shares = attributeReceipts(
      [receipt('r1', 'i1', 1000)],
      [{ receiptId: 'r1', invoiceId: 'i1', amount: 1000 }],
      [],
      [{ invoiceId: 'i1', serviceType: 'FOOD_PACKAGE', total: 5000 }],
    )
    expect(shares).toEqual([{ month: '2026-12', flow: 'FNB', amount: 1000 }])
  })

  it('splits a partial payment over the lines by size and keeps the total exact', () => {
    const shares = attributeReceipts(
      [receipt('r1', 'i1', 600)],
      [{ receiptId: 'r1', invoiceId: 'i1', amount: 600 }],
      [],
      [
        { invoiceId: 'i1', serviceType: 'FOOD_PACKAGE', total: 3000 },
        { invoiceId: 'i1', serviceType: 'RENT', total: 1000 },
        { invoiceId: 'i1', serviceType: 'LAB_TEST', total: 2000 },
      ],
    )
    const by = (flow: string | null) => total(shares.filter((s) => s.flow === flow))
    expect(by('FNB')).toBeCloseTo(300)
    expect(by(null)).toBeCloseTo(100)
    expect(by('MED')).toBeCloseTo(200)
    expect(total(shares)).toBeCloseTo(600)
  })

  it('ignores carry-forward, credit and refund lines when spreading a payment', () => {
    const shares = attributeReceipts(
      [receipt('r1', 'i1', 100)],
      [{ receiptId: 'r1', invoiceId: 'i1', amount: 100 }],
      [],
      [
        { invoiceId: 'i1', serviceType: 'FOOD_ORDER', total: 100 },
        { invoiceId: 'i1', serviceType: 'CARRY_FORWARD', total: 900 },
        { invoiceId: 'i1', serviceType: 'CREDIT_FORWARD', total: 50 },
        { invoiceId: 'i1', serviceType: 'FOOD_PACKAGE', total: -40 },
      ],
    )
    expect(shares).toEqual([{ month: '2026-12', flow: 'FNB', amount: 100 }])
  })

  it('credits the older invoice for the part of a payment that settled its carried balance', () => {
    // i2 carries i1. A 700 payment on i2: 300 cleared i1's balance, 400 was for i2's own charges.
    const shares = attributeReceipts(
      [receipt('r1', 'i2', 700)],
      [
        { receiptId: 'r1', invoiceId: 'i2', amount: 700 },
        { receiptId: 'r1', invoiceId: 'i1', amount: 300 },
      ],
      [{ targetInvoiceId: 'i2', sourceInvoiceId: 'i1' }],
      [
        { invoiceId: 'i1', serviceType: 'FOOD_PACKAGE', total: 1000 },
        { invoiceId: 'i2', serviceType: 'LAB_TEST', total: 500 },
        { invoiceId: 'i2', serviceType: 'CARRY_FORWARD', total: 300 },
      ],
    )
    expect(total(shares.filter((s) => s.flow === 'FNB'))).toBeCloseTo(300)
    expect(total(shares.filter((s) => s.flow === 'MED'))).toBeCloseTo(400)
    expect(total(shares)).toBeCloseTo(700)
  })

  it('handles carries two levels deep without counting any money twice', () => {
    // i3 carries i2, which carried i1. 900 paid on i3: 200 to i1, 300 to i2's own, 400 to i3's own.
    const shares = attributeReceipts(
      [receipt('r1', 'i3', 900)],
      [
        { receiptId: 'r1', invoiceId: 'i3', amount: 900 },
        { receiptId: 'r1', invoiceId: 'i2', amount: 500 },
        { receiptId: 'r1', invoiceId: 'i1', amount: 200 },
      ],
      [
        { targetInvoiceId: 'i3', sourceInvoiceId: 'i2' },
        { targetInvoiceId: 'i2', sourceInvoiceId: 'i1' },
      ],
      [
        { invoiceId: 'i1', serviceType: 'FOOD_PACKAGE', total: 1 },
        { invoiceId: 'i2', serviceType: 'MAINTENANCE', total: 1 },
        { invoiceId: 'i3', serviceType: 'EVENT_FEE', total: 1 },
      ],
    )
    expect(total(shares.filter((s) => s.flow === 'FNB'))).toBeCloseTo(200)
    expect(total(shares.filter((s) => s.flow === 'RNM'))).toBeCloseTo(300)
    expect(total(shares.filter((s) => s.flow === 'EVT'))).toBeCloseTo(400)
    expect(total(shares)).toBeCloseTo(900)
  })

  it('credits General when the invoice has no service lines, and falls back to the invoice without allocations', () => {
    const shares = attributeReceipts([receipt('r1', 'i1', 250)], [], [], [])
    expect(shares).toEqual([{ month: '2026-12', flow: null, amount: 250 }])
  })
})

describe('buildAnalytics', () => {
  const names = new Map([
    ['food', 'Food & Beverage'],
    ['events', 'Events'],
  ])
  const sources = {
    added: [money('2026-11', 'food', 1000), money('2026-12', 'food', 500), money('2026-12', 'events', 200)],
    pettyCashExpense: [money('2026-12', 'food', 300), money('2026-12', null, 40)],
    vendorExpense: [money('2026-12', 'food', 100)],
    residentAdded: [money('2026-12', 'food', 800), money('2026-12', null, 60)],
  }

  it('totals the three measures per department, with the net and where the expense came from', () => {
    const result = buildAnalytics(sources, names)
    const food = result.departments.find((d) => d.key === 'food')
    expect(food).toMatchObject({
      label: 'Food & Beverage',
      added: 1500,
      expense: 400,
      residentAdded: 800,
      net: 1900,
      expenseSplit: { pettyCash: 300, vendor: 100 },
    })
    expect(result.totals).toEqual({ added: 1700, expense: 440, residentAdded: 860, net: 2120 })
  })

  it('lists General last and builds a month by month trend', () => {
    const result = buildAnalytics(sources, names)
    expect(result.departments.map((d) => d.key)).toEqual(['food', 'events', 'general'])
    expect(result.departments.at(-1)?.label).toBe('General')
    expect(result.trend).toEqual([
      { month: '2026-11', added: 1000, expense: 0, residentAdded: 0 },
      { month: '2026-12', added: 700, expense: 440, residentAdded: 860 },
    ])
  })

  it('narrows everything to one department, or to General', () => {
    const food = buildAnalytics(sources, names, 'food')
    expect(food.departments).toHaveLength(1)
    expect(food.totals).toEqual({ added: 1500, expense: 400, residentAdded: 800, net: 1900 })
    const general = buildAnalytics(sources, names, 'general')
    expect(general.totals).toEqual({ added: 0, expense: 40, residentAdded: 60, net: 20 })
  })

  it('is empty when there is nothing', () => {
    const result = buildAnalytics({ added: [], pettyCashExpense: [], vendorExpense: [], residentAdded: [] }, names)
    expect(result).toEqual({ totals: { added: 0, expense: 0, residentAdded: 0, net: 0 }, departments: [], trend: [] })
  })
})

describe('sumMoneyRows', () => {
  it('adds rows of the same month and department', () => {
    expect(sumMoneyRows([money('2026-12', 'a', 1), money('2026-12', 'a', 2), money('2026-12', null, 5)])).toEqual([
      money('2026-12', 'a', 3),
      money('2026-12', null, 5),
    ])
  })
})
