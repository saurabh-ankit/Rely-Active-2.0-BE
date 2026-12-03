import { createHmac, timingSafeEqual } from 'node:crypto'
import { Op } from 'sequelize'
import { razorpayConfig } from '../../config/razorpay/index.js'
import { logger } from '../../config/logger.js'
import { PaymentMethod } from '../../enums/billing.enum.js'
import { RazorpayOrderRecord, RazorpayPaymentLink } from '../../models/index.js'
import { ACTIVE_PAYMENT_LINK_STATUSES, PaymentLinkStatus } from '../../models/razorpayPaymentLink.model.js'
import { roundMoney } from '../../utils/billing/dates.js'
import { BillingError } from './context.js'
import { recordPayment } from './invoice.service.js'
import {
  assertOnlinePaymentEnabled,
  METHOD_MAP,
  payableInvoice,
  razorpayRequest,
  syncCheckoutOrder,
  toPaise,
} from './razorpay.service.js'

/** How long a link stays payable. */
const LINK_VALID_DAYS = 7

interface RemotePaymentLink {
  id: string
  short_url: string
  status: 'created' | 'partially_paid' | 'paid' | 'cancelled' | 'expired'
  amount: number
  amount_paid: number
  payments: { payment_id: string; amount: number; method: string; status: string }[] | null
}

const STATUS_MAP: Record<RemotePaymentLink['status'], PaymentLinkStatus> = {
  created: PaymentLinkStatus.CREATED,
  partially_paid: PaymentLinkStatus.PARTIALLY_PAID,
  paid: PaymentLinkStatus.PAID,
  cancelled: PaymentLinkStatus.CANCELLED,
  expired: PaymentLinkStatus.EXPIRED,
}

const isActive = (link: RazorpayPaymentLink) =>
  (ACTIVE_PAYMENT_LINK_STATUSES as readonly PaymentLinkStatus[]).includes(link.status)

/** Razorpay wants a plain phone number; anything shorter than 10 digits is left out. */
const normalisePhone = (phone: string | null | undefined) => {
  const value = (phone ?? '').replace(/[^\d+]/g, '')
  return value.replace(/\D/g, '').length >= 10 ? value : null
}

export const serializePaymentLink = (link: RazorpayPaymentLink) => ({
  id: link.id,
  gateway: 'RAZORPAY' as const,
  invoiceId: link.invoiceId,
  shortUrl: link.shortUrl,
  amount: Number(link.amount),
  status: link.status,
  sentToPhone: link.sentToPhone,
  sentToEmail: link.sentToEmail,
  expiresAt: link.expiresAt,
  paidAt: link.paidAt,
  createdAt: link.createdAt,
  isTestMode: razorpayConfig.isTestMode,
})

/**
 * Brings a link up to date with Razorpay: every captured payment on it is recorded as a receipt on the
 * bill (once — the Razorpay payment ID is the receipt reference), then the link's status is stored.
 */
export async function syncPaymentLink(link: RazorpayPaymentLink) {
  const remote = await razorpayRequest<RemotePaymentLink>(
    'GET',
    `/payment_links/${encodeURIComponent(link.razorpayLinkId)}`,
  )
  for (const payment of remote.payments ?? []) {
    if (payment.status !== 'captured') continue
    try {
      await recordPayment(
        link.invoiceId,
        null,
        {
          paidAmount: roundMoney(payment.amount / 100),
          paymentMethod: METHOD_MAP[payment.method] ?? PaymentMethod.OTHER,
          paymentReference: payment.payment_id,
          notes: [`Paid online via Razorpay payment link (${payment.method}, ${link.razorpayLinkId})`, link.notes]
            .filter(Boolean)
            .join('\n'),
          handedOverTo: link.handedOverTo,
          dedupeByReference: true,
        },
        link.createdBy,
      )
    } catch (error) {
      // Money was received but the bill changed meanwhile (e.g. staff also recorded a cash payment).
      logger.error(
        { error, invoiceId: link.invoiceId, paymentId: payment.payment_id, linkId: link.razorpayLinkId },
        'Razorpay payment link paid but the payment could not be recorded on the bill; needs manual reconciliation',
      )
    }
  }
  const status = STATUS_MAP[remote.status] ?? link.status
  if (status !== link.status) {
    await link.update({ status, ...(status === PaymentLinkStatus.PAID ? { paidAt: new Date() } : {}) })
  }
  return link
}

/** Syncs the links still awaiting payment; a Razorpay error on one link does not stop the others. */
async function syncActive(links: RazorpayPaymentLink[]) {
  for (const link of links.filter(isActive)) {
    await syncPaymentLink(link).catch((error) =>
      logger.warn({ error, linkId: link.razorpayLinkId }, 'Could not sync Razorpay payment link'),
    )
  }
}

/** A bill's payment links, newest first, synced with Razorpay so paid ones show (and are recorded) now. */
export async function listInvoicePaymentLinks(invoiceId: string, propertyId: string | null) {
  const links = await RazorpayPaymentLink.findAll({
    where: { invoiceId, isDeleted: false, ...(propertyId ? { propertyId } : {}) },
    order: [['createdAt', 'DESC']],
  })
  if (razorpayConfig.enabled) await syncActive(links)
  return links.map(serializePaymentLink)
}

/**
 * Creates a Razorpay payment link for `amount` of the bill and has Razorpay send it to the resident by
 * SMS / email (from the bill's details). Only one link per bill can be awaiting payment at a time.
 */
export async function createInvoicePaymentLink(
  invoiceId: string,
  input: { amount: number; notes?: string | null | undefined; handedOverTo?: string | null | undefined },
  propertyId: string | null,
  userId: string | null,
) {
  assertOnlinePaymentEnabled()
  const { invoice, remaining } = await payableInvoice(invoiceId, propertyId)

  const existing = await RazorpayPaymentLink.findAll({
    where: { invoiceId, isDeleted: false, status: { [Op.in]: [...ACTIVE_PAYMENT_LINK_STATUSES] } },
  })
  await syncActive(existing)
  if (existing.some(isActive)) {
    throw new BillingError(
      'A payment link is already waiting to be paid for this invoice. Cancel it to send a new one.',
      409,
    )
  }

  const amount = roundMoney(input.amount)
  if (!(amount > 0) || Math.round(amount * 100) > Math.round(remaining * 100)) {
    throw new BillingError(`Amount must be between ₹0.01 and ₹${remaining.toFixed(2)}`)
  }

  const phone = normalisePhone(invoice.billToPhone)
  const email = invoice.billToEmail?.trim() || null
  const expiresAt = new Date(Date.now() + LINK_VALID_DAYS * 24 * 60 * 60 * 1000)
  const remote = await razorpayRequest<RemotePaymentLink>('POST', '/payment_links', {
    amount: toPaise(amount),
    currency: razorpayConfig.currency,
    accept_partial: false,
    // Unique per Razorpay account: the invoice number plus a timestamp, as a link can be re-sent.
    reference_id: `${String(invoice.invoiceNumber).slice(0, 30)}-${Date.now().toString(36)}`,
    description: `Invoice ${invoice.invoiceNumber}${invoice.billToUnitNumber ? ` · Flat ${invoice.billToUnitNumber}` : ''}`,
    customer: {
      ...(invoice.billToName ? { name: invoice.billToName } : {}),
      ...(phone ? { contact: phone } : {}),
      ...(email ? { email } : {}),
    },
    notify: { sms: !!phone, email: !!email },
    reminder_enable: true,
    expire_by: Math.floor(expiresAt.getTime() / 1000),
    notes: { invoiceId: invoice.id, unitId: invoice.unitId, invoiceNumber: invoice.invoiceNumber },
  })

  const link = await RazorpayPaymentLink.create({
    invoiceId: invoice.id,
    propertyId: invoice.propertyId,
    razorpayLinkId: remote.id,
    shortUrl: remote.short_url,
    amount,
    status: STATUS_MAP[remote.status] ?? PaymentLinkStatus.CREATED,
    sentToPhone: phone,
    sentToEmail: email,
    notes: input.notes?.trim() || null,
    handedOverTo: input.handedOverTo ?? null,
    expiresAt,
    createdBy: userId,
    updatedBy: userId,
  })
  return serializePaymentLink(link)
}

/** Cancels a link that has not been paid, so it can no longer be used. */
export async function cancelPaymentLink(linkId: string, propertyId: string | null, userId: string | null) {
  assertOnlinePaymentEnabled()
  const link = await RazorpayPaymentLink.findOne({
    where: { id: linkId, isDeleted: false, ...(propertyId ? { propertyId } : {}) },
  })
  if (!link) throw new BillingError('Payment link not found', 404)
  // It may have been paid since it was last checked; that payment is recorded, not cancelled.
  await syncPaymentLink(link)
  if (!isActive(link))
    throw new BillingError(`This payment link is already ${link.status.toLowerCase().replace('_', ' ')}`)
  await razorpayRequest('POST', `/payment_links/${encodeURIComponent(link.razorpayLinkId)}/cancel`)
  await link.update({ status: PaymentLinkStatus.CANCELLED, updatedBy: userId })
  return serializePaymentLink(link)
}

/** Checks every link awaiting payment (the scheduled fallback when no webhook is set up). */
export async function syncActivePaymentLinks() {
  if (!razorpayConfig.enabled) return
  const links = await RazorpayPaymentLink.findAll({
    where: { isDeleted: false, status: { [Op.in]: [...ACTIVE_PAYMENT_LINK_STATUSES] } },
  })
  await syncActive(links)
}

/**
 * Razorpay webhook: records the payment as soon as a payment link (payment_link.* events) or an in-app
 * Checkout order (payment.captured / order.paid) is paid. Needs
 * RAZORPAY_WEBHOOK_SECRET; without it the scheduled sync and opening the bill still pick payments up.
 */
export async function handleRazorpayWebhook(rawBody: Buffer, signature: string | undefined) {
  if (!razorpayConfig.enabled || !razorpayConfig.webhookSecret) throw new BillingError('Webhook not configured', 404)
  const expected = Buffer.from(createHmac('sha256', razorpayConfig.webhookSecret).update(rawBody).digest('hex'))
  const given = Buffer.from(signature ?? '')
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    throw new BillingError('Invalid webhook signature', 400)
  }
  const event = JSON.parse(rawBody.toString('utf8')) as {
    event?: string
    payload?: {
      payment_link?: { entity?: { id?: string } }
      payment?: { entity?: { order_id?: string | null } }
    }
  }
  const linkId = event.payload?.payment_link?.entity?.id
  if (event.event?.startsWith('payment_link.') && linkId) {
    const link = await RazorpayPaymentLink.findOne({ where: { razorpayLinkId: linkId, isDeleted: false } })
    if (link) await syncPaymentLink(link)
    return
  }
  const orderId = event.payload?.payment?.entity?.order_id
  if ((event.event === 'payment.captured' || event.event === 'order.paid') && orderId) {
    const order = await RazorpayOrderRecord.findOne({ where: { razorpayOrderId: orderId } })
    if (order) await syncCheckoutOrder(order)
  }
}
