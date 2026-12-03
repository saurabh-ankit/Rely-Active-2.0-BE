import { Op } from 'sequelize'
import { zohoPaymentsConfig } from '../../config/zohoPayments/index.js'
import { logger } from '../../config/logger.js'
import { PaymentMethod } from '../../enums/billing.enum.js'
import { ZohoPaymentLink, ZohoPaymentSession } from '../../models/index.js'
import { ACTIVE_PAYMENT_LINK_STATUSES, PaymentLinkStatus } from '../../models/razorpayPaymentLink.model.js'
import { ZohoSessionStatus } from '../../models/zohoPayment.model.js'
import { roundMoney } from '../../utils/billing/dates.js'
import { BillingError } from './context.js'
import { recordPayment } from './invoice.service.js'
import { payableInvoice } from './razorpay.service.js'

/** How long a payment link stays payable. */
const LINK_VALID_DAYS = 7
/** App sessions expire after 15 minutes; older ones are no longer checked. */
const SESSION_SYNC_WINDOW_MS = 24 * 60 * 60 * 1000

// ── API access ────────────────────────────────────────────────────────────────

let accessToken: { value: string; expiresAt: number } | null = null
let refreshing: Promise<string> | null = null

/** An OAuth access token from the refresh token, cached until shortly before it expires (about 1 hour). */
async function getAccessToken(force = false): Promise<string> {
  if (!force && accessToken && accessToken.expiresAt > Date.now()) return accessToken.value
  refreshing ??= (async () => {
    const params = new URLSearchParams({
      refresh_token: zohoPaymentsConfig.refreshToken,
      client_id: zohoPaymentsConfig.clientId,
      client_secret: zohoPaymentsConfig.clientSecret,
      grant_type: 'refresh_token',
    })
    const res = await fetch(`${zohoPaymentsConfig.accountsUrl}/oauth/v2/token?${params}`, { method: 'POST' })
    const data = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string }
    if (!res.ok || !data.access_token) {
      logger.error({ status: res.status, error: data.error }, 'Zoho Payments token refresh failed')
      throw new BillingError('Payment gateway error. Please try again.', 502)
    }
    accessToken = { value: data.access_token, expiresAt: Date.now() + ((data.expires_in ?? 3600) - 120) * 1000 }
    return data.access_token
  })().finally(() => {
    refreshing = null
  })
  return refreshing
}

async function zohoRequest<T>(
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  body?: unknown,
  retried = false,
): Promise<T> {
  const token = await getAccessToken(retried)
  const sep = path.includes('?') ? '&' : '?'
  const res = await fetch(
    `${zohoPaymentsConfig.apiUrl}${path}${sep}account_id=${encodeURIComponent(zohoPaymentsConfig.accountId)}`,
    {
      method,
      headers: { Authorization: `Zoho-oauthtoken ${token}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
  )
  // An expired / revoked token: get a fresh one and try once more.
  if (res.status === 401 && !retried) return zohoRequest<T>(method, path, body, true)
  const data = (await res.json().catch(() => ({}))) as { code?: number; message?: string }
  if (!res.ok || (data.code !== undefined && data.code !== 0)) {
    logger.error({ status: res.status, path, code: data.code, message: data.message }, 'Zoho Payments request failed')
    throw new BillingError(data.message || 'Payment gateway error. Please try again.', 502)
  }
  return data as T
}

export function assertZohoEnabled() {
  if (!zohoPaymentsConfig.enabled) throw new BillingError('Online payment is not available', 404)
}

interface ZohoPayment {
  payment_id: string
  amount: string
  amount_captured?: string
  currency: string
  status: string
  payments_session_id?: string
  payment_method?: { type?: string }
}

const METHOD_MAP: Record<string, PaymentMethod> = {
  upi: PaymentMethod.UPI,
  card: PaymentMethod.CARD,
  net_banking: PaymentMethod.NET_BANKING,
}

const getPayment = async (paymentId: string) =>
  (await zohoRequest<{ payment: ZohoPayment }>('GET', `/payments/${encodeURIComponent(paymentId)}`)).payment

/** Records a succeeded Zoho payment on the bill as a receipt (once: the payment ID is the reference). */
async function recordZohoPayment(
  invoiceId: string,
  payment: ZohoPayment,
  source: string,
  extra: { notes?: string | null; handedOverTo?: string | null; userId: string | null },
) {
  const method = payment.payment_method?.type ?? 'online'
  try {
    return await recordPayment(
      invoiceId,
      null,
      {
        paidAmount: roundMoney(Number(payment.amount_captured || payment.amount)),
        paymentMethod: METHOD_MAP[method] ?? PaymentMethod.OTHER,
        paymentReference: payment.payment_id,
        notes: [`Paid online via Zoho Payments (${method}, ${source})`, extra.notes].filter(Boolean).join('\n'),
        handedOverTo: extra.handedOverTo ?? null,
        dedupeByReference: true,
      },
      extra.userId,
    )
  } catch (error) {
    // Money was received but the bill changed meanwhile (e.g. staff also recorded a cash payment).
    logger.error(
      { error, invoiceId, paymentId: payment.payment_id },
      'Zoho payment succeeded but could not be recorded on the bill; needs manual reconciliation',
    )
    throw error
  }
}

/** Zoho wants a 10-digit Indian number (country code separately); anything else is left out. */
const indianPhone = (phone: string | null | undefined) => {
  const digits = (phone ?? '').replace(/\D/g, '')
  const local = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits
  return local.length === 10 ? local : null
}

/** Zoho reference IDs are alphanumeric. */
const referenceId = (invoiceNumber: string) =>
  `${invoiceNumber.replace(/[^A-Za-z0-9]/g, '').slice(0, 40)}${Date.now().toString(36)}`.toUpperCase()

// ── Payment links (admin) ─────────────────────────────────────────────────────

interface RemoteLink {
  payment_link_id: string
  url: string
  status: 'active' | 'paid' | 'canceled' | 'expired'
  payments?: { payment_id: string; status: string }[]
}

const LINK_STATUS_MAP: Record<RemoteLink['status'], PaymentLinkStatus> = {
  active: PaymentLinkStatus.CREATED,
  paid: PaymentLinkStatus.PAID,
  canceled: PaymentLinkStatus.CANCELLED,
  expired: PaymentLinkStatus.EXPIRED,
}

export const isZohoLinkActive = (link: ZohoPaymentLink) =>
  (ACTIVE_PAYMENT_LINK_STATUSES as readonly PaymentLinkStatus[]).includes(link.status)

export const serializeZohoLink = (link: ZohoPaymentLink) => ({
  id: link.id,
  gateway: 'ZOHO_PAYMENTS' as const,
  invoiceId: link.invoiceId,
  shortUrl: link.shortUrl,
  amount: Number(link.amount),
  status: link.status,
  sentToPhone: link.sentToPhone,
  sentToEmail: link.sentToEmail,
  expiresAt: link.expiresAt,
  paidAt: link.paidAt,
  createdAt: link.createdAt,
  isTestMode: zohoPaymentsConfig.isTestMode,
})

/** Brings a link up to date with Zoho, recording each succeeded payment on it as a receipt. */
export async function syncZohoLink(link: ZohoPaymentLink) {
  const { payment_links: remote } = await zohoRequest<{ payment_links: RemoteLink }>(
    'GET',
    `/paymentlinks/${encodeURIComponent(link.zohoLinkId)}`,
  )
  for (const p of remote.payments ?? []) {
    const payment = await getPayment(p.payment_id)
    if (payment.status !== 'succeeded') continue
    await recordZohoPayment(link.invoiceId, payment, `payment link ${link.zohoLinkId}`, {
      notes: link.notes,
      handedOverTo: link.handedOverTo,
      userId: link.createdBy,
    }).catch(() => undefined) // logged in recordZohoPayment
  }
  const status = LINK_STATUS_MAP[remote.status] ?? link.status
  if (status !== link.status) {
    await link.update({ status, ...(status === PaymentLinkStatus.PAID ? { paidAt: new Date() } : {}) })
  }
  return link
}

/** Creates a Zoho payment link for `amount` of the bill; Zoho sends it by SMS / email from the bill's details. */
export async function createZohoLink(
  invoiceId: string,
  input: { amount: number; notes?: string | null | undefined; handedOverTo?: string | null | undefined },
  propertyId: string | null,
  userId: string | null,
) {
  assertZohoEnabled()
  const { invoice, remaining } = await payableInvoice(invoiceId, propertyId)
  const amount = roundMoney(input.amount)
  if (!(amount > 0) || Math.round(amount * 100) > Math.round(remaining * 100)) {
    throw new BillingError(`Amount must be between ₹0.01 and ₹${remaining.toFixed(2)}`)
  }
  const phone = indianPhone(invoice.billToPhone)
  const email = invoice.billToEmail?.trim() || null
  const expiresAt = new Date(Date.now() + LINK_VALID_DAYS * 24 * 60 * 60 * 1000)

  const { payment_links: remote } = await zohoRequest<{ payment_links: RemoteLink }>('POST', '/paymentlinks', {
    amount,
    currency: zohoPaymentsConfig.currency,
    description: `Invoice ${invoice.invoiceNumber}${invoice.billToUnitNumber ? ` · Flat ${invoice.billToUnitNumber}` : ''}`,
    reference_id: referenceId(invoice.invoiceNumber),
    ...(email ? { email } : {}),
    ...(phone ? { phone, phone_country_code: 'IN' } : {}),
    notify_customer: { email: !!email, sms: !!phone },
    expires_at: expiresAt.toISOString().slice(0, 10),
    meta_data: [{ key: 'invoice_id', value: invoice.id }],
  })

  const link = await ZohoPaymentLink.create({
    invoiceId: invoice.id,
    propertyId: invoice.propertyId,
    zohoLinkId: String(remote.payment_link_id),
    shortUrl: remote.url,
    amount,
    status: LINK_STATUS_MAP[remote.status] ?? PaymentLinkStatus.CREATED,
    sentToPhone: phone,
    sentToEmail: email,
    notes: input.notes?.trim() || null,
    handedOverTo: input.handedOverTo ?? null,
    expiresAt,
    createdBy: userId,
    updatedBy: userId,
  })
  return serializeZohoLink(link)
}

export async function cancelZohoLink(link: ZohoPaymentLink, userId: string | null) {
  assertZohoEnabled()
  // It may have been paid since it was last checked; that payment is recorded, not cancelled.
  await syncZohoLink(link)
  if (!isZohoLinkActive(link)) {
    throw new BillingError(`This payment link is already ${link.status.toLowerCase().replace('_', ' ')}`)
  }
  await zohoRequest('PUT', `/paymentlinks/${encodeURIComponent(link.zohoLinkId)}/cancel`)
  await link.update({ status: PaymentLinkStatus.CANCELLED, updatedBy: userId })
  return serializeZohoLink(link)
}

// ── Checkout widget (resident app) ────────────────────────────────────────────

/** Creates a payment session for the bill's remaining balance; the app opens the Zoho widget with it. */
export async function createZohoSession(invoiceId: string, userId: string | null) {
  assertZohoEnabled()
  if (!zohoPaymentsConfig.apiKey) {
    logger.error('ZOHO_PAYMENTS_API_KEY is not set; the app cannot open the Zoho Payments widget')
    throw new BillingError('Online payment is not available', 404)
  }
  const { invoice, remaining } = await payableInvoice(invoiceId)
  const { payments_session: session } = await zohoRequest<{ payments_session: { payments_session_id: string } }>(
    'POST',
    '/paymentsessions',
    {
      amount: remaining,
      currency: zohoPaymentsConfig.currency,
      description: `Bill ${invoice.invoiceNumber}`,
      invoice_number: String(invoice.invoiceNumber).slice(0, 50),
      reference_number: referenceId(invoice.invoiceNumber).slice(0, 50),
      meta_data: [{ key: 'invoice_id', value: invoice.id }],
    },
  )
  await ZohoPaymentSession.create({
    invoiceId: invoice.id,
    unitId: invoice.unitId,
    zohoSessionId: String(session.payments_session_id),
    amount: remaining,
    createdBy: userId,
    updatedBy: userId,
  })
  return {
    gateway: 'ZOHO_PAYMENTS' as const,
    accountId: zohoPaymentsConfig.accountId,
    apiKey: zohoPaymentsConfig.apiKey,
    paymentsSessionId: String(session.payments_session_id),
    amount: remaining,
    currency: zohoPaymentsConfig.currency,
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    isTestMode: zohoPaymentsConfig.isTestMode,
  }
}

/**
 * After the widget: checks the payment with Zoho (amount and method are read from Zoho, never from the
 * app) and records it on the bill. Calling it again for the same payment returns the same receipt.
 */
export async function verifyZohoPayment(
  invoiceId: string,
  input: { paymentsSessionId: string; paymentId: string },
  userId: string | null,
) {
  assertZohoEnabled()
  const session = await ZohoPaymentSession.findOne({
    where: { zohoSessionId: input.paymentsSessionId, invoiceId },
  })
  if (!session) throw new BillingError('This payment does not belong to this bill')
  const payment = await getPayment(input.paymentId)
  if (String(payment.payments_session_id) !== session.zohoSessionId) {
    throw new BillingError('This payment does not belong to this bill')
  }
  if (payment.status !== 'succeeded') throw new BillingError(`Payment is ${payment.status}, not completed`)
  const result = await recordZohoPayment(invoiceId, payment, `session ${session.zohoSessionId}`, { userId })
  await session.update({ status: ZohoSessionStatus.PAID })
  return result
}

/** Asks Zoho for the session's payments and records a succeeded one on the bill. */
async function syncZohoSession(session: ZohoPaymentSession) {
  const { payments_session: remote } = await zohoRequest<{
    payments_session: { payments?: { payment_id: string; status: string }[] }
  }>('GET', `/paymentsessions/${encodeURIComponent(session.zohoSessionId)}`)
  const succeeded = (remote.payments ?? []).find((p) => p.status === 'succeeded')
  if (!succeeded) return
  const payment = await getPayment(succeeded.payment_id)
  if (payment.status !== 'succeeded') return
  await recordZohoPayment(session.invoiceId, payment, `session ${session.zohoSessionId}`, {
    userId: session.createdBy,
  })
  await session.update({ status: ZohoSessionStatus.PAID })
}

// ── Scheduled sync ────────────────────────────────────────────────────────────

/**
 * Records Zoho payments nobody reported: paid links, and app payments whose verify call never arrived.
 * `unitId` limits it to one flat's app payments (when its residents open their bills).
 */
export async function syncPendingZohoPayments(filter: { unitId?: string; linksToo?: boolean } = {}) {
  if (!zohoPaymentsConfig.enabled) return
  const sessions = await ZohoPaymentSession.findAll({
    where: {
      status: ZohoSessionStatus.CREATED,
      createdAt: { [Op.gte]: new Date(Date.now() - SESSION_SYNC_WINDOW_MS) },
      ...(filter.unitId ? { unitId: filter.unitId } : {}),
    },
  })
  for (const session of sessions) {
    await syncZohoSession(session).catch((error) =>
      logger.warn({ error, sessionId: session.zohoSessionId }, 'Could not sync Zoho payment session'),
    )
  }
  if (filter.linksToo === false) return
  const links = await ZohoPaymentLink.findAll({
    where: { isDeleted: false, status: { [Op.in]: [...ACTIVE_PAYMENT_LINK_STATUSES] } },
  })
  for (const link of links) {
    await syncZohoLink(link).catch((error) =>
      logger.warn({ error, linkId: link.zohoLinkId }, 'Could not sync Zoho payment link'),
    )
  }
}
