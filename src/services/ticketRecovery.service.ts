/**
 * A resident's payment for an outsourced ticket goes back into the petty cash of its department: the
 * full charge without GST, or the share of it a part payment covers. Paying the person ₹900 and getting
 * ₹1,000 back leaves the ₹100 commission in petty cash.
 */
import { Op, type Transaction } from 'sequelize'
import { ServiceType } from '../enums/billing.enum.js'
import { SettlementEntryType } from '../enums/serviceBilling.enum.js'
import {
  PettyCash,
  ServicesInvoice,
  Ticket,
  TicketCharge,
  TicketSettlementEntry,
  TicketVendorSettlement,
  type Receipt,
} from '../models/index.js'
import { PettyCashPaymentMode, PettyCashSourceType, PettyCashType } from '../models/pettyCash.model.js'
import { parseDay, roundMoney, todayDay } from '../utils/billing/dates.js'
import { shareOfReceipt } from './expenseRecovery.service.js'
import { recoveryCategory } from './ticketSettlement.service.js'

/** Call in the transaction that records the payment, once its allocations are saved. */
export async function recoverFromReceipt(
  receipt: Receipt,
  invoiceIds: string[],
  userId: string | null,
  transaction: Transaction,
): Promise<void> {
  const ids = [...new Set(invoiceIds)]
  const maintenance = await ServicesInvoice.findAll({
    where: { invoiceId: ids, serviceType: ServiceType.MAINTENANCE, isDeleted: false, sourceId: { [Op.ne]: null } },
    attributes: ['invoiceId', 'sourceId', 'total'],
    transaction,
  })
  if (maintenance.length === 0) return
  const charges = await TicketCharge.findAll({
    where: { id: [...new Set(maintenance.map((l) => l.sourceId as string))] },
    attributes: ['id', 'ticketId'],
    transaction,
  })
  if (charges.length === 0) return
  const settlements = await TicketVendorSettlement.findAll({
    where: { ticketId: [...new Set(charges.map((c) => c.ticketId))] },
    order: [['id', 'ASC']],
    lock: transaction.LOCK.UPDATE,
    transaction,
  })
  if (settlements.length === 0) return
  const ticketOf = new Map(charges.map((c) => [c.id, c.ticketId]))

  /** ticket id → what this payment covers of its charges */
  const covered = new Map<string, number>()
  for (const invoiceId of new Set(maintenance.map((l) => l.invoiceId))) {
    const coveredOf = await shareOfReceipt(invoiceId, receipt.id, transaction)
    if (!coveredOf) continue
    for (const { ticketId } of settlements) {
      const own = maintenance.filter(
        (l) => l.invoiceId === invoiceId && ticketOf.get(l.sourceId as string) === ticketId,
      )
      if (own.length === 0) continue
      const amount = coveredOf(own.map((l) => Number(l.total)))
      covered.set(ticketId, (covered.get(ticketId) ?? 0) + amount)
    }
  }

  const today = parseDay(todayDay())
  for (const settlement of settlements) {
    const amount = roundMoney(covered.get(settlement.ticketId) ?? 0)
    if (amount === 0) continue
    const ticket = await Ticket.findByPk(settlement.ticketId, { transaction })
    if (!ticket) continue
    const category = await recoveryCategory(ticket, settlement, transaction)
    const entry = await PettyCash.create(
      {
        locationId: settlement.locationId,
        date: today,
        // Less than nothing: a correction lowered a charge that had already been put back in full.
        type: amount > 0 ? PettyCashType.ADD : PettyCashType.DEDUCT,
        amount: Math.abs(amount),
        paymentMode: PettyCashPaymentMode.CASH,
        category: category.name,
        categoryId: category.id,
        departmentId: category.departmentId,
        description:
          amount > 0
            ? `Resident's payment for ticket ${ticket.ticketNumber}, without GST (receipt ${receipt.receiptNumber})`
            : `Correction on the resident's bill for ticket ${ticket.ticketNumber} (receipt ${receipt.receiptNumber})`,
        referenceNumber: receipt.receiptNumber,
        sourceType: PettyCashSourceType.TICKET_RECOVERY,
        createdBy: userId,
        updatedBy: userId,
      },
      { transaction },
    )
    await TicketSettlementEntry.create(
      {
        settlementId: settlement.id,
        locationId: settlement.locationId,
        type: SettlementEntryType.RECOVERY,
        amount,
        entryDate: today,
        referenceNumber: receipt.receiptNumber,
        pettyCashId: entry.id,
        receiptId: receipt.id,
        createdBy: userId,
      },
      { transaction },
    )
    await settlement.update({ recoveredAmount: roundMoney(settlement.recoveredAmount + amount) }, { transaction })
  }
}
