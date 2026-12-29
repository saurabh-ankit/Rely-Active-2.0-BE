import type { Transaction } from 'sequelize'
import { Op } from 'sequelize'
import { Department, PettyCashCategory } from '../models/index.js'
import type { ExpenseApprovalReason } from '../models/expenseApprovalRequest.model.js'
import { HttpError } from '../middlewares/error/http-error.js'
import { evaluateBudgetRules, findBudget, getDepartmentAvailable, round2 } from './departmentBudget.service.js'
import { assertCashCovers, type CashShare } from './pettyCashBalance.service.js'
import { isUserSuperAdmin } from './superAdmin.service.js'

/**
 * The checks inside every expense write path (petty cash, vendor expenses, PO, asset service and
 * outsourced staff payments), the same for all of them (`checkSpend`):
 * - money taken from petty cash must be there, or the payment is refused;
 * - more than the department's per-expense limit needs approval, from petty cash or the bank.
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
 * Throws ApprovalRequiredError when the expense is over a department's per-expense limit. Super Admins
 * and approved requests (`bypass`) are never held. Departments with no budget are not checked.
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
  if (input.userId && (await isUserSuperAdmin(input.userId, input.transaction))) return

  const violations: BudgetViolation[] = []
  for (const [departmentId, amount] of totals) {
    const budget = await findBudget(departmentId, input.locationId, input.transaction)
    const reasons = evaluateBudgetRules(budget, amount)
    if (!budget || reasons.length === 0) continue
    violations.push({
      departmentId,
      departmentName: '',
      amount,
      reasons,
      limit: budget.expenseLimit,
      // For the approver to see; it is not part of the rule.
      available: await getDepartmentAvailable(departmentId, input.locationId, input.transaction),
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

/**
 * Every check on money about to be paid, whatever it pays for. Run it before writing anything, inside a
 * READ COMMITTED transaction. An approved request (`bypass`) still needs the cash to be there.
 */
export async function checkSpend(input: {
  locationId: string
  userId: string | null
  /** The categories the money is booked to, with what each one pays. */
  splits: CashShare[]
  /** True when the money leaves petty cash (paid from it in cash or UPI). */
  takesCash: boolean
  transaction: Transaction
  bypass?: ApprovalBypass | undefined
}): Promise<void> {
  const { locationId, userId, splits, transaction, bypass } = input
  let held: ApprovalRequiredError | null = null
  try {
    await enforceBudget({
      locationId,
      userId,
      bypass,
      transaction,
      items: await itemsFromCategorySplits(splits, transaction),
    })
  } catch (error) {
    if (!(error instanceof ApprovalRequiredError)) throw error
    held = error
  }
  // A payment with no money behind it is refused right away: nobody should be asked to approve it.
  if (input.takesCash) await assertCashCovers(locationId, splits, transaction)
  if (held) throw held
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
 * An expense that was already recorded is being edited: once raised, its whole new amount is checked against
 * the limit, so an entry cannot be raised past it step by step (a lower amount needs no check). An edit
 * cannot be held for approval (there is nothing to replay), so one that needs approval is refused and
 * the user is asked to record the extra amount as a new expense, which can be sent for approval.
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
    if (round2(amount - (before.get(departmentId) ?? 0)) > 0) increases.push({ departmentId, amount })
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
        `This change takes ${first?.departmentName ?? 'the department'} over its spending limit. ` +
          'Record a payment with Pay, or a new expense, so it can be sent for approval.',
      )
    }
    throw error
  }
}
