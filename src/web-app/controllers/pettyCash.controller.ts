import type { Response } from 'express'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import { HttpError } from '../../middlewares/error/http-error.js'
import { uploadFileToS3 } from '../../middlewares/s3/index.js'
import * as pettyCash from '../../services/pettyCash.service.js'
import { getCategoryBalances } from '../../services/pettyCashBalance.service.js'
import { getAnalytics } from '../../services/pettyCashAnalytics.service.js'
import { buildAnalyticsWorkbook } from '../../services/pettyCashAnalyticsExport.service.js'
import { syncPettyCashEntryToVendorPayment } from '../../services/vendorPaymentSync.service.js'
import { approvalPendingResponse, withApprovalGuard } from '../../services/expenseApproval.service.js'
import { ExpenseSourceType } from '../../models/expenseApprovalRequest.model.js'
import type {
  AnalyticsQueryInput,
  CreatePettyCashInput,
  DepartmentBalancesQuery,
  PettyCashListQuery,
  UpdatePettyCashInput,
} from '../../validations/pettyCash.validation.js'

const RECEIPT_FIELD = 'receipts'
const ALLOWED_RECEIPT_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp']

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

async function uploadReceipt(req: AuthenticatedRequest, locationId: string): Promise<string | null> {
  const files = (req.files as Record<string, Express.Multer.File[]> | undefined) || {}
  const file = files[RECEIPT_FIELD]?.[0]
  if (!file) return null
  if (!ALLOWED_RECEIPT_TYPES.includes(file.mimetype)) {
    throw new HttpError(400, 'Receipt must be a PDF, JPEG, PNG or WebP file')
  }
  const uploaded = await uploadFileToS3(file, `locations/${locationId}/petty-cash`)
  return uploaded.location
}

/**
 * Mirrors the entry into the vendor payment register once the ledger write has committed.
 * The petty cash write already succeeded, so a failure here is logged, not returned.
 */
async function syncToRegister(locationId: string, result: { id: string } | Array<{ id: string }>): Promise<void> {
  const first = Array.isArray(result) ? result[0] : result
  if (!first) return
  try {
    await syncPettyCashEntryToVendorPayment(locationId, first.id)
  } catch (err) {
    console.error('Petty cash → vendor payment sync error:', err)
  }
}

// ── Summary & entries ─────────────────────────────────────────────────────────

/** GET /location/:locationId/petty-cash/summary */
export async function getPettyCashSummary(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await pettyCash.getSummary(req.params.locationId as string)
    res.status(200).json({ success: true, message: 'Petty cash summary fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'Get Petty Cash Summary Error:')
  }
}

/** GET /location/:locationId/petty-cash/department-balances — a page of departments with their balances. */
export async function getPettyCashDepartmentBalances(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const { page, limit } = req.query as unknown as DepartmentBalancesQuery
    const data = await pettyCash.getDepartmentBalances(req.params.locationId as string, page, limit)
    res.status(200).json({ success: true, message: 'Department balances fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'Get Petty Cash Department Balances Error:')
  }
}

/** GET /location/:locationId/petty-cash/analytics — per department: added, expense, added by residents. */
export async function getPettyCashAnalytics(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await getAnalytics(req.params.locationId as string, req.query as unknown as AnalyticsQueryInput)
    res.status(200).json({ success: true, message: 'Petty cash analytics fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'Get Petty Cash Analytics Error:')
  }
}

/** GET /location/:locationId/petty-cash/analytics/export/xlsx — the Analytics tab as a spreadsheet. */
export async function exportPettyCashAnalytics(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const query = req.query as unknown as AnalyticsQueryInput
    const analytics = await getAnalytics(req.params.locationId as string, query)
    const buffer = await buildAnalyticsWorkbook(analytics, { startDate: query.startDate, endDate: query.endDate })
    const stamp = new Date().toISOString().slice(0, 10)
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.setHeader('Content-Disposition', `attachment; filename="department-analytics-${stamp}.xlsx"`)
    res.status(200).send(buffer)
  } catch (err) {
    sendError(res, err, 'Export Petty Cash Analytics Error:')
  }
}

/** GET /location/:locationId/petty-cash — the petty cash log (filters + pagination). */
export async function getPettyCashEntries(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await pettyCash.listEntries(
      req.params.locationId as string,
      req.query as unknown as PettyCashListQuery,
    )
    res.status(200).json({ success: true, message: 'Petty cash entries fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'Get Petty Cash Entries Error:')
  }
}

/** GET /location/:locationId/petty-cash/:id */
export async function getPettyCashById(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await pettyCash.getEntry(req.params.locationId as string, req.params.id as string)
    res.status(200).json({ success: true, message: 'Petty cash entry fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'Get Petty Cash Entry Error:')
  }
}

/** POST /location/:locationId/petty-cash (multipart: fields + optional `receipts` file) */
export async function createPettyCash(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = requireUserId(req)
    const locationId = req.params.locationId as string
    const receiptUrl = await uploadReceipt(req, locationId)
    const input = req.body as CreatePettyCashInput
    // Money spent over a department's limit or available budget is held for approval instead of recorded.
    const outcome = await withApprovalGuard({
      locationId,
      userId,
      sourceType: ExpenseSourceType.PETTY_CASH,
      amount: input.amount,
      summary: `Petty cash: ${input.description}`,
      payload: { input, receiptUrl },
      run: () => pettyCash.createEntry(locationId, input, userId, receiptUrl),
    })
    if (outcome.approvalRequired) {
      res.status(202).json(approvalPendingResponse(outcome.request))
      return
    }
    const data = outcome.result
    await syncToRegister(locationId, data)
    res.status(201).json({ success: true, message: 'Petty cash entry created successfully', data })
  } catch (err) {
    sendError(res, err, 'Create Petty Cash Entry Error:')
  }
}

/** PUT /location/:locationId/petty-cash/:id (multipart; receipt optional) */
export async function updatePettyCash(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = requireUserId(req)
    const locationId = req.params.locationId as string
    const receiptUrl = await uploadReceipt(req, locationId)
    const data = await pettyCash.updateEntry(
      locationId,
      req.params.id as string,
      req.body as UpdatePettyCashInput,
      userId,
      receiptUrl,
    )
    await syncToRegister(locationId, data)
    res.status(200).json({ success: true, message: 'Petty cash entry updated successfully', data })
  } catch (err) {
    sendError(res, err, 'Update Petty Cash Entry Error:')
  }
}

/** DELETE /location/:locationId/petty-cash/:id — soft delete; the reason is in the body or the query. */
export async function deletePettyCash(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = requireUserId(req)
    const source = (req.body && typeof req.body === 'object' && 'reason' in req.body ? req.body : req.query) as {
      reason?: unknown
    }
    const reason = typeof source.reason === 'string' ? source.reason.trim() : ''
    if (!reason) throw new HttpError(400, 'Deletion reason is required')
    if (reason.length > 1000) throw new HttpError(400, 'Deletion reason cannot exceed 1000 characters')

    const locationId = req.params.locationId as string
    const data = await pettyCash.deleteEntry(locationId, req.params.id as string, reason, userId)
    await syncToRegister(locationId, data)
    res.status(200).json({ success: true, message: 'Petty cash entry deleted successfully', data })
  } catch (err) {
    sendError(res, err, 'Delete Petty Cash Entry Error:')
  }
}

// ── Categories ────────────────────────────────────────────────────────────────

/** Category writes return the refreshed list, like Rely, so the UI updates in one round trip. */
const categoriesPayload = async (locationId: string) => {
  const categories = await pettyCash.listCategories(locationId)
  const balances = await getCategoryBalances(locationId, categories)
  return {
    // With what each one holds, so a form can say when a payment is more than that.
    categories: categories.map((c) => ({ ...c.toJSON(), balance: balances.get(c.id) ?? 0 })),
    // Departments a category can be placed under, so the screen needs no other permission.
    departments: await pettyCash.listDepartments(),
  }
}

/** GET /location/:locationId/petty-cash/categories */
export async function getPettyCashCategories(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await categoriesPayload(req.params.locationId as string)
    res.status(200).json({ success: true, message: 'Petty cash categories fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'Get Petty Cash Categories Error:')
  }
}

/** POST /location/:locationId/petty-cash/categories */
export async function createPettyCashCategory(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = requireUserId(req)
    const locationId = req.params.locationId as string
    await pettyCash.createCategory(
      locationId,
      req.body as { name: string; departmentId?: string | null; isActive?: boolean },
      userId,
    )
    res.status(201).json({
      success: true,
      message: 'Petty cash category created successfully',
      data: await categoriesPayload(locationId),
    })
  } catch (err) {
    sendError(res, err, 'Create Petty Cash Category Error:')
  }
}

/** PUT /location/:locationId/petty-cash/categories/:categoryId */
export async function updatePettyCashCategory(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = requireUserId(req)
    const locationId = req.params.locationId as string
    await pettyCash.updateCategory(
      locationId,
      req.params.categoryId as string,
      req.body as { name?: string; departmentId?: string | null | undefined; isActive?: boolean },
      userId,
    )
    res.status(200).json({
      success: true,
      message: 'Petty cash category updated successfully',
      data: await categoriesPayload(locationId),
    })
  } catch (err) {
    sendError(res, err, 'Update Petty Cash Category Error:')
  }
}

/** DELETE /location/:locationId/petty-cash/categories/:categoryId */
export async function deletePettyCashCategory(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = requireUserId(req)
    const locationId = req.params.locationId as string
    await pettyCash.deleteCategory(locationId, req.params.categoryId as string, userId)
    res.status(200).json({
      success: true,
      message: 'Petty cash category deleted successfully',
      data: await categoriesPayload(locationId),
    })
  } catch (err) {
    sendError(res, err, 'Delete Petty Cash Category Error:')
  }
}
