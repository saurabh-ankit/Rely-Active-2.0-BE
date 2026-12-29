import { Op, type Transaction } from 'sequelize'
import { ServiceType } from '../enums/billing.enum.js'
import {
  ExpenseRecoveryEntry,
  PettyCash,
  ServicesInvoice,
  VendorPayment,
  type Receipt,
  CarriedForwardInvoice,
  Invoice,
  ReceiptAllocation,
} from '../models/index.js'
import { ExpenseRecoveryType } from '../models/expenseRecoveryEntry.model.js'
import {
  PETTY_CASH_BALANCE_MODES,
  PettyCashPaymentMode,
  PettyCashSourceType,
  PettyCashType,
} from '../models/pettyCash.model.js'
import { VendorPaymentSourceType } from '../models/vendorPayment.model.js'
import { parseDay, roundMoney, todayDay } from '../utils/billing/dates.js'
import {
  putBackChanges,
  putBackTargets,
  type CashAmount,
  ticketShareOfPayment,
  type InvoiceForShare,
} from '../utils/serviceBilling.util.js'
import { pettyCashRowsOf } from './expenseCorrection.service.js'
import { PAUSE_REFUND } from './billing/pauseRefunds.js'

/**
 * What a resident pays for an expense bought from petty cash goes back into the categories that paid: the
 * full charge without GST, or the share of it a part payment covers. Bought for ₹100 and billed at ₹120,
 * ₹120 goes back. Only what petty cash really paid counts: a bank payment puts nothing back.
 *
 * What the resident paid is kept per expense, because the vendor can be paid after the resident, or the
 * payment corrected later: petty cash then follows. (Tickets of outsourced staff: ticketRecovery.service.)
 */

const { RESIDENT_PAID, PUT_BACK } = ExpenseRecoveryType

/** An expense as a resident is billed for it, locked. */
type BilledExpense =
  | { sourceType: ServiceType.VENDOR_EXPENSE; record: VendorPayment }
  | { sourceType: ServiceType.LOCATION_PETTY_CASH; record: PettyCash }

export interface BilledExpenses {
  lines: ServicesInvoice[]
  expenses: BilledExpense[]
}

const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((r) => [r.id, r]))

/** The expenses on these invoices, locked in one order so nothing pays or corrects them meanwhile. */
export async function lockBilledExpenses(invoiceIds: string[], transaction: Transaction): Promise<BilledExpenses> {
  const lines = await ServicesInvoice.findAll({
    where: {
      invoiceId: [...new Set(invoiceIds)],
      serviceType: [ServiceType.VENDOR_EXPENSE, ServiceType.LOCATION_PETTY_CASH],
      isDeleted: false,
      sourceId: { [Op.ne]: null },
    },
    attributes: ['invoiceId', 'serviceType', 'sourceId', 'total'],
    transaction,
  })
  const idsOf = (type: ServiceType) => [
    ...new Set(lines.filter((l) => l.serviceType === type).map((l) => l.sourceId as string)),
  ]
  const locked = (ids: string[]) => ({
    where: { id: ids },
    order: [['id', 'ASC']] as [string, string][],
    lock: transaction.LOCK.UPDATE,
    transaction,
  })
  const vendorIds = idsOf(ServiceType.VENDOR_EXPENSE)
  const entryIds = idsOf(ServiceType.LOCATION_PETTY_CASH)
  const records = vendorIds.length ? await VendorPayment.findAll(locked(vendorIds)) : []
  const entries = entryIds.length ? await PettyCash.findAll(locked(entryIds)) : []
  return {
    lines,
    expenses: [
      ...records.map((record) => ({ sourceType: ServiceType.VENDOR_EXPENSE as const, record })),
      ...entries.map((record) => ({ sourceType: ServiceType.LOCATION_PETTY_CASH as const, record })),
    ],
  }
}

const cashRow = (row: PettyCash): CashAmount => ({
  categoryId: row.categoryId,
  category: row.category,
  departmentId: row.departmentId,
  amount: Number(row.amount),
})

/** What petty cash paid for an expense. Entries paid by cheque or bank are in the log, but took no cash. */
async function spentOn(expense: BilledExpense, transaction: Transaction): Promise<CashAmount[]> {
  const rows =
    expense.sourceType === ServiceType.VENDOR_EXPENSE
      ? await pettyCashRowsOf(expense.record, transaction)
      : [expense.record].filter((r) => !r.isDeleted && r.type === PettyCashType.DEDUCT)
  return rows.filter((r) => PETTY_CASH_BALANCE_MODES.includes(r.paymentMode)).map(cashRow)
}

/** Writes the petty cash entries that bring what was put back to what belongs there now. */
async function putBack(
  expense: BilledExpense,
  receipt: Receipt | null,
  userId: string | null,
  transaction: Transaction,
): Promise<void> {
  const { record, sourceType } = expense
  const recorded = await ExpenseRecoveryEntry.findAll({ where: { sourceType, sourceId: record.id }, transaction })
  const residentPaid = roundMoney(
    recorded.filter((e) => e.type === RESIDENT_PAID).reduce((sum, e) => sum + e.amount, 0),
  )
  const written = recorded.filter((e) => e.type === PUT_BACK && e.pettyCashId)
  if (residentPaid === 0 && written.length === 0) return

  const entries = byId(
    written.length
      ? await PettyCash.findAll({ where: { id: written.map((e) => e.pettyCashId as string) }, transaction })
      : [],
  )
  const already = written.flatMap((e) => {
    const entry = entries.get(e.pettyCashId!)
    return entry ? [{ ...cashRow(entry), amount: e.amount }] : []
  })
  const payable = Number(sourceType === ServiceType.VENDOR_EXPENSE ? record.payableAmount : record.amount)
  const changes = putBackChanges(putBackTargets(residentPaid, payable, await spentOn(expense, transaction)), already)
  if (changes.length === 0) return

  const what =
    sourceType === ServiceType.VENDOR_EXPENSE
      ? `${record.paymentNumber} (${record.particulars})`
      : `"${record.description}"`
  const date = parseDay(todayDay())
  for (const change of changes) {
    const added = change.amount > 0
    const reason = receipt ? `receipt ${receipt.receiptNumber}` : 'the payment of the expense changed'
    const entry = await PettyCash.create(
      {
        locationId: record.locationId,
        date,
        type: added ? PettyCashType.ADD : PettyCashType.DEDUCT,
        amount: Math.abs(change.amount),
        paymentMode: PettyCashPaymentMode.CASH,
        category: change.category,
        categoryId: change.categoryId,
        departmentId: change.departmentId,
        description: added
          ? `Resident's payment for expense ${what}, without GST (${reason})`
          : `Correction of a resident's payment for expense ${what} (${reason})`,
        referenceNumber: receipt?.receiptNumber ?? null,
        sourceType: PettyCashSourceType.TICKET_RECOVERY,
        createdBy: userId,
        updatedBy: userId,
      },
      { transaction },
    )
    await ExpenseRecoveryEntry.create(
      {
        locationId: record.locationId,
        sourceType,
        sourceId: record.id,
        type: PUT_BACK,
        amount: change.amount,
        receiptId: receipt?.id ?? null,
        pettyCashId: entry.id,
        createdBy: userId,
      },
      { transaction },
    )
  }
}

/**
 * Call in the transaction that records a resident's payment, once its allocations are saved, with the
 * expenses `lockBilledExpenses` locked for it.
 */
export async function recoverExpenses(
  receipt: Receipt,
  { lines, expenses }: BilledExpenses,
  userId: string | null,
  transaction: Transaction,
): Promise<void> {
  if (expenses.length === 0) return
  const coveredBy = new Map<string, Awaited<ReturnType<typeof shareOfReceipt>>>()
  for (const invoiceId of new Set(lines.map((l) => l.invoiceId))) {
    coveredBy.set(invoiceId, await shareOfReceipt(invoiceId, receipt.id, transaction))
  }
  for (const expense of expenses) {
    const { record, sourceType } = expense
    const own = lines.filter((l) => l.serviceType === sourceType && l.sourceId === record.id)
    let paid = 0
    for (const invoiceId of new Set(own.map((l) => l.invoiceId))) {
      const totals = own.filter((l) => l.invoiceId === invoiceId).map((l) => Number(l.total))
      paid = roundMoney(paid + (coveredBy.get(invoiceId)?.(totals) ?? 0))
    }
    if (paid === 0) continue
    await ExpenseRecoveryEntry.create(
      {
        locationId: record.locationId,
        sourceType,
        sourceId: record.id,
        type: RESIDENT_PAID,
        amount: paid,
        receiptId: receipt.id,
        createdBy: userId,
      },
      { transaction },
    )
    await putBack(expense, receipt, userId, transaction)
  }
}

/**
 * Call after paying or changing an expense, in the same transaction and with the expense locked. One that
 * mirrors an older petty cash entry cannot change its money once it is billed, so it is left alone.
 */
export async function settleExpenseRecovery(
  record: VendorPayment,
  userId: string | null,
  transaction: Transaction,
): Promise<void> {
  if (record.sourceType !== VendorPaymentSourceType.MANUAL) return
  await putBack({ sourceType: ServiceType.VENDOR_EXPENSE, record }, null, userId, transaction)
}

export interface ExpenseRecovery {
  /** Without GST. */
  residentPaid: number
  putBack: number
  /** The categories the money went back to. */
  categories: string[]
}

/** What residents paid for these expenses and what went back into petty cash, by expense id. */
export async function recoveriesOf(records: VendorPayment[]): Promise<Map<string, ExpenseRecovery>> {
  const billed = records.filter((r) => r.residentId)
  if (billed.length === 0) return new Map()
  const mirrors = billed.filter((r) => r.sourceType === VendorPaymentSourceType.PETTY_CASH)
  const groups = mirrors.flatMap((r) => (r.allocationGroupId ? [r.allocationGroupId] : []))
  const groupRows = groups.length
    ? await PettyCash.findAll({ where: { allocationGroupId: groups }, attributes: ['id', 'allocationGroupId'] })
    : []
  /** id a resident is billed from → expense id */
  const expenseOf = new Map<string, string>(billed.map((r) => [r.id, r.id]))
  for (const r of mirrors) {
    if (r.pettyCashId) expenseOf.set(r.pettyCashId, r.id)
    for (const row of groupRows) if (row.allocationGroupId === r.allocationGroupId) expenseOf.set(row.id, r.id)
  }

  const recorded = await ExpenseRecoveryEntry.findAll({ where: { sourceId: [...expenseOf.keys()] } })
  if (recorded.length === 0) return new Map()
  const entries = byId(
    await PettyCash.findAll({
      where: { id: recorded.flatMap((e) => (e.pettyCashId ? [e.pettyCashId] : [])) },
      attributes: ['id', 'category'],
    }),
  )
  const found = new Map<string, ExpenseRecovery & { perCategory: Map<string, number> }>()
  for (const e of recorded) {
    const id = expenseOf.get(e.sourceId)!
    const sum = found.get(id) ?? { residentPaid: 0, putBack: 0, categories: [], perCategory: new Map() }
    if (e.type === RESIDENT_PAID) sum.residentPaid = roundMoney(sum.residentPaid + e.amount)
    else {
      sum.putBack = roundMoney(sum.putBack + e.amount)
      const name = entries.get(e.pettyCashId ?? '')?.category
      if (name) sum.perCategory.set(name, roundMoney((sum.perCategory.get(name) ?? 0) + e.amount))
    }
    found.set(id, sum)
  }
  return new Map(
    [...found].map(([id, { perCategory, ...sum }]) => [
      id,
      { ...sum, categories: [...perCategory].filter(([, amount]) => amount !== 0).map(([name]) => name) },
    ]),
  )
}

/** The invoice's own amount, and how much of its charges the discount took off (see invoiceTotals). */
export function forShare(invoice: Invoice, lines: ServicesInvoice[]): InvoiceForShare {
  const netAmounts = lines
    .filter((l) => l.adjustmentReason === PAUSE_REFUND || l.serviceType === ServiceType.CREDIT_FORWARD)
    .reduce((sum, l) => sum + Number(l.total), 0)
  const discountable = Number(invoice.subtotal) - netAmounts
  return {
    ownTotal: roundMoney(Number(invoice.discountedAmount) - Number(invoice.carriedForwardAmount)),
    discountShare: discountable > 0 ? Math.min(1, Number(invoice.discount) / discountable) : 0,
  }
}

/** What was paid towards the invoice's own amount, before this receipt and with it. */
async function ownPayments(invoiceId: string, receiptId: string, transaction: Transaction) {
  const [reached, carried] = await Promise.all([
    ReceiptAllocation.findAll({ where: { invoiceId }, transaction }),
    CarriedForwardInvoice.findAll({ where: { targetInvoiceId: invoiceId }, transaction }),
  ])
  // Part of a payment went on to the older invoices carried into this one.
  const passedOn = carried.length
    ? await ReceiptAllocation.findAll({
        where: { invoiceId: carried.map((c) => c.sourceInvoiceId), receiptId: reached.map((r) => r.receiptId) },
        transaction,
      })
    : []
  const own = (rows: ReceiptAllocation[], sign: 1 | -1, only: boolean) =>
    rows.filter((r) => (r.receiptId === receiptId) === only).reduce((sum, r) => sum + sign * Number(r.amount), 0)
  const before = own(reached, 1, false) + own(passedOn, -1, false)
  return { before, after: before + own(reached, 1, true) + own(passedOn, -1, true) }
}

/**
 * How much of some lines of an invoice one payment covers, without GST. Null when the invoice is gone.
 * Call in the transaction that records the payment, once its allocations are saved.
 */
export async function shareOfReceipt(
  invoiceId: string,
  receiptId: string,
  transaction: Transaction,
): Promise<((lineTotals: number[]) => number) | null> {
  const invoice = await Invoice.findByPk(invoiceId, { transaction })
  if (!invoice) return null
  const lines = await ServicesInvoice.findAll({ where: { invoiceId, isDeleted: false }, transaction })
  const paid = await ownPayments(invoiceId, receiptId, transaction)
  const share = forShare(invoice, lines)
  return (lineTotals) => ticketShareOfPayment(lineTotals, share, paid.before, paid.after)
}
