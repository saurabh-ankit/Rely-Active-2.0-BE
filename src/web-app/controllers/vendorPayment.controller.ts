import type { Response } from 'express'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import { HttpError } from '../../middlewares/error/http-error.js'
import { uploadFileToS3 } from '../../middlewares/s3/index.js'
import { VendorDocumentType } from '../../models/vendorPaymentDocument.model.js'
import * as vendorPayments from '../../services/vendorPayment.service.js'
import * as billPayments from '../../services/billPayment.service.js'
import * as poPayments from '../../services/poPayment.service.js'
import * as servicePayments from '../../services/assetServicePayment.service.js'
import { approvalPendingResponse, withApprovalGuard } from '../../services/expenseApproval.service.js'
import { ExpenseSourceType } from '../../models/expenseApprovalRequest.model.js'
import { buildVendorPaymentsWorkbook } from '../../services/vendorPaymentExport.service.js'
import { ensureLocationSettlementsSynced } from '../../services/ticketSettlement.service.js'
import { ensureLocationVendorPaymentsSynced } from '../../services/vendorPaymentSync.service.js'
import type { RecordBillPaymentInput, RecordPoPaymentInput } from '../../validations/poPayment.validation.js'
import type { RecordServicePaymentInput } from '../../validations/assetServicePayment.validation.js'
import type {
  CreateVendorPaymentInput,
  UpdateVendorPaymentInput,
  VendorPaymentListQuery,
} from '../../validations/vendorPayment.validation.js'

const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024
const ALLOWED_DOCUMENT_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]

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

/** Uploads the request's `files`, pairing each with its entry in `documentMeta` (type and display name). */
async function uploadDocuments(
  req: AuthenticatedRequest,
  locationId: string,
): Promise<vendorPayments.UploadedDocument[]> {
  const files = (req.files as Express.Multer.File[] | undefined) ?? []
  const meta = ((req.body as { documentMeta?: Array<{ documentType?: VendorDocumentType; documentName?: string }> })
    .documentMeta ?? []) as Array<{ documentType?: VendorDocumentType; documentName?: string }>

  for (const file of files) {
    if (!ALLOWED_DOCUMENT_TYPES.includes(file.mimetype)) {
      throw new HttpError(400, `"${file.originalname}" is not a supported file type (PDF, image, Word or Excel)`)
    }
    if (file.size > MAX_DOCUMENT_BYTES) throw new HttpError(400, `"${file.originalname}" exceeds the 20 MB limit`)
  }

  const uploaded: vendorPayments.UploadedDocument[] = []
  for (const [index, file] of files.entries()) {
    const result = await uploadFileToS3(file, `locations/${locationId}/vendor-payments`)
    uploaded.push({
      documentType: meta[index]?.documentType ?? VendorDocumentType.BILL,
      documentName: meta[index]?.documentName?.trim() || file.originalname,
      fileUrl: result.location,
      mimeType: file.mimetype,
      fileSize: file.size,
    })
  }
  return uploaded
}

/** The vendor's invoice sent along with a payment, if any. */
async function uploadInvoice(req: AuthenticatedRequest, locationId: string, folder: string): Promise<string | null> {
  const invoice = (req.files as Record<string, Express.Multer.File[]> | undefined)?.invoice?.[0]
  if (!invoice) return null
  if (!ALLOWED_DOCUMENT_TYPES.includes(invoice.mimetype)) {
    throw new HttpError(400, 'The invoice must be a PDF, image, Word or Excel file')
  }
  if (invoice.size > MAX_DOCUMENT_BYTES) throw new HttpError(400, 'The invoice exceeds the 20 MB limit')
  return (await uploadFileToS3(invoice, `locations/${locationId}/${folder}`)).location
}

/** The register brings in petty cash expenses it has not seen yet; a failure there must not block reading. */
async function backfill(locationId: string): Promise<void> {
  try {
    await ensureLocationVendorPaymentsSynced(locationId)
    await poPayments.ensureLocationPosSynced(locationId)
    await servicePayments.ensureLocationServicesSynced(locationId)
    await ensureLocationSettlementsSynced(locationId)
  } catch (err) {
    console.error('Vendor payment backfill error:', err)
  }
}

/** GET /location/:locationId/vendor-payments */
export async function listVendorPayments(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const locationId = req.params.locationId as string
    await backfill(locationId)
    const data = await vendorPayments.listVendorPayments(locationId, req.query as unknown as VendorPaymentListQuery)
    res.status(200).json({ success: true, message: 'Vendor payments fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'List Vendor Payments Error:')
  }
}

/** GET /location/:locationId/vendor-payments/options */
export async function getVendorPaymentOptions(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await vendorPayments.getFormOptions(req.params.locationId as string)
    res.status(200).json({ success: true, message: 'Vendor payment options fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'Vendor Payment Options Error:')
  }
}

/** GET /location/:locationId/vendor-payments/:id */
export async function getVendorPaymentById(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await vendorPayments.getVendorPayment(req.params.locationId as string, req.params.id as string)
    res.status(200).json({ success: true, message: 'Vendor payment fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'Get Vendor Payment Error:')
  }
}

/** POST /location/:locationId/vendor-payments (multipart: fields + `files`) */
export async function createVendorPayment(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = requireUserId(req)
    const locationId = req.params.locationId as string
    const docs = await uploadDocuments(req, locationId)
    const actor = await vendorPayments.resolveActor(userId)
    const input = req.body as CreateVendorPaymentInput
    // A payment over a department's limit or available budget is held for approval instead of recorded.
    const outcome = await withApprovalGuard({
      locationId,
      userId,
      sourceType: ExpenseSourceType.VENDOR_PAYMENT,
      amount: Number(input.paidAmount ?? input.payableAmount ?? 0),
      summary: `Expense: ${input.particulars}${input.vendorName ? ` (${input.vendorName})` : ''}`,
      payload: { input, docs },
      run: () => vendorPayments.createVendorPayment(locationId, input, docs, actor),
    })
    if (outcome.approvalRequired) {
      res.status(202).json(approvalPendingResponse(outcome.request))
      return
    }
    res.status(201).json({ success: true, message: 'Vendor payment recorded successfully', data: outcome.result })
  } catch (err) {
    sendError(res, err, 'Create Vendor Payment Error:')
  }
}

/** PUT /location/:locationId/vendor-payments/:id */
export async function updateVendorPayment(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = requireUserId(req)
    const locationId = req.params.locationId as string
    const docs = await uploadDocuments(req, locationId)
    const actor = await vendorPayments.resolveActor(userId)
    const data = await vendorPayments.updateVendorPayment(
      locationId,
      req.params.id as string,
      req.body as UpdateVendorPaymentInput,
      docs,
      actor,
    )
    res.status(200).json({ success: true, message: 'Vendor payment updated successfully', data })
  } catch (err) {
    sendError(res, err, 'Update Vendor Payment Error:')
  }
}

/** DELETE /location/:locationId/vendor-payments/:id — soft delete; the reason is in the body or the query. */
export async function deleteVendorPayment(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = requireUserId(req)
    const source = (req.body && typeof req.body === 'object' && 'reason' in req.body ? req.body : req.query) as {
      reason?: unknown
    }
    const reason = typeof source.reason === 'string' ? source.reason.trim() : ''
    if (!reason) throw new HttpError(400, 'Deletion reason is required')
    if (reason.length > 1000) throw new HttpError(400, 'Deletion reason cannot exceed 1000 characters')

    await vendorPayments.deleteVendorPayment(req.params.locationId as string, req.params.id as string, reason, userId)
    res.status(200).json({ success: true, message: 'Vendor payment deleted successfully', data: null })
  } catch (err) {
    sendError(res, err, 'Delete Vendor Payment Error:')
  }
}

/** POST /location/:locationId/vendor-payments/:id/documents */
export async function addVendorPaymentDocuments(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = requireUserId(req)
    const locationId = req.params.locationId as string
    const docs = await uploadDocuments(req, locationId)
    if (docs.length === 0) throw new HttpError(400, 'Choose at least one file to upload')
    const data = await vendorPayments.addDocuments(locationId, req.params.id as string, docs, userId)
    res.status(201).json({ success: true, message: 'Documents uploaded successfully', data })
  } catch (err) {
    sendError(res, err, 'Add Vendor Payment Documents Error:')
  }
}

/** DELETE /location/:locationId/vendor-payments/:id/documents/:docId */
export async function removeVendorPaymentDocument(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = requireUserId(req)
    await vendorPayments.removeDocument(
      req.params.locationId as string,
      req.params.id as string,
      req.params.docId as string,
      userId,
    )
    res.status(200).json({ success: true, message: 'Document removed successfully', data: null })
  } catch (err) {
    sendError(res, err, 'Remove Vendor Payment Document Error:')
  }
}

/** GET /location/:locationId/vendor-payments/export/xlsx — every record matching the filters. */
export async function exportVendorPayments(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const locationId = req.params.locationId as string
    await backfill(locationId)
    const { records, dues } = await vendorPayments.listAllVendorPayments(
      locationId,
      req.query as unknown as VendorPaymentListQuery,
    )
    const buffer = await buildVendorPaymentsWorkbook(records, dues)
    const stamp = new Date().toISOString().slice(0, 10)
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.setHeader('Content-Disposition', `attachment; filename="vendor-payments-${stamp}.xlsx"`)
    res.status(200).send(buffer)
  } catch (err) {
    sendError(res, err, 'Export Vendor Payments Error:')
  }
}

// ── Payments of bills entered as expenses ─────────────────────────────────────

/** GET /location/:locationId/vendor-payments/bills — bills with a balance to pay. */
export async function getPayableBills(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await billPayments.listPayableBills(req.params.locationId as string)
    res.status(200).json({ success: true, message: 'Payable bills fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'Payable Bills Error:')
  }
}

/** POST /location/:locationId/vendor-payments/bill-payments (multipart: fields + optional `invoice` file) */
export async function recordBillPayment(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = requireUserId(req)
    const locationId = req.params.locationId as string
    const invoiceUrl = await uploadInvoice(req, locationId, 'vendor-payments')
    const actor = await vendorPayments.resolveActor(userId)
    const input = req.body as RecordBillPaymentInput
    const outcome = await withApprovalGuard({
      locationId,
      userId,
      sourceType: ExpenseSourceType.VENDOR_PAYMENT,
      amount: input.billAllocations.reduce((sum, a) => sum + Number(a.amount), 0),
      summary: await billPayments.describeBills(
        locationId,
        input.billAllocations.map((a) => a.expenseId),
      ),
      payload: { kind: 'BILL_PAYMENT', input, invoiceUrl },
      run: () => billPayments.recordBillPayments(locationId, input, invoiceUrl, actor),
    })
    if (outcome.approvalRequired) {
      res.status(202).json(approvalPendingResponse(outcome.request))
      return
    }
    res.status(201).json({ success: true, message: 'Payment recorded successfully', data: outcome.result })
  } catch (err) {
    sendError(res, err, 'Record Bill Payment Error:')
  }
}

// ── Purchase order payments ───────────────────────────────────────────────────

/** GET /location/:locationId/vendor-payments/purchase-orders?supplierId= — orders with a balance to pay. */
export async function getPayablePurchaseOrders(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const supplierId = typeof req.query.supplierId === 'string' ? req.query.supplierId : undefined
    const data = await poPayments.listPayablePurchaseOrders(req.params.locationId as string, supplierId)
    res.status(200).json({ success: true, message: 'Payable purchase orders fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'Payable Purchase Orders Error:')
  }
}

/** GET /location/:locationId/vendor-payments/purchase-orders/:poId/payments */
export async function getPurchaseOrderPayments(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await poPayments.listPoPayments(req.params.locationId as string, req.params.poId as string)
    res.status(200).json({ success: true, message: 'Purchase order payments fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'Purchase Order Payments Error:')
  }
}

/** POST /location/:locationId/vendor-payments/po-payments (multipart: fields + optional `invoice` file) */
export async function recordPoPayment(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = requireUserId(req)
    const locationId = req.params.locationId as string
    const invoiceUrl = await uploadInvoice(req, locationId, 'po-payments')
    const actor = await vendorPayments.resolveActor(userId)
    const input = req.body as RecordPoPaymentInput
    // Paid from petty cash and over a department's limit or available budget: held for approval.
    const outcome = await withApprovalGuard({
      locationId,
      userId,
      sourceType: ExpenseSourceType.PO_PAYMENT,
      amount: input.poAllocations.reduce((sum, a) => sum + Number(a.amount), 0),
      summary: await poPayments.describePurchaseOrders(
        locationId,
        input.poAllocations.map((a) => a.poId),
      ),
      payload: { input, invoiceUrl },
      run: () => poPayments.recordPoPayments(locationId, input, invoiceUrl, actor),
    })
    if (outcome.approvalRequired) {
      res.status(202).json(approvalPendingResponse(outcome.request))
      return
    }
    res
      .status(201)
      .json({ success: true, message: 'Purchase order payment recorded successfully', data: outcome.result })
  } catch (err) {
    sendError(res, err, 'Record PO Payment Error:')
  }
}

/** DELETE /location/:locationId/vendor-payments/po-payments/:paymentId — void with a reason. */
export async function voidPoPayment(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = requireUserId(req)
    const source = (req.body && typeof req.body === 'object' && 'reason' in req.body ? req.body : req.query) as {
      reason?: unknown
    }
    const reason = typeof source.reason === 'string' ? source.reason.trim() : ''
    if (!reason) throw new HttpError(400, 'A reason is required to void a payment')
    if (reason.length > 1000) throw new HttpError(400, 'The reason cannot exceed 1000 characters')

    const actor = await vendorPayments.resolveActor(userId)
    await poPayments.voidPoPayment(req.params.locationId as string, req.params.paymentId as string, reason, actor)
    res.status(200).json({ success: true, message: 'Purchase order payment voided successfully', data: null })
  } catch (err) {
    sendError(res, err, 'Void PO Payment Error:')
  }
}

// ── Asset service payments ────────────────────────────────────────────────────

/** GET /location/:locationId/vendor-payments/asset-services?assetVendorId= — completed services with a balance to pay. */
export async function getPayableAssetServices(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const assetVendorId = typeof req.query.assetVendorId === 'string' ? req.query.assetVendorId : undefined
    const data = await servicePayments.listPayableAssetServices(req.params.locationId as string, assetVendorId)
    res.status(200).json({ success: true, message: 'Payable asset services fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'Payable Asset Services Error:')
  }
}

/** GET /location/:locationId/vendor-payments/asset-services/:serviceLogId/payments */
export async function getAssetServicePayments(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await servicePayments.listServicePayments(
      req.params.locationId as string,
      req.params.serviceLogId as string,
    )
    res.status(200).json({ success: true, message: 'Asset service payments fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'Asset Service Payments Error:')
  }
}

/** POST /location/:locationId/vendor-payments/service-payments (multipart: fields + optional `invoice` file) */
export async function recordServicePayment(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = requireUserId(req)
    const locationId = req.params.locationId as string
    const invoiceUrl = await uploadInvoice(req, locationId, 'service-payments')
    const actor = await vendorPayments.resolveActor(userId)
    const input = req.body as RecordServicePaymentInput
    // Paid from petty cash and over a department's limit or available budget: held for approval.
    const outcome = await withApprovalGuard({
      locationId,
      userId,
      sourceType: ExpenseSourceType.SERVICE_PAYMENT,
      amount: input.serviceAllocations.reduce((sum, a) => sum + Number(a.amount), 0),
      summary: await servicePayments.describeServices(
        locationId,
        input.serviceAllocations.map((a) => a.serviceLogId),
      ),
      payload: { input, invoiceUrl },
      run: () => servicePayments.recordServicePayments(locationId, input, invoiceUrl, actor),
    })
    if (outcome.approvalRequired) {
      res.status(202).json(approvalPendingResponse(outcome.request))
      return
    }
    res
      .status(201)
      .json({ success: true, message: 'Asset service payment recorded successfully', data: outcome.result })
  } catch (err) {
    sendError(res, err, 'Record Asset Service Payment Error:')
  }
}

/** DELETE /location/:locationId/vendor-payments/service-payments/:paymentId — void with a reason. */
export async function voidServicePayment(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = requireUserId(req)
    const source = (req.body && typeof req.body === 'object' && 'reason' in req.body ? req.body : req.query) as {
      reason?: unknown
    }
    const reason = typeof source.reason === 'string' ? source.reason.trim() : ''
    if (!reason) throw new HttpError(400, 'A reason is required to void a payment')
    if (reason.length > 1000) throw new HttpError(400, 'The reason cannot exceed 1000 characters')

    const actor = await vendorPayments.resolveActor(userId)
    await servicePayments.voidServicePayment(
      req.params.locationId as string,
      req.params.paymentId as string,
      reason,
      actor,
    )
    res.status(200).json({ success: true, message: 'Asset service payment voided successfully', data: null })
  } catch (err) {
    sendError(res, err, 'Void Asset Service Payment Error:')
  }
}
