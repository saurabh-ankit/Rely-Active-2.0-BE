import { createHmac, timingSafeEqual } from 'node:crypto'
import { razorpayConfig } from '../../config/razorpay/index.js'
import { logger } from '../../config/logger.js'
import { InvoiceStatus, OPEN_INVOICE_STATUSES, PaymentMethod } from '../../enums/billing.enum.js'
import { Op } from 'sequelize'
import { Invoice, RazorpayOrderRecord } from '../../models/index.js'
import { RazorpayOrderStatus } from '../../models/razorpayOrder.model.js'
import { roundMoney } from '../../utils/billing/dates.js'
import { BillingError } from './context.js'
import { recordPayment } from './invoice.service.js'

const API_BASE = 'https://api.razorpay.com/v1'

interface RazorpayOrder {
  id: string
  amount: number
  currency: string
  status: string
  notes?: Record<string, string>
}

interface RazorpayPayment {
  id: string
  order_id: string | null
  amount: number
  currency: string
  status: 'created' | 'authorized' | 'captured' | 'refunded' | 'failed'
  method: string
}

export async function razorpayRequest<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const auth = Buffer.from(`${razorpayConfig.keyId}:${razorpayConfig.keySecret}`).toString('base64')
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const data = (await res.json().catch(() => ({}))) as { error?: { description?: string } }
  if (!res.ok) {
    logger.error({ status: res.status, path, error: data.error }, 'Razorpay request failed')
    throw new BillingError(data.error?.description || 'Payment gateway error. Please try again.', 502)
  }
  return data as T
}

/** Rupees to paise. */
export const toPaise = (amount: number) => Math.round(roundMoney(amount) * 100)

/** Razorpay's payment method mapped onto our receipt methods. */
export const METHOD_MAP: Record<string, PaymentMethod> = {
  upi: PaymentMethod.UPI,
  card: PaymentMethod.CARD,
  netbanking: PaymentMethod.NET_BANKING,
}

export function assertOnlinePaymentEnabled() {
  if (!razorpayConfig.enabled) throw new BillingError('Online payment is not available', 404)
}

export async function payableInvoice(invoiceId: string, propertyId: string | null = null) {
  const invoice = await Invoice.findOne({
    where: { id: invoiceId, isDeleted: false, ...(propertyId ? { propertyId } : {}) },
  })
  if (!invoice) throw new BillingError('Bill not found', 404)
  if (!(OPEN_INVOICE_STATUSES as readonly InvoiceStatus[]).includes(invoice.status)) {
    throw new BillingError(`This bill cannot be paid: it is ${invoice.status.toLowerCase().replace('_', ' ')}`)
  }
  const remaining = roundMoney(Number(invoice.discountedAmount) - Number(invoice.paidAmount))
  if (remaining <= 0) throw new BillingError('Nothing is due on this bill')
  return { invoice, remaining }
}

/**
 * Creates a Razorpay order for the bill's remaining balance; the app opens Checkout with it. The order is
 * stored so its payment is recorded even if the app never calls verify (see syncPendingCheckoutOrders).
 */
export async function createInvoiceOrder(invoiceId: string, _userId: string | null = null) {
  assertOnlinePaymentEnabled()
  const { invoice, remaining } = await payableInvoice(invoiceId)
  const order = await razorpayRequest<RazorpayOrder>('POST', '/orders', {
    amount: toPaise(remaining),
    currency: razorpayConfig.currency,
    receipt: String(invoice.invoiceNumber).slice(0, 40),
    notes: { invoiceId: invoice.id, unitId: invoice.unitId, invoiceNumber: invoice.invoiceNumber },
  })
  // createdBy/updatedBy reference users.id; residents are not in users, so leave null here.
  await RazorpayOrderRecord.create({
    invoiceId: invoice.id,
    unitId: invoice.unitId,
    razorpayOrderId: order.id,
    amount: remaining,
  })
  return {
    keyId: razorpayConfig.keyId,
    orderId: order.id,
    amount: order.amount,
    currency: order.currency,
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    isTestMode: razorpayConfig.isTestMode,
  }
}

export interface VerifyPaymentInput {
  razorpayOrderId: string
  razorpayPaymentId: string
  razorpaySignature: string
}

function isValidSignature({ razorpayOrderId, razorpayPaymentId, razorpaySignature }: VerifyPaymentInput) {
  const expected = createHmac('sha256', razorpayConfig.keySecret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest('hex')
  const a = Buffer.from(expected)
  const b = Buffer.from(razorpaySignature)
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * Verifies a Checkout payment and records it on the bill as a receipt. The amount and method are
 * read from Razorpay, never from the app. Calling it again for the same payment returns the same receipt.
 */
export async function verifyInvoicePayment(invoiceId: string, input: VerifyPaymentInput, userId: string | null) {
  assertOnlinePaymentEnabled()
  if (!isValidSignature(input)) throw new BillingError('Payment verification failed')

  const order = await razorpayRequest<RazorpayOrder>('GET', `/orders/${encodeURIComponent(input.razorpayOrderId)}`)
  if (order.notes?.invoiceId !== invoiceId) throw new BillingError('This payment does not belong to this bill')

  const payment = await razorpayRequest<RazorpayPayment>(
    'GET',
    `/payments/${encodeURIComponent(input.razorpayPaymentId)}`,
  )
  if (payment.order_id !== order.id) throw new BillingError('This payment does not belong to this bill')
  const result = await captureAndRecord(invoiceId, order.id, payment, userId)
  await RazorpayOrderRecord.update({ status: RazorpayOrderStatus.PAID }, { where: { razorpayOrderId: order.id } })
  return result
}

/**
 * Records a Checkout payment on the bill as a receipt (once: the payment ID is the receipt reference),
 * capturing it first if the account does not auto-capture.
 */
async function captureAndRecord(invoiceId: string, orderId: string, input: RazorpayPayment, userId: string | null) {
  let payment = input
  // Accounts without auto-capture leave the payment authorized; capture it so the money settles.
  if (payment.status === 'authorized') {
    payment = await razorpayRequest<RazorpayPayment>('POST', `/payments/${encodeURIComponent(payment.id)}/capture`, {
      amount: payment.amount,
      currency: payment.currency,
    })
  }
  if (payment.status !== 'captured') throw new BillingError(`Payment is ${payment.status}, not completed`)

  try {
    return await recordPayment(
      invoiceId,
      null,
      {
        paidAmount: roundMoney(payment.amount / 100),
        paymentMethod: METHOD_MAP[payment.method] ?? PaymentMethod.OTHER,
        paymentReference: payment.id,
        notes: `Paid online via Razorpay (${payment.method}, order ${orderId})`,
        dedupeByReference: true,
      },
      userId,
    )
  } catch (error) {
    // Money was captured but the bill changed meanwhile (e.g. staff recorded a cash payment).
    logger.error(
      { error, invoiceId, paymentId: payment.id, amount: payment.amount },
      'Razorpay payment captured but could not be recorded on the bill; needs manual reconciliation',
    )
    throw error
  }
}

/** Orders older than this are no longer checked (Checkout payments complete within minutes). */
const ORDER_SYNC_WINDOW_MS = 3 * 24 * 60 * 60 * 1000

/** Asks Razorpay for the order's payments and records a successful one on the bill. */
export async function syncCheckoutOrder(record: RazorpayOrderRecord) {
  const { items } = await razorpayRequest<{ items: RazorpayPayment[] }>(
    'GET',
    `/orders/${encodeURIComponent(record.razorpayOrderId)}/payments`,
  )
  const payment = items.find((p) => p.status === 'captured') ?? items.find((p) => p.status === 'authorized')
  if (!payment) return
  await captureAndRecord(record.invoiceId, record.razorpayOrderId, payment, record.createdBy)
  await record.update({ status: RazorpayOrderStatus.PAID })
}

/**
 * Records Checkout payments the app did not report (closed early, lost network…). Runs on a schedule,
 * and for a flat when its residents open their bills. Errors on one order do not stop the others.
 */
export async function syncPendingCheckoutOrders(filter: { unitId?: string } = {}) {
  if (!razorpayConfig.enabled) return
  const records = await RazorpayOrderRecord.findAll({
    where: {
      status: RazorpayOrderStatus.CREATED,
      createdAt: { [Op.gte]: new Date(Date.now() - ORDER_SYNC_WINDOW_MS) },
      ...(filter.unitId ? { unitId: filter.unitId } : {}),
    },
  })
  for (const record of records) {
    await syncCheckoutOrder(record).catch((error) =>
      logger.warn({ error, orderId: record.razorpayOrderId }, 'Could not sync Razorpay order'),
    )
  }
}
