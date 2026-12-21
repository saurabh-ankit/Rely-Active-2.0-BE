import { describe, expect, it } from 'vitest'
import { allocateProportionally, splitByPercentage, splitEqually } from './pettyCashSplit.util.js'

const cats = [
  { id: 'a', name: 'Maintenance' },
  { id: 'b', name: 'Opex' },
  { id: 'c', name: 'Vendor' },
]
const total = (rows: Array<{ amount: number }>) => Math.round(rows.reduce((sum, r) => sum + r.amount * 100, 0))

describe('splitEqually', () => {
  it('gives the leftover paise to the first categories and adds up exactly', () => {
    const rows = splitEqually(100, cats)
    expect(rows.map((r) => r.amount)).toEqual([33.34, 33.33, 33.33])
    expect(total(rows)).toBe(10000)
  })

  it('splits evenly when it divides cleanly', () => {
    expect(splitEqually(90, cats).map((r) => r.amount)).toEqual([30, 30, 30])
  })
})

describe('splitByPercentage', () => {
  it('splits by percentage and adds up exactly', () => {
    const rows = splitByPercentage(1000, [
      { ...cats[0]!, percentage: 50 },
      { ...cats[1]!, percentage: 30 },
      { ...cats[2]!, percentage: 20 },
    ])
    expect(rows.map((r) => r.amount)).toEqual([500, 300, 200])
  })

  it('normalises percentages that do not total 100 and keeps the total exact', () => {
    const rows = splitByPercentage(100, [
      { ...cats[0]!, percentage: 1 },
      { ...cats[1]!, percentage: 1 },
      { ...cats[2]!, percentage: 1 },
    ])
    expect(total(rows)).toBe(10000)
  })

  it('ignores non-positive percentages and returns nothing when none are valid', () => {
    expect(splitByPercentage(100, [{ ...cats[0]!, percentage: 0 }])).toEqual([])
    const rows = splitByPercentage(100, [
      { ...cats[0]!, percentage: 0 },
      { ...cats[1]!, percentage: 100 },
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0]!.amount).toBe(100)
  })
})

describe('allocateProportionally', () => {
  it('shares the total by the weights and adds up exactly', () => {
    expect(allocateProportionally(120, [50, 50])).toEqual([60, 60])
    const shares = allocateProportionally(100, [1, 1, 1])
    expect(Math.round(shares.reduce((sum, v) => sum + v * 100, 0))).toBe(10000)
    expect(allocateProportionally(120, [75, 25])).toEqual([90, 30])
  })

  it('handles no weight and no rows', () => {
    expect(allocateProportionally(10, [])).toEqual([])
    expect(allocateProportionally(10, [0, 0])).toEqual([10, 0])
  })
})
