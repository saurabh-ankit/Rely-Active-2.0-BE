import { Op, Transaction, literal } from 'sequelize'
import sequelize from '../config/db/index.js'
import { HttpError } from '../middlewares/error/http-error.js'
import { VendorPayment, VendorPaymentDocument } from '../models/index.js'
import { ExpenseSourceType } from '../models/expenseApprovalRequest.model.js'
import {
  VendorAcknowledgementChannel,
  VendorFundingSource,
  VendorPaymentSourceType,
  VendorPaymentStatus,
  isNoVendorName,
} from '../models/vendorPayment.model.js'
import { VendorDocumentType } from '../models/vendorPaymentDocument.model.js'
import type { RecordBillPaymentInput } from '../validations/poPayment.validation.js'
import { checkSpend, type ApprovalBypass } from './expenseBudgetGuard.service.js'
import { addPettyCashPayment } from './expenseCorrection.service.js'
import { settleExpenseRecovery } from './expenseRecovery.service.js'
import { splitProportionally } from './poPayment.service.js'
import {
  historyEntry,
  isCashOrUpiMode,
  mapToPettyCashPaymentMode,
  normalizeVendorPaymentMode,
  parseNum,
  resolveCategoryPlan,
  type Actor,
} from './vendorPayment.service.js'

/**
 * Paying bills that were entered as expenses and are still owed. Like a purchase order's payment, one
 * payment can cover several bills of the same vendor, in full or in part.
 */

const round2 = (value: number) => Math.round(value * 100) / 100

const outstandingOf = (bill: VendorPayment) =>
  Math.max(0, round2(parseNum(bill.payableAmount) - parseNum(bill.paidAmount)))

/** Bills of a registered vendor go by the vendor; anyone else is known only by the name entered. */
const vendorKeyOf = (bill: Pick<VendorPayment, 'supplierId' | 'vendorName'>) =>
  bill.supplierId ?? `name:${bill.vendorName.trim().toLowerCase()}`

const isOwed = {
  sourceType: VendorPaymentSourceType.MANUAL,
  isDeleted: false,
  [Op.and]: [literal('`VendorPayment`.`payableAmount` - `VendorPayment`.`paidAmount` > 0.01')],
}

const summarize = (bill: VendorPayment) => ({
  id: bill.id,
  paymentNumber: bill.paymentNumber,
  vendorKey: vendorKeyOf(bill),
  vendorName: isNoVendorName(bill.vendorName) ? '—' : bill.vendorName,
  particulars: bill.particulars,
  billNumber: bill.billNumber,
  expenseDate: bill.expenseDate,
  categoryId: bill.categoryId,
  total: parseNum(bill.payableAmount),
  paid: parseNum(bill.paidAmount),
  outstanding: outstandingOf(bill),
})

/** The property's bills with something left to pay, the oldest first. */
export async function listPayableBills(locationId: string) {
  const bills = await VendorPayment.findAll({
    where: { locationId, ...isOwed },
    order: [
      ['expenseDate', 'ASC'],
      ['createdAt', 'ASC'],
    ],
  })
  return bills.map(summarize)
}

/** What a payment is for, as an approver reads it: "Payment to Ravi: Water tank cleaning". */
export async function describeBills(locationId: string, ids: string[]): Promise<string> {
  const bills = await VendorPayment.findAll({ where: { locationId, id: { [Op.in]: ids } } })
  return `Payment to ${bills[0]?.vendorName ?? 'vendor'}: ${bills.map((b) => b.particulars).join(', ')}`
}

export async function recordBillPayments(
  locationId: string,
  input: RecordBillPaymentInput,
  invoiceUrl: string | null,
  actor: Actor,
  /** Set when an approved expense request is being recorded: the budget check is skipped. */
  bypass?: ApprovalBypass,
) {
  const userId = actor.id
  const wanted = new Map<string, number>()
  for (const a of input.billAllocations) wanted.set(a.expenseId, round2((wanted.get(a.expenseId) ?? 0) + a.amount))
  const ids = [...wanted.keys()]

  const mode = normalizeVendorPaymentMode(input.paymentMode)
  if (!mode) throw new HttpError(400, 'Payment mode is required')
  const fromPettyCash = input.fundingSource === VendorFundingSource.PETTY_CASH
  if (fromPettyCash && !isCashOrUpiMode(mode)) {
    throw new HttpError(400, 'Petty cash is paid out in cash or UPI. Pay from the bank for any other payment mode.')
  }
  const paymentDate = input.paymentDate ? new Date(input.paymentDate) : new Date()
  const reference = input.paymentReference?.trim() || null
  const bankName = input.bankName?.trim() || null
  const note = input.notes?.trim() || null

  await sequelize.transaction({ isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED }, async (transaction) => {
    // Locked, in one order, so two payments cannot both settle the same balance.
    const bills = await VendorPayment.findAll({
      where: { id: { [Op.in]: ids }, locationId, isDeleted: false },
      order: [['id', 'ASC']],
      lock: transaction.LOCK.UPDATE,
      transaction,
    })
    if (bills.length !== ids.length) throw new HttpError(404, 'A bill was not found at this property')
    if (bills.some((b) => b.sourceType !== VendorPaymentSourceType.MANUAL)) {
      throw new HttpError(400, 'Only bills entered as expenses can be paid this way')
    }
    if (new Set(bills.map(vendorKeyOf)).size > 1) {
      throw new HttpError(400, 'One payment can only cover bills of the same vendor')
    }
    for (const bill of bills) {
      const amount = wanted.get(bill.id)!
      const outstanding = outstandingOf(bill)
      if (outstanding <= 0.01) throw new HttpError(400, `${bill.paymentNumber} is already fully paid`)
      if (amount > outstanding + 0.01) {
        throw new HttpError(
          400,
          `Payment ₹${amount.toFixed(2)} exceeds the outstanding ₹${outstanding.toFixed(2)} on ${bill.paymentNumber}`,
        )
      }
      if (input.paymentStatus === VendorPaymentStatus.PAID && Math.abs(amount - outstanding) > 0.01) {
        throw new HttpError(
          400,
          `Fully paid must settle the whole outstanding ₹${outstanding.toFixed(2)} on ${bill.paymentNumber}`,
        )
      }
    }

    const plan = await resolveCategoryPlan({
      locationId,
      categoryId: input.categoryId || null,
      categoryName: input.categoryName,
      categoryIds: input.categoryIds,
      categoryDistributions: input.categoryDistributions,
      totalAmount: round2([...wanted.values()].reduce((a, b) => a + b, 0)),
      required: true,
      transaction,
    })
    await checkSpend({ locationId, userId, bypass, transaction, takesCash: fromPettyCash, splits: plan.splits })

    // Each category's amount is shared over the bills, so every bill has its own petty cash rows.
    const amounts = bills.map((b) => wanted.get(b.id)!)
    const shares = plan.splits.map((s) => splitProportionally(s.allocatedAmount, amounts))

    for (const [i, bill] of bills.entries()) {
      const amount = amounts[i]!
      const paid = round2(parseNum(bill.paidAmount) + amount)
      const settled = parseNum(bill.payableAmount) - paid <= 0.01
      const status =
        input.paymentStatus === VendorPaymentStatus.UNDER_VERIFICATION
          ? VendorPaymentStatus.UNDER_VERIFICATION
          : settled
            ? VendorPaymentStatus.PAID
            : VendorPaymentStatus.PARTIALLY_PAID

      const ledger = fromPettyCash
        ? await addPettyCashPayment(
            bill,
            {
              date: paymentDate,
              paymentMode: mapToPettyCashPaymentMode(mode),
              supplierId: bill.supplierId,
              vendorName: isNoVendorName(bill.vendorName) ? null : bill.vendorName,
              referenceNumber: reference,
              description: note ?? bill.particulars,
              receiptUrl: invoiceUrl,
              splits: plan.splits
                .map((s, n) => ({ ...s, allocatedAmount: shares[n]![i]! }))
                .filter((s) => s.allocatedAmount > 0),
            },
            userId,
            transaction,
          )
        : { pettyCashId: bill.pettyCashId, allocationGroupId: bill.allocationGroupId }

      if (invoiceUrl) {
        await VendorPaymentDocument.create(
          {
            vendorPaymentId: bill.id,
            documentType: VendorDocumentType.BILL,
            documentName: 'Vendor invoice',
            fileUrl: invoiceUrl,
            mimeType: null,
            fileSize: null,
            uploadedBy: userId,
            createdBy: userId,
            updatedBy: userId,
          },
          { transaction },
        )
      }

      const channel = input.acknowledgementChannel
      await bill.update(
        {
          paidAmount: paid,
          paymentStatus: status,
          paymentDate,
          paymentMode: mode,
          fundingSource: input.fundingSource,
          categoryId: plan.singleCategoryId,
          categoryName: plan.joinedCategoryName || bill.categoryName,
          ...(bankName && { bankName }),
          ...(reference && { referenceNumber: reference }),
          ...(channel && {
            acknowledgementChannel: channel,
            acknowledgementSentAt: channel === VendorAcknowledgementChannel.NOT_SHARED ? null : new Date(),
          }),
          paymentHistory: [
            ...(Array.isArray(bill.paymentHistory) ? bill.paymentHistory : []),
            historyEntry(actor, {
              status,
              amountPaid: amount,
              mode,
              bankName,
              referenceNumber: reference,
              note: note ?? `Paid ₹${amount.toFixed(2)} (total paid: ₹${paid.toFixed(2)})`,
            }),
          ],
          ...ledger,
          updatedBy: userId,
        },
        { transaction },
      )
      // A resident may have paid for it already: that money goes back now that petty cash paid the bill.
      await settleExpenseRecovery(bill, userId, transaction)
    }

    if (bypass && bills[0]) {
      await bypass.onCreated(transaction, { entityType: ExpenseSourceType.VENDOR_PAYMENT, entityId: bills[0].id })
    }
  })

  const paid = await VendorPayment.findAll({ where: { id: { [Op.in]: ids } } })
  return { bills: paid.map(summarize) }
}
