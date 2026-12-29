import { Op, col, fn, type Order, type Transaction } from 'sequelize'
import sequelize from '../config/db/index.js'
import { ServiceType, type InvoiceStatus } from '../enums/billing.enum.js'
import {
  ServiceBillingAuditAction,
  ServiceBillingAuditEntity,
  type MaterialChargeType,
  ServiceChargeType,
  ServiceExecutionType,
  ServicePayer,
  TicketChargeStatus,
  TicketChargeType,
  ServiceBillingCycle,
} from '../enums/serviceBilling.enum.js'
import { TicketCategory, TicketStatus } from '../enums/ticket.enum.js'
import { HttpError } from '../middlewares/error/http-error.js'
import {
  Department,
  OutsourcedVendor,
  PropertyUnit,
  Resident,
  ServiceBillingAuditLog,
  Ticket,
  TicketBilling,
  TicketCharge,
  TicketVendorSettlement,
  UserLocation,
  type Invoice,
} from '../models/index.js'
import { roundMoney } from '../utils/billing/dates.js'
import { TICKET_FLOWS, flowOf, sameFlowDepartmentIds } from '../utils/departmentFlow.util.js'
import {
  FALLBACK_TERMS,
  USUAL_CHARGE,
  fixedServiceCharge,
  isUsualCharge,
  diffTerms,
  termsOf,
  CHARGE_TYPE_LABELS,
  assertExecutionType,
  chargeAmount,
  correctedAmount,
  enteredStatus,
  isMaterial,
  residentTotal,
  resolvePayer,
} from '../utils/serviceBilling.util.js'
import type {
  AdjustTicketChargeInput,
  SaveTicketChargeInput,
  TicketChargeLineInput,
} from '../validations/serviceBilling.validation.js'
import { effectiveStatus } from './billing/billingQuery.service.js'
import { invoicedSourceIds, invoicesOfSources } from './billing/invoicedSources.js'
import { groupAuditSaves, resolveServiceBillingTerms, writeServiceBillingAudit } from './serviceBilling.service.js'
import {
  SETTLEMENT_AUDIT_FIELDS,
  assertReassignable,
  estimateSettlement,
  settleOnClose,
  settlementInfo,
  updateAmounts,
  type SettlementInfo,
} from './ticketSettlement.service.js'
import { resolveActor, type Actor } from './vendorPayment.service.js'
import { logger } from '../config/logger.js'
import { createTicketInvoice } from './billing/invoice.service.js'

/**
 * What a Repair & Maintenance or Concierge ticket costs: the copy of the billing rule it was raised
 * under (ticket_billing) and its service and material lines (ticket_charges).
 *
 * A ticket with lines is billed from them and its single `invoiceAmount` is only their total; a ticket
 * without lines is billed from `invoiceAmount`, as before (see maintenanceSource).
 */

const INVOICED_CHARGE = 'This charge is on an invoice, so it is locked. Correct it on the next bill instead.'
const INVOICED_AMOUNT =
  'This ticket was already invoiced with a single amount, so charges cannot be added to it. Bill them separately.'

/**
 * The order lines are listed in: as entered, the service first. Times are kept to the second, so of two
 * service charges saved together the usual one leads: the first is the fixed one (`fixedServiceCharge`).
 */
const LINE_ORDER: Order = [
  ['createdAt', 'ASC'],
  ['chargeType', 'ASC'],
  [fn('FIELD', col('description'), USUAL_CHARGE), 'DESC'],
  ['id', 'ASC'],
]

// ── Which tickets have charge lines ─────────────────────────────────────────

type DepartmentRef = Pick<Department, 'code' | 'flowCode' | 'name'> | null | undefined

/** Only Repair & Maintenance and Concierge tickets; old ones may have a category but no department. */
function hasChargeLines(ticket: Ticket, department: DepartmentRef): boolean {
  if (ticket.departmentId) {
    const flow = flowOf(department)
    return !!flow && TICKET_FLOWS.includes(flow)
  }
  return [TicketCategory.REPAIR_MAINTENANCE, TicketCategory.CONCIERGE].includes(ticket.category as TicketCategory)
}

/** The outsourced role a person works this ticket in, or null when they are in-house for it. */
async function outsourcedRoleFor(userId: string | null, departmentId: string | null, transaction?: Transaction) {
  if (!userId || !departmentId) return null
  const tx = transaction ?? null
  const flowDepartments = await sameFlowDepartmentIds(departmentId, transaction)
  const rows = await OutsourcedVendor.findAll({
    where: { userId, departmentId: { [Op.in]: flowDepartments } },
    attributes: ['departmentId', 'agencyName', 'commissionType', 'commissionValue'],
    transaction: tx,
  })
  const exact = rows.find((r) => r.departmentId === departmentId)
  if (exact || rows.length === 0) return exact ?? null
  // Outsourced in a sister department ("Night plumbing"): that role counts unless they also work this one.
  const inHouse = await UserLocation.count({
    where: { userId, departmentId, isActive: true, isDeleted: false },
    transaction: tx,
  })
  return inHouse > 0 ? null : rows[0]!
}

// ── The ticket's copy of its billing rule ───────────────────────────────────

/** Copies the current rule onto a ticket that was just raised. */
export async function createTicketBilling(ticket: Ticket, transaction: Transaction): Promise<void> {
  const department = ticket.departmentId ? await Department.findByPk(ticket.departmentId, { transaction }) : null
  if (!hasChargeLines(ticket, department)) return
  const { ruleId, terms } = await resolveServiceBillingTerms(ticket.locId, ticket.jobCategoryId ?? null, transaction)
  const outsourced = await outsourcedRoleFor(ticket.assignedToUserId, ticket.departmentId ?? null, transaction)
  if (ticket.assignedToUserId) assertExecutionType(terms.executionType, !!outsourced)
  const billing = await TicketBilling.create(
    { ticketId: ticket.id, ruleId, ...terms, finalizedAt: ticket.assignedToUserId ? new Date() : null },
    { transaction },
  )
  if (ticket.assignedToUserId) await addUsualCharge(ticket, billing, ticket.createdBy ?? null, transaction)
}

/**
 * The ticket's billing copy, made now if it has none. A ticket that someone was already working on
 * before billing rules existed keeps today's behaviour, whatever the property has set up since.
 */
async function loadTicketBilling(ticket: Ticket, transaction: Transaction): Promise<TicketBilling> {
  const existing = await TicketBilling.findOne({ where: { ticketId: ticket.id }, transaction })
  if (existing) return existing
  const { ruleId, terms } = ticket.assignedToUserId
    ? { ruleId: null, terms: { ...FALLBACK_TERMS } }
    : await resolveServiceBillingTerms(ticket.locId, ticket.jobCategoryId ?? null, transaction)
  return TicketBilling.create(
    { ticketId: ticket.id, ruleId, ...terms, finalizedAt: ticket.assignedToUserId ? new Date() : null },
    { transaction },
  )
}

const liveCharges = (ticketId: string, transaction: Transaction) =>
  TicketCharge.findAll({ where: { ticketId, isDeleted: false }, order: LINE_ORDER, transaction })

/**
 * Before a ticket is given to someone, or moved to another department or job category. `next` is what
 * the ticket is about to become. Moving it applies the new category's rule, unless amounts were already
 * entered under the old one. Refuses a person the rule does not allow, and fixes the rule once assigned.
 */
export async function updateTicketRouting(
  ticket: Ticket,
  next: { departmentId?: string | null; jobCategoryId?: string | null; assignTo?: string | null },
  userId: string | null,
  transaction: Transaction,
): Promise<void> {
  const departmentId = next.departmentId !== undefined ? next.departmentId : (ticket.departmentId ?? null)
  const jobCategoryId = next.jobCategoryId !== undefined ? next.jobCategoryId : (ticket.jobCategoryId ?? null)
  const department = departmentId ? await Department.findByPk(departmentId, { transaction }) : null
  const probe = Ticket.build({ ...ticket.get(), departmentId, jobCategoryId } as Ticket['_creationAttributes'])
  const moved = departmentId !== (ticket.departmentId ?? null) || jobCategoryId !== (ticket.jobCategoryId ?? null)
  if (moved) await removeUsualCharge(ticket, userId, transaction)
  if (!hasChargeLines(probe, department)) return

  const billing = await loadTicketBilling(ticket, transaction)
  if (moved && !Number(ticket.invoiceAmount) && (await liveCharges(ticket.id, transaction)).length === 0) {
    const { ruleId, terms } = await resolveServiceBillingTerms(ticket.locId, jobCategoryId, transaction)
    const changes = diffTerms(termsOf(billing), terms)
    await billing.update({ ruleId, ...terms, updatedBy: userId }, { transaction })
    if (changes.length > 0) {
      await writeServiceBillingAudit(
        {
          locationId: ticket.locId,
          entityType: ServiceBillingAuditEntity.TICKET_BILLING,
          entityId: billing.id,
          entityLabel: `Billing rule of ticket ${ticket.ticketNumber}`,
          ticketId: ticket.id,
          action: ServiceBillingAuditAction.UPDATED,
          changes,
          reason: 'Ticket moved to another department or job category',
          actor: await resolveActor(userId, transaction),
        },
        transaction,
      )
    }
  }
  if (!next.assignTo) {
    if (moved && ticket.assignedToUserId) await addUsualCharge(ticket, billing, userId, transaction)
    return
  }
  await assertReassignable(ticket, next.assignTo, transaction)
  assertExecutionType(billing.executionType, !!(await outsourcedRoleFor(next.assignTo, departmentId, transaction)))
  if (!billing.finalizedAt) await billing.update({ finalizedAt: new Date(), updatedBy: userId }, { transaction })
  await addUsualCharge(ticket, billing, userId, transaction)
}

/**
 * Puts the rule's usual service charge on a ticket, to be confirmed like any other line, whatever
 * materials are there already. Not when it has a service charge.
 */
async function addUsualCharge(
  ticket: Ticket,
  billing: TicketBilling,
  userId: string | null,
  transaction: Transaction,
): Promise<void> {
  const amount = Number(billing.defaultServiceAmount)
  if (!amount || billing.serviceChargeType === ServiceChargeType.INCLUDED) return
  const charges = await liveCharges(ticket.id, transaction)
  // An amount without lines was entered as one sum, which covers the service.
  if (charges.length === 0 && Number(ticket.invoiceAmount) > 0) return
  if (charges.some((c) => c.chargeType === TicketChargeType.SERVICE)) return
  const ctx: ChargeContext = {
    ticket,
    billing,
    role: null,
    outsourced: false,
    hasBill: !!(ticket.unitId || ticket.residentId),
    charges,
  }
  const line = {
    chargeType: TicketChargeType.SERVICE,
    description: USUAL_CHARGE,
    quantity: 1,
    unitPrice: amount,
    suppliedByVendor: false,
  }
  const actor = await resolveActor(userId, transaction)
  await createLine(ctx, lineValues(ctx, line), TicketChargeStatus.DRAFT, actor, transaction)
  await syncTotal(ctx, transaction)
}

/** For work that starts on a ticket assigned before the usual charge was added by itself. */
export async function addUsualChargeOnStart(ticket: Ticket, userId: string, transaction: Transaction): Promise<void> {
  const billing = (await loadContext(ticket, transaction))?.billing
  if (billing) await addUsualCharge(ticket, billing, userId, transaction)
}

/** Takes the usual charge off again if nobody touched it and nothing else was entered. */
export async function removeUsualCharge(
  ticket: Ticket,
  userId: string | null,
  transaction: Transaction,
): Promise<void> {
  const billing = await TicketBilling.findOne({ where: { ticketId: ticket.id }, transaction })
  const charges = await liveCharges(ticket.id, transaction)
  const [charge] = charges
  if (!billing || !charge || charges.length > 1 || charge.updatedBy || !isUsualCharge(charge, billing)) return
  const ctx: ChargeContext = { ticket, billing, role: null, outsourced: false, hasBill: true, charges }
  await removeLine(ctx, charge, await resolveActor(userId, transaction), transaction)
  await syncTotal(ctx, transaction)
}

/** The admin closing a pay-per-job ticket chose to put it on the resident's next monthly bill instead. */
export async function moveToMonthlyBill(
  ticket: Ticket,
  userId: string | null,
  transaction: Transaction,
): Promise<void> {
  const billing = (await loadContext(ticket, transaction))?.billing
  if (billing?.billingCycle !== ServiceBillingCycle.IMMEDIATE) return
  await billing.update({ billingCycle: ServiceBillingCycle.MONTHLY, updatedBy: userId }, { transaction })
  await writeServiceBillingAudit(
    {
      locationId: ticket.locId,
      entityType: ServiceBillingAuditEntity.TICKET_BILLING,
      entityId: billing.id,
      entityLabel: `Billing rule of ticket ${ticket.ticketNumber}`,
      ticketId: ticket.id,
      action: ServiceBillingAuditAction.UPDATED,
      changes: [
        { field: 'billingCycle', oldValue: ServiceBillingCycle.IMMEDIATE, newValue: ServiceBillingCycle.MONTHLY },
      ],
      reason: 'Chosen when closing the ticket',
      actor: await resolveActor(userId, transaction),
    },
    transaction,
  )
}

/** Whether only outsourced staff may do this ticket, so auto-assign has nobody to offer it to. */
export async function isOutsourcedOnly(ticketId: string, transaction: Transaction): Promise<boolean> {
  const billing = await TicketBilling.findOne({ where: { ticketId }, attributes: ['executionType'], transaction })
  return billing?.executionType === ServiceExecutionType.THIRD_PARTY
}

// ── Working on a ticket's lines ─────────────────────────────────────────────

interface ChargeContext {
  ticket: Ticket
  billing: TicketBilling
  /** The assigned person's outsourced role, or null when they are in-house. */
  role: OutsourcedVendor | null
  outsourced: boolean
  hasBill: boolean
  charges: TicketCharge[]
}

/** Null for tickets that have no charge lines (Housekeeping, …). The ticket row must be locked. */
async function loadContext(ticket: Ticket, transaction: Transaction): Promise<ChargeContext | null> {
  const department = ticket.departmentId ? await Department.findByPk(ticket.departmentId, { transaction }) : null
  if (!hasChargeLines(ticket, department)) return null
  const [billing, role, outsourced, charges] = [
    await loadTicketBilling(ticket, transaction),
    await outsourcedRoleFor(ticket.assignedToUserId, ticket.departmentId ?? null, transaction),
    await isOutsourcedTicket(ticket, transaction),
    await liveCharges(ticket.id, transaction),
  ]
  return { ticket, billing, role, outsourced, hasBill: !!(ticket.unitId || ticket.residentId), charges }
}

/**
 * Is the assigned person outsourced? An admin then has to check the amounts before the ticket closes.
 * Once it is closed that is settled: making the person in-house later does not change it.
 */
export async function isOutsourcedTicket(ticket: Ticket, transaction?: Transaction): Promise<boolean> {
  if (ticket.status === TicketStatus.CLOSED) {
    const settled = await TicketVendorSettlement.count({
      where: { ticketId: ticket.id },
      transaction: transaction ?? null,
    })
    return settled > 0
  }
  return !!(await outsourcedRoleFor(ticket.assignedToUserId, ticket.departmentId ?? null, transaction))
}

/** A single amount becomes a service line here; without a rule it stays on the ticket, as before. */
const usesLinesOnly = (ctx: ChargeContext) =>
  ctx.outsourced || ctx.charges.length > 0 || diffTerms(FALLBACK_TERMS, termsOf(ctx.billing)).length > 0

/**
 * Invoices are made with the flat locked. Taking the same lock keeps a line from being changed while
 * it is being put on a bill: the flat it was raised for, and the one the resident lives in now.
 */
async function lockFlats(ticket: Ticket, transaction: Transaction): Promise<void> {
  const resident = ticket.residentId
    ? await Resident.findByPk(ticket.residentId, { attributes: ['id', 'unitId'], transaction })
    : null
  const unitIds = [...new Set([ticket.unitId, resident?.unitId].filter((id): id is string => !!id))].sort()
  for (const unitId of unitIds) {
    await PropertyUnit.findByPk(unitId, { attributes: ['id'], transaction, lock: transaction.LOCK.UPDATE })
  }
}

const isInvoiced = async (sourceId: string) =>
  (await invoicedSourceIds(ServiceType.MAINTENANCE, [sourceId])).has(sourceId)

const AUDITED_FIELDS = [
  'chargeType',
  'description',
  'quantity',
  'unitPrice',
  'amount',
  'payer',
  'suppliedByVendor',
  'status',
] as const

type AuditedValues = Partial<Record<(typeof AUDITED_FIELDS)[number], string | number | boolean>>

const auditedValues = (charge: TicketCharge): AuditedValues =>
  Object.fromEntries(AUDITED_FIELDS.map((field) => [field, charge[field]]))

const labelOf = (type: TicketChargeType, description: string) =>
  `${CHARGE_TYPE_LABELS[type]} – ${description}`.slice(0, 255)

async function auditCharge(
  charge: TicketCharge,
  action: ServiceBillingAuditAction,
  before: AuditedValues | null,
  actor: Actor,
  transaction: Transaction,
  reason: string | null = null,
): Promise<void> {
  const after = action === ServiceBillingAuditAction.REMOVED ? null : auditedValues(charge)
  const text = (value: string | number | boolean | undefined) => (value === undefined ? null : String(value))
  let changes = AUDITED_FIELDS.map((field) => ({
    field: field as string,
    oldValue: text(before?.[field]),
    newValue: text(after?.[field]),
  })).filter((c) => c.oldValue !== c.newValue)
  // The label already says what a new or removed line was: only what it cost and who pays is worth listing.
  if (!before || !after) changes = changes.filter((c) => ['amount', 'payer', 'status'].includes(c.field))
  if (changes.length === 0) return
  await writeServiceBillingAudit(
    {
      locationId: charge.locationId,
      entityType: ServiceBillingAuditEntity.CHARGE,
      entityId: charge.id,
      entityLabel: labelOf(charge.chargeType, charge.description),
      ticketId: charge.ticketId,
      action,
      changes,
      reason,
      actor,
    },
    transaction,
  )
}

/** The values a line is saved with, after the billing rule has had its say. */
function lineValues(ctx: ChargeContext, line: TicketChargeLineInput | SaveTicketChargeInput, payer?: ServicePayer) {
  return {
    chargeType: line.chargeType,
    description: line.description,
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    amount: chargeAmount(line.quantity, line.unitPrice),
    payer: resolvePayer(line.chargeType, payer, {
      terms: ctx.billing,
      outsourced: ctx.outsourced,
      hasBill: ctx.hasBill,
    }),
    suppliedByVendor: ctx.outsourced && isMaterial(line.chargeType) && line.suppliedByVendor,
  }
}

async function createLine(
  ctx: ChargeContext,
  values: ReturnType<typeof lineValues>,
  status: TicketChargeStatus,
  actor: Actor,
  transaction: Transaction,
  extra: { adjustsChargeId?: string; reason?: string } = {},
): Promise<TicketCharge> {
  const confirmed = status === TicketChargeStatus.CONFIRMED
  const charge = await TicketCharge.create(
    {
      ticketId: ctx.ticket.id,
      locationId: ctx.ticket.locId,
      ...values,
      status,
      confirmedAt: confirmed ? new Date() : null,
      confirmedByUserId: confirmed ? actor.id : null,
      adjustsChargeId: extra.adjustsChargeId ?? null,
      createdBy: actor.id,
    },
    { transaction },
  )
  ctx.charges.push(charge)
  await auditCharge(charge, ServiceBillingAuditAction.CREATED, null, actor, transaction, extra.reason ?? null)
  return charge
}

async function updateLine(
  charge: TicketCharge,
  values: Partial<ReturnType<typeof lineValues>> & Partial<TicketCharge['_attributes']>,
  actor: Actor,
  transaction: Transaction,
  reason: string | null = null,
): Promise<void> {
  const before = auditedValues(charge)
  await charge.update({ ...values, updatedBy: actor.id }, { transaction })
  await auditCharge(charge, ServiceBillingAuditAction.UPDATED, before, actor, transaction, reason)
}

async function removeLine(ctx: ChargeContext, charge: TicketCharge, actor: Actor, transaction: Transaction) {
  const before = auditedValues(charge)
  await charge.update({ isDeleted: true, updatedBy: actor.id }, { transaction })
  ctx.charges = ctx.charges.filter((c) => c.id !== charge.id)
  await auditCharge(charge, ServiceBillingAuditAction.REMOVED, before, actor, transaction)
}

/** The ticket shows the total of its lines wherever a single amount was shown (lists, reports, apps). */
const syncTotal = (ctx: ChargeContext, transaction: Transaction) =>
  ctx.ticket.update({ invoiceAmount: residentTotal(ctx.charges) }, { transaction })

async function confirmLines(ctx: ChargeContext, actor: Actor, transaction: Transaction): Promise<void> {
  for (const charge of ctx.charges.filter((c) => c.status === TicketChargeStatus.DRAFT)) {
    await updateLine(
      charge,
      {
        status: TicketChargeStatus.CONFIRMED,
        confirmedAt: new Date(),
        confirmedByUserId: actor.id,
        // The ticket may have gone to an in-house person after the line was entered.
        suppliedByVendor: ctx.outsourced && charge.suppliedByVendor,
      },
      actor,
      transaction,
    )
  }
}

const FIXED_CHARGE = 'The service charge is set in Service Billing, so it cannot be'

function assertStaysService(line: { chargeType: TicketChargeType }) {
  if (line.chargeType !== TicketChargeType.SERVICE) throw new HttpError(409, `${FIXED_CHARGE} turned into a material`)
}

/** Makes the ticket's unconfirmed lines exactly this list: known ids are updated, the rest added or removed. */
async function replaceDrafts(
  ctx: ChargeContext,
  lines: TicketChargeLineInput[],
  actor: Actor,
  transaction: Transaction,
): Promise<void> {
  if (ctx.charges.length === 0 && Number(ctx.ticket.invoiceAmount) > 0 && (await isInvoiced(ctx.ticket.id))) {
    if (lines.length === 0) return
    throw new HttpError(409, INVOICED_AMOUNT)
  }
  const fixed = fixedServiceCharge(ctx.charges, ctx.billing)
  const drafts = ctx.charges.filter((c) => c.status === TicketChargeStatus.DRAFT)
  const ids = lines.flatMap((l) => (l.id ? [l.id] : []))
  if (new Set(ids).size !== ids.length || ids.some((id) => !drafts.some((d) => d.id === id))) {
    throw new HttpError(409, 'The charges on this ticket were changed. Reload it and try again.')
  }
  // Left out by an app that does not know it is fixed: it stays.
  for (const draft of drafts.filter((d) => !ids.includes(d.id) && d !== fixed)) {
    await removeLine(ctx, draft, actor, transaction)
  }
  for (const line of lines) {
    const draft = drafts.find((d) => d.id === line.id)
    // An admin may have chosen who pays: keep that while the rule still allows it for the line's type.
    if (draft) {
      if (draft === fixed) assertStaysService(line)
      const payer = draft.chargeType === line.chargeType ? draft.payer : undefined
      await updateLine(draft, lineValues(ctx, line, payer), actor, transaction)
    } else {
      await createLine(ctx, lineValues(ctx, line), TicketChargeStatus.DRAFT, actor, transaction)
    }
  }
}

/** An app that still sends one amount: it becomes the ticket's service line. */
async function setSingleAmount(ctx: ChargeContext, amount: number, actor: Actor, transaction: Transaction) {
  const services = ctx.charges.filter((c) => c.chargeType === TicketChargeType.SERVICE && !c.adjustsChargeId)
  const [service] = services
  if (services.length > 1 || (service && service.status !== TicketChargeStatus.DRAFT)) {
    throw new HttpError(409, 'This ticket has separate charge lines, so a single amount cannot be saved on it.')
  }
  if (amount === 0) {
    if (service && !fixedServiceCharge(ctx.charges, ctx.billing)) await removeLine(ctx, service, actor, transaction)
    return
  }
  const line = {
    chargeType: TicketChargeType.SERVICE,
    description: service?.description ?? 'Service',
    quantity: 1,
    unitPrice: amount,
    suppliedByVendor: false,
  }
  if (service) await updateLine(service, lineValues(ctx, line, service.payer), actor, transaction)
  else await createLine(ctx, lineValues(ctx, line), TicketChargeStatus.DRAFT, actor, transaction)
}

/**
 * Saves the costs sent with a ticket's work details, inside the caller's transaction (ticket locked).
 * Returns the single amount the caller should still save on the ticket itself: tickets without a
 * billing rule work as before.
 */
export async function recordTicketCosts(
  ticket: Ticket,
  input: { charges?: TicketChargeLineInput[] | undefined; invoiceAmount?: number | undefined },
  userId: string,
  transaction: Transaction,
): Promise<number | undefined> {
  const { charges, invoiceAmount } = input
  if (charges === undefined && invoiceAmount === undefined) return undefined
  if (charges !== undefined && invoiceAmount !== undefined) {
    throw new HttpError(400, 'Send either charges or a single invoice amount, not both')
  }
  const ctx = await loadContext(ticket, transaction)
  if (!ctx) {
    if (charges?.length) throw new HttpError(400, 'Only Repair & Maintenance and Concierge tickets have charge lines')
    return invoiceAmount
  }
  if (invoiceAmount !== undefined && !usesLinesOnly(ctx)) return invoiceAmount
  const actor = await resolveActor(userId, transaction)
  if (charges !== undefined) await replaceDrafts(ctx, charges, actor, transaction)
  else await setSingleAmount(ctx, invoiceAmount!, actor, transaction)
  if (!(await keepsInvoicedAmount(ctx))) await syncTotal(ctx, transaction)
  return undefined
}

/** Billed before it had lines: the amount on the ticket is what the resident was invoiced. */
const keepsInvoicedAmount = async (ctx: ChargeContext) =>
  ctx.charges.length === 0 && Number(ctx.ticket.invoiceAmount) > 0 && (await isInvoiced(ctx.ticket.id))

/** Work done: in-house lines count straight away; an outsourced person's wait for Verify & Close. */
export async function confirmOnCompletion(
  ticket: Ticket,
  closed: boolean,
  userId: string,
  transaction: Transaction,
): Promise<void> {
  const ctx = await loadContext(ticket, transaction)
  if (!ctx) return
  await addUsualCharge(ticket, ctx.billing, userId, transaction)
  ctx.charges = await liveCharges(ticket.id, transaction)
  if (ctx.outsourced && !closed) return
  const actor = await resolveActor(userId, transaction)
  await confirmLines(ctx, actor, transaction)
  if (closed) await settleOnClose({ ...ctx, actor }, transaction)
}

/** The ticket is being closed: every line left to check counts from now on, and its outsourced person is owed. */
export async function confirmOnClose(ticket: Ticket, userId: string | null, transaction: Transaction): Promise<void> {
  const ctx = await loadContext(ticket, transaction)
  if (!ctx) return
  const actor = await resolveActor(userId, transaction)
  await confirmLines(ctx, actor, transaction)
  await settleOnClose({ ...ctx, actor }, transaction)
}

/** A single amount can no longer be typed onto a ticket that is billed from lines. */
export async function assertSingleAmountAllowed(ticket: Ticket, transaction: Transaction): Promise<void> {
  const ctx = await loadContext(ticket, transaction)
  if (ctx && usesLinesOnly(ctx)) {
    throw new HttpError(409, 'This ticket is billed by its charge lines. Change those instead.')
  }
}

// ── Admin changes to single lines ───────────────────────────────────────────

/** An outsourced person is paid from the charges, so they cannot decide them on their own ticket. */
export async function assertMayChangeCharges(ticket: Ticket, userId: string, transaction?: Transaction): Promise<void> {
  if (ticket.assignedToUserId === userId && (await isOutsourcedTicket(ticket, transaction))) {
    throw new HttpError(403, 'You are paid for this ticket, so someone else has to change its charges')
  }
}

/** Runs one admin change on a locked ticket and returns its charges as they are afterwards. */
async function changeCharges(
  params: { ticketId: string; locationId: string | null; userId: string },
  work: (ctx: ChargeContext, actor: Actor, transaction: Transaction) => Promise<void>,
) {
  const { ticketId, locationId, userId } = params
  await sequelize.transaction(async (transaction) => {
    const ticket = await Ticket.findByPk(ticketId, { transaction, lock: transaction.LOCK.UPDATE })
    if (!ticket || (locationId && ticket.locId !== locationId)) throw new HttpError(404, 'Ticket not found')
    if (ticket.status === TicketStatus.CANCELLED) {
      throw new HttpError(409, 'This ticket was closed without completion, so it is not billed')
    }
    if (!ticket.assignedToUserId) throw new HttpError(409, 'Assign the ticket before adding charges')
    await lockFlats(ticket, transaction)
    const ctx = await loadContext(ticket, transaction)
    if (!ctx) throw new HttpError(400, 'Only Repair & Maintenance and Concierge tickets have charge lines')
    await assertMayChangeCharges(ticket, userId, transaction)
    const actor = await resolveActor(userId, transaction)
    await work(ctx, actor, transaction)
    await syncTotal(ctx, transaction)
    await updateAmounts({ ...ctx, actor }, transaction)
  })
  return getTicketCharging(ticketId)
}

type ChangeParams = Parameters<typeof changeCharges>[0]

const findLine = (ctx: ChargeContext, chargeId: string) => {
  const charge = ctx.charges.find((c) => c.id === chargeId)
  if (!charge) throw new HttpError(404, 'Charge not found')
  return charge
}

async function assertOpenLine(ctx: ChargeContext, charge: TicketCharge) {
  if (charge.status === TicketChargeStatus.WAIVED) throw new HttpError(409, 'This charge has been waived')
  if (await isInvoiced(charge.id)) throw new HttpError(409, INVOICED_CHARGE)
  // Only when the invoice it was on has since been cancelled.
  if (ctx.charges.some((c) => c.adjustsChargeId === charge.id)) {
    throw new HttpError(409, 'This charge has corrections. Remove those first.')
  }
}

/** Everything is decided before closing. After that only a billed charge can be corrected (adjustTicketCharge). */
const assertNotClosed = ({ ticket }: ChargeContext) => {
  if (ticket.status === TicketStatus.CLOSED) {
    throw new HttpError(409, 'This ticket is closed, so its charges can no longer be changed')
  }
}

export const addTicketCharge = (params: ChangeParams, input: SaveTicketChargeInput) =>
  changeCharges(params, async (ctx, actor, transaction) => {
    assertNotClosed(ctx)
    const { ticket } = ctx
    const status = enteredStatus(ticket.status, ctx.outsourced)
    const single = Number(ticket.invoiceAmount)
    if (ctx.charges.length === 0 && single > 0) {
      if (await isInvoiced(ticket.id)) throw new HttpError(409, INVOICED_AMOUNT)
      // The single amount entered earlier becomes the first line, so it is still billed.
      await createLine(
        ctx,
        lineValues(ctx, {
          chargeType: TicketChargeType.SERVICE,
          description: 'Service',
          quantity: 1,
          unitPrice: single,
          suppliedByVendor: false,
        }),
        status,
        actor,
        transaction,
      )
    }
    await createLine(ctx, lineValues(ctx, input, input.payer), status, actor, transaction)
  })

export const editTicketCharge = (params: ChangeParams, chargeId: string, input: SaveTicketChargeInput) =>
  changeCharges(params, async (ctx, actor, transaction) => {
    assertNotClosed(ctx)
    const charge = findLine(ctx, chargeId)
    if (charge.adjustsChargeId) throw new HttpError(409, 'Remove this correction and make a new one instead')
    await assertOpenLine(ctx, charge)
    if (charge === fixedServiceCharge(ctx.charges, ctx.billing)) {
      assertStaysService(input)
      const { payer } = lineValues(ctx, input, input.payer)
      if (payer !== charge.payer) throw new HttpError(409, `${FIXED_CHARGE} moved to someone else`)
    }
    await updateLine(charge, lineValues(ctx, input, input.payer), actor, transaction)
  })

export const removeTicketCharge = (params: ChangeParams, chargeId: string) =>
  changeCharges(params, async (ctx, actor, transaction) => {
    const charge = findLine(ctx, chargeId)
    await assertOpenLine(ctx, charge)
    if (charge === fixedServiceCharge(ctx.charges, ctx.billing)) throw new HttpError(409, `${FIXED_CHARGE} removed`)
    if (!charge.adjustsChargeId) assertNotClosed(ctx)
    await removeLine(ctx, charge, actor, transaction)
  })

export const waiveTicketCharge = (params: ChangeParams, chargeId: string, reason: string) =>
  changeCharges(params, async (ctx, actor, transaction) => {
    assertNotClosed(ctx)
    const charge = findLine(ctx, chargeId)
    if (charge.adjustsChargeId) throw new HttpError(409, 'Remove this correction instead of waiving it')
    if (charge.payer !== ServicePayer.RESIDENT) {
      throw new HttpError(409, 'The resident does not pay this charge, so there is nothing to waive')
    }
    await assertOpenLine(ctx, charge)
    if (charge === fixedServiceCharge(ctx.charges, ctx.billing)) throw new HttpError(409, `${FIXED_CHARGE} waived`)
    await updateLine(
      charge,
      {
        status: TicketChargeStatus.WAIVED,
        waivedAt: new Date(),
        waivedByUserId: actor.id,
        waiverReason: reason,
      },
      actor,
      transaction,
      reason,
    )
  })

/** Corrects an invoiced line: the difference is a line of its own, billed next time. */
export const adjustTicketCharge = (params: ChangeParams, chargeId: string, input: AdjustTicketChargeInput) =>
  changeCharges(params, async (ctx, actor, transaction) => {
    const charge = findLine(ctx, chargeId)
    if (charge.adjustsChargeId) throw new HttpError(409, 'Correct the original charge, not its correction')
    if (!(await isInvoiced(charge.id))) {
      throw new HttpError(409, 'This charge is not on an invoice yet. It can be corrected once it is billed.')
    }
    const difference = roundMoney(input.amount - correctedAmount(charge, ctx.charges))
    if (difference === 0) throw new HttpError(400, 'That is already the amount of this charge')
    await createLine(
      ctx,
      {
        chargeType: charge.chargeType,
        description: charge.description,
        quantity: 1,
        unitPrice: difference,
        amount: difference,
        payer: charge.payer,
        suppliedByVendor: false,
      },
      TicketChargeStatus.CONFIRMED,
      actor,
      transaction,
      { adjustsChargeId: charge.id, reason: input.reason },
    )
  })

// ── Reading ─────────────────────────────────────────────────────────────────

const serializeCharge = (charge: TicketCharge, invoiced: Map<string, Invoice>, isFixed: boolean) => ({
  id: charge.id,
  chargeType: charge.chargeType,
  description: charge.description,
  quantity: charge.quantity,
  unitPrice: charge.unitPrice,
  amount: charge.amount,
  payer: charge.payer,
  suppliedByVendor: charge.suppliedByVendor,
  status: charge.status,
  waiverReason: charge.waiverReason,
  adjustsChargeId: charge.adjustsChargeId,
  isInvoiced: invoiced.has(charge.id),
  isFixed,
  invoiceId: invoiced.get(charge.id)?.id ?? null,
  createdAt: charge.createdAt,
})

export interface TicketCharging {
  /** On a live invoice as a single amount: that amount can no longer be changed. */
  isInvoiced: boolean
  /** Null for tickets that have no charge lines (Housekeeping, …). */
  billing: {
    /** Raised under a rule of the property, not the fallback. */
    hasRule: boolean
    executionType: ServiceExecutionType
    serviceChargeType: ServiceChargeType
    defaultServiceAmount: number | null
    materialChargeType: MaterialChargeType
    billingCycle: string
    paymentResponsibility: ServicePayer
    /** The assigned person's outsourced role, or null. */
    outsourced: { agencyName: string | null } | null
    hasBill: boolean
  } | null
  charges: ReturnType<typeof serializeCharge>[]
  /** The live invoices this ticket's charges are on, oldest first. */
  invoices: { id: string; invoiceNumber: string; unitId: string; status: InvoiceStatus }[]
  /** What the outsourced person is owed. Null for in-house work, or while there is nothing to go by. */
  settlement: SettlementInfo | null
}

/** Billing terms and charge lines of these tickets, by ticket id. */
export async function getChargingOfTickets(tickets: Ticket[]): Promise<Map<string, TicketCharging>> {
  const ids = tickets.map((t) => t.id)
  if (ids.length === 0) return new Map()
  const departmentIds = [...new Set(tickets.flatMap((t) => (t.departmentId ? [t.departmentId] : [])))]
  const assignees = [...new Set(tickets.flatMap((t) => (t.assignedToUserId ? [t.assignedToUserId] : [])))]
  const [billings, charges, departments, outsourced, settlements] = await Promise.all([
    TicketBilling.findAll({ where: { ticketId: ids } }),
    TicketCharge.findAll({ where: { ticketId: ids, isDeleted: false }, order: LINE_ORDER }),
    Department.findAll({ where: { id: departmentIds }, attributes: ['id', 'code', 'flowCode', 'name'] }),
    OutsourcedVendor.findAll({ where: { userId: assignees }, attributes: ['userId'] }),
    TicketVendorSettlement.findAll({ where: { ticketId: ids } }),
  ])
  const singleAmounts = tickets.filter((t) => Number(t.invoiceAmount) > 0).map((t) => t.id)
  const invoiced = await invoicesOfSources(ServiceType.MAINTENANCE, [...singleAmounts, ...charges.map((c) => c.id)])
  const outsourcedUsers = new Set(outsourced.map((o) => o.userId))

  const result = new Map<string, TicketCharging>()
  for (const ticket of tickets) {
    const department = departments.find((d) => d.id === ticket.departmentId)
    const copy = billings.find((b) => b.ticketId === ticket.id)
    const terms = copy ?? FALLBACK_TERMS
    const role =
      ticket.assignedToUserId && outsourcedUsers.has(ticket.assignedToUserId)
        ? await outsourcedRoleFor(ticket.assignedToUserId, ticket.departmentId ?? null)
        : null
    const own = charges.filter((c) => c.ticketId === ticket.id)
    const fixed = fixedServiceCharge(own, terms)
    const settlement = settlements.find((s) => s.ticketId === ticket.id)
    const isClosed = ticket.status === TicketStatus.CLOSED
    const invoices = new Map(
      [ticket.id, ...own.map((c) => c.id)].flatMap((id) => {
        const invoice = invoiced.get(id)
        return invoice ? [[invoice.id, invoice]] : []
      }),
    )
    result.set(ticket.id, {
      isInvoiced: invoiced.has(ticket.id),
      billing: hasChargeLines(ticket, department)
        ? {
            hasRule: !!copy?.ruleId,
            executionType: terms.executionType,
            serviceChargeType: terms.serviceChargeType,
            defaultServiceAmount: terms.defaultServiceAmount,
            materialChargeType: terms.materialChargeType,
            billingCycle: terms.billingCycle,
            paymentResponsibility: terms.paymentResponsibility,
            outsourced: (isClosed ? settlement : role) ? { agencyName: role?.agencyName ?? null } : null,
            hasBill: !!(ticket.unitId || ticket.residentId),
          }
        : null,
      charges: own.map((c) => serializeCharge(c, invoiced, c === fixed)),
      invoices: [...invoices.values()]
        .sort((a, b) => Number(a.createdAt) - Number(b.createdAt))
        .map((i) => ({ id: i.id, invoiceNumber: i.invoiceNumber, unitId: i.unitId, status: effectiveStatus(i) })),
      settlement: settlement
        ? settlementInfo(settlement)
        : role && !isClosed && own.length > 0
          ? estimateSettlement(ticket.assignedToUserId!, own, role, terms)
          : null,
    })
  }
  return result
}

/** One ticket's charging, with the total it shows: what every admin change returns. */
export async function getTicketCharging(ticketId: string) {
  const ticket = await Ticket.findByPk(ticketId)
  if (!ticket) throw new HttpError(404, 'Ticket not found')
  const charging = (await getChargingOfTickets([ticket])).get(ticketId)!
  return { invoiceAmount: ticket.invoiceAmount ?? null, ...charging }
}

/** Every change to a ticket's charges, newest first. */
export async function getTicketChargeHistory(ticketId: string, locationId: string | null) {
  const ticket = await Ticket.findByPk(ticketId, { attributes: ['id', 'locId'] })
  if (!ticket || (locationId && ticket.locId !== locationId)) throw new HttpError(404, 'Ticket not found')
  const rows = await ServiceBillingAuditLog.findAll({
    where: {
      ticketId,
      entityType: [
        ServiceBillingAuditEntity.CHARGE,
        ServiceBillingAuditEntity.TICKET_BILLING,
        ServiceBillingAuditEntity.SETTLEMENT,
      ],
    },
    order: [['createdAt', 'DESC']],
  })
  return groupAuditSaves(rows, [...AUDITED_FIELDS, ...SETTLEMENT_AUDIT_FIELDS])
}

/** Charges and settlements keep their ticket: a ticket that ever had one cannot be deleted. */
export const hasChargeRecords = async (ticketId: string) =>
  (await TicketCharge.count({ where: { ticketId } })) > 0 ||
  (await TicketVendorSettlement.count({ where: { ticketId } })) > 0

/** Invoices made straight from a closed ticket (billing cycle Immediate). */

/**
 * Call once the closing of a ticket is committed. The ticket stays closed whatever happens here: if
 * the invoice cannot be made, its charges are still unbilled and the next monthly bill takes them.
 * Returns what to add to the "ticket closed" message.
 */
export async function invoiceClosedTicket(ticketId: string, userId: string | null): Promise<string> {
  try {
    const invoice = await createTicketInvoice(ticketId, userId)
    return invoice ? `. Invoice ${invoice.invoiceNumber} created` : ''
  } catch (error) {
    logger.error({ error, ticketId }, 'Could not create the invoice of a closed ticket')
    return ', but its invoice could not be created. Create it from the ticket, or the next monthly bill will include the charges'
  }
}

/** An admin makes the invoice of a closed ticket: charges added since, or one that failed. */
export async function createInvoiceForTicket(params: { ticketId: string; locationId: string | null; userId: string }) {
  const { ticketId, locationId, userId } = params
  const ticket = await Ticket.findByPk(ticketId)
  if (!ticket || (locationId && ticket.locId !== locationId)) throw new HttpError(404, 'Ticket not found')
  const billing = await TicketBilling.findOne({ where: { ticketId }, attributes: ['billingCycle'] })
  if (billing?.billingCycle !== ServiceBillingCycle.IMMEDIATE) {
    throw new HttpError(409, 'This ticket is billed with the monthly bill')
  }
  if (ticket.status !== TicketStatus.CLOSED) {
    throw new HttpError(409, 'The invoice is created when the ticket is closed')
  }
  await assertMayChangeCharges(ticket, userId)
  if (!(await createTicketInvoice(ticketId, userId))) {
    throw new HttpError(409, 'This ticket has nothing left to invoice')
  }
  return getTicketCharging(ticketId)
}
