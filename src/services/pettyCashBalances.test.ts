import { describe, expect, it } from 'vitest'
import { groupByDepartment, paginate, totalsFromRows, type BalanceRow } from './pettyCashBalances.js'

const MODES = ['CASH', 'UPI']
const row = (
  type: string,
  category: string,
  departmentId: string | null,
  amount: number,
  paymentMode = 'CASH',
  entries = 1,
): BalanceRow => ({ type, category, departmentId, paymentMode, amount, entries })

describe('totalsFromRows', () => {
  it('adds money, deducts only cash or UPI spends, and records other modes without touching the balance', () => {
    const { totals, categories } = totalsFromRows(
      [
        row('ADD', 'Fuel', 'd1', 1000, 'CASH', 2),
        row('DEDUCT', 'Fuel', 'd1', 300, 'CASH', 3),
        row('DEDUCT', 'Fuel', 'd1', 200, 'NET_BANKING', 1),
      ],
      MODES,
    )
    expect(totals).toMatchObject({
      totalEntries: 6,
      totalAddedEntries: 2,
      totalDeductedEntries: 4,
      totalAdded: 1000,
      totalDeducted: 300,
      totalNonPettyCashRecorded: 200,
    })
    expect(categories).toHaveLength(1)
    expect(categories[0]).toMatchObject({ totalAdded: 1000, totalDeducted: 300, balance: 700 })
  })
})

describe('groupByDepartment', () => {
  const names = new Map([
    ['d1', 'Food'],
    ['d2', 'Admin'],
  ])
  const categories = totalsFromRows(
    [
      row('ADD', 'Kitchen', 'd1', 4000),
      row('ADD', 'Snacks', 'd1', 1000),
      row('DEDUCT', 'Kitchen', 'd1', 500),
      row('ADD', 'Stationery', 'd2', 9000),
      row('ADD', 'Misc', null, 99999),
    ],
    MODES,
  ).categories

  it('totals each department, lists the most funded first and puts General last', () => {
    const groups = groupByDepartment(categories, names)
    expect(groups.map((g) => g.label)).toEqual(['Admin', 'Food', 'General'])
    const food = groups[1]!
    expect(food).toMatchObject({ key: 'd1', totalAdded: 5000, totalDeducted: 500, balance: 4500 })
    expect(food.categories.map((c) => c.category)).toEqual(['Kitchen', 'Snacks'])
    expect(groups[2]).toMatchObject({ key: 'general', label: 'General' })
  })
})

describe('paginate', () => {
  const all = Array.from({ length: 11 }, (_, i) => i + 1)
  it('slices a page and says whether more follow', () => {
    expect(paginate(all, 1, 5)).toEqual({
      items: [1, 2, 3, 4, 5],
      pagination: { total: 11, page: 1, limit: 5, totalPages: 3, hasMore: true },
    })
    expect(paginate(all, 3, 5)).toMatchObject({ items: [11], pagination: { hasMore: false } })
  })
  it('gives an empty page past the end, and for nothing at all', () => {
    expect(paginate(all, 9, 5).items).toEqual([])
    expect(paginate([], 1, 10).pagination).toMatchObject({ total: 0, totalPages: 1, hasMore: false })
  })
})
