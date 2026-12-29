import { Op, Transaction } from 'sequelize'
import sequelize from '../config/db/index.js'
import {
  ServiceBillingAuditAction,
  ServiceBillingAuditEntity,
  SettlementEntryType,
  VendorSettlementStatus,
  type VendorSettlementCycle,
} from '../enums/serviceBilling.enum.js'
import { TicketStatus } from '../enums/ticket.enum.js'
import { HttpError } from '../middlewares/error/http-error.js'
import {
  Department,
  JobCategory,
  OutsourcedVendor,
  PettyCash,
  PettyCashCategory,
  Ticket,
  TicketBilling,
  TicketCharge,
  TicketSettlementEntry,
  TicketVendorSettlement,
  VendorPayment,
  VendorPaymentDocument,
  VendorPaymentLineItem,
  ExpenseApprovalRequest,
} from '../models/index.js'
import { ExpenseSourceType, ExpenseApprovalStatus } from '../models/expenseApprovalRequest.model.js'
import { PettyCashSourceType } from '../models/pettyCash.model.js'
import {
  VendorAcknowledgementChannel,
  VendorFundingSource,
  VendorPaymentMode,
  VendorPaymentSourceType,
  VendorPaymentStatus,
  VendorType,
  type VendorPaymentHistoryEntry,
} from '../models/vendorPayment.model.js'
import { VendorDocumentType } from '../models/vendorPaymentDocument.model.js'
import { localDay, parseDay, roundMoney, todayDay } from '../utils/billing/dates.js'
import { sameFlowDepartmentIds } from '../utils/departmentFlow.util.js'
import {
  commissionTermsFor,
  settlementAmounts,
  settlementStatus,
  type CommissionTerms,
} from '../utils/serviceBilling.util.js'
import type { PayTicketVendorInput, SettleVendorInput } from '../validations/serviceBilling.validation.js'
import { createDeductEntries, listCategories } from './pettyCash.service.js'
import { getCategoryBalance } from './pettyCashBalance.service.js'
import { checkSpend, type ApprovalBypass } from './expenseBudgetGuard.service.js'
import { writeServiceBillingAudit } from './serviceBilling.service.js'
import {
  formatHistoryTimestamp,
  generateVendorPaymentNumber,
  resolveActor,
  withPaymentNumberRetry,
  type Actor,
} from './vendorPayment.service.js'

/**
 * What an outsourced person is owed for a ticket (ticket_vendor_settlements) and paying them from the
 * department's petty cash. The settlement is made when the ticket closes and follows its charges after
 * that. What the resident pays goes back into petty cash: see ticketRecovery.service.
 */

export const rupees = (amount: number) => `₹${amount.toFixed(2)}`

/** Changes that show in the ticket's history, in display order. */
export const SETTLEMENT_AUDIT_FIELDS = [
  'commissionType',
  'commissionValue',
  'commissionAmount',
  'payableAmount',
  'paidAmount',
] as const

type AuditedField = (typeof SETTLEMENT_AUDIT_FIELDS)[number]

async function auditSettlement(
  ticket: Ticket,
  settlement: TicketVendorSettlement,
  action: ServiceBillingAuditAction,
  before: Partial<Record<AuditedField, unknown>> | null,
  after: Partial<Record<AuditedField, unknown>> | null,
  actor: Actor,
  transaction: Transaction,
  reason: string | null = null,
): Promise<void> {
  const text = (value: unknown) => (value === null || value === undefined ? null : String(value))
  const changes = SETTLEMENT_AUDIT_FIELDS.map((field) => ({
    field: field as string,
    oldValue: text(before?.[field]),
    newValue: text(after?.[field]),
  })).filter((c) => c.oldValue !== c.newValue)
  if (changes.length === 0) return
  await writeServiceBillingAudit(
    {
      locationId: settlement.locationId,
      entityType: ServiceBillingAuditEntity.SETTLEMENT,
      entityId: settlement.id,
      entityLabel: `Vendor payment of ticket ${ticket.ticketNumber}`,
      ticketId: ticket.id,
      action,
      changes,
      reason,
      actor,
    },
    transaction,
  )
}

const auditedOf = (settlement: TicketVendorSettlement): Partial<Record<AuditedField, unknown>> =>
  Object.fromEntries(SETTLEMENT_AUDIT_FIELDS.map((field) => [field, settlement[field]]))

/**
 * `lock` holds the row for a change. A missing row is not locked: that would lock the gap around it, and
 * two tickets closing at once would deadlock. The ticket's own lock keeps a second one from being made.
 */
export async function findSettlement(ticketId: string, transaction: Transaction, lock = false) {
  const found = await TicketVendorSettlement.findOne({ where: { ticketId }, transaction })
  return found && lock ? found.reload({ transaction, lock: transaction.LOCK.UPDATE }) : found
}

const hasEntries = async (settlement: TicketVendorSettlement, transaction: Transaction) =>
  (await TicketSettlementEntry.count({ where: { settlementId: settlement.id, isDeleted: false }, transaction })) > 0

// ── Keeping the settlement in step with the ticket ──────────────────────────

interface SettleInput {
  ticket: Ticket
  billing: TicketBilling
  charges: TicketCharge[]
  /** The assigned person's outsourced role, or null when they are in-house. */
  role: CommissionTerms | null
  actor: Actor
}

/**
 * The ticket is closing: records what its outsourced person is owed. A ticket that was reopened and
 * given to someone else starts over; assertReassignable has made sure no money moved for it yet.
 */
export async function settleOnClose(input: SettleInput, transaction: Transaction): Promise<void> {
  const { ticket, billing, role, actor } = input
  const existing = await findSettlement(ticket.id, transaction, true)
  if (existing && existing.vendorUserId === ticket.assignedToUserId && role) return updateAmounts(input, transaction)
  if (existing) {
    if (await hasEntries(existing, transaction)) return updateAmounts(input, transaction)
    await auditSettlement(
      ticket,
      existing,
      ServiceBillingAuditAction.REMOVED,
      auditedOf(existing),
      null,
      actor,
      transaction,
      'The ticket was done by someone else',
    )
    await removeRegisterRecord(existing.id, actor.id, transaction)
    await TicketSettlementEntry.destroy({ where: { settlementId: existing.id }, transaction })
    await existing.destroy({ transaction })
  }
  if (!role || !ticket.assignedToUserId) return

  const terms = commissionTermsFor(role, billing)
  const amounts = settlementAmounts(input.charges, terms)
  const settlement = await TicketVendorSettlement.create(
    {
      ticketId: ticket.id,
      locationId: ticket.locId,
      vendorUserId: ticket.assignedToUserId,
      ...terms,
      ...amounts,
      settlementCycle: billing.vendorSettlement,
      status: settlementStatus(amounts.payableAmount, 0),
      createdBy: actor.id,
    },
    { transaction },
  )
  await auditSettlement(
    ticket,
    settlement,
    ServiceBillingAuditAction.CREATED,
    null,
    { commissionAmount: amounts.commissionAmount, payableAmount: amounts.payableAmount },
    actor,
    transaction,
  )
}

/** The charges changed after closing: what is owed follows them, under the same commission. */
export async function updateAmounts(
  { ticket, charges, actor }: Pick<SettleInput, 'ticket' | 'charges' | 'actor'>,
  transaction: Transaction,
): Promise<void> {
  const settlement = await findSettlement(ticket.id, transaction, true)
  if (!settlement) return
  const before = auditedOf(settlement)
  const amounts = settlementAmounts(charges, settlement)
  await settlement.update(
    { ...amounts, status: settlementStatus(amounts.payableAmount, settlement.paidAmount), updatedBy: actor.id },
    { transaction },
  )
  await auditSettlement(
    ticket,
    settlement,
    ServiceBillingAuditAction.UPDATED,
    before,
    auditedOf(settlement),
    actor,
    transaction,
  )
}

/** A ticket somebody is owed for, or was paid for, cannot be handed to another person. */
export async function assertReassignable(ticket: Ticket, assignTo: string, transaction: Transaction): Promise<void> {
  const settlement = await findSettlement(ticket.id, transaction)
  if (!settlement || settlement.vendorUserId === assignTo) return
  if (ticket.status === TicketStatus.CLOSED) {
    throw new HttpError(409, 'This ticket is closed and its outsourced person is paid for it, so it stays with them')
  }
  if (await hasEntries(settlement, transaction)) {
    throw new HttpError(409, 'Money was already paid for the work on this ticket, so it stays with the same person')
  }
}

// ── The department's petty cash ─────────────────────────────────────────────

const departmentOf = (category: PettyCashCategory) =>
  (category as PettyCashCategory & { department?: Department | null }).department

/**
 * The live petty cash categories of the ticket's department at its property. A custom department uses
 * the job categories of the standard one, so for its tickets both count.
 */
export async function departmentCategories(ticket: Ticket, transaction?: Transaction): Promise<PettyCashCategory[]> {
  const job = ticket.jobCategoryId
    ? await JobCategory.findByPk(ticket.jobCategoryId, { transaction: transaction ?? null })
    : null
  const departmentIds = [ticket.departmentId, job?.departmentId].filter((id): id is string => !!id)
  return PettyCashCategory.findAll({
    where: { locationId: ticket.locId, isDeleted: false, departmentId: { [Op.in]: departmentIds } },
    include: [{ model: Department, as: 'department', attributes: ['id', 'name', 'code', 'flowCode'] }],
    order: [
      ['name', 'ASC'],
      ['createdAt', 'ASC'],
    ],
    transaction: transaction ?? null,
  })
}

/** Where the ticket's money comes from: the rule's category, else the one named after its job category. */
export async function defaultCategory(
  ticket: Ticket,
  categories: PettyCashCategory[],
  transaction?: Transaction,
): Promise<PettyCashCategory | null> {
  const tx = transaction ?? null
  const billing = await TicketBilling.findOne({
    where: { ticketId: ticket.id },
    attributes: ['pettyCashCategoryId'],
    transaction: tx,
  })
  const active = categories.filter((c) => c.isActive)
  const chosen = active.find((c) => c.id === billing?.pettyCashCategoryId)
  if (chosen) return chosen
  const job = ticket.jobCategoryId ? await JobCategory.findByPk(ticket.jobCategoryId, { transaction: tx }) : null
  const named = active.find(
    (c) => c.departmentId === job?.departmentId && c.name.trim().toLowerCase() === job.name.trim().toLowerCase(),
  )
  return named ?? active.find((c) => c.departmentId === ticket.departmentId) ?? active[0] ?? categories[0] ?? null
}

/** Where a resident's payment for the ticket goes back: where the person was paid from, else the default. */
export async function recoveryCategory(
  ticket: Ticket,
  settlement: TicketVendorSettlement,
  transaction: Transaction,
): Promise<{ id: string; name: string; departmentId: string | null }> {
  const lastPayment = await TicketSettlementEntry.findOne({
    where: { settlementId: settlement.id, type: SettlementEntryType.PAYMENT, isDeleted: false },
    order: [['createdAt', 'DESC']],
    transaction,
  })
  const paidFrom = lastPayment ? await PettyCash.findByPk(lastPayment.pettyCashId, { transaction }) : null
  if (paidFrom?.categoryId) {
    return { id: paidFrom.categoryId, name: paidFrom.category, departmentId: paidFrom.departmentId }
  }
  const found = await defaultCategory(ticket, await departmentCategories(ticket, transaction), transaction)
  if (found) return found
  // Petty cash was never opened at this property, so its categories are not there yet. Same as it would add.
  const job = ticket.jobCategoryId ? await JobCategory.findByPk(ticket.jobCategoryId, { transaction }) : null
  const department = await Department.findByPk(job?.departmentId ?? ticket.departmentId!, { transaction })
  return PettyCashCategory.create(
    {
      locationId: ticket.locId,
      departmentId: department!.id,
      name: (job?.name ?? department!.name).trim(),
      isSystem: true,
    },
    { transaction },
  )
}

// ── Reading ─────────────────────────────────────────────────────────────────

export interface SettlementInfo extends CommissionTerms {
  /** The ticket is not closed yet: this is what the charges entered so far would come to. */
  isEstimate: boolean
  vendorUserId: string
  serviceAmount: number
  materialAmount: number
  commissionAmount: number
  payableAmount: number
  paidAmount: number
  /** Put back into petty cash from what the resident paid. */
  recoveredAmount: number
  settlementCycle: VendorSettlementCycle
  status: VendorSettlementStatus
  vendorBillNumber: string | null
  vendorBillUrl: string | null
}

export const settlementInfo = (s: TicketVendorSettlement): SettlementInfo => ({
  isEstimate: false,
  vendorUserId: s.vendorUserId,
  serviceAmount: s.serviceAmount,
  materialAmount: s.materialAmount,
  commissionType: s.commissionType,
  commissionValue: s.commissionValue,
  commissionAmount: s.commissionAmount,
  payableAmount: s.payableAmount,
  paidAmount: s.paidAmount,
  recoveredAmount: s.recoveredAmount,
  settlementCycle: s.settlementCycle,
  status: s.status,
  vendorBillNumber: s.vendorBillNumber,
  vendorBillUrl: s.vendorBillUrl,
})

/** What closing the ticket now would owe its outsourced person. */
export function estimateSettlement(
  vendorUserId: string,
  charges: TicketCharge[],
  role: CommissionTerms,
  billing: Parameters<typeof commissionTermsFor>[1] & { vendorSettlement: VendorSettlementCycle },
): SettlementInfo {
  const terms = commissionTermsFor(role, billing)
  const amounts = settlementAmounts(charges, terms, true)
  return {
    isEstimate: true,
    vendorUserId,
    ...terms,
    ...amounts,
    paidAmount: 0,
    recoveredAmount: 0,
    settlementCycle: billing.vendorSettlement,
    status: settlementStatus(amounts.payableAmount, 0),
    vendorBillNumber: null,
    vendorBillUrl: null,
  }
}

const assertTicketAt = (ticket: Ticket | null, locationId: string | null): Ticket => {
  if (!ticket || (locationId && ticket.locId !== locationId)) throw new HttpError(404, 'Ticket not found')
  return ticket
}

/** Who the person is and how to pay them, from their outsourced role in the ticket's department. */
export async function vendorDetails(vendorUserId: string, departmentId: string | null) {
  const [vendor, roles, flowDepartments] = await Promise.all([
    resolveActor(vendorUserId),
    OutsourcedVendor.findAll({ where: { userId: vendorUserId } }),
    departmentId ? sameFlowDepartmentIds(departmentId) : ([] as string[]),
  ])
  const role =
    roles.find((r) => r.departmentId === departmentId) ?? roles.find((r) => flowDepartments.includes(r.departmentId))
  return {
    name: vendor.name,
    agencyName: role?.agencyName ?? null,
    gstNumber: role?.gstNumber ?? null,
    upiId: role?.upiId ?? null,
    bankAccountName: role?.bankAccountName ?? null,
    bankAccountNumber: role?.bankAccountNumber ?? null,
    bankIfsc: role?.bankIfsc ?? null,
  }
}

/** The categories a payment can come from, with what each holds now. */
export async function categoryBalances(locationId: string, categories: PettyCashCategory[]) {
  const balances: {
    id: string
    name: string
    departmentId: string | null
    departmentName: string
    balance: number
  }[] = []
  for (const c of categories.filter((category) => category.isActive)) {
    const balance = await getCategoryBalance(locationId, { categoryId: c.id, categoryName: c.name })
    const departmentName = departmentOf(c)?.name ?? ''
    balances.push({ id: c.id, name: c.name, departmentId: c.departmentId ?? null, departmentName, balance })
  }
  return balances
}

/** Everything needed to pay the person: how to pay them, what was paid, and what petty cash holds. */
export async function getSettlementDetails(ticketId: string, locationId: string | null) {
  const ticket = assertTicketAt(await Ticket.findByPk(ticketId), locationId)
  const settlement = await TicketVendorSettlement.findOne({ where: { ticketId } })
  if (!settlement) throw new HttpError(404, 'Nobody is owed anything for this ticket')
  // Fills in categories that are missing, as the petty cash screen does.
  await listCategories(ticket.locId)

  const [vendor, categories, pending, entries] = await Promise.all([
    vendorDetails(settlement.vendorUserId, ticket.departmentId ?? null),
    departmentCategories(ticket),
    pendingPaymentsOf(ticket.locId, [settlement.id]),
    TicketSettlementEntry.findAll({
      where: { settlementId: settlement.id, isDeleted: false },
      order: [
        ['entryDate', 'DESC'],
        ['createdAt', 'DESC'],
      ],
    }),
  ])
  const chosen = await defaultCategory(ticket, categories)
  return {
    ticket: { id: ticket.id, ticketNumber: ticket.ticketNumber, title: ticket.title },
    settlement: settlementInfo(settlement),
    vendor,
    entries: entries.map((e) => ({
      id: e.id,
      type: e.type,
      amount: e.amount,
      entryDate: e.entryDate,
      paymentMode: e.paymentMode,
      referenceNumber: e.referenceNumber,
      notes: e.notes,
    })),
    categories: await categoryBalances(ticket.locId, categories),
    defaultCategoryId: chosen?.isActive ? chosen.id : null,
    /** A payment that is waiting for approval, or null. */
    pendingAmount: pending.get(settlement.id) ?? null,
  }
}

// ── Paying, and taking a payment back ───────────────────────────────────────

export interface SettlementParams {
  ticketId: string
  locationId: string | null
  userId: string
}

/** Runs one change with the ticket and its settlement locked, then brings the vendor register in line. */
async function changeSettlement(
  params: SettlementParams,
  work: (ctx: {
    ticket: Ticket
    settlement: TicketVendorSettlement
    actor: Actor
    transaction: Transaction
  }) => Promise<void>,
): Promise<void> {
  const actor = await resolveActor(params.userId)
  await withPaymentNumberRetry(() =>
    // Read committed: once the category lock is ours, its balance must be read as it is now.
    sequelize.transaction({ isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED }, async (transaction) => {
      const ticket = assertTicketAt(
        await Ticket.findByPk(params.ticketId, { transaction, lock: transaction.LOCK.UPDATE }),
        params.locationId,
      )
      const settlement = await findSettlement(ticket.id, transaction, true)
      if (!settlement) {
        throw new HttpError(
          409,
          'Nobody is owed anything for this ticket. Outsourced work is settled once it is closed.',
        )
      }
      if (ticket.status !== TicketStatus.CLOSED) {
        throw new HttpError(409, 'This ticket was reopened. Close it again first.')
      }
      if (settlement.vendorUserId === params.userId) {
        throw new HttpError(403, 'You are paid for this ticket, so someone else has to do this')
      }
      await work({ ticket, settlement, actor, transaction })
      await syncSettlementRecord(settlement, ticket, actor, transaction)
    }),
  )
}

export type PaymentDetails = Omit<PayTicketVendorInput, 'amount' | 'categoryId'>

/** The day of a payment: today unless given, and never in the future. */
export function paymentDay(input: PaymentDetails): Date {
  const day = input.paymentDate || todayDay()
  if (day > todayDay()) throw new HttpError(400, 'The payment date cannot be in the future')
  return parseDay(day)
}

/**
 * Takes the money for one payment out of a petty cash category, as one entry. Call it in a READ
 * COMMITTED transaction: once the category lock is ours, its balance must be read as it is now.
 * Throws ApprovalRequiredError when it is over the department's limit or budget (unless `bypass`).
 */
export async function takeFromPettyCash(
  params: {
    locationId: string
    category: PettyCashCategory
    amount: number
    vendorName: string
    /** What it pays for, e.g. `ticket T-1`. */
    subject: string
    input: PaymentDetails
    billUrl: string | null
    actor: Actor
    /** Set while an approved payment is recorded: it is not checked again. */
    bypass?: ApprovalBypass | undefined
  },
  transaction: Transaction,
): Promise<string> {
  const { locationId, category, amount, vendorName, subject, input, billUrl, actor, bypass } = params
  const date = paymentDay(input)
  const splits = [{ id: category.id, name: category.name, percentage: null, allocatedAmount: amount }]
  await checkSpend({ locationId, userId: actor.id, bypass, transaction, takesCash: true, splits })
  const { primaryId } = await createDeductEntries({
    locationId,
    date,
    paymentMode: input.paymentMode,
    supplierId: null,
    otherThanPOVendor: vendorName.slice(0, 150),
    referenceNumber: input.referenceNumber?.slice(0, 100) || null,
    description: `Paid to ${vendorName} for ${subject}${input.notes ? `: ${input.notes}` : ''}`,
    residentId: null,
    priceToResident: null,
    receiptUrl: billUrl,
    userId: actor.id,
    sourceType: PettyCashSourceType.TICKET_PAYMENT,
    splits,
    transaction,
  })
  await bypass?.onCreated(transaction, { entityType: ExpenseSourceType.TICKET_PAYMENT, entityId: primaryId! })
  return primaryId!
}

/** Books (part of) a petty cash payment to one ticket. */
export async function bookPayment(
  params: {
    ticket: Ticket
    settlement: TicketVendorSettlement
    amount: number
    pettyCashId: string
    input: PaymentDetails
    billUrl: string | null
    actor: Actor
  },
  transaction: Transaction,
): Promise<void> {
  const { ticket, settlement, amount, pettyCashId, input, billUrl, actor } = params
  await TicketSettlementEntry.create(
    {
      settlementId: settlement.id,
      locationId: ticket.locId,
      type: SettlementEntryType.PAYMENT,
      amount,
      entryDate: paymentDay(input),
      paymentMode: input.paymentMode,
      referenceNumber: input.referenceNumber || null,
      notes: input.notes || null,
      pettyCashId,
      createdBy: actor.id,
    },
    { transaction },
  )
  await setPaid(ticket, settlement, roundMoney(settlement.paidAmount + amount), actor, transaction, null, {
    ...(input.vendorBillNumber ? { vendorBillNumber: input.vendorBillNumber } : {}),
    ...(billUrl ? { vendorBillUrl: billUrl } : {}),
  })
}

/** Pays the outsourced person, in full or in part, out of the department's petty cash. */
export const payTicketVendor = (
  params: SettlementParams,
  input: PayTicketVendorInput,
  billUrl: string | null,
  bypass?: ApprovalBypass,
) =>
  changeSettlement(params, async ({ ticket, settlement, actor, transaction }) => {
    const owed = roundMoney(settlement.payableAmount - settlement.paidAmount)
    if (owed <= 0) throw new HttpError(409, 'There is nothing left to pay for this ticket')
    if (input.amount > owed) throw new HttpError(400, `Only ${rupees(owed)} is left to pay for this ticket`)

    const categories = await departmentCategories(ticket, transaction)
    const category = input.categoryId
      ? categories.find((c) => c.id === input.categoryId && c.isActive)
      : await defaultCategory(ticket, categories, transaction)
    if (!category?.isActive) throw new HttpError(400, "Choose a petty cash category of the ticket's department")
    const vendor = await resolveActor(settlement.vendorUserId, transaction)
    const { amount } = input
    const pettyCashId = await takeFromPettyCash(
      {
        locationId: ticket.locId,
        category,
        amount,
        vendorName: vendor.name,
        subject: `ticket ${ticket.ticketNumber}`,
        input,
        billUrl,
        actor,
        bypass,
      },
      transaction,
    )
    await bookPayment({ ticket, settlement, amount, pettyCashId, input, billUrl, actor }, transaction)
  })

async function setPaid(
  ticket: Ticket,
  settlement: TicketVendorSettlement,
  paidAmount: number,
  actor: Actor,
  transaction: Transaction,
  reason: string | null,
  bill: { vendorBillNumber?: string; vendorBillUrl?: string } = {},
) {
  const before = auditedOf(settlement)
  await settlement.update(
    { paidAmount, status: settlementStatus(settlement.payableAmount, paidAmount), ...bill, updatedBy: actor.id },
    { transaction },
  )
  await auditSettlement(
    ticket,
    settlement,
    ServiceBillingAuditAction.UPDATED,
    before,
    auditedOf(settlement),
    actor,
    transaction,
    reason,
  )
}

/** A whole payment is void: its petty cash entry goes, and the money is back in the balance. */
export const removeFromPettyCash = (id: string, reason: string, actor: Actor, transaction: Transaction) =>
  PettyCash.update(
    { isDeleted: true, deletedBy: actor.id, deletionReason: `Ticket payment voided: ${reason}`, updatedBy: actor.id },
    { where: { id }, transaction },
  )

/** One ticket's part of a payment is void: it is owed again. The caller sees to the petty cash. */
export async function unbookPayment(
  params: {
    ticket: Ticket
    settlement: TicketVendorSettlement
    entry: TicketSettlementEntry
    reason: string
    actor: Actor
  },
  transaction: Transaction,
): Promise<void> {
  const { ticket, settlement, entry, reason, actor } = params
  await entry.update({ isDeleted: true, deletionReason: reason, updatedBy: actor.id }, { transaction })
  await setPaid(
    ticket,
    settlement,
    roundMoney(settlement.paidAmount - entry.amount),
    actor,
    transaction,
    `Payment voided: ${reason}`.slice(0, 500),
  )
}

// ── Vendor payment register ─────────────────────────────────────────────────

const removeRegisterRecord = (settlementId: string, userId: string | null, transaction: Transaction) =>
  VendorPayment.update(
    { isDeleted: true, deletionReason: 'Nothing is owed for this ticket any more', updatedBy: userId },
    { where: { id: settlementId, isDeleted: false }, transaction },
  )

const RECORD_STATUS: Record<VendorSettlementStatus, VendorPaymentStatus> = {
  [VendorSettlementStatus.UNPAID]: VendorPaymentStatus.UNPAID,
  [VendorSettlementStatus.PARTIALLY_PAID]: VendorPaymentStatus.PARTIALLY_PAID,
  [VendorSettlementStatus.PAID]: VendorPaymentStatus.PAID,
}

/** Shows the settlement in the vendor payment register, as the record with the settlement's own id. */
export async function syncSettlementRecord(
  settlement: TicketVendorSettlement,
  ticket: Ticket,
  actor: Actor | null,
  transaction: Transaction,
): Promise<void> {
  const existing = await VendorPayment.findByPk(settlement.id, { transaction })
  if (settlement.payableAmount <= 0 && settlement.paidAmount <= 0) {
    if (existing) await removeRegisterRecord(settlement.id, actor?.id ?? null, transaction)
    return
  }
  const payments = await TicketSettlementEntry.findAll({
    where: { settlementId: settlement.id, type: SettlementEntryType.PAYMENT, isDeleted: false },
    order: [['createdAt', 'ASC']],
    transaction,
  })
  const latest = payments.at(-1) ?? null
  const paidFrom = latest ? await PettyCash.findByPk(latest.pettyCashId, { transaction }) : null
  const category = paidFrom?.categoryId
    ? { id: paidFrom.categoryId, name: paidFrom.category }
    : await defaultCategory(ticket, await departmentCategories(ticket, transaction), transaction)
  const vendor = await resolveActor(settlement.vendorUserId, transaction)

  let running = 0
  const history: VendorPaymentHistoryEntry[] = []
  for (const p of payments) {
    running = roundMoney(running + p.amount)
    const by = await resolveActor(p.createdBy, transaction)
    history.push({
      id: `tp-${p.id}`,
      at: formatHistoryTimestamp(new Date(p.createdAt)),
      status: running >= settlement.payableAmount - 0.004 ? 'Paid' : 'Partially Paid',
      amountPaid: p.amount,
      mode: p.paymentMode,
      bankName: null,
      referenceNumber: p.referenceNumber,
      note: p.notes || `Paid from petty cash (${p.paymentMode})`,
      updatedBy: p.createdBy ?? null,
      updatedByName: by.name,
      source: 'TICKET_PAYMENT',
    })
  }

  const particulars = `Ticket ${ticket.ticketNumber}${ticket.title ? `: ${ticket.title}` : ''}`
  const fields = {
    expenseDate: parseDay(localDay(ticket.closedAt ?? settlement.createdAt) ?? todayDay()),
    paymentDate: latest?.entryDate ?? null,
    categoryId: category?.id ?? null,
    categoryName: category?.name ?? 'Outsourced work',
    vendorType: VendorType.REGISTERED,
    vendorName: vendor.name,
    particulars,
    transactionDetails: 'Outsourced ticket work',
    billNumber: settlement.vendorBillNumber,
    payableAmount: settlement.payableAmount,
    paidAmount: settlement.paidAmount,
    paymentMode: latest ? (latest.paymentMode as unknown as VendorPaymentMode) : null,
    fundingSource: VendorFundingSource.PETTY_CASH,
    paymentStatus: RECORD_STATUS[settlement.status],
    referenceNumber: latest?.referenceNumber ?? null,
    paymentHistory: history,
    sourceType: VendorPaymentSourceType.TICKET,
    pettyCashId: latest?.pettyCashId ?? null,
    isDeleted: false,
    deletionReason: null,
    updatedBy: actor?.id ?? null,
  }
  if (existing) await existing.update(fields, { transaction })
  else {
    await VendorPayment.create(
      {
        ...fields,
        id: settlement.id,
        locationId: settlement.locationId,
        paymentNumber: await generateVendorPaymentNumber(transaction),
        acknowledgementChannel: VendorAcknowledgementChannel.NOT_SHARED,
        createdBy: settlement.createdBy ?? null,
      },
      { transaction },
    )
  }

  const service = roundMoney(settlement.serviceAmount - settlement.commissionAmount)
  const items = [
    {
      name:
        settlement.commissionAmount > 0 ? `Service, less ${rupees(settlement.commissionAmount)} commission` : 'Service',
      amount: service,
    },
    { name: 'Materials supplied', amount: settlement.materialAmount },
  ].filter((item) => item.amount > 0)
  await VendorPaymentLineItem.destroy({ where: { vendorPaymentId: settlement.id }, transaction })
  await VendorPaymentLineItem.bulkCreate(
    items.map((item, sortOrder) => ({
      vendorPaymentId: settlement.id,
      itemName: item.name,
      quantity: 1,
      unitPrice: item.amount,
      payableAmount: item.amount,
      paidAmount: roundMoney((settlement.paidAmount * item.amount) / settlement.payableAmount),
      sortOrder,
      createdBy: actor?.id ?? null,
    })),
    { transaction },
  )
  const billUrl = settlement.vendorBillUrl
  if (
    billUrl &&
    !(await VendorPaymentDocument.count({ where: { vendorPaymentId: settlement.id, fileUrl: billUrl }, transaction }))
  ) {
    await VendorPaymentDocument.create(
      {
        vendorPaymentId: settlement.id,
        documentType: VendorDocumentType.BILL,
        documentName: `Vendor bill ${settlement.vendorBillNumber ?? ticket.ticketNumber}`,
        fileUrl: billUrl,
        uploadedBy: actor?.id ?? null,
        createdBy: actor?.id ?? null,
      },
      { transaction },
    )
  }
}

/** Brings the register in line with the property's settlements: closed since, or charges changed. */
export async function ensureLocationSettlementsSynced(locationId: string): Promise<number> {
  const settlements = await TicketVendorSettlement.findAll({ where: { locationId } })
  if (settlements.length === 0) return 0
  const records = await VendorPayment.findAll({
    where: { locationId, sourceType: VendorPaymentSourceType.TICKET, isDeleted: false },
    attributes: ['id', 'payableAmount', 'paidAmount'],
  })
  const recordOf = new Map(records.map((r) => [r.id, r]))
  let synced = 0
  for (const { id, ticketId, payableAmount, paidAmount } of settlements) {
    const record = recordOf.get(id)
    const listed = payableAmount > 0 || paidAmount > 0
    const inStep = record
      ? listed && Number(record.payableAmount) === payableAmount && Number(record.paidAmount) === paidAmount
      : !listed
    if (inStep) continue
    try {
      await withPaymentNumberRetry(() =>
        sequelize.transaction(async (transaction) => {
          const ticket = await Ticket.findByPk(ticketId, { transaction, lock: transaction.LOCK.UPDATE })
          const settlement = await findSettlement(ticketId, transaction)
          if (ticket && settlement) await syncSettlementRecord(settlement, ticket, null, transaction)
        }),
      )
      synced += 1
    } catch (err) {
      console.error(`[vendor-payments] could not sync the settlement of ticket ${ticketId}:`, err)
    }
  }
  return synced
}

/** Payments to outsourced staff that are waiting for approval: read by the pay screens and before raising another. */

/** What a held payment keeps, so it can be recorded once it is approved. */
export type TicketPaymentPayload = {
  /** Who is paid: they may not approve it themselves. */
  vendorUserId: string
  vendorName: string
  tickets: { settlementId: string; ticketNumber: string }[]
  billUrl: string | null
} & (
  | { kind: 'ONE_TICKET'; ticketId: string; input: PayTicketVendorInput }
  | { kind: 'MANY_TICKETS'; input: SettleVendorInput }
)

/** The amount of the payment each settlement is waiting on, by settlement id. */
export async function pendingPaymentsOf(locationId: string, settlementIds: string[]): Promise<Map<string, number>> {
  if (settlementIds.length === 0) return new Map()
  const requests = await ExpenseApprovalRequest.findAll({
    where: { locationId, sourceType: ExpenseSourceType.TICKET_PAYMENT, status: ExpenseApprovalStatus.PENDING },
    attributes: ['amount', 'payload'],
  })
  const wanted = new Set(settlementIds)
  return new Map(
    requests.flatMap((request) =>
      (request.payload as unknown as TicketPaymentPayload).tickets
        .filter((t) => wanted.has(t.settlementId))
        .map((t): [string, number] => [t.settlementId, Number(request.amount)]),
    ),
  )
}
