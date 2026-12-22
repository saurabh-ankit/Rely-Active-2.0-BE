import { QueryTypes, type Transaction } from 'sequelize'
import sequelize from '../config/db/index.js'
import { Department, DepartmentBudget, Property, User, UserDetail } from '../models/index.js'
import { PETTY_CASH_BALANCE_MODES, PettyCashType } from '../models/pettyCash.model.js'
import { ExpenseApprovalReason } from '../models/expenseApprovalRequest.model.js'
import { HttpError } from '../middlewares/error/http-error.js'

export const round2 = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100

const toNumber = (value: unknown): number => {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

/**
 * A department's spending rules at one property. What the department has available is not stored here:
 * it is the department's petty cash balance (see `getDepartmentAvailable`).
 */
export interface BudgetSnapshot {
  id: string
  departmentId: string
  locationId: string
  /** The largest single expense that needs no approval; null = no limit. */
  expenseLimit: number | null
  isActive: boolean
}

const toSnapshot = (row: DepartmentBudget): BudgetSnapshot => ({
  id: row.id,
  departmentId: row.departmentId,
  locationId: row.locationId,
  expenseLimit: row.expenseLimit == null ? null : toNumber(row.expenseLimit),
  isActive: !!row.isActive,
})

/**
 * Why an expense of `amount` needs approval (none = it goes straight through). No budget (or a switched-off
 * one) is not checked. Pure, so the rule is easy to test.
 */
export function evaluateBudgetRules(
  budget: Pick<BudgetSnapshot, 'expenseLimit' | 'isActive'> | null,
  amount: number,
  available: number,
): ExpenseApprovalReason[] {
  if (!budget || !budget.isActive) return []
  const spend = round2(amount)
  if (spend <= 0) return []
  const reasons: ExpenseApprovalReason[] = []
  if (budget.expenseLimit != null && spend > round2(budget.expenseLimit)) {
    reasons.push(ExpenseApprovalReason.LIMIT_EXCEEDED)
  }
  if (spend > round2(available)) reasons.push(ExpenseApprovalReason.BUDGET_EXCEEDED)
  return reasons
}

// ── Available amount: the department's petty cash balance ────────────────────

interface BalanceRow {
  departmentId?: string
  type: string
  total: string | number | null
}

/** Money added minus spends paid in cash or UPI: the same rule as "Balance by department". */
function balanceOf(rows: BalanceRow[]): number {
  let balance = 0
  for (const row of rows) balance += (row.type === PettyCashType.ADD ? 1 : -1) * toNumber(row.total)
  return round2(balance)
}

const MODES = [...PETTY_CASH_BALANCE_MODES]

/**
 * What a department has available at a property right now: its petty cash balance. Inside an expense's
 * transaction it reads the latest committed rows and holds them, so two expenses cannot both count the same money.
 */
export async function getDepartmentAvailable(
  departmentId: string,
  locationId: string,
  transaction?: Transaction,
): Promise<number> {
  const rows = await sequelize.query<BalanceRow>(
    `SELECT type, SUM(amount) AS total FROM petty_cash
      WHERE locationId = :locationId AND departmentId = :departmentId AND isDeleted = 0
        AND (type = 'ADD' OR paymentMode IN (:modes))
      GROUP BY type${transaction ? ' LOCK IN SHARE MODE' : ''}`,
    {
      replacements: { locationId, departmentId, modes: MODES },
      type: QueryTypes.SELECT,
      ...(transaction && { transaction }),
    },
  )
  return balanceOf(rows)
}

/** The available amount of every department that has petty cash entries at a property. */
export async function getAvailableByDepartment(locationId: string): Promise<Map<string, number>> {
  const rows = await sequelize.query<BalanceRow & { departmentId: string }>(
    `SELECT departmentId, type, SUM(amount) AS total FROM petty_cash
      WHERE locationId = :locationId AND departmentId IS NOT NULL AND isDeleted = 0
        AND (type = 'ADD' OR paymentMode IN (:modes))
      GROUP BY departmentId, type`,
    { replacements: { locationId, modes: MODES }, type: QueryTypes.SELECT },
  )
  const byDepartment = new Map<string, BalanceRow[]>()
  for (const row of rows) byDepartment.set(row.departmentId, [...(byDepartment.get(row.departmentId) ?? []), row])
  return new Map([...byDepartment].map(([id, list]) => [id, balanceOf(list)]))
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

/** The budget, locked until the caller's transaction ends, so two expenses of a department are checked one at a time. */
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

/** Every department's rules at a property, each with what the department has available (for the Departments table). */
export async function listBudgetsAtLocation(
  locationId: string,
): Promise<Array<BudgetSnapshot & { availableAmount: number }>> {
  const [rows, available] = await Promise.all([
    DepartmentBudget.findAll({ where: { locationId } }),
    getAvailableByDepartment(locationId),
  ])
  return rows.map((row) => ({ ...toSnapshot(row), availableAmount: available.get(row.departmentId) ?? 0 }))
}

async function assertDepartmentAndLocation(departmentId: string, locationId: string): Promise<void> {
  const [department, property] = await Promise.all([
    Department.findByPk(departmentId, { attributes: ['id'] }),
    Property.findByPk(locationId, { attributes: ['id'] }),
  ])
  if (!department) throw new HttpError(404, 'Department not found')
  if (!property) throw new HttpError(404, 'Property not found')
}

/** The budget row, locked for the rest of the transaction; created (no limit) when the department has none yet. */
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
      { departmentId, locationId, expenseLimit: null, createdBy: userId, updatedBy: userId },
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

/** Sets the per-expense limit (null = no limit). Creates the budget if the department has none yet. */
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

const fullName = (first?: string | null, last?: string | null) => `${first ?? ''} ${last ?? ''}`.trim()

/** People's display names (full name, else username), by id. Ids that are empty or unknown are left out. */
export async function loadUserNames(ids: Array<string | null | undefined>): Promise<Map<string, string | null>> {
  const userIds = [...new Set(ids.filter((id): id is string => !!id))]
  if (userIds.length === 0) return new Map()
  const users = await User.findAll({
    where: { id: userIds },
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
