import {
  MaterialChargeType,
  ServiceBillingCycle,
  ServiceChargeType,
  ServiceExecutionType,
  ServicePayer,
  VendorSettlementCycle,
  TicketChargeStatus,
  TicketChargeType,
  CommissionType,
  VendorSettlementStatus,
} from '../enums/serviceBilling.enum.js'
import type { ServiceBillingTerms } from '../models/serviceBillingRule.model.js'
import type { OutsourcedDetails } from '../models/outsourcedVendor.model.js'
import { TicketStatus } from '../enums/ticket.enum.js'
import { HttpError } from '../middlewares/error/http-error.js'
import { roundMoney } from './billing/dates.js'
import { allocateProportionally } from './pettyCashSplit.util.js'

/** scopeKey of a property's default rule. */
export const DEFAULT_SCOPE = 'DEFAULT'

export const scopeKeyOf = (jobCategoryId: string | null): string => jobCategoryId ?? DEFAULT_SCOPE

/** A property without rules: staff enter an amount and it goes on the resident's next monthly bill. */
export const FALLBACK_TERMS: Readonly<ServiceBillingTerms> = {
  executionType: ServiceExecutionType.BOTH,
  serviceChargeType: ServiceChargeType.CHARGEABLE,
  defaultServiceAmount: null,
  materialChargeType: MaterialChargeType.CHARGEABLE,
  billingCycle: ServiceBillingCycle.MONTHLY,
  paymentResponsibility: ServicePayer.RESIDENT,
  commissionEnabled: false,
  commissionType: null,
  commissionValue: null,
  vendorSettlement: VendorSettlementCycle.PER_TRANSACTION,
  pettyCashCategoryId: null,
}

const { serviceChargeType, materialChargeType, paymentResponsibility, vendorSettlement, pettyCashCategoryId } =
  FALLBACK_TERMS
/**
 * Settings a rule no longer chooses: an admin decides these on the ticket or when paying instead. They stay
 * stored because tickets raised earlier may have other values.
 */
export const FIXED_TERMS = {
  serviceChargeType,
  materialChargeType,
  paymentResponsibility,
  vendorSettlement,
  pettyCashCategoryId,
}

export type RuleChoices = Omit<ServiceBillingTerms, keyof typeof FIXED_TERMS>

/** Every setting of a rule, in display order. */
export const TERM_FIELDS = Object.keys(FALLBACK_TERMS) as (keyof ServiceBillingTerms)[]

export const COMMISSION_FIELDS: readonly string[] = ['commissionEnabled', 'commissionType', 'commissionValue']

export const termsOf = (source: ServiceBillingTerms): ServiceBillingTerms =>
  Object.fromEntries(TERM_FIELDS.map((field) => [field, source[field]])) as unknown as ServiceBillingTerms

/** The full terms of a rule. Commission is cleared when it cannot apply, so a hidden leftover never does later. */
export function normalizeTerms(terms: RuleChoices): ServiceBillingTerms {
  const commission = terms.executionType !== ServiceExecutionType.IN_HOUSE && terms.commissionEnabled
  return {
    ...terms,
    ...FIXED_TERMS,
    commissionEnabled: commission,
    commissionType: commission ? terms.commissionType : null,
    commissionValue: commission ? terms.commissionValue : null,
  }
}

/** The rule for a job category: its own, else the property default, else none. */
export function pickRule<T extends { scopeKey: string }>(rules: T[], jobCategoryId: string | null): T | null {
  const byScope = (scope: string) => rules.find((rule) => rule.scopeKey === scope)
  return (jobCategoryId ? byScope(jobCategoryId) : undefined) ?? byScope(DEFAULT_SCOPE) ?? null
}

export interface TermChange {
  field: keyof ServiceBillingTerms
  oldValue: string | null
  newValue: string | null
}

const asText = (value: unknown): string | null => (value === null || value === undefined ? null : String(value))

/** The settings that differ. `before` null: a new rule (all its choices); `after` null: a removed one. */
export function diffTerms(before: ServiceBillingTerms | null, after: ServiceBillingTerms | null): TermChange[] {
  const from: Partial<ServiceBillingTerms> = before ?? FIXED_TERMS
  const to: Partial<ServiceBillingTerms> = after ?? FIXED_TERMS
  return TERM_FIELDS.map((field) => ({
    field,
    oldValue: asText(from[field]),
    newValue: asText(to[field]),
  })).filter((change) => change.oldValue !== change.newValue)
}

export const CHARGE_TYPE_LABELS: Record<TicketChargeType, string> = {
  [TicketChargeType.SERVICE]: 'Service charge',
  [TicketChargeType.CONSUMABLE]: 'Consumable',
  [TicketChargeType.REPLACEMENT]: 'Replacement',
  [TicketChargeType.PURCHASE]: 'Purchase',
}

export const isMaterial = (type: TicketChargeType) => type !== TicketChargeType.SERVICE

/** What the line made from a rule's usual service charge is called. */
export const USUAL_CHARGE = 'Service'

/** The service charge set in Service Billing: the ticket's first one. It cannot be removed or waived. */
export const fixedServiceCharge = <T extends { chargeType: TicketChargeType; adjustsChargeId: string | null }>(
  charges: T[],
  terms: Pick<ServiceBillingTerms, 'defaultServiceAmount' | 'serviceChargeType'>,
): T | undefined =>
  Number(terms.defaultServiceAmount) > 0 && terms.serviceChargeType === ServiceChargeType.CHARGEABLE
    ? charges.find((c) => c.chargeType === TicketChargeType.SERVICE && !c.adjustsChargeId)
    : undefined

/** A line still exactly as the rule's usual service charge put it on the ticket. */
export const isUsualCharge = (
  charge: {
    chargeType: TicketChargeType
    description: string
    amount: number
    status: TicketChargeStatus
    adjustsChargeId: string | null
  },
  terms: Pick<ServiceBillingTerms, 'defaultServiceAmount'>,
) =>
  charge.chargeType === TicketChargeType.SERVICE &&
  charge.status === TicketChargeStatus.DRAFT &&
  !charge.adjustsChargeId &&
  charge.description === USUAL_CHARGE &&
  Number(charge.amount) === Number(terms.defaultServiceAmount)

export const chargeAmount = (quantity: number, unitPrice: number) => roundMoney(quantity * unitPrice)

/** Stops someone being assigned to work the ticket's billing rule keeps for the other kind of staff. */
export function assertExecutionType(executionType: ServiceExecutionType, outsourced: boolean): void {
  if (executionType === ServiceExecutionType.IN_HOUSE && outsourced) {
    throw new HttpError(400, 'This service is done by in-house staff only. Assign an in-house person.')
  }
  if (executionType === ServiceExecutionType.THIRD_PARTY && !outsourced) {
    throw new HttpError(400, 'This service is done by outsourced staff only. Assign an outsourced person.')
  }
}

export interface PayerContext {
  terms: Pick<ServiceBillingTerms, 'serviceChargeType' | 'materialChargeType' | 'paymentResponsibility'>
  /** The assigned person is outsourced: work the resident does not pay for still has to be paid to them. */
  outsourced: boolean
  /** The ticket belongs to a flat or a resident, so there is a bill to put a charge on. */
  hasBill: boolean
}

/** Who pays a line: what was asked for when the rule allows it, else the rule's own answer. */
export function resolvePayer(type: TicketChargeType, requested: ServicePayer | undefined, ctx: PayerContext) {
  const { terms, outsourced, hasBill } = ctx
  const included = !isMaterial(type) && terms.serviceChargeType === ServiceChargeType.INCLUDED
  const freeMaterial = isMaterial(type) && terms.materialChargeType === MaterialChargeType.NON_CHARGEABLE
  if (included && !outsourced) {
    throw new HttpError(
      400,
      'This service is included in maintenance, so it cannot have a service charge. Materials can be added separately.',
    )
  }
  const residentCanPay = hasBill && !included && !freeMaterial
  const payer = requested ?? (residentCanPay ? terms.paymentResponsibility : ServicePayer.CLIENT)
  if (payer === ServicePayer.RESIDENT && !residentCanPay) {
    throw new HttpError(
      400,
      included
        ? 'This service is included in maintenance, so the resident cannot be charged for it.'
        : freeMaterial
          ? 'Materials are not chargeable to the resident for this service.'
          : 'This ticket has no flat or resident to charge.',
    )
  }
  return payer
}

/**
 * The status a line is entered with. An outsourced person earns from the amounts, so those wait for an
 * admin at Verify & Close; in-house ones count as soon as the work is completed, as a single amount does.
 */
export function enteredStatus(ticketStatus: TicketStatus, outsourced: boolean): TicketChargeStatus {
  if (ticketStatus === TicketStatus.CLOSED) return TicketChargeStatus.CONFIRMED
  if (ticketStatus === TicketStatus.RESOLVED && !outsourced) return TicketChargeStatus.CONFIRMED
  return TicketChargeStatus.DRAFT
}

export interface ChargeLike {
  id: string
  amount: number
  payer: ServicePayer
  status: TicketChargeStatus
  adjustsChargeId: string | null
}

/** What the resident pays for the ticket, or null when that is nothing. Kept on tickets.invoiceAmount. */
export function residentTotal(charges: Pick<ChargeLike, 'amount' | 'payer' | 'status'>[]): number | null {
  const total = roundMoney(
    charges
      .filter((c) => c.payer === ServicePayer.RESIDENT && c.status !== TicketChargeStatus.WAIVED)
      .reduce((sum, c) => sum + c.amount, 0),
  )
  return total > 0 ? total : null
}

/** An invoiced line with every correction made to it so far. */
export const correctedAmount = (charge: ChargeLike, charges: ChargeLike[]) =>
  roundMoney(charge.amount + charges.filter((c) => c.adjustsChargeId === charge.id).reduce((s, c) => s + c.amount, 0))

export interface CommissionTerms {
  commissionType: CommissionType | null
  commissionValue: number | null
}

/** A person's own commission wins over the billing rule the ticket was raised under. */
export function commissionTermsFor(
  person: CommissionTerms | null,
  rule: CommissionTerms & { commissionEnabled: boolean },
): CommissionTerms {
  if (person?.commissionType) {
    return { commissionType: person.commissionType, commissionValue: person.commissionValue ?? 0 }
  }
  return rule.commissionEnabled && rule.commissionType
    ? { commissionType: rule.commissionType, commissionValue: rule.commissionValue ?? 0 }
    : { commissionType: null, commissionValue: null }
}

/** Never more than the service amount: the client cannot keep money the service did not cost. */
export function commissionOn(serviceAmount: number, { commissionType, commissionValue }: CommissionTerms): number {
  if (!commissionType || !commissionValue || serviceAmount <= 0) return 0
  const commission =
    commissionType === CommissionType.PERCENTAGE ? (serviceAmount * commissionValue) / 100 : commissionValue
  return roundMoney(Math.min(serviceAmount, Math.max(0, commission)))
}

export interface SettledCharge {
  id: string
  chargeType: TicketChargeType
  amount: number
  status: TicketChargeStatus
  suppliedByVendor: boolean
  adjustsChargeId: string | null
}

/**
 * What an outsourced person earns from a ticket's lines, before GST: the whole service less the
 * commission, and the materials they supplied in full. Who pays a line, or that the resident's part was
 * waived, does not change what the person is owed. Lines still to be confirmed count only in an estimate.
 */
export function settlementAmounts(charges: SettledCharge[], terms: CommissionTerms, includeDrafts = false) {
  const counted = charges.filter((c) => includeDrafts || c.status !== TicketChargeStatus.DRAFT)
  // A correction belongs to whoever supplied the line it corrects.
  const byVendor = (c: SettledCharge) =>
    (c.adjustsChargeId ? charges.find((o) => o.id === c.adjustsChargeId) : c)?.suppliedByVendor ?? false
  const sum = (lines: SettledCharge[]) => Math.max(0, roundMoney(lines.reduce((total, c) => total + c.amount, 0)))

  const serviceAmount = sum(counted.filter((c) => c.chargeType === TicketChargeType.SERVICE))
  const materialAmount = sum(counted.filter((c) => c.chargeType !== TicketChargeType.SERVICE && byVendor(c)))
  const commissionAmount = commissionOn(serviceAmount, terms)
  return {
    serviceAmount,
    materialAmount,
    commissionAmount,
    payableAmount: roundMoney(serviceAmount - commissionAmount + materialAmount),
  }
}

export function settlementStatus(payable: number, paid: number): VendorSettlementStatus {
  if (paid >= payable - 0.004) return VendorSettlementStatus.PAID
  return paid > 0 ? VendorSettlementStatus.PARTIALLY_PAID : VendorSettlementStatus.UNPAID
}

export interface InvoiceForShare {
  /** The invoice's own amount with GST: without the older balances carried into it. */
  ownTotal: number
  /** The part of its charges a discount took off, 0 to 1. */
  discountShare: number
}

/**
 * How much of a ticket's charges one payment covers, without GST. `lines` is what the ticket has on the
 * invoice (corrections can be negative); `paidBefore` and `paidAfter` are what was paid towards the
 * invoice's own amount. Taking the difference of the two makes part payments add up to the exact total.
 */
export function ticketShareOfPayment(
  lines: number[],
  { ownTotal, discountShare }: InvoiceForShare,
  paidBefore: number,
  paidAfter: number,
): number {
  if (ownTotal <= 0) return 0
  const charged = lines.reduce((sum, line) => sum + line, 0) * (1 - discountShare)
  const covered = (paid: number) => roundMoney(charged * Math.min(1, Math.max(0, paid / ownTotal)))
  return roundMoney(covered(paidAfter) - covered(paidBefore))
}

/** A petty cash category an expense was paid from; one without a link is known by its name only. */
export interface CashCategory {
  categoryId: string | null
  category: string
  departmentId: string | null
}

export interface CashAmount extends CashCategory {
  amount: number
}

const keyOf = (c: CashCategory) => c.categoryId ?? `name:${c.category.trim().toLowerCase()}`

/** One row per category, in the order they first appear. */
function perCategory(rows: CashAmount[]): Map<string, CashAmount> {
  const sums = new Map<string, CashAmount>()
  for (const row of rows) {
    const found = sums.get(keyOf(row))
    if (found) found.amount = roundMoney(found.amount + row.amount)
    else sums.set(keyOf(row), { ...row })
  }
  return sums
}

/**
 * What belongs back in petty cash of what a resident paid for an expense. `spent` is what petty cash paid
 * for it. When petty cash paid only part of the bill (the rest came from the bank, or is still owed) only
 * that part of the resident's money goes back; several categories share it as they shared the cost.
 */
export function putBackTargets(residentPaid: number, payable: number, spent: CashAmount[]): CashAmount[] {
  const categories = [...perCategory(spent).values()].filter((c) => c.amount > 0)
  const cash = roundMoney(categories.reduce((sum, c) => sum + c.amount, 0))
  if (cash <= 0) return []
  const part = Math.min(1, cash / Math.max(payable, cash))
  const total = roundMoney(residentPaid * part)
  const shares = allocateProportionally(
    Math.abs(total),
    categories.map((c) => c.amount),
  )
  return categories.map((c, i) => ({ ...c, amount: Math.sign(total) * (shares[i] ?? 0) }))
}

/** The entries that take petty cash from what was put back so far to what belongs there. Negative = taken out. */
export function putBackChanges(targets: CashAmount[], already: CashAmount[]): CashAmount[] {
  const changes = perCategory([...targets, ...already.map((a) => ({ ...a, amount: -a.amount }))])
  return [...changes.values()].filter((c) => Math.abs(c.amount) >= 0.005)
}

/** One movement of a person's account: work that was closed (`earned`) or money they were given (`paid`). */
export interface LedgerEvent {
  /** Local day, YYYY-MM-DD. */
  day: string
  earned: number
  paid: number
}

/**
 * A person's account over a range of days: what they were owed before it, each movement in date order
 * with the balance after it, and what they are owed at the end. On one day, work comes before payments.
 */
export function buildStatement<T extends LedgerEvent>(events: T[], from: string, to: string) {
  const net = (e: LedgerEvent) => e.earned - e.paid
  const opening = roundMoney(events.filter((e) => e.day < from).reduce((sum, e) => sum + net(e), 0))
  const inRange = events
    .filter((e) => e.day >= from && e.day <= to)
    .sort((a, b) => a.day.localeCompare(b.day) || Number(a.paid > 0) - Number(b.paid > 0))
  let balance = opening
  const rows = inRange.map((event) => {
    balance = roundMoney(balance + net(event))
    return { ...event, balance }
  })
  const sum = (key: 'earned' | 'paid') => roundMoney(inRange.reduce((total, e) => total + e[key], 0))
  return { opening, rows, earned: sum('earned'), paid: sum('paid'), closing: balance }
}

/** A few ticket numbers by name, the rest as a count. */
export const ticketList = (numbers: string[], shown = 5) =>
  numbers.length === 1
    ? `ticket ${numbers[0]}`
    : `${numbers.length} tickets: ${numbers.slice(0, shown).join(', ')}${numbers.length > shown ? ` and ${numbers.length - shown} more` : ''}`

export const EMPTY_OUTSOURCED: Readonly<OutsourcedDetails> = {
  agencyName: null,
  gstNumber: null,
  upiId: null,
  bankAccountName: null,
  bankAccountNumber: null,
  bankIfsc: null,
  commissionType: null,
  commissionValue: null,
}

/** Every detail, in display order. */
export const OUTSOURCED_FIELDS = Object.keys(EMPTY_OUTSOURCED) as (keyof OutsourcedDetails)[]

export const outsourcedDetailsOf = (source: OutsourcedDetails): OutsourcedDetails =>
  Object.fromEntries(OUTSOURCED_FIELDS.map((f) => [f, source[f] ?? null])) as unknown as OutsourcedDetails

/** The stored details with what was sent on top; a field that was not sent keeps its value. */
export function mergeOutsourced(
  stored: OutsourcedDetails | null,
  sent: { [K in keyof OutsourcedDetails]?: OutsourcedDetails[K] | undefined },
): OutsourcedDetails {
  const base = stored ?? EMPTY_OUTSOURCED
  return Object.fromEntries(
    OUTSOURCED_FIELDS.map((f) => [f, sent[f] === undefined ? (base[f] ?? null) : sent[f]]),
  ) as unknown as OutsourcedDetails
}

/** What is wrong with the details as a whole (each field's own format is checked with the request). */
export function outsourcedProblem(d: OutsourcedDetails): string | null {
  const bank = [d.bankAccountName, d.bankAccountNumber, d.bankIfsc]
  if (bank.some(Boolean) && !bank.every(Boolean)) {
    return 'Enter the account holder name, account number and IFSC code together, or leave all three empty.'
  }
  if ((d.commissionType === null) !== (d.commissionValue === null)) {
    return 'Choose a commission type and enter its value, or use the property rule.'
  }
  if (d.commissionType === 'PERCENTAGE' && d.commissionValue! > 100) return 'Commission cannot be more than 100%.'
  return null
}

export const commissionChanged = (a: OutsourcedDetails, b: OutsourcedDetails): boolean =>
  a.commissionType !== b.commissionType || a.commissionValue !== b.commissionValue

/** The history shows only the end of an account number. */
const maskedText = (field: keyof OutsourcedDetails, value: string | number | null): string | null => {
  if (value === null) return null
  return field === 'bankAccountNumber' ? `••••${String(value).slice(-4)}` : String(value)
}

/** The details that differ, for the history. null = in-house. */
export function diffOutsourced(before: OutsourcedDetails | null, after: OutsourcedDetails | null) {
  const changes: { field: string; oldValue: string | null; newValue: string | null }[] = []
  if (!before !== !after) {
    changes.push({
      field: 'employmentType',
      oldValue: before ? 'OUTSOURCED' : 'IN_HOUSE',
      newValue: after ? 'OUTSOURCED' : 'IN_HOUSE',
    })
  }
  for (const field of OUTSOURCED_FIELDS) {
    const from = before?.[field] ?? null
    const to = after?.[field] ?? null
    if (from !== to) changes.push({ field, oldValue: maskedText(field, from), newValue: maskedText(field, to) })
  }
  return changes
}
