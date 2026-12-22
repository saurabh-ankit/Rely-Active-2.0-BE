import type { Response } from 'express'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import { HttpError } from '../../middlewares/error/http-error.js'
import {
  changeFunds,
  findBudget,
  listBudgetsAtLocation,
  listBudgetTransactions,
  saveBudgetSettings,
} from '../../services/departmentBudget.service.js'
import type {
  ChangeDepartmentFundsInput,
  SaveDepartmentBudgetInput,
} from '../../validations/departmentBudget.validation.js'

function sendError(res: Response, err: unknown, logLabel: string): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ success: false, message: err.message })
    return
  }
  console.error(logLabel, err)
  res.status(500).json({ success: false, message: err instanceof Error ? err.message : 'Unknown error' })
}

const departmentIdOf = (req: AuthenticatedRequest) => String(req.params.id)

/** The budget as the Manage Budget dialog shows it: nothing set yet reads as no limit and 0 available. */
const view = (budget: Awaited<ReturnType<typeof findBudget>>, departmentId: string, locationId: string) => ({
  departmentId,
  locationId,
  exists: !!budget,
  expenseLimit: budget?.expenseLimit ?? null,
  availableAmount: budget?.availableAmount ?? 0,
  isActive: budget?.isActive ?? true,
})

/** GET /departments/budgets?locationId=: every department's budget at a property (for the table). */
export async function getLocationBudgets(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const locationId = String(req.query.locationId)
    const budgets = await listBudgetsAtLocation(locationId)
    res.status(200).json({ success: true, data: budgets })
  } catch (err) {
    sendError(res, err, 'getLocationBudgets error:')
  }
}

/** GET /departments/:id/budget?locationId= */
export async function getDepartmentBudget(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const departmentId = departmentIdOf(req)
    const locationId = String(req.query.locationId)
    res
      .status(200)
      .json({ success: true, data: view(await findBudget(departmentId, locationId), departmentId, locationId) })
  } catch (err) {
    sendError(res, err, 'getDepartmentBudget error:')
  }
}

/** PUT /departments/:id/budget: set the per-expense limit. */
export async function saveDepartmentBudget(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const departmentId = departmentIdOf(req)
    const body = req.body as SaveDepartmentBudgetInput
    const budget = await saveBudgetSettings({
      departmentId,
      locationId: body.locationId,
      expenseLimit: body.expenseLimit ?? null,
      isActive: body.isActive,
      userId: req.user?.id ?? null,
    })
    res.status(200).json({ success: true, message: 'Budget saved', data: view(budget, departmentId, body.locationId) })
  } catch (err) {
    sendError(res, err, 'saveDepartmentBudget error:')
  }
}

/** POST /departments/:id/budget/funds: add money, or correct the available amount. */
export async function changeDepartmentFunds(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const departmentId = departmentIdOf(req)
    const body = req.body as ChangeDepartmentFundsInput
    const budget = await changeFunds({
      departmentId,
      locationId: body.locationId,
      kind: body.kind,
      amount: body.amount,
      note: body.note ?? null,
      userId: req.user?.id ?? null,
    })
    res.status(200).json({
      success: true,
      message: body.kind === 'TOP_UP' ? 'Money added' : 'Budget adjusted',
      data: view(budget, departmentId, body.locationId),
    })
  } catch (err) {
    sendError(res, err, 'changeDepartmentFunds error:')
  }
}

/** GET /departments/:id/budget/transactions?locationId=&page=&limit= */
export async function getDepartmentBudgetTransactions(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const { locationId, page, limit } = req.query as unknown as { locationId: string; page: number; limit: number }
    const data = await listBudgetTransactions(departmentIdOf(req), locationId, page, limit)
    res.status(200).json({ success: true, data })
  } catch (err) {
    sendError(res, err, 'getDepartmentBudgetTransactions error:')
  }
}
