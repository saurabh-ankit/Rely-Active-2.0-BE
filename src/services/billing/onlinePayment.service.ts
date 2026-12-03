import {
  Invoice,
  PropertyBlock,
  PropertyFloor,
  PropertyUnit,
  RazorpayPaymentLink,
  ZohoPaymentLink,
} from '../../models/index.js'
import { BillingError } from './context.js'
import { type PaymentGateway, resolveGateway } from './paymentGateway.service.js'
import {
  cancelPaymentLink as cancelRazorpayLink,
  createInvoicePaymentLink as createRazorpayLink,
  listInvoicePaymentLinks as listRazorpayLinks,
  syncActivePaymentLinks as syncRazorpayLinks,
} from './paymentLink.service.js'
import {
  createInvoiceOrder,
  syncPendingCheckoutOrders,
  verifyInvoicePayment,
  type VerifyPaymentInput,
} from './razorpay.service.js'
import {
  cancelZohoLink,
  createZohoLink,
  createZohoSession,
  isZohoLinkActive,
  serializeZohoLink,
  syncPendingZohoPayments,
  syncZohoLink,
  verifyZohoPayment,
} from './zohoPayments.service.js'

/**
 * Online payment, whichever gateway the bill's property uses (Global Settings → Payment Gateway):
 * payment links sent from the web panel, and paying in the resident app.
 */

const invoiceProperty = async (invoiceId: string, propertyId: string | null = null) => {
  const invoice = await Invoice.findOne({
    where: { id: invoiceId, isDeleted: false, ...(propertyId ? { propertyId } : {}) },
    attributes: ['id', 'propertyId'],
  })
  if (!invoice) throw new BillingError('Bill not found', 404)
  return invoice.propertyId
}

/** The gateway the bill is paid through; an error when online payment is off for its property. */
export async function gatewayForInvoice(invoiceId: string, propertyId: string | null = null): Promise<PaymentGateway> {
  const gateway = await resolveGateway(await invoiceProperty(invoiceId, propertyId))
  if (!gateway) throw new BillingError('Online payment is not available', 404)
  return gateway
}

/** Web panel: whether online payment is on for the property, and through which gateway. */
export async function onlinePaymentStatus(propertyId: string | null) {
  const gateway = await resolveGateway(propertyId)
  return { enabled: !!gateway, gateway }
}

/** Resident app: the same for the property a flat belongs to. */
export async function onlinePaymentStatusForUnit(unitId: string) {
  const unit = await PropertyUnit.findOne({
    where: { id: unitId, isDeleted: false },
    attributes: ['id'],
    include: [
      {
        model: PropertyFloor,
        as: 'floor',
        attributes: ['id'],
        include: [{ model: PropertyBlock, as: 'block', attributes: ['id', 'propertyId'] }],
      },
    ],
  })
  const floor = (unit as (PropertyUnit & { floor?: PropertyFloor & { block?: PropertyBlock } }) | null)?.floor
  return onlinePaymentStatus(floor?.block?.propertyId ?? null)
}

// ── Payment links (web panel) ─────────────────────────────────────────────────

/** The bill's payment links from every gateway, newest first; pending ones are checked first. */
export async function listPaymentLinks(invoiceId: string, propertyId: string | null) {
  const razorpay = await listRazorpayLinks(invoiceId, propertyId)
  const zohoLinks = await ZohoPaymentLink.findAll({
    where: { invoiceId, isDeleted: false, ...(propertyId ? { propertyId } : {}) },
  })
  for (const link of zohoLinks.filter(isZohoLinkActive)) await syncZohoLink(link).catch(() => undefined)
  return [...razorpay, ...zohoLinks.map(serializeZohoLink)].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  )
}

/** Creates a payment link through the property's gateway. Only one link per bill can await payment. */
export async function createPaymentLink(
  invoiceId: string,
  input: { amount: number; notes?: string | null | undefined; handedOverTo?: string | null | undefined },
  propertyId: string | null,
  userId: string | null,
) {
  const gateway = await gatewayForInvoice(invoiceId, propertyId)
  const pending = (await listPaymentLinks(invoiceId, propertyId)).some(
    (l) => l.status === 'CREATED' || l.status === 'PARTIALLY_PAID',
  )
  if (pending) {
    throw new BillingError(
      'A payment link is already waiting to be paid for this invoice. Cancel it to send a new one.',
      409,
    )
  }
  if (gateway === 'ZOHO_PAYMENTS') return createZohoLink(invoiceId, input, propertyId, userId)
  return createRazorpayLink(invoiceId, input, propertyId, userId)
}

export async function cancelPaymentLink(linkId: string, propertyId: string | null, userId: string | null) {
  const scope = { id: linkId, isDeleted: false, ...(propertyId ? { propertyId } : {}) }
  if (await RazorpayPaymentLink.count({ where: scope })) {
    return cancelRazorpayLink(linkId, propertyId, userId)
  }
  const zohoLink = await ZohoPaymentLink.findOne({ where: scope })
  if (!zohoLink) throw new BillingError('Payment link not found', 404)
  return cancelZohoLink(zohoLink, userId)
}

// ── Paying in the resident app ────────────────────────────────────────────────

/** Starts paying the bill's remaining balance: what the app needs to open its gateway's checkout. */
export async function startAppPayment(invoiceId: string, userId: string | null) {
  const gateway = await gatewayForInvoice(invoiceId)
  if (gateway === 'ZOHO_PAYMENTS') return createZohoSession(invoiceId, userId)
  return { gateway, ...(await createInvoiceOrder(invoiceId, userId)) }
}

/** After checkout: verifies the payment with its gateway and records it on the bill. */
export async function verifyAppPayment(
  invoiceId: string,
  input:
    | ({ gateway: 'RAZORPAY' } & VerifyPaymentInput)
    | { gateway: 'ZOHO_PAYMENTS'; paymentsSessionId: string; paymentId: string },
  userId: string | null,
) {
  if (input.gateway === 'ZOHO_PAYMENTS') return verifyZohoPayment(invoiceId, input, userId)
  return verifyInvoicePayment(invoiceId, input, userId)
}

// ── Payments nobody reported ──────────────────────────────────────────────────

/** A flat's app payments that were made but not verified (when its residents open their bills). */
export async function syncUnitPayments(unitId: string) {
  await syncPendingCheckoutOrders({ unitId })
  await syncPendingZohoPayments({ unitId, linksToo: false })
}

/** Every pending payment link and app payment, on all gateways (scheduled). */
export async function syncAllPendingPayments() {
  await syncRazorpayLinks()
  await syncPendingCheckoutOrders()
  await syncPendingZohoPayments()
}
