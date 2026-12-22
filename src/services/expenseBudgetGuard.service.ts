import type { Transaction } from 'sequelize'
import { Op } from 'sequelize'
import { Department, PettyCashCategory } from '../models/index.js'
import type { ExpenseApprovalReason } from '../models/expenseApprovalRequest.model.js'
import { HttpError } from '../middlewares/error/http-error.js'
import { evaluateBudgetRules, findBudgetForUpdate, getDepartmentAvailable, round2 } from './departmentBudget.service.js'
import { isUserSuperAdmin } from './superAdmin.service.js'

/**
 * The budget check that sits inside every expense write path (petty cash, vendor payments, PO and asset
 * service payments). It runs inside the write's own transaction, with the department's budget locked and its
 * petty cash balance read at that moment, so the amount it checks against is what the department really has.
 *
 * When an expense needs approval it throws ApprovalRequiredError: the write rolls back, nothing is
 * recorded, and `withApprovalGuard` (expenseApproval.service) turns the error into a request.
 *
 * This module does not import the write services (they import it), so there is no import cycle.
 */

/** One department's share of an expense; no department (General) is never checked. */
export interface ExpenseItem {
  departmentId: string | null | undefined
  amount: number
}

/** A department whose rules the expense breaks. */
export interface BudgetViolation {
  departmentId: string
  departmentName: string
  /** What this expense takes from the department. */
  amount: number
  reasons: ExpenseApprovalReason[]
  limit: number | null
  available: number
}

export class ApprovalRequiredError extends Error {
  constructor(public readonly violations: BudgetViolation[]) {
    super('This expense needs approval')
    this.name = 'ApprovalRequiredError'
  }
}

/**
 * Set while an approved request is replayed: the guard is skipped (the approver already said yes) and
 * `onCreated` runs inside the same transaction, so the request is only marked approved if the expense
 * really was recorded.
 */
export interface ApprovalBypass {
  requestId: string
  onCreated: (transaction: Transaction, created: { entityType: string; entityId: string }) => Promise<void>
}

/** The amounts per department, ignoring expenses with no department. */
function totalsByDepartment(items: ExpenseItem[]): Map<string, number> {
  const totals = new Map<string, number>()
  for (const item of items) {
    if (!item.departmentId || !(item.amount > 0)) continue
    totals.set(item.departmentId, round2((totals.get(item.departmentId) ?? 0) + item.amount))
  }
  return totals
}

/**
 * Throws ApprovalRequiredError when the expense is over a department's per-expense limit or available
 * budget. Super Admins and approved requests (`bypass`) are never held. Departments with no budget are
 * not checked.
 */
export async function enforceBudget(input: {
  locationId: string
  userId: string | null
  items: ExpenseItem[]
  transaction: Transaction
  bypass?: ApprovalBypass | undefined
}): Promise<void> {
  if (input.bypass) return
  const totals = totalsByDepartment(input.items)
  if (totals.size === 0) return
  if (input.userId && (await isUserSuperAdmin(input.userId))) return

  const violations: BudgetViolation[] = []
  // A fixed order, so two expenses locking the same budgets cannot wait on each other.
  for (const departmentId of [...totals.keys()].sort()) {
    const amount = totals.get(departmentId)!
    const budget = await findBudgetForUpdate(departmentId, input.locationId, input.transaction)
    if (!budget || !budget.isActive) continue
    // What the department has available is its petty cash balance, read now (and held) for this expense.
    const available = await getDepartmentAvailable(departmentId, input.locationId, input.transaction)
    const reasons = evaluateBudgetRules(budget, amount, available)
    if (reasons.length === 0) continue
    violations.push({
      departmentId,
      departmentName: '',
      amount,
      reasons,
      limit: budget.expenseLimit,
      available,
    })
  }
  if (violations.length === 0) return

  const names = await Department.findAll({
    where: { id: { [Op.in]: violations.map((v) => v.departmentId) } },
    attributes: ['id', 'name'],
    transaction: input.transaction,
  })
  const nameOf = new Map(names.map((d) => [d.id, d.name]))
  for (const v of violations) v.departmentName = nameOf.get(v.departmentId) ?? 'Department'
  throw new ApprovalRequiredError(violations)
}

/** Petty cash categories → their departments, for expenses split across categories. */
export async function itemsFromCategorySplits(
  splits: Array<{ id: string | null; allocatedAmount: number }>,
  transaction: Transaction,
): Promise<ExpenseItem[]> {
  const ids = [...new Set(splits.map((s) => s.id).filter((id): id is string => !!id))]
  if (ids.length === 0) return []
  const categories = await PettyCashCategory.findAll({
    where: { id: { [Op.in]: ids } },
    attributes: ['id', 'departmentId'],
    transaction,
  })
  const departmentOf = new Map(categories.map((c) => [c.id, c.departmentId]))
  return splits.map((s) => ({
    departmentId: s.id ? (departmentOf.get(s.id) ?? null) : null,
    amount: s.allocatedAmount,
  }))
}

/**
 * An expense that was already recorded is being edited: a higher amount is checked like a new expense of the
 * difference (a lower one needs no check). An edit cannot be held for approval (there is nothing to replay),
 * so one that needs approval is refused and the user is asked to record the extra amount as a new expense,
 * which can be sent for approval.
 */
export async function enforceEdit(input: {
  locationId: string
  userId: string | null
  previous: ExpenseItem[]
  next: ExpenseItem[]
  transaction: Transaction
}): Promise<void> {
  const before = totalsByDepartment(input.previous)
  const after = totalsByDepartment(input.next)
  const increases: ExpenseItem[] = []
  for (const [departmentId, amount] of after) {
    const more = round2(amount - (before.get(departmentId) ?? 0))
    if (more > 0) increases.push({ departmentId, amount: more })
  }
  if (increases.length === 0) return

  try {
    await enforceBudget({
      locationId: input.locationId,
      userId: input.userId,
      transaction: input.transaction,
      items: increases,
    })
  } catch (error) {
    if (error instanceof ApprovalRequiredError) {
      const first = error.violations[0]
      throw new HttpError(
        409,
        `This change takes ${first?.departmentName ?? 'the department'} over its expense limit or available budget. ` +
          'Record the extra amount as a new expense so it can be sent for approval.',
      )
    }
    throw error
  }
}
