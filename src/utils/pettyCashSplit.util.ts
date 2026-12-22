const round2 = (value: number) => parseFloat(value.toFixed(2))

interface SplitCategory {
  id: string
  name: string
}

export interface SplitRow extends SplitCategory {
  amount: number
  percentage: number | null
}

/** Equal shares; the leftover paise go to the first categories so the rows add up to the amount. */
export function splitEqually(amount: number, categories: SplitCategory[]): SplitRow[] {
  const totalPaise = Math.round(amount * 100)
  const equalPaise = Math.floor(totalPaise / categories.length)
  const remainder = totalPaise - equalPaise * categories.length
  return categories.map((category, index) => ({
    ...category,
    amount: round2((equalPaise + (index < remainder ? 1 : 0)) / 100),
    percentage: null,
  }))
}

/** Shares by the given percentages (any total; they are normalised). Largest remainders get the spare paise. */
export function splitByPercentage(
  amount: number,
  categories: Array<SplitCategory & { percentage: number }>,
): SplitRow[] {
  const totalPaise = Math.round(amount * 100)
  const valid = categories.filter((c) => Number.isFinite(c.percentage) && c.percentage > 0)
  const totalPercentage = valid.reduce((sum, c) => sum + c.percentage, 0)
  if (!valid.length || totalPercentage <= 0) return []

  const rows = valid.map((c) => {
    const exact = (totalPaise * c.percentage) / totalPercentage
    const paise = Math.floor(exact)
    return { ...c, paise, fraction: exact - paise }
  })
  let remainder = totalPaise - rows.reduce((sum, r) => sum + r.paise, 0)
  const byFraction = rows.slice().sort((a, b) => b.fraction - a.fraction)
  for (let i = 0; remainder > 0 && byFraction.length > 0; i += 1, remainder -= 1) {
    byFraction[i % byFraction.length]!.paise += 1
  }
  return rows.map((r) => ({ id: r.id, name: r.name, percentage: r.percentage, amount: round2(r.paise / 100) }))
}

/**
 * Shares `total` in proportion to `weights` (e.g. the split rows' amounts), to the paise, so the shares
 * add up to exactly `total`. Used to spread a resident's bill price over the rows of a split entry.
 */
export function allocateProportionally(total: number, weights: number[]): number[] {
  const totalPaise = Math.round(total * 100)
  const weightSum = weights.reduce((sum, w) => sum + w, 0)
  if (!weights.length) return []
  if (weightSum <= 0) return weights.map((_, i) => (i === 0 ? round2(totalPaise / 100) : 0))

  const rows = weights.map((w) => {
    const exact = (totalPaise * w) / weightSum
    const paise = Math.floor(exact)
    return { paise, fraction: exact - paise }
  })
  let remainder = totalPaise - rows.reduce((sum, r) => sum + r.paise, 0)
  const order = rows.map((_, i) => i).sort((a, b) => rows[b]!.fraction - rows[a]!.fraction)
  for (let i = 0; remainder > 0; i += 1, remainder -= 1) rows[order[i % order.length]!]!.paise += 1
  return rows.map((r) => round2(r.paise / 100))
}
