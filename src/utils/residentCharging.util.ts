/**
 * What the resident app shows about a ticket's cost. Built field by field from what residents may see:
 * never what the community pays, an outsourced person's earnings, or amounts nobody has confirmed yet.
 */
import { InvoiceStatus } from '../enums/billing.enum.js'
import {
  MaterialChargeType,
  ServiceBillingCycle,
  ServiceChargeType,
  ServicePayer,
  TicketChargeStatus,
  type TicketChargeType,
} from '../enums/serviceBilling.enum.js'
import { TicketStatus } from '../enums/ticket.enum.js'
import type { ServiceBillingTerms } from '../models/serviceBillingRule.model.js'
import { CHARGE_TYPE_LABELS, isUsualCharge, residentTotal } from './serviceBilling.util.js'
import { roundMoney } from './billing/dates.js'

/** INCLUDED: covered by maintenance. COMMUNITY: chargeable, but the community pays. RESIDENT: the resident pays. */
export type ResidentCost = 'INCLUDED' | 'COMMUNITY' | 'RESIDENT'

export interface ResidentTerms {
  service: ResidentCost
  /** The usual service charge before GST, when the resident pays one and it is known upfront. */
  serviceAmount: number | null
  materials: ResidentCost
  billedOn: 'SEPARATE_BILL' | 'MONTHLY_BILL'
}

type TermsInput = Pick<
  ServiceBillingTerms,
  'serviceChargeType' | 'defaultServiceAmount' | 'materialChargeType' | 'paymentResponsibility'
> & { billingCycle: string }

export function residentTerms(terms: TermsInput): ResidentTerms {
  const chargeable: ResidentCost = terms.paymentResponsibility === ServicePayer.CLIENT ? 'COMMUNITY' : 'RESIDENT'
  const service = terms.serviceChargeType === ServiceChargeType.INCLUDED ? 'INCLUDED' : chargeable
  return {
    service,
    serviceAmount: service === 'RESIDENT' && terms.defaultServiceAmount ? Number(terms.defaultServiceAmount) : null,
    materials: terms.materialChargeType === MaterialChargeType.NON_CHARGEABLE ? 'INCLUDED' : chargeable,
    billedOn: terms.billingCycle === ServiceBillingCycle.IMMEDIATE ? 'SEPARATE_BILL' : 'MONTHLY_BILL',
  }
}

interface ChargeInput {
  id: string
  chargeType: TicketChargeType
  description: string
  quantity: number
  unitPrice: number
  amount: number
  payer: ServicePayer
  status: TicketChargeStatus
  adjustsChargeId: string | null
  invoiceId: string | null
}

export interface ResidentChargingInput {
  ticket: { id: string; status: TicketStatus; invoiceAmount: number | string | null | undefined }
  /** The terms the ticket was raised under; null when the property had set none up. */
  terms: TermsInput | null
  charges: ChargeInput[]
  /** The live invoices the ticket is on. */
  invoices: { id: string; invoiceNumber: string; status: InvoiceStatus }[]
  gstEnabled: boolean
}

export interface ResidentCharging {
  terms: ResidentTerms | null
  charges: {
    id: string
    label: string
    description: string | null
    quantity: number
    unitPrice: number
    amount: number
    isWaived: boolean
  }[]
  /** Confirmed charges before GST; null when there is nothing to pay. */
  total: number | null
  /** GST comes on top of these amounts on the bill. */
  plusGst: boolean
  /** The resident has amounts that are entered but not confirmed yet. */
  awaitingConfirmation: boolean
  /** Some of the total is not on a bill yet. */
  hasUnbilled: boolean
  bills: { id: string; invoiceNumber: string; status: InvoiceStatus }[]
}

/** Null when there is nothing to say: no terms and no charges, or a ticket closed without doing the work. */
export function residentCharging(input: ResidentChargingInput): ResidentCharging | null {
  const { ticket, invoices } = input
  if (ticket.status === TicketStatus.CANCELLED) return null

  // Residents don't see draft invoices, so a charge on one is not billed yet as far as they know.
  const bills = invoices
    .filter((i) => i.status !== InvoiceStatus.DRAFT)
    .map(({ id, invoiceNumber, status }) => ({ id, invoiceNumber, status }))
  const billIds = new Set(bills.map((b) => b.id))
  const terms = input.terms && residentTerms(input.terms)

  const own = input.charges.filter((c) => c.payer === ServicePayer.RESIDENT)
  const confirmed = own.filter((c) => c.status === TicketChargeStatus.CONFIRMED)
  // Tickets without charge lines may have a single amount instead; it counts once the work is done.
  const single = input.charges.length === 0 ? Number(ticket.invoiceAmount) || 0 : 0
  const isDone = ticket.status === TicketStatus.RESOLVED || ticket.status === TicketStatus.CLOSED
  // Until the work is done, the terms already say what the usual charge is.
  const saidByTerms = (c: ChargeInput) => !isDone && !!input.terms && isUsualCharge(c, input.terms)
  const awaitingConfirmation =
    own.some((c) => c.status === TicketChargeStatus.DRAFT && !saidByTerms(c)) || (single > 0 && !isDone)

  const charges = own
    .filter((c) => c.status !== TicketChargeStatus.DRAFT)
    .map((c) => ({
      id: c.id,
      label: c.adjustsChargeId ? 'Correction' : CHARGE_TYPE_LABELS[c.chargeType],
      description: c.description as string | null,
      quantity: Number(c.quantity),
      unitPrice: Number(c.unitPrice),
      amount: Number(c.amount),
      isWaived: c.status === TicketChargeStatus.WAIVED,
    }))
  if (single > 0 && isDone) {
    charges.push({
      id: ticket.id,
      label: 'Service charge',
      description: null,
      quantity: 1,
      unitPrice: single,
      amount: single,
      isWaived: false,
    })
  }
  if (!terms && charges.length === 0 && !awaitingConfirmation) return null

  return {
    terms,
    charges,
    total: single > 0 ? (isDone ? single : null) : residentTotal(confirmed),
    plusGst: input.gstEnabled,
    awaitingConfirmation,
    hasUnbilled:
      single > 0 ? isDone && bills.length === 0 : confirmed.some((c) => !c.invoiceId || !billIds.has(c.invoiceId)),
    bills,
  }
}

/** What a resident has to pay back for an expense, and how far that has come. All amounts are without GST. */
export enum ResidentDueStatus {
  /** On no invoice yet. */
  NOT_BILLED = 'NOT_BILLED',
  /** On an invoice, nothing received. */
  BILLED = 'BILLED',
  PARTLY_RECEIVED = 'PARTLY_RECEIVED',
  RECEIVED = 'RECEIVED',
}

/** One charge to the resident. On an invoice, `amount` is what is left of it after the invoice's discount. */
export interface DueCharge {
  amount: number
  billed: boolean
  /** Its invoice is paid in full. */
  settled: boolean
}

export interface DueAmounts {
  status: ResidentDueStatus
  amount: number
  billed: number
  received: number
}

const sumOf = (values: number[]) => roundMoney(values.reduce((sum, v) => sum + v, 0))

function withStatus(amount: number, billed: number, received: number, onInvoice: boolean): DueAmounts {
  const status =
    onInvoice && amount - received < 0.005
      ? ResidentDueStatus.RECEIVED
      : received > 0
        ? ResidentDueStatus.PARTLY_RECEIVED
        : onInvoice
          ? ResidentDueStatus.BILLED
          : ResidentDueStatus.NOT_BILLED
  return { status, amount, billed, received }
}

/**
 * `recorded` is what residents' payments were booked to these charges. Payments from before that was kept
 * are not in it, so a fully paid invoice counts as received in any case. Null when nothing is charged.
 */
export function residentDue(charges: DueCharge[], recorded: number): DueAmounts | null {
  const billed = charges.filter((c) => c.billed)
  const amount = sumOf(charges.map((c) => c.amount))
  if (amount <= 0 && billed.length === 0) return null
  const settled = sumOf(billed.filter((c) => c.settled).map((c) => c.amount))
  const received = Math.max(0, Math.min(amount, Math.max(recorded, settled)))
  return withStatus(amount, sumOf(billed.map((c) => c.amount)), received, billed.length > 0)
}

/** One petty cash payment can cover several expenses: where they stand together. */
export function combineDues(dues: DueAmounts[]): DueAmounts {
  return withStatus(
    sumOf(dues.map((d) => d.amount)),
    sumOf(dues.map((d) => d.billed)),
    sumOf(dues.map((d) => d.received)),
    dues.some((d) => d.status !== ResidentDueStatus.NOT_BILLED),
  )
}
