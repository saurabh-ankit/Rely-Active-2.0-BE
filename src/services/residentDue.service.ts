import { Op, type WhereOptions } from 'sequelize'
import { InvoiceStatus, ServiceType, VOID_INVOICE_STATUSES } from '../enums/billing.enum.js'
import { ServicePayer, SettlementEntryType, TicketChargeStatus } from '../enums/serviceBilling.enum.js'
import {
  ExpenseRecoveryEntry,
  Invoice,
  PettyCash,
  PropertyUnit,
  Resident,
  ServicesInvoice,
  Ticket,
  TicketCharge,
  TicketSettlementEntry,
  TicketVendorSettlement,
  VendorPayment,
} from '../models/index.js'
import { PettyCashType } from '../models/pettyCash.model.js'
import { ExpenseRecoveryType } from '../models/expenseRecoveryEntry.model.js'
import { VendorPaymentSourceType, type VendorPaymentAttributes } from '../models/vendorPayment.model.js'
import { roundMoney } from '../utils/billing/dates.js'
import { combineDues, residentDue, type DueAmounts, type ResidentDueStatus } from '../utils/residentCharging.util.js'
import { residentName } from './billing/context.js'
import { forShare } from './expenseRecovery.service.js'

/**
 * Has the resident been billed for an expense, and have they paid? Worked out from the invoices and payments
 * each time, so it follows a cancelled invoice or a late payment by itself. Used by the Expenses register
 * and the Cash Log alike.
 */
export interface ResidentDue extends DueAmounts {
  /** The flats and residents charged: more than one when a payment covers several expenses. */
  flats: string[]
  residents: string[]
  invoices: { id: string; invoiceNumber: string; unitId: string }[]
  /** How many expenses this covers. */
  expenses: number
}

/** The charge lines of one expense, as invoices know them, and who they are for. */
interface Charged {
  sources: { type: ServiceType; id: string; amount: number }[]
  /** Paid by the resident so far, as booked. */
  recorded: number
  residentId: string | null
  unitId: string | null
}

const present = <T>(values: (T | null | undefined)[]): T[] => [...new Set(values.filter((v): v is T => v != null))]

/** Outsourced tickets: the resident's confirmed charges on them. Their record has the settlement's id. */
async function chargedOnTickets(settlementIds: string[]): Promise<[string, Charged][]> {
  if (settlementIds.length === 0) return []
  const settlements = (await TicketVendorSettlement.findAll({
    where: { id: settlementIds },
    attributes: ['id', 'ticketId', 'recoveredAmount'],
    include: [{ model: Ticket, as: 'ticket', attributes: ['id', 'unitId', 'residentId'], required: true }],
  })) as (TicketVendorSettlement & { ticket: Ticket })[]
  const charges = await TicketCharge.findAll({
    where: {
      ticketId: settlements.map((s) => s.ticketId),
      payer: ServicePayer.RESIDENT,
      status: TicketChargeStatus.CONFIRMED,
      isDeleted: false,
    },
    attributes: ['id', 'ticketId', 'amount'],
  })
  return settlements
    .filter(({ ticket }) => ticket.unitId || ticket.residentId)
    .map((s) => [
      s.id,
      {
        sources: charges
          .filter((c) => c.ticketId === s.ticketId)
          .map((c) => ({ type: ServiceType.MAINTENANCE, id: c.id, amount: Number(c.amount) })),
        recorded: Number(s.recoveredAmount),
        residentId: s.ticket.residentId ?? null,
        unitId: s.ticket.unitId ?? null,
      },
    ])
}

/** Expenses billed to a resident: from their own record, or from the older petty cash entries they mirror. */
async function chargedOnExpenses(records: VendorPayment[]): Promise<[string, Charged][]> {
  if (records.length === 0) return []
  const mirrors = records.filter((r) => r.sourceType === VendorPaymentSourceType.PETTY_CASH)
  const entries = mirrors.length
    ? await PettyCash.findAll({
        where: {
          [Op.or]: [
            { id: present(mirrors.map((r) => r.pettyCashId)) },
            { allocationGroupId: present(mirrors.map((r) => r.allocationGroupId)) },
          ],
          type: PettyCashType.DEDUCT,
          residentId: { [Op.ne]: null },
          isDeleted: false,
        },
        attributes: ['id', 'allocationGroupId', 'amount', 'priceToResident'],
      })
    : []
  const sourcesOf = (record: VendorPayment): Charged['sources'] =>
    record.sourceType === VendorPaymentSourceType.PETTY_CASH
      ? entries
          .filter(
            (e) =>
              e.id === record.pettyCashId ||
              (!!record.allocationGroupId && e.allocationGroupId === record.allocationGroupId),
          )
          .map((e) => ({
            type: ServiceType.LOCATION_PETTY_CASH,
            id: e.id,
            amount: Number(e.priceToResident ?? e.amount),
          }))
      : [{ type: ServiceType.VENDOR_EXPENSE, id: record.id, amount: Number(record.residentCharge ?? 0) }]

  const charged = records.map((record) => ({ record, sources: sourcesOf(record) }))
  const paid = await ExpenseRecoveryEntry.findAll({
    where: { sourceId: charged.flatMap((c) => c.sources.map((s) => s.id)), type: ExpenseRecoveryType.RESIDENT_PAID },
    attributes: ['sourceId', 'amount'],
  })
  return charged.map(({ record, sources }) => [
    record.id,
    {
      sources,
      recorded: roundMoney(
        paid.filter((p) => sources.some((s) => s.id === p.sourceId)).reduce((sum, p) => sum + Number(p.amount), 0),
      ),
      residentId: record.residentId,
      unitId: null,
    },
  ])
}

/** The live invoice lines of these charges, by charge id. */
async function billedLines(sources: Charged['sources']) {
  const byType = new Map<ServiceType, string[]>()
  for (const { type, id } of sources) byType.set(type, [...(byType.get(type) ?? []), id])
  if (byType.size === 0) return new Map<string, { invoice: Invoice; amount: number }[]>()

  const lines = (await ServicesInvoice.findAll({
    where: { isDeleted: false, [Op.or]: [...byType].map(([serviceType, sourceId]) => ({ serviceType, sourceId })) },
    attributes: ['sourceId', 'invoiceId', 'total'],
    include: [
      {
        model: Invoice,
        as: 'invoice',
        required: true,
        where: { isDeleted: false, status: { [Op.notIn]: [...VOID_INVOICE_STATUSES] } },
      },
    ],
  })) as (ServicesInvoice & { invoice: Invoice })[]

  // A discount on the invoice is a discount on each of its charges.
  const discounted = present(lines.filter((l) => Number(l.invoice.discount) > 0).map((l) => l.invoiceId))
  const allLines = discounted.length
    ? await ServicesInvoice.findAll({ where: { invoiceId: discounted, isDeleted: false } })
    : []
  const shareLeft = new Map(
    discounted.map((invoiceId) => {
      const { invoice } = lines.find((l) => l.invoiceId === invoiceId)!
      const own = allLines.filter((l) => l.invoiceId === invoiceId)
      return [invoiceId, 1 - forShare(invoice, own).discountShare]
    }),
  )

  const result = new Map<string, { invoice: Invoice; amount: number }[]>()
  for (const line of lines) {
    const amount = roundMoney(Number(line.total) * (shareLeft.get(line.invoiceId) ?? 1))
    const id = line.sourceId as string
    result.set(id, [...(result.get(id) ?? []), { invoice: line.invoice, amount }])
  }
  return result
}

/** What residents owe for the expenses matching `where`, by expense id. Expenses not charged to one are left out. */
export async function residentDuesOf(where: WhereOptions<VendorPaymentAttributes>): Promise<Map<string, ResidentDue>> {
  const records = await VendorPayment.findAll({
    where: {
      [Op.and]: [
        where,
        { isDeleted: false },
        {
          [Op.or]: [
            { sourceType: VendorPaymentSourceType.TICKET },
            {
              sourceType: [VendorPaymentSourceType.MANUAL, VendorPaymentSourceType.PETTY_CASH],
              residentId: { [Op.ne]: null },
            },
          ],
        },
      ],
    },
    attributes: ['id', 'sourceType', 'residentId', 'residentCharge', 'pettyCashId', 'allocationGroupId'],
  })
  const isTicket = (r: VendorPayment) => r.sourceType === VendorPaymentSourceType.TICKET
  const charged = [
    ...(await chargedOnTickets(records.filter(isTicket).map((r) => r.id))),
    ...(await chargedOnExpenses(records.filter((r) => !isTicket(r)))),
  ]
  if (charged.length === 0) return new Map()

  const linesOf = await billedLines(charged.flatMap(([, c]) => c.sources))
  const residentIds = present(charged.map(([, c]) => c.residentId))
  const residents = residentIds.length
    ? await Resident.findAll({ where: { id: residentIds }, attributes: ['id', 'firstName', 'lastName', 'unitId'] })
    : []
  const residentOf = new Map(residents.map((r) => [r.id, r]))

  const found = charged.flatMap(([id, { sources, recorded, residentId, unitId }]) => {
    const lines = sources.flatMap((s) => linesOf.get(s.id) ?? [])
    const amounts = residentDue(
      [
        ...lines.map((l) => ({
          amount: l.amount,
          billed: true,
          settled: l.invoice.status === InvoiceStatus.PAID,
        })),
        ...sources.filter((s) => !linesOf.has(s.id)).map((s) => ({ amount: s.amount, billed: false, settled: false })),
      ],
      recorded,
    )
    if (!amounts) return []
    const invoices = [...new Map(lines.map((l) => [l.invoice.id, l.invoice])).values()]
    const resident = residentId ? residentOf.get(residentId) : undefined
    // Once billed, the flat that was billed: a resident can have moved since the work was done.
    const unitIds = invoices.length ? present(invoices.map((i) => i.unitId)) : present([unitId ?? resident?.unitId])
    return [{ id, amounts, invoices, unitIds, resident }]
  })

  const units = await PropertyUnit.findAll({
    where: { id: present(found.flatMap((f) => f.unitIds)) },
    attributes: ['id', 'unit_number'],
  })
  const flatOf = new Map(units.map((u) => [u.id, u.unit_number]))
  return new Map(
    found.map(({ id, amounts, invoices, unitIds, resident }) => [
      id,
      {
        ...amounts,
        flats: present(unitIds.map((u) => flatOf.get(u))),
        residents: resident ? [residentName(resident)] : [],
        invoices: invoices.map((i) => ({ id: i.id, invoiceNumber: i.invoiceNumber, unitId: i.unitId })),
        expenses: 1,
      },
    ]),
  )
}

/** The same for the property's petty cash spends, by entry id: what each one paid for, together. */
export async function residentDuesOfEntries(locationId: string): Promise<Map<string, ResidentDue>> {
  const dues = await residentDuesOf({ locationId })
  if (dues.size === 0) return new Map()
  const expenseIds = [...dues.keys()]
  const [records, payments] = await Promise.all([
    VendorPayment.findAll({
      where: { id: expenseIds, sourceType: { [Op.ne]: VendorPaymentSourceType.TICKET } },
      attributes: ['id', 'pettyCashId', 'allocationGroupId'],
    }),
    TicketSettlementEntry.findAll({
      where: { settlementId: expenseIds, type: SettlementEntryType.PAYMENT, isDeleted: false },
      attributes: ['settlementId', 'pettyCashId'],
    }),
  ])
  const links = [
    ...records.map((r) => ({ expenseId: r.id, entryId: r.pettyCashId, groupId: r.allocationGroupId })),
    ...payments.map((p) => ({ expenseId: p.settlementId, entryId: p.pettyCashId, groupId: null })),
  ]
  const live = { locationId, type: PettyCashType.DEDUCT, isDeleted: false }
  const attributes = ['id', 'allocationGroupId']
  const direct = await PettyCash.findAll({ where: { ...live, id: present(links.map((l) => l.entryId)) }, attributes })
  // A payment split over categories is several entries; a ticket's payment points at one of them.
  const groupOf = new Map(direct.map((e) => [e.id, e.allocationGroupId]))
  const groups = present([...links.map((l) => l.groupId), ...groupOf.values()])
  const grouped = groups.length
    ? await PettyCash.findAll({ where: { ...live, allocationGroupId: groups }, attributes })
    : []

  const expensesOf = new Map<string, Set<string>>()
  const link = (entryId: string, expenseId: string) =>
    expensesOf.set(entryId, (expensesOf.get(entryId) ?? new Set()).add(expenseId))
  for (const { expenseId, entryId, groupId } of links) {
    if (entryId && groupOf.has(entryId)) link(entryId, expenseId)
    const group = groupId ?? (entryId ? groupOf.get(entryId) : null)
    if (group) for (const e of grouped) if (e.allocationGroupId === group) link(e.id, expenseId)
  }
  return new Map(
    [...expensesOf].map(([entryId, ids]) => {
      const own = [...ids].map((id) => dues.get(id)!)
      return [
        entryId,
        {
          ...combineDues(own),
          flats: present(own.flatMap((d) => d.flats)),
          residents: present(own.flatMap((d) => d.residents)),
          invoices: [...new Map(own.flatMap((d) => d.invoices).map((i) => [i.id, i])).values()],
          expenses: own.length,
        },
      ]
    }),
  )
}

/** The ids whose charge stands at `status`, for a list's filter. */
export const idsWithStatus = (dues: Map<string, ResidentDue>, status: ResidentDueStatus): string[] =>
  [...dues].filter(([, due]) => due.status === status).map(([id]) => id)
