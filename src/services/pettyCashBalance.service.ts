import { col, fn, Op, type Transaction, type WhereOptions } from 'sequelize'
import { HttpError } from '../middlewares/error/http-error.js'
import { PettyCash, PettyCashCategory } from '../models/index.js'
import { PETTY_CASH_BALANCE_MODES, PettyCashType, type PettyCashAttributes } from '../models/pettyCash.model.js'
import { round2 } from './departmentBudget.service.js'

/** What each petty cash category holds, and the check that a payment does not take more than that. */

const toNumber = (value: unknown) => Number(value) || 0
const rupees = (value: number) =>
  `₹${value.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/**
 * The petty cash balance of one category (by id, or by the name entries were booked under):
 * every ADD, minus DEDUCTs paid in cash or UPI. Same rule as the summary.
 */
export async function getCategoryBalance(
  locationId: string,
  category: { categoryId?: string | null; categoryName?: string | null },
  transaction?: Transaction,
): Promise<number> {
  const match: WhereOptions<PettyCashAttributes>[] = []
  if (category.categoryId) match.push({ categoryId: category.categoryId })
  // Two departments can have a category of the same name ("Others"): only unlinked entries go by name.
  if (category.categoryName) {
    match.push({ category: category.categoryName, ...(category.categoryId ? { categoryId: null } : {}) })
  }
  if (match.length === 0) return 0

  const rows = await PettyCash.findAll({
    where: { locationId, isDeleted: false, [Op.or]: match },
    attributes: ['type', 'amount', 'paymentMode'],
    raw: true,
    ...(transaction ? { transaction } : {}),
  })

  let balance = 0
  for (const row of rows) {
    const amount = toNumber(row.amount)
    if (row.type === PettyCashType.ADD) balance += amount
    else if (PETTY_CASH_BALANCE_MODES.includes(row.paymentMode)) balance -= amount
  }
  return round2(balance)
}

interface BalanceRow {
  categoryId: string | null
  category: string | null
  type: string
  paymentMode: string
  amount: unknown
}

/** The balance of every given category, by id. Same rule as `getCategoryBalance`, in one query. */
export async function getCategoryBalances(
  locationId: string,
  categories: Array<{ id: string; name: string }>,
): Promise<Map<string, number>> {
  const rows = (await PettyCash.findAll({
    where: { locationId, isDeleted: false },
    attributes: ['categoryId', 'category', 'type', 'paymentMode', [fn('SUM', col('amount')), 'amount']],
    group: ['categoryId', 'category', 'type', 'paymentMode'],
    raw: true,
  })) as unknown as BalanceRow[]
  const sameText = (a: string | null, b: string) => a?.trim().toLowerCase() === b.trim().toLowerCase()
  return new Map(
    categories.map((c) => [
      c.id,
      round2(
        rows
          .filter((r) => (r.categoryId ? r.categoryId === c.id : sameText(r.category, c.name)))
          .reduce((sum, r) => {
            if (r.type === PettyCashType.ADD) return sum + toNumber(r.amount)
            return (PETTY_CASH_BALANCE_MODES as readonly string[]).includes(r.paymentMode)
              ? sum - toNumber(r.amount)
              : sum
          }, 0),
      ),
    ]),
  )
}

/** Money about to leave one category. */
export interface CashShare {
  id: string | null
  name: string
  allocatedAmount: number
}

/**
 * Refuses a payment that takes more than a category holds. The categories stay locked until the
 * transaction ends, so two payments cannot both spend the same money; the transaction must be READ
 * COMMITTED, so the balance is read as it is once the lock is ours.
 */
export async function assertCashCovers(
  locationId: string,
  shares: CashShare[],
  transaction: Transaction,
): Promise<void> {
  const taking = shares.filter((s) => s.allocatedAmount > 0)
  const ids = [...new Set(taking.map((s) => s.id).filter((id): id is string => !!id))].sort()
  if (ids.length > 0) {
    // In id order, so two split payments cannot wait on each other.
    await PettyCashCategory.findAll({
      where: { id: { [Op.in]: ids } },
      attributes: ['id'],
      order: [['id', 'ASC']],
      lock: transaction.LOCK.UPDATE,
      transaction,
    })
  }
  for (const share of taking) {
    const available = await getCategoryBalance(
      locationId,
      { categoryId: share.id, categoryName: share.name },
      transaction,
    )
    if (round2(share.allocatedAmount) > available) {
      throw new HttpError(
        409,
        `Not enough petty cash in ${share.name}. Available: ${rupees(available)}, needed: ${rupees(share.allocatedAmount)}. Add money to it or choose another category.`,
      )
    }
  }
}
