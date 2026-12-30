/**
 * The account of each outsourced person: what their closed tickets earned them, what they were paid and
 * what is still owed, and paying many tickets at once. One such payment is one petty cash entry, which
 * every ticket it covers points at (ticket_settlement_entries.pettyCashId); that entry is the payment's id.
 */
import { Op, Transaction } from 'sequelize'
import sequelize from '../config/db/index.js'
import { SettlementEntryType, type VendorSettlementCycle } from '../enums/serviceBilling.enum.js'
import { TicketStatus } from '../enums/ticket.enum.js'
import { HttpError } from '../middlewares/error/http-error.js'
import { Department, JobCategory, Ticket, TicketSettlementEntry, TicketVendorSettlement } from '../models/index.js'
import type { PettyCashPaymentMode } from '../models/pettyCash.model.js'
import { formatDay, localDay, roundMoney } from '../utils/billing/dates.js'
import { buildStatement, ticketList, type LedgerEvent } from '../utils/serviceBilling.util.js'
import type {
  SettleVendorInput,
  VendorLedgerListQuery,
  VendorStatementQuery,
} from '../validations/serviceBilling.validation.js'
import { localDaySql, num, scopedQuery, userNameSql } from './dashboardQuery.service.js'
import type { ApprovalBypass } from './expenseBudgetGuard.service.js'
import { listCategories } from './pettyCash.service.js'
import {
  pendingPaymentsOf,
  bookPayment,
  categoryBalances,
  defaultCategory,
  departmentCategories,
  removeFromPettyCash,
  rupees,
  syncSettlementRecord,
  takeFromPettyCash,
  unbookPayment,
  vendorDetails,
} from './ticketSettlement.service.js'
import { resolveActor, withPaymentNumberRetry, type Actor } from './vendorPayment.service.js'

/** The day the work counts for: when the ticket was closed. */
const EARNED_DAY = localDaySql('COALESCE(t.closedAt, s.createdAt)')

// ── Everybody at a property ─────────────────────────────────────────────────

export async function listVendorAccounts(locationId: string, { from, to, departmentId }: VendorLedgerListQuery) {
  // A custom department's tickets draw on the standard department of its job categories, like petty cash.
  const inDepartment =
    departmentId === 'general'
      ? 'AND 1 = 0'
      : departmentId
        ? 'AND (t.departmentId = :departmentId OR jc.departmentId = :departmentId)'
        : ''
  const { q } = scopedQuery(locationId)
  const source = `FROM ticket_vendor_settlements s
    JOIN tickets t ON t.id = s.ticketId
    LEFT JOIN job_categories jc ON jc.id = t.jobCategoryId`
  const args = { from, to, departmentId: departmentId ?? null, closed: TicketStatus.CLOSED }
  const [people, payments] = await Promise.all([
    q(
      `SELECT x.*, ${userNameSql('x.vendorUserId')} AS name,
        (SELECT GROUP_CONCAT(DISTINCT NULLIF(TRIM(o.agencyName), '') SEPARATOR ', ')
          FROM outsourced_vendors o WHERE o.userId = x.vendorUserId) AS agencyName
      FROM (
        SELECT s.vendorUserId, SUM(${EARNED_DAY} BETWEEN :from AND :to) AS tickets,
          SUM(IF(${EARNED_DAY} BETWEEN :from AND :to, s.payableAmount, 0)) AS earned,
          SUM(IF(${EARNED_DAY} BETWEEN :from AND :to, s.commissionAmount, 0)) AS commission,
          SUM(GREATEST(s.payableAmount - s.paidAmount, 0)) AS owed,
          SUM(GREATEST(s.paidAmount - s.payableAmount, 0)) AS overpaid,
          SUM(s.payableAmount > s.paidAmount AND t.status = :closed) AS dueTickets,
          DATE_FORMAT(MIN(IF(s.payableAmount > s.paidAmount, ${EARNED_DAY}, NULL)), '%Y-%m-%d') AS oldestDue
        ${source}
        WHERE s.locationId = :loc ${inDepartment}
        GROUP BY s.vendorUserId
      ) x
      ORDER BY x.owed DESC, name`,
      args,
    ),
    q<{ vendorUserId: string; paid: string }>(
      `SELECT s.vendorUserId, SUM(e.amount) AS paid
      ${source}
      JOIN ticket_settlement_entries e ON e.settlementId = s.id AND e.type = 'PAYMENT' AND e.isDeleted = 0
      WHERE s.locationId = :loc AND DATE(e.entryDate) BETWEEN :from AND :to ${inDepartment}
      GROUP BY s.vendorUserId`,
      args,
    ),
  ])
  const paidOf = new Map(payments.map((p) => [p.vendorUserId, num(p.paid)]))
  const rows = people.map((p) => ({
    vendorUserId: String(p.vendorUserId),
    name: String(p.name ?? 'User'),
    agencyName: (p.agencyName as string | null) ?? null,
    tickets: num(p.tickets),
    earned: num(p.earned),
    commission: num(p.commission),
    paid: paidOf.get(String(p.vendorUserId)) ?? 0,
    /** Owed now, whatever the dates. */
    owed: num(p.owed),
    overpaid: num(p.overpaid),
    dueTickets: num(p.dueTickets),
    oldestDue: (p.oldestDue as string | null) ?? null,
  }))
  const total = (key: 'earned' | 'commission' | 'paid' | 'owed') =>
    roundMoney(rows.reduce((sum, row) => sum + row[key], 0))
  return {
    people: rows,
    totals: { earned: total('earned'), commission: total('commission'), paid: total('paid'), owed: total('owed') },
  }
}

// ── One person's statement ──────────────────────────────────────────────────

interface StatementEvent extends LedgerEvent {
  type: 'WORK' | 'PAYMENT'
  /** The ticket, or the payment (its petty cash entry). */
  id: string
  /** What the row covers; a payment lists each ticket with its part. */
  tickets: { id: string; ticketNumber: string; title: string; amount: number }[]
  serviceAmount?: number
  commissionAmount?: number
  materialAmount?: number
  paymentMode?: PettyCashPaymentMode | null
  referenceNumber?: string | null
  notes?: string | null
}

/** Their settlements at the property, each with its ticket. */
async function settlementsOf(locationId: string, vendorUserId: string) {
  const settlements = await TicketVendorSettlement.findAll({ where: { locationId, vendorUserId } })
  if (settlements.length === 0) throw new HttpError(404, 'This person has no outsourced work at this property')
  const tickets = await Ticket.findAll({ where: { id: settlements.map((s) => s.ticketId) } })
  const ticketOf = new Map(tickets.map((t) => [t.id, t]))
  return settlements.flatMap((settlement) => {
    const ticket = ticketOf.get(settlement.ticketId)
    return ticket ? [{ settlement, ticket }] : []
  })
}

const earnedDay = (ticket: Ticket, settlement: TicketVendorSettlement) =>
  localDay(ticket.closedAt ?? settlement.createdAt)!

export async function getVendorStatement(locationId: string, vendorUserId: string, { from, to }: VendorStatementQuery) {
  const work = await settlementsOf(locationId, vendorUserId)
  const [vendor, entries] = await Promise.all([
    vendorDetails(vendorUserId, work[0]?.ticket.departmentId ?? null),
    TicketSettlementEntry.findAll({
      where: {
        settlementId: work.map((w) => w.settlement.id),
        type: SettlementEntryType.PAYMENT,
        isDeleted: false,
      },
      order: [['createdAt', 'ASC']],
    }),
  ])
  const events: StatementEvent[] = work
    .filter(({ settlement }) => settlement.payableAmount > 0)
    .map(({ settlement, ticket }) => ({
      type: 'WORK' as const,
      id: ticket.id,
      day: earnedDay(ticket, settlement),
      earned: settlement.payableAmount,
      paid: 0,
      tickets: [
        { id: ticket.id, ticketNumber: ticket.ticketNumber, title: ticket.title, amount: settlement.payableAmount },
      ],
      serviceAmount: settlement.serviceAmount,
      commissionAmount: settlement.commissionAmount,
      materialAmount: settlement.materialAmount,
    }))
    .sort((a, b) => a.tickets[0]!.ticketNumber.localeCompare(b.tickets[0]!.ticketNumber))

  const ticketOf = new Map(work.map((w) => [w.settlement.id, w.ticket]))
  const payments = new Map<string, StatementEvent>()
  for (const entry of entries) {
    const ticket = ticketOf.get(entry.settlementId)!
    const payment = payments.get(entry.pettyCashId) ?? {
      type: 'PAYMENT' as const,
      id: entry.pettyCashId,
      day: formatDay(entry.entryDate),
      earned: 0,
      paid: 0,
      tickets: [],
      paymentMode: entry.paymentMode,
      referenceNumber: entry.referenceNumber,
      notes: entry.notes,
    }
    payment.paid = roundMoney(payment.paid + entry.amount)
    payment.tickets.push({
      id: ticket.id,
      ticketNumber: ticket.ticketNumber,
      title: ticket.title,
      amount: entry.amount,
    })
    payments.set(entry.pettyCashId, payment)
  }
  return {
    vendor: { userId: vendorUserId, ...vendor },
    from,
    to,
    ...buildStatement([...events, ...payments.values()], from, to),
  }
}

// ── What can be paid now ────────────────────────────────────────────────────

interface DueTicket {
  settlementId: string
  ticketId: string
  ticketNumber: string
  title: string
  closedOn: string
  payableAmount: number
  paidAmount: number
  owed: number
  settlementCycle: VendorSettlementCycle
  /** A payment for it is waiting for approval. */
  awaitingApproval: boolean
}

/** Tickets of one key are paid from the same petty cash categories (see departmentCategories). */
const jobDepartments = async (tickets: Ticket[], transaction?: Transaction) => {
  const ids = [...new Set(tickets.map((t) => t.jobCategoryId).filter((id): id is string => !!id))]
  const jobs = await JobCategory.findAll({
    where: { id: ids },
    attributes: ['id', 'departmentId'],
    transaction: transaction ?? null,
  })
  const departmentOf = new Map(jobs.map((j) => [j.id, j.departmentId]))
  return (ticket: Ticket) =>
    [...new Set([ticket.departmentId, departmentOf.get(ticket.jobCategoryId ?? '')])].filter(Boolean).sort().join(' ')
}

/**
 * The person's closed tickets that still have something to pay, oldest first. Each department has its
 * own petty cash, so a person who works for two is paid once for each.
 */
export async function getVendorDues(locationId: string, vendorUserId: string) {
  const work = await settlementsOf(locationId, vendorUserId)
  // Fills in categories that are missing, as the petty cash screen does.
  await listCategories(locationId)
  const unpaid = work.filter(({ settlement: s }) => roundMoney(s.payableAmount - s.paidAmount) > 0)
  const due = unpaid
    .filter(({ ticket }) => ticket.status === TicketStatus.CLOSED)
    .map((w) => ({ ...w, closedOn: earnedDay(w.ticket, w.settlement) }))
    .sort((a, b) => a.closedOn.localeCompare(b.closedOn) || a.ticket.ticketNumber.localeCompare(b.ticket.ticketNumber))
  const [keyOf, pending] = await Promise.all([
    jobDepartments(due.map((d) => d.ticket)),
    pendingPaymentsOf(
      locationId,
      due.map((d) => d.settlement.id),
    ),
  ])
  const byKey = new Map<string, typeof due>()
  for (const d of due) byKey.set(keyOf(d.ticket), [...(byKey.get(keyOf(d.ticket)) ?? []), d])

  const groups = []
  for (const [key, items] of byKey) {
    const first = items[0]!.ticket
    const categories = await departmentCategories(first)
    const [chosen, department, vendor, balances] = await Promise.all([
      defaultCategory(first, categories),
      first.departmentId ? Department.findByPk(first.departmentId, { attributes: ['name'] }) : null,
      vendorDetails(vendorUserId, first.departmentId ?? null),
      categoryBalances(locationId, categories),
    ])
    groups.push({
      key,
      departmentName: department?.name ?? 'No department',
      vendor,
      categories: balances,
      defaultCategoryId: chosen?.isActive ? chosen.id : null,
      tickets: items.map(({ settlement: s, ticket, closedOn }): DueTicket => ({
        settlementId: s.id,
        ticketId: ticket.id,
        ticketNumber: ticket.ticketNumber,
        title: ticket.title,
        closedOn,
        payableAmount: s.payableAmount,
        paidAmount: s.paidAmount,
        owed: roundMoney(s.payableAmount - s.paidAmount),
        settlementCycle: s.settlementCycle,
        awaitingApproval: pending.has(s.id),
      })),
    })
  }
  return {
    vendor: { userId: vendorUserId, name: (await resolveActor(vendorUserId)).name },
    groups,
    /** Reopened: they can be paid once they are closed again. */
    reopened: unpaid.length - due.length,
  }
}

// ── Paying many tickets at once, and taking that back ───────────────────────

export interface VendorParams {
  locationId: string
  vendorUserId: string
  userId: string
}

type Held = { ticket: Ticket; settlement: TicketVendorSettlement }

/**
 * Runs a change over several of the person's tickets, with each ticket and settlement locked in id
 * order (so two of these cannot wait on each other), then brings the vendor register in line.
 */
async function changeSettlements(
  { locationId, vendorUserId, userId }: VendorParams,
  pick: (transaction: Transaction) => Promise<string[]>,
  work: (held: Held[], actor: Actor, transaction: Transaction) => Promise<void>,
): Promise<void> {
  if (vendorUserId === userId) {
    throw new HttpError(403, 'You are the one being paid, so someone else has to do this')
  }
  const actor = await resolveActor(userId)
  await withPaymentNumberRetry(() =>
    // Read committed: see takeFromPettyCash.
    sequelize.transaction({ isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED }, async (transaction) => {
      const ids = await pick(transaction)
      const lock = transaction.LOCK.UPDATE
      const found = await TicketVendorSettlement.findAll({
        where: { id: ids, locationId, vendorUserId },
        attributes: ['ticketId'],
        transaction,
      })
      if (found.length !== ids.length)
        throw new HttpError(404, 'Some of these tickets were not found. Refresh and try again.')
      const tickets = await Ticket.findAll({
        where: { id: found.map((s) => s.ticketId) },
        order: [['id', 'ASC']],
        transaction,
        lock,
      })
      const settlements = await TicketVendorSettlement.findAll({
        where: { id: ids, locationId, vendorUserId },
        order: [['id', 'ASC']],
        transaction,
        lock,
      })
      const settlementOf = new Map(settlements.map((s) => [s.ticketId, s]))
      const held = tickets.flatMap((ticket) => {
        const settlement = settlementOf.get(ticket.id)
        return settlement ? [{ ticket, settlement }] : []
      })
      if (held.length !== ids.length)
        throw new HttpError(409, 'These tickets have just changed. Refresh and try again.')
      const reopened = held.filter(({ ticket }) => ticket.status !== TicketStatus.CLOSED)
      if (reopened.length > 0) {
        throw new HttpError(
          409,
          `Reopened: ${ticketList(reopened.map((h) => h.ticket.ticketNumber))}. Close it again first.`,
        )
      }
      await work(held, actor, transaction)
      for (const { ticket, settlement } of held) await syncSettlementRecord(settlement, ticket, actor, transaction)
    }),
  )
}

/** Pays the chosen tickets in full with one payment out of petty cash. */
export async function settleVendor(
  params: VendorParams,
  input: SettleVendorInput,
  billUrl: string | null,
  bypass?: ApprovalBypass,
): Promise<{ amount: number; tickets: number }> {
  let amount = 0
  await changeSettlements(
    params,
    () => Promise.resolve(input.settlementIds),
    async (held, actor, transaction) => {
      const owed = held.map(({ settlement: s }) => roundMoney(s.payableAmount - s.paidAmount))
      const settled = held.filter((_, i) => owed[i]! <= 0)
      if (settled.length > 0) {
        throw new HttpError(
          409,
          `Nothing is left to pay for ${ticketList(settled.map((h) => h.ticket.ticketNumber))}. Refresh and try again.`,
        )
      }
      amount = roundMoney(owed.reduce((sum, o) => sum + o, 0))
      if (amount !== input.total) {
        throw new HttpError(
          409,
          `What is owed has changed: these tickets now come to ${rupees(amount)}, not ${rupees(input.total)}. Refresh and try again.`,
        )
      }
      const keyOf = await jobDepartments(
        held.map((h) => h.ticket),
        transaction,
      )
      if (new Set(held.map((h) => keyOf(h.ticket))).size > 1) {
        throw new HttpError(
          400,
          'Each department pays from its own petty cash. Pay the tickets of one department at a time.',
        )
      }
      const categories = await departmentCategories(held[0]!.ticket, transaction)
      const category = categories.find((c) => c.id === input.categoryId && c.isActive)
      if (!category) throw new HttpError(400, "Choose a petty cash category of the tickets' department")
      const vendor = await resolveActor(params.vendorUserId, transaction)
      const pettyCashId = await takeFromPettyCash(
        {
          locationId: params.locationId,
          category,
          amount,
          vendorName: vendor.name,
          subject: ticketList(held.map((h) => h.ticket.ticketNumber)),
          input,
          billUrl,
          actor,
          bypass,
        },
        transaction,
      )
      for (const [i, { ticket, settlement }] of held.entries()) {
        await bookPayment({ ticket, settlement, amount: owed[i]!, pettyCashId, input, billUrl, actor }, transaction)
      }
    },
  )
  return { amount, tickets: input.settlementIds.length }
}

/** Takes a whole payment back: every ticket it covered is owed again. */
export async function voidVendorPayment(params: VendorParams, paymentId: string, reason: string): Promise<void> {
  const where = { pettyCashId: paymentId, type: SettlementEntryType.PAYMENT, isDeleted: false }
  await changeSettlements(
    params,
    async (transaction) => {
      const entries = await TicketSettlementEntry.findAll({ where, attributes: ['settlementId'], transaction })
      if (entries.length === 0) throw new HttpError(404, 'Payment not found')
      return entries.map((e) => e.settlementId)
    },
    async (held, actor, transaction) => {
      // Read again under the locks: it may have been voided meanwhile.
      const entries = await TicketSettlementEntry.findAll({
        where: { ...where, settlementId: { [Op.in]: held.map((h) => h.settlement.id) } },
        transaction,
      })
      if (entries.length === 0) throw new HttpError(404, 'Payment not found')
      await removeFromPettyCash(paymentId, reason, actor, transaction)
      for (const { ticket, settlement } of held) {
        const entry = entries.find((e) => e.settlementId === settlement.id)
        if (entry) await unbookPayment({ ticket, settlement, entry, reason, actor }, transaction)
      }
    },
  )
}
