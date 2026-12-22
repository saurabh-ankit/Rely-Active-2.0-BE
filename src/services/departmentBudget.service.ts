import { Op, type Transaction } from 'sequelize'
import sequelize from '../config/db/index.js'
import {
  Department,
  DepartmentBudget,
  DepartmentBudgetTransaction,
  Property,
  User,
  UserDetail,
} from '../models/index.js'
import { BudgetTransactionType, ExpenseSourceType } from '../models/departmentBudgetTransaction.model.js'
import { ExpenseApprovalReason } from '../models/expenseApprovalRequest.model.js'
import { HttpError } from '../middlewares/error/http-error.js'

export const round2 = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100

const toNumber = (value: unknown): number => {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

/** A department's budget at one property, as the screens and the approval check read it. */
export interface BudgetSnapshot {
  id: string
  departmentId: string
  locationId: string
  /** The largest single expense that needs no approval; null = no limit. */
  expenseLimit: number | null
  availableAmount: number
  isActive: boolean
}

const toSnapshot = (row: DepartmentBudget): BudgetSnapshot => ({
  id: row.id,
  departmentId: row.departmentId,
  locationId: row.locationId,
  expenseLimit: row.expenseLimit == null ? null : toNumber(row.expenseLimit),
  availableAmount: round2(toNumber(row.availableAmount)),
  isActive: !!row.isActive,
})

/**
 * Why an expense of `amount` needs approval against a budget (none = it goes straight through).
 * No budget (or a switched-off one) is not checked. Pure, so the rule is easy to test.
 */
export function evaluateBudgetRules(
  budget: Pick<BudgetSnapshot, 'expenseLimit' | 'availableAmount' | 'isActive'> | null,
  amount: number,
): ExpenseApprovalReason[] {
  if (!budget || !budget.isActive) return []
  const spend = round2(amount)
  if (spend <= 0) return []
  const reasons: ExpenseApprovalReason[] = []
  if (budget.expenseLimit != null && spend > round2(budget.expenseLimit)) {
    reasons.push(ExpenseApprovalReason.LIMIT_EXCEEDED)
  }
  if (spend > round2(budget.availableAmount)) reasons.push(ExpenseApprovalReason.BUDGET_EXCEEDED)
  return reasons
}

// ── Reading ──────────────────────────────────────────────────────────────────

export async function findBudget(
  departmentId: string,
  locationId: string,
  transaction?: Transaction,
): Promise<BudgetSnapshot | null> {
  const row = await DepartmentBudget.findOne({
    where: { departmentId, locationId },
    ...(transaction && { transaction }),
  })
  return row ? toSnapshot(row) : null
}

/** The budget, locked until the caller's transaction ends, so two expenses cannot both spend the same money. */
export async function findBudgetForUpdate(
  departmentId: string,
  locationId: string,
  transaction: Transaction,
): Promise<BudgetSnapshot | null> {
  const row = await DepartmentBudget.findOne({
    where: { departmentId, locationId },
    lock: transaction.LOCK.UPDATE,
    transaction,
  })
  return row ? toSnapshot(row) : null
}

/** Every budget at a property (for the Departments table). */
export async function listBudgetsAtLocation(locationId: string): Promise<BudgetSnapshot[]> {
  const rows = await DepartmentBudget.findAll({ where: { locationId } })
  return rows.map(toSnapshot)
}

async function assertDepartmentAndLocation(departmentId: string, locationId: string): Promise<void> {
  const [department, property] = await Promise.all([
    Department.findByPk(departmentId, { attributes: ['id'] }),
    Property.findByPk(locationId, { attributes: ['id'] }),
  ])
  if (!department) throw new HttpError(404, 'Department not found')
  if (!property) throw new HttpError(404, 'Property not found')
}

/** The budget row, locked for the rest of the transaction; created (empty) when the department has none yet. */
async function lockOrCreateBudget(
  departmentId: string,
  locationId: string,
  userId: string | null,
  transaction: Transaction,
): Promise<DepartmentBudget> {
  const existing = await DepartmentBudget.findOne({
    where: { departmentId, locationId },
    lock: transaction.LOCK.UPDATE,
    transaction,
  })
  if (existing) return existing
  try {
    return await DepartmentBudget.create(
      { departmentId, locationId, expenseLimit: null, availableAmount: 0, createdBy: userId, updatedBy: userId },
      { transaction },
    )
  } catch (err) {
    // Two people opened the same budget at once: the other one created it first.
    if ((err as { name?: string })?.name !== 'SequelizeUniqueConstraintError') throw err
    const created = await DepartmentBudget.findOne({
      where: { departmentId, locationId },
      lock: transaction.LOCK.UPDATE,
      transaction,
    })
    if (!created) throw err
    return created
  }
}

// ── Manage Budget ────────────────────────────────────────────────────────────

/** Sets the per-expense limit (null = no limit). Creates the budget (with nothing available) if needed. */
export async function saveBudgetSettings(input: {
  departmentId: string
  locationId: string
  expenseLimit: number | null
  isActive?: boolean | undefined
  userId: string | null
}): Promise<BudgetSnapshot> {
  await assertDepartmentAndLocation(input.departmentId, input.locationId)
  return sequelize.transaction(async (transaction) => {
    const budget = await lockOrCreateBudget(input.departmentId, input.locationId, input.userId, transaction)
    await budget.update(
      {
        expenseLimit: input.expenseLimit,
        ...(input.isActive !== undefined && { isActive: input.isActive }),
        updatedBy: input.userId,
      },
      { transaction },
    )
    return toSnapshot(budget)
  })
}

export type FundsKind = 'TOP_UP' | 'ADJUSTMENT'

/**
 * Money added to the department (TOP_UP, positive) or a correction (ADJUSTMENT, positive or negative).
 * Writes the ledger row and the new available amount together.
 */
export async function changeFunds(input: {
  departmentId: string
  locationId: string
  kind: FundsKind
  amount: number
  note: string | null
  userId: string | null
}): Promise<BudgetSnapshot> {
  const amount = round2(input.amount)
  if (!amount) throw new HttpError(400, 'Amount cannot be zero')
  if (input.kind === 'TOP_UP' && amount < 0) throw new HttpError(400, 'Money to add must be more than zero')
  await assertDepartmentAndLocation(input.departmentId, input.locationId)

  return sequelize.transaction(async (transaction) => {
    const budget = await lockOrCreateBudget(input.departmentId, input.locationId, input.userId, transaction)
    const balanceAfter = round2(toNumber(budget.availableAmount) + amount)
    await DepartmentBudgetTransaction.create(
      {
        budgetId: budget.id,
        type: input.kind === 'TOP_UP' ? BudgetTransactionType.TOP_UP : BudgetTransactionType.ADJUSTMENT,
        amount,
        balanceAfter,
        note: input.note,
        createdBy: input.userId,
        updatedBy: input.userId,
      },
      { transaction },
    )
    await budget.update({ availableAmount: balanceAfter, updatedBy: input.userId }, { transaction })
    return toSnapshot(budget)
  })
}

export interface BudgetTransactionView {
  id: string
  type: string
  amount: number
  balanceAfter: number
  sourceType: string | null
  sourceId: string | null
  requestId: string | null
  note: string | null
  createdAt: Date
  createdByName: string | null
}

const fullName = (first?: string | null, last?: string | null) => `${first ?? ''} ${last ?? ''}`.trim()

/** People's display names (full name, else username), by id. Ids that are empty or unknown are left out. */
export async function loadUserNames(ids: Array<string | null | undefined>): Promise<Map<string, string | null>> {
  const userIds = [...new Set(ids.filter((id): id is string => !!id))]
  if (userIds.length === 0) return new Map()
  const users = await User.findAll({
    where: { id: { [Op.in]: userIds } },
    attributes: ['id', 'username'],
    include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'] }],
  })
  return new Map(
    users.map((u) => {
      const profile = (u as User & { profile?: UserDetail | null }).profile
      return [u.id, fullName(profile?.firstName, profile?.lastName) || u.username || null] as const
    }),
  )
}

/** The ledger of a department's budget at a property, newest first. */
export async function listBudgetTransactions(departmentId: string, locationId: string, page: number, limit: number) {
  const budget = await DepartmentBudget.findOne({ where: { departmentId, locationId }, attributes: ['id'] })
  if (!budget) {
    return {
      items: [] as BudgetTransactionView[],
      pagination: { total: 0, page, limit, totalPages: 1, hasMore: false },
    }
  }
  const { rows, count } = await DepartmentBudgetTransaction.findAndCountAll({
    where: { budgetId: budget.id },
    order: [
      ['createdAt', 'DESC'],
      ['id', 'DESC'],
    ],
    limit,
    offset: (page - 1) * limit,
  })
  const names = await loadUserNames(rows.map((r) => r.createdBy))
  const items = rows.map<BudgetTransactionView>((r) => ({
    id: r.id,
    type: r.type,
    amount: toNumber(r.amount),
    balanceAfter: toNumber(r.balanceAfter),
    sourceType: r.sourceType,
    sourceId: r.sourceId,
    requestId: r.requestId,
    note: r.note,
    createdAt: r.createdAt,
    createdByName: r.createdBy ? (names.get(r.createdBy) ?? null) : null,
  }))
  const totalPages = Math.max(1, Math.ceil(count / limit))
  return { items, pagination: { total: count, page, limit, totalPages, hasMore: page < totalPages } }
}

// ── Spending: used by the expense write paths ────────────────────────────────

export interface ExpenseSource {
  sourceType: ExpenseSourceType
  sourceId: string
}

/**
 * Takes an expense out of the department's budget, inside the caller's transaction. Does nothing when
 * the department has no budget, and does nothing twice for the same source, so an expense can never be
 * deducted two times (e.g. a vendor payment and the petty cash row it creates).
 */
export async function debitExpense(input: {
  departmentId: string
  locationId: string
  amount: number
  source: ExpenseSource
  requestId?: string | null
  note?: string | null
  userId: string | null
  transaction: Transaction
}): Promise<BudgetSnapshot | null> {
  const { transaction } = input
  const amount = round2(input.amount)
  if (amount <= 0) return null

  const budget = await DepartmentBudget.findOne({
    where: { departmentId: input.departmentId, locationId: input.locationId },
    lock: transaction.LOCK.UPDATE,
    transaction,
  })
  if (!budget || !budget.isActive) return null

  const already = await DepartmentBudgetTransaction.count({
    where: {
      budgetId: budget.id,
      sourceType: input.source.sourceType,
      sourceId: input.source.sourceId,
      type: BudgetTransactionType.EXPENSE,
    },
    transaction,
  })
  if (already > 0) return toSnapshot(budget)

  const balanceAfter = round2(toNumber(budget.availableAmount) - amount)
  await DepartmentBudgetTransaction.create(
    {
      budgetId: budget.id,
      type: BudgetTransactionType.EXPENSE,
      amount: -amount,
      balanceAfter,
      sourceType: input.source.sourceType,
      sourceId: input.source.sourceId,
      requestId: input.requestId ?? null,
      note: input.note ?? null,
      createdBy: input.userId,
      updatedBy: input.userId,
    },
    { transaction },
  )
  await budget.update({ availableAmount: balanceAfter, updatedBy: input.userId }, { transaction })
  return toSnapshot(budget)
}

/**
 * Gives back what an expense took from the department (the expense was deleted or voided), once.
 * Does nothing when the expense never touched a budget or was already given back.
 */
export async function reverseExpense(input: {
  source: ExpenseSource
  note?: string | null
  userId: string | null
  transaction: Transaction
}): Promise<BudgetSnapshot | null> {
  const { transaction, source } = input
  const spent = await DepartmentBudgetTransaction.findAll({
    where: { sourceType: source.sourceType, sourceId: source.sourceId, type: BudgetTransactionType.EXPENSE },
    transaction,
  })
  if (spent.length === 0) return null

  let latest: BudgetSnapshot | null = null
  for (const debit of spent) {
    const budget = await DepartmentBudget.findByPk(debit.budgetId, { lock: transaction.LOCK.UPDATE, transaction })
    if (!budget) continue
    const reversed = await DepartmentBudgetTransaction.count({
      where: {
        budgetId: budget.id,
        sourceType: source.sourceType,
        sourceId: source.sourceId,
        type: BudgetTransactionType.REVERSAL,
      },
      transaction,
    })
    if (reversed > 0) continue
    const give = round2(Math.abs(toNumber(debit.amount)))
    const balanceAfter = round2(toNumber(budget.availableAmount) + give)
    await DepartmentBudgetTransaction.create(
      {
        budgetId: budget.id,
        type: BudgetTransactionType.REVERSAL,
        amount: give,
        balanceAfter,
        sourceType: source.sourceType,
        sourceId: source.sourceId,
        requestId: debit.requestId,
        note: input.note ?? 'Expense removed',
        createdBy: input.userId,
        updatedBy: input.userId,
      },
      { transaction },
    )
    await budget.update({ availableAmount: balanceAfter, updatedBy: input.userId }, { transaction })
    latest = toSnapshot(budget)
  }
  return latest
}

/**
 * An expense was edited: moves what it took from the department by `delta` (positive = it now costs
 * more). The expense's ledger row is updated in place, so deleting it later gives back the edited amount.
 * An expense that never took anything (it predates the budget) is only charged for an increase.
 */
export async function applyExpenseDelta(input: {
  departmentId: string
  locationId: string
  delta: number
  source: ExpenseSource
  note?: string | null
  userId: string | null
  transaction: Transaction
}): Promise<void> {
  const { transaction } = input
  const delta = round2(input.delta)
  if (delta === 0) return

  const budget = await DepartmentBudget.findOne({
    where: { departmentId: input.departmentId, locationId: input.locationId },
    lock: transaction.LOCK.UPDATE,
    transaction,
  })
  if (!budget || !budget.isActive) return

  const row = await DepartmentBudgetTransaction.findOne({
    where: {
      budgetId: budget.id,
      sourceType: input.source.sourceType,
      sourceId: input.source.sourceId,
      type: BudgetTransactionType.EXPENSE,
    },
    transaction,
  })
  if (!row) {
    if (delta > 0) await debitExpense({ ...input, amount: delta })
    return
  }
  const reversed = await DepartmentBudgetTransaction.count({
    where: {
      budgetId: budget.id,
      sourceType: input.source.sourceType,
      sourceId: input.source.sourceId,
      type: BudgetTransactionType.REVERSAL,
    },
    transaction,
  })
  if (reversed > 0) return

  const before = round2(Math.abs(toNumber(row.amount)))
  const after = round2(Math.max(0, before + delta))
  const change = round2(after - before)
  if (change === 0) return
  const balanceAfter = round2(toNumber(budget.availableAmount) - change)
  await row.update(
    {
      amount: -after,
      balanceAfter,
      note: input.note ?? `Edited: ₹${before.toFixed(2)} → ₹${after.toFixed(2)}`,
      updatedBy: input.userId,
    },
    { transaction },
  )
  await budget.update({ availableAmount: balanceAfter, updatedBy: input.userId }, { transaction })
}

/** Whether an expense has ever been deducted from a department budget. */
export async function hasExpenseRecord(source: ExpenseSource, transaction: Transaction): Promise<boolean> {
  const count = await DepartmentBudgetTransaction.count({
    where: { sourceType: source.sourceType, sourceId: source.sourceId, type: BudgetTransactionType.EXPENSE },
    transaction,
  })
  return count > 0
}
