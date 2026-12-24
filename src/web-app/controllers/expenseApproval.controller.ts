import type { Response } from 'express'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import { HttpError } from '../../middlewares/error/http-error.js'
import { approveRequest, getRequest, listRequests, rejectRequest } from '../../services/expenseApproval.service.js'
import { listBudgetsAtLocation } from '../../services/departmentBudget.service.js'
import type { ExpenseApprovalListQuery } from '../../validations/expenseApproval.validation.js'
import { ExpenseApprovalStatus } from '../../models/expenseApprovalRequest.model.js'

function sendError(res: Response, err: unknown, logLabel: string): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ success: false, message: err.message })
    return
  }
  console.error(logLabel, err)
  res.status(500).json({ success: false, message: err instanceof Error ? err.message : 'Unknown error' })
}

const requireUserId = (req: AuthenticatedRequest): string => {
  const userId = req.user?.id
  if (!userId) throw new HttpError(401, 'User not authenticated')
  return userId
}

/** GET /location/:locationId/expense-approvals?scope=mine|assigned|all&status= */
export async function listExpenseApprovals(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = requireUserId(req)
    const query = req.query as unknown as ExpenseApprovalListQuery
    const data = await listRequests(req.params.locationId as string, userId, {
      scope: query.scope,
      status: query.status as ExpenseApprovalStatus | undefined,
      search: query.search,
      from: query.from,
      to: query.to,
      page: query.page,
      limit: query.limit,
    })
    res.status(200).json({ success: true, data })
  } catch (err) {
    sendError(res, err, 'List Expense Approvals Error:')
  }
}

/** GET /location/:locationId/expense-approvals/:id */
export async function getExpenseApproval(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await getRequest(req.params.locationId as string, req.params.id as string, requireUserId(req))
    res.status(200).json({ success: true, data })
  } catch (err) {
    sendError(res, err, 'Get Expense Approval Error:')
  }
}

/** POST /location/:locationId/expense-approvals/:id/approve */
export async function approveExpense(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await approveRequest(req.params.locationId as string, req.params.id as string, requireUserId(req))
    res.status(200).json({ success: true, message: 'Expense approved and recorded', data })
  } catch (err) {
    sendError(res, err, 'Approve Expense Error:')
  }
}

/** POST /location/:locationId/expense-approvals/:id/reject { note } */
export async function rejectExpense(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const { note } = req.body as { note: string }
    const data = await rejectRequest(req.params.locationId as string, req.params.id as string, requireUserId(req), note)
    res.status(200).json({ success: true, message: 'Expense rejected', data })
  } catch (err) {
    sendError(res, err, 'Reject Expense Error:')
  }
}

/** GET /location/:locationId/expense-approvals/budgets: each department's limit and available amount, so a form can warn before it is sent. */
export async function listExpenseBudgets(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    requireUserId(req)
    const budgets = await listBudgetsAtLocation(req.params.locationId as string)
    res.status(200).json({
      success: true,
      data: budgets.map(({ departmentId, expenseLimit, availableAmount, isActive }) => ({
        departmentId,
        expenseLimit,
        availableAmount,
        isActive,
      })),
    })
  } catch (err) {
    sendError(res, err, 'List Expense Budgets Error:')
  }
}
