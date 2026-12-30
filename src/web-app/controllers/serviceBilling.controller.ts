import type { Response } from 'express'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import { HttpError } from '../../middlewares/error/http-error.js'
import * as serviceBilling from '../../services/serviceBilling.service.js'
import type {
  SaveServiceBillingRuleInput,
  ServiceBillingAuditQuery,
  AdjustTicketChargeInput,
  SaveTicketChargeInput,
  PayTicketVendorInput,
  SettleVendorInput,
  VendorLedgerListQuery,
  VendorStatementQuery,
} from '../../validations/serviceBilling.validation.js'
import { resolveLocationId } from '../../middlewares/authorizeResource.js'
import { BillingError } from '../../services/billing/context.js'
import * as ticketCharges from '../../services/ticketCharge.service.js'
import { createInvoiceForTicket, getTicketCharging } from '../../services/ticketCharge.service.js'
import { uploadFileToS3 } from '../../middlewares/s3/index.js'
import { approvalPendingResponse, payTicketOrAsk, settleVendorOrAsk } from '../../services/expenseApproval.service.js'
import * as settlements from '../../services/ticketSettlement.service.js'
import { Property } from '../../models/index.js'
import { localNow } from '../../services/dashboardQuery.service.js'
import { buildReportWorkbook } from '../../services/reports/reportWorkbook.js'
import { humanize } from '../../services/reports/reportSql.js'
import * as ledger from '../../services/vendorLedger.service.js'
import { resolveActor } from '../../services/vendorPayment.service.js'

function sendError(res: Response, err: unknown, logLabel: string): void {
  if (err instanceof HttpError || err instanceof BillingError) {
    res.status(err.status).json({ success: false, message: err.message })
    return
  }
  console.error(logLabel, err)
  res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' })
}

function requireUserId(req: AuthenticatedRequest): string {
  const userId = req.user?.id
  if (!userId) throw new HttpError(401, 'User not authenticated')
  return userId
}

/** The ticket, who is changing it, and the property their permission was checked for. */
const changeParams = (req: AuthenticatedRequest) => ({
  ticketId: req.params.id as string,
  locationId: resolveLocationId(req),
  userId: requireUserId(req),
})

const chargeIdOf = (req: AuthenticatedRequest) => req.params.chargeId as string
const reasonOf = (req: AuthenticatedRequest) => (req.body as { reason: string }).reason

/** Runs a handler and answers with what it returns. */
const answer =
  (label: string, run: (req: AuthenticatedRequest) => Promise<unknown>, message?: string) =>
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const data = await run(req)
      res.status(200).json({ success: true, ...(message ? { message } : {}), data })
    } catch (err) {
      sendError(res, err, label)
    }
  }

/** Every change of a ticket answers with its total, billing terms and charges as they are now. */
const change = (message: string, run: (req: AuthenticatedRequest) => Promise<unknown>) =>
  answer('Error changing ticket charges:', run, message)

// ── Billing rules: /location/:locationId/service-billing ────────────────────

/** GET /rules */
export const getRules = answer('Error fetching service billing rules:', (req) =>
  serviceBilling.getServiceBillingSettings(req.params.locationId as string),
)

/** PUT /rules */
export const saveRule = answer(
  'Error saving service billing rule:',
  (req) =>
    serviceBilling.saveServiceBillingRule(
      req.params.locationId as string,
      req.body as SaveServiceBillingRuleInput,
      requireUserId(req),
    ),
  'Billing rule saved',
)

/** DELETE /rules/:ruleId  Body: { reason } */
export const removeRule = answer(
  'Error removing service billing rule:',
  (req) =>
    serviceBilling.removeServiceBillingRule(
      req.params.locationId as string,
      req.params.ruleId as string,
      reasonOf(req),
      requireUserId(req),
    ),
  'Billing rule removed',
)

/** GET /history?page&limit */
export const getHistory = answer('Error fetching service billing history:', (req) =>
  serviceBilling.listRuleHistory(req.params.locationId as string, req.query as unknown as ServiceBillingAuditQuery),
)

// ── Charges of a ticket ─────────────────────────────────────────────────────

/** POST /tickets/:id/charges */
export const addCharge = change('Charge added', (req) =>
  ticketCharges.addTicketCharge(changeParams(req), req.body as SaveTicketChargeInput),
)

/** PUT /tickets/:id/charges/:chargeId */
export const editCharge = change('Charge updated', (req) =>
  ticketCharges.editTicketCharge(changeParams(req), chargeIdOf(req), req.body as SaveTicketChargeInput),
)

/** DELETE /tickets/:id/charges/:chargeId */
export const removeCharge = change('Charge removed', (req) =>
  ticketCharges.removeTicketCharge(changeParams(req), chargeIdOf(req)),
)

/** POST /tickets/:id/charges/:chargeId/waive  Body: { reason } */
export const waiveCharge = change('Charge waived', (req) =>
  ticketCharges.waiveTicketCharge(changeParams(req), chargeIdOf(req), reasonOf(req)),
)

/** POST /tickets/:id/charges/:chargeId/adjust  Body: { amount, reason } */
export const adjustCharge = change('Correction saved', (req) =>
  ticketCharges.adjustTicketCharge(changeParams(req), chargeIdOf(req), req.body as AdjustTicketChargeInput),
)

/** POST /tickets/:id/invoice: bills a closed ticket now, when its billing cycle is Immediate. */
export const createInvoice = change('Invoice created', (req) => createInvoiceForTicket(changeParams(req)))

/** GET /tickets/:id/charges/history */
export const getChargeHistory = answer('Error fetching ticket charge history:', (req) =>
  ticketCharges.getTicketChargeHistory(req.params.id as string, resolveLocationId(req)),
)

// ── Paying the outsourced person of a ticket ────────────────────────────────

const MAX_BILL_BYTES = 20 * 1024 * 1024
const BILL_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp']

async function uploadBill(file: Express.Multer.File | undefined): Promise<string | null> {
  if (!file) return null
  if (!BILL_TYPES.includes(file.mimetype)) throw new HttpError(400, 'The bill must be a PDF or an image')
  if (file.size > MAX_BILL_BYTES) throw new HttpError(400, 'The bill exceeds the 20 MB limit')
  return (await uploadFileToS3(file, 'tickets/vendor-bills')).location
}

/** GET /tickets/:id/settlement: who is owed, how to pay them, payments so far, petty cash balances. */
export const getSettlement = answer('Error fetching ticket settlement:', (req) =>
  settlements.getSettlementDetails(req.params.id as string, resolveLocationId(req)),
)

/** POST /tickets/:id/settlement/payments  (multipart: PayTicketVendorInput, bill?) */
export async function payVendor(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const params = changeParams(req)
    const outcome = await payTicketOrAsk(params, req.body as PayTicketVendorInput, await uploadBill(req.file))
    // Over the department's limit or available budget: held for approval instead of recorded.
    if (outcome.approvalRequired) {
      res.status(202).json(approvalPendingResponse(outcome.request))
      return
    }
    res.status(200).json({ success: true, message: 'Payment recorded', data: await getTicketCharging(params.ticketId) })
  } catch (err) {
    sendError(res, err, 'Error paying for a ticket:')
  }
}

// ── The accounts of outsourced people (Petty Cash & Expenses) ───────────────

const locationOf = (req: AuthenticatedRequest) => req.params.locationId as string
const vendorOf = (req: AuthenticatedRequest) => req.params.vendorUserId as string

const vendorParams = (req: AuthenticatedRequest): ledger.VendorParams => ({
  locationId: locationOf(req),
  vendorUserId: vendorOf(req),
  userId: requireUserId(req),
})

/** GET /location/:locationId/vendor-payments/outsourced?from=&to=&departmentId= */
export const getAccounts = answer('Outsourced Accounts Error:', (req) =>
  ledger.listVendorAccounts(locationOf(req), req.query as unknown as VendorLedgerListQuery),
)

/** GET /location/:locationId/vendor-payments/outsourced/:vendorUserId?from=&to= */
export const getStatement = answer('Outsourced Statement Error:', (req) =>
  ledger.getVendorStatement(locationOf(req), vendorOf(req), req.query as unknown as VendorStatementQuery),
)

/** GET /location/:locationId/vendor-payments/outsourced/:vendorUserId/due: tickets that can be paid now. */
export const getDues = answer('Outsourced Dues Error:', (req) => ledger.getVendorDues(locationOf(req), vendorOf(req)))

/** POST /location/:locationId/vendor-payments/outsourced/:vendorUserId/payments (multipart: SettleVendorInput, bill?) */
export async function settle(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const bill = await uploadBill(req.file)
    const outcome = await settleVendorOrAsk(vendorParams(req), req.body as SettleVendorInput, bill)
    // Over the department's limit or available budget: held for approval instead of recorded.
    if (outcome.approvalRequired) {
      res.status(202).json(approvalPendingResponse(outcome.request))
      return
    }
    res.status(200).json({ success: true, message: 'Payment recorded', data: outcome.result })
  } catch (err) {
    sendError(res, err, 'Settle Outsourced Person Error:')
  }
}

/** DELETE /location/:locationId/vendor-payments/outsourced/:vendorUserId/payments/:paymentId  Body: { reason } */
export const voidSettlement = answer(
  'Void Outsourced Payment Error:',
  async (req) => {
    const { reason } = req.body as { reason: string }
    await ledger.voidVendorPayment(vendorParams(req), req.params.paymentId as string, reason)
    return null
  },
  'Payment voided',
)

/** GET /location/:locationId/vendor-payments/outsourced/:vendorUserId/export/xlsx?from=&to= */
export async function exportStatement(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const { from, to } = req.query as unknown as VendorStatementQuery
    const [statement, property, me] = await Promise.all([
      ledger.getVendorStatement(locationOf(req), vendorOf(req), { from, to }),
      Property.findByPk(locationOf(req)),
      resolveActor(req.user?.id),
    ])
    const { vendor } = statement
    const rows = [
      { day: from, particulars: 'Opening balance', balance: statement.opening },
      ...statement.rows.map((row) => ({
        day: row.day,
        particulars: row.type === 'WORK' ? row.tickets[0]!.title : `Paid (${humanize(row.paymentMode ?? 'CASH')})`,
        tickets: row.tickets.map((t) => t.ticketNumber).join(', '),
        reference: row.referenceNumber ?? null,
        commission: row.commissionAmount || null,
        earned: row.earned || null,
        paid: row.paid || null,
        balance: row.balance,
      })),
    ]
    const workbook = await buildReportWorkbook(
      {
        title: 'Statement',
        heading: `Statement of ${vendor.name}${vendor.agencyName ? ` (${vendor.agencyName})` : ''}`,
        sheetName: 'Statement',
        dateBasis: 'The day a ticket was closed, and the day it was paid. Before GST',
        columns: [
          { key: 'day', header: 'Date', type: 'date' },
          { key: 'particulars', header: 'Particulars' },
          { key: 'tickets', header: 'Tickets' },
          { key: 'reference', header: 'Reference' },
          { key: 'commission', header: 'Commission Kept (₹)', type: 'money', total: true },
          { key: 'earned', header: 'Earned (₹)', type: 'money', total: true },
          { key: 'paid', header: 'Paid (₹)', type: 'money', total: true },
          { key: 'balance', header: 'Balance Owed (₹)', type: 'money' },
        ],
      },
      rows,
      {
        propertyName: property?.property_name ?? '',
        from,
        to,
        generatedBy: me.name,
        generatedAt: localNow(),
        filterText: `Owed at the end: ₹${statement.closing.toFixed(2)}`,
      },
    )
    const name = vendor.name.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'Person'
    const buffer = await workbook.xlsx.writeBuffer()
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.setHeader('Content-Disposition', `attachment; filename="Statement_${name}_${from}_to_${to}.xlsx"`)
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition')
    res.status(200).send(Buffer.from(buffer))
  } catch (err) {
    sendError(res, err, 'Export Outsourced Statement Error:')
  }
}
