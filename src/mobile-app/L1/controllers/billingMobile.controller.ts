import type { Response } from 'express'
import type { AuthenticatedRequest } from '../../../middlewares/authenticate.js'
import { logger } from '../../../config/logger.js'
import { Invoice, Resident, ResidentFamilyMember } from '../../../models/index.js'
import { InvoiceDocumentType, InvoiceStatus } from '../../../enums/billing.enum.js'
import { BILLABLE_RESIDENT_WHERE, BillingError } from '../../../services/billing/context.js'
import { previousFlatInvoices } from '../../../services/billing/movedInvoices.js'
import { getInvoiceById, getUnitInvoices } from '../../../services/billing/billingQuery.service.js'
import { ensureInvoicePdf, ensureReceiptPdf } from '../../../services/billing/billingPdf.service.js'
import { createInvoiceOrder, verifyInvoicePayment } from '../../../services/billing/razorpay.service.js'
import {
  gatewayForInvoice,
  onlinePaymentStatusForUnit,
  startAppPayment,
  syncUnitPayments,
  verifyAppPayment,
} from '../../../services/billing/onlinePayment.service.js'

/**
 * Bills are visible to the flat's residents and to family members, but only while they
 * live in the flat (isResiding). Returns the flat the caller may see.
 */
async function callerUnitId(req: AuthenticatedRequest): Promise<string> {
  const roles = req.user?.roles ?? []
  if (roles.includes('RESIDENT_FAMILY_MEMBER')) {
    const member = await ResidentFamilyMember.findByPk(req.user?.familyMemberId ?? req.user?.id ?? '', {
      include: [{ model: Resident, as: 'resident', attributes: ['id', 'unitId', 'isDeleted'] }],
    })
    const resident = (member as (ResidentFamilyMember & { resident?: Resident }) | null)?.resident
    if (!member || member.isDeleted || !member.isResiding || !resident || resident.isDeleted) {
      throw new BillingError('Bills are only available to family members living in the flat', 403)
    }
    return resident.unitId
  }
  if (roles.includes('RESIDENT') && req.user?.residentId) {
    const resident = await Resident.findByPk(req.user.residentId, { attributes: ['id', 'unitId', 'isResiding'] })
    if (!resident || !resident.isResiding) {
      throw new BillingError('Bills are only available to residents living in the flat', 403)
    }
    return resident.unitId
  }
  throw new BillingError('Bills are only available in the resident app', 403)
}

const handle =
  (label: string, fn: (req: AuthenticatedRequest, res: Response) => Promise<void>) =>
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      await fn(req, res)
    } catch (error) {
      if (error instanceof BillingError) {
        res.status(error.status).json({ success: false, message: error.message })
        return
      }
      logger.error({ error }, label)
      res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' })
    }
  }

async function ownInvoice(req: AuthenticatedRequest) {
  const unitId = await callerUnitId(req)
  const invoiceId = String(req.params.invoiceId || '')
  let invoice = await Invoice.findOne({
    where: { id: invoiceId, unitId, isDeleted: false },
    attributes: ['id', 'status'],
  })
  if (!invoice) {
    // A bill from a flat the household lived in before moving here.
    const residents = await Resident.findAll({ where: { unitId, ...BILLABLE_RESIDENT_WHERE }, attributes: ['id'] })
    const previous = await previousFlatInvoices(
      residents.map((r) => r.id),
      unitId,
    )
    invoice = previous.find((p) => p.id === invoiceId) ?? null
  }
  if (!invoice || invoice.status === InvoiceStatus.DRAFT) throw new BillingError('Bill not found', 404)
  return invoice
}

export const getMyInvoices = handle('Failed to list resident bills', async (req, res) => {
  const unitId = await callerUnitId(req)
  const page = Math.max(1, Number(req.query.page) || 1)
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20))
  // Record any online payment the app paid for but did not report back, so the bills show it now.
  await syncUnitPayments(unitId)
  // Also the bills of flats the household lived in before (shown with that flat's number).
  // onlinePaymentEnabled / onlinePaymentGateway tell the app whether to show Pay, and which checkout opens.
  const online = await onlinePaymentStatusForUnit(unitId)
  res.json({
    success: true,
    data: {
      ...(await getUnitInvoices(unitId, { page, limit }, { excludeDrafts: true, previousFlats: 'all' })),
      onlinePaymentEnabled: online.enabled,
      onlinePaymentGateway: online.gateway,
    },
  })
})

export const getMyInvoice = handle('Failed to fetch resident bill', async (req, res) => {
  const invoice = await ownInvoice(req)
  const gateway = await gatewayForInvoice(invoice.id).catch(() => null)
  res.json({
    success: true,
    data: { ...(await getInvoiceById(invoice.id)), onlinePaymentEnabled: !!gateway, onlinePaymentGateway: gateway },
  })
})

/** Invoice PDF, or a receipt PDF with ?type=RECEIPT&receiptId=. */
export const getMyInvoicePdf = handle('Failed to fetch resident bill PDF', async (req, res) => {
  const invoice = await ownInvoice(req)
  const isReceipt = String(req.query.type || '').toUpperCase() === InvoiceDocumentType.RECEIPT
  const pdfUrl = isReceipt
    ? await ensureReceiptPdf(String(req.query.receiptId || ''), null, invoice.id)
    : await ensureInvoicePdf(invoice.id, null)
  res.json({ success: true, data: { pdfUrl } })
})

/**
 * Starts an online payment through the bill's gateway (Razorpay order or Zoho Payments session). The
 * response's `gateway` says which checkout to open; the rest is what that checkout needs.
 */
export const startMyInvoicePayment = handle('Failed to start the payment', async (req, res) => {
  const invoice = await ownInvoice(req)
  res.json({ success: true, data: await startAppPayment(invoice.id, req.user?.id ?? null) })
})

/**
 * After checkout: verifies the payment with its gateway and records the receipt. Body: `gateway` plus
 * razorpay_order_id / razorpay_payment_id / razorpay_signature (Razorpay), or payments_session_id /
 * payment_id (Zoho Payments).
 */
export const verifyMyInvoicePayment = handle('Failed to verify the payment', async (req, res) => {
  const invoice = await ownInvoice(req)
  const body = (req.body ?? {}) as Record<string, unknown>
  const field = (name: string) => (typeof body[name] === 'string' ? (body[name] as string).trim() : '')
  let input: Parameters<typeof verifyAppPayment>[1]
  if (field('gateway') === 'ZOHO_PAYMENTS') {
    input = {
      gateway: 'ZOHO_PAYMENTS',
      paymentsSessionId: field('payments_session_id'),
      paymentId: field('payment_id'),
    }
    if (!input.paymentsSessionId || !input.paymentId) {
      throw new BillingError('payments_session_id and payment_id are required')
    }
  } else {
    input = {
      gateway: 'RAZORPAY',
      razorpayOrderId: field('razorpay_order_id'),
      razorpayPaymentId: field('razorpay_payment_id'),
      razorpaySignature: field('razorpay_signature'),
    }
    if (!input.razorpayOrderId || !input.razorpayPaymentId || !input.razorpaySignature) {
      throw new BillingError('razorpay_order_id, razorpay_payment_id and razorpay_signature are required')
    }
  }
  const { receipt } = await verifyAppPayment(invoice.id, input, req.user?.id ?? null)
  res.json({
    success: true,
    message: 'Payment successful',
    data: { receipt, invoice: await getInvoiceById(invoice.id) },
  })
})

/** Older apps: a Razorpay order, only while the bill's property uses Razorpay. Prefer /pay/start. */
export const createMyInvoiceRazorpayOrder = handle('Failed to create Razorpay order', async (req, res) => {
  const invoice = await ownInvoice(req)
  if ((await gatewayForInvoice(invoice.id)) !== 'RAZORPAY') {
    throw new BillingError('Online payment for this bill uses another gateway. Please update the app.')
  }
  res.json({ success: true, data: await createInvoiceOrder(invoice.id, req.user?.id ?? null) })
})

/** Checkout success handler: verifies the payment with Razorpay and records the receipt on the bill. */
export const verifyMyInvoiceRazorpayPayment = handle('Failed to verify Razorpay payment', async (req, res) => {
  const invoice = await ownInvoice(req)
  const body = (req.body ?? {}) as Record<string, unknown>
  const field = (name: string) => (typeof body[name] === 'string' ? (body[name] as string).trim() : '')
  const input = {
    razorpayOrderId: field('razorpay_order_id'),
    razorpayPaymentId: field('razorpay_payment_id'),
    razorpaySignature: field('razorpay_signature'),
  }
  if (!input.razorpayOrderId || !input.razorpayPaymentId || !input.razorpaySignature) {
    throw new BillingError('razorpay_order_id, razorpay_payment_id and razorpay_signature are required')
  }
  const { receipt } = await verifyInvoicePayment(invoice.id, input, req.user?.id ?? null)
  res.json({
    success: true,
    message: 'Payment successful',
    data: { receipt, invoice: await getInvoiceById(invoice.id) },
  })
})
