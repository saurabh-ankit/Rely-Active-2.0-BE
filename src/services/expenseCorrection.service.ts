import { randomUUID } from 'node:crypto'
import { Op, type Transaction } from 'sequelize'
import { HttpError } from '../middlewares/error/http-error.js'
import { PettyCash, PettyCashCategory, type VendorPayment } from '../models/index.js'
import {
  PETTY_CASH_BALANCE_MODES,
  PettyCashAllocationMode,
  PettyCashPaymentMode,
  PettyCashSourceType,
  PettyCashType,
} from '../models/pettyCash.model.js'
import { VendorFundingSource, VendorPaymentSourceType, VendorPaymentStatus } from '../models/vendorPayment.model.js'
import { allocateProportionally } from '../utils/pettyCashSplit.util.js'
import { round2 } from './departmentBudget.service.js'
import { enforceEdit, itemsFromCategorySplits } from './expenseBudgetGuard.service.js'
import { createDeductEntries, type DeductSplit } from './pettyCash.service.js'
import { assertCashCovers } from './pettyCashBalance.service.js'

/**
 * Correcting an expense that was paid in one go: a wrong amount, category, payment mode or source. What was
 * paid is replaced, and the petty cash log with it. An expense paid bit by bit is different: there, a higher
 * paid amount is a further payment (updateVendorPayment writes it as one).
 */

/** The live petty cash rows an expense was paid from. */
export async function pettyCashRowsOf(
  record: Pick<VendorPayment, 'locationId' | 'pettyCashId' | 'allocationGroupId'>,
  transaction: Transaction,
): Promise<PettyCash[]> {
  if (!record.pettyCashId && !record.allocationGroupId) return []
  return PettyCash.findAll({
    where: {
      locationId: record.locationId,
      isDeleted: false,
      type: PettyCashType.DEDUCT,
      sourceType: PettyCashSourceType.MANUAL,
      ...(record.allocationGroupId ? { allocationGroupId: record.allocationGroupId } : { id: record.pettyCashId! }),
    },
    order: [
      ['createdAt', 'ASC'],
      ['id', 'ASC'],
    ],
    transaction,
  })
}

type Correctable = Pick<
  VendorPayment,
  'sourceType' | 'paymentStatus' | 'paidAmount' | 'fundingSource' | 'pettyCashId' | 'allocationGroupId'
>
type RowFacts = Pick<PettyCash, 'amount' | 'allocationMode' | 'categoryPercentage' | 'categoryId'>

/** Rows of a single split: shares of 100% in all or, when split equally (no percentages kept), equal amounts. */
function isOneSplit(rows: RowFacts[]): boolean {
  if (!rows.every((r) => r.allocationMode === PettyCashAllocationMode.SPLIT_BY_PERCENTAGE)) return false
  if (new Set(rows.map((r) => r.categoryId)).size !== rows.length) return false
  if (rows.every((r) => r.categoryPercentage === null)) {
    const amounts = rows.map((r) => Number(r.amount))
    // What does not divide evenly makes some rows a paisa more.
    return Math.max(...amounts) - Math.min(...amounts) < 0.015
  }
  return Math.abs(rows.reduce((sum, r) => sum + Number(r.categoryPercentage), 0) - 100) < 0.1
}

/** Was it paid in full, in one payment? Only then can an edit replace that payment. */
export function isPaidInOneGo(record: Correctable, rows: RowFacts[]): boolean {
  const own = record.sourceType === VendorPaymentSourceType.MANUAL
  if (!own && record.sourceType !== VendorPaymentSourceType.PETTY_CASH) return false
  const paid = Number(record.paidAmount)
  if (record.paymentStatus !== VendorPaymentStatus.PAID || !(paid > 0)) return false
  if (!record.pettyCashId && !record.allocationGroupId)
    return record.fundingSource === VendorFundingSource.BANK_EXTERNAL
  if (rows.length === 0 || Math.abs(rows.reduce((sum, r) => sum + Number(r.amount), 0) - paid) > 0.01) return false
  if (!record.allocationGroupId) return true
  // A payment topped up later has further rows beside those of the first.
  return own && isOneSplit(rows)
}

/** The same categories as before, with the new amount shared the way the old one was. */
export function sameSplits(
  record: Pick<VendorPayment, 'categoryId' | 'categoryName'>,
  rows: Array<Pick<PettyCash, 'amount' | 'categoryId' | 'category' | 'categoryPercentage'>>,
  total: number,
): DeductSplit[] {
  if (rows.length === 0) {
    return [
      {
        id: record.categoryId,
        name: record.categoryName || 'Vendor Payment',
        percentage: null,
        allocatedAmount: total,
      },
    ]
  }
  const equal = rows.length > 1 && rows.every((r) => r.categoryPercentage === null)
  const shares = allocateProportionally(
    total,
    rows.map((r) => (equal ? 1 : Number(r.amount))),
  )
  return rows.map((r, i) => ({
    id: r.categoryId,
    name: r.category,
    percentage: r.categoryPercentage === null ? null : Number(r.categoryPercentage),
    allocatedAmount: shares[i] ?? 0,
  }))
}

const drawsCash = (mode: PettyCashPaymentMode) => PETTY_CASH_BALANCE_MODES.includes(mode)

export interface CorrectedPayment {
  splits: DeductSplit[]
  fundingSource: VendorFundingSource
  mode: PettyCashPaymentMode
  date: Date
  supplierId: string | null
  vendorName: string | null
  referenceNumber: string | null
  description: string
}

/** Replaces the payment, after the same checks as a new one. Returns where the expense now points. */
export async function correctPayment(
  record: VendorPayment,
  rows: PettyCash[],
  next: CorrectedPayment,
  userId: string | null,
  transaction: Transaction,
): Promise<{ pettyCashId: string | null; allocationGroupId: string | null }> {
  const { locationId } = record
  const fromPettyCash = next.fundingSource === VendorFundingSource.PETTY_CASH
  const splits = next.splits.filter((s) => s.allocatedAmount > 0)

  await enforceEdit({
    locationId,
    userId,
    transaction,
    previous: rows.length
      ? rows.map((r) => ({ departmentId: r.departmentId, amount: Number(r.amount) }))
      : await itemsFromCategorySplits(
          [{ id: record.categoryId, allocatedAmount: Number(record.paidAmount) }],
          transaction,
        ),
    next: await itemsFromCategorySplits(splits, transaction),
  })

  if (fromPettyCash && drawsCash(next.mode)) {
    // The balance already counts what was paid: only what is taken on top of it has to be there.
    const counted = (split: DeductSplit) =>
      rows
        .filter((r) => drawsCash(r.paymentMode) && (split.id ? r.categoryId === split.id : r.category === split.name))
        .reduce((sum, r) => sum + Number(r.amount), 0)
    await assertCashCovers(
      locationId,
      splits.map((s) => ({ ...s, allocatedAmount: round2(s.allocatedAmount - counted(s)) })),
      transaction,
    )
  }

  // A record mirrored from an older petty cash entry keeps that entry: a resident is billed through it.
  if (record.sourceType === VendorPaymentSourceType.PETTY_CASH) {
    const [row] = rows
    const [only] = splits
    if (!row || !only || splits.length > 1) {
      throw new HttpError(400, 'This older entry has one category. To split it, delete it and add it again.')
    }
    const category = only.id
      ? await PettyCashCategory.findByPk(only.id, { attributes: ['departmentId'], transaction })
      : null
    await row.update(
      {
        amount: only.allocatedAmount,
        category: only.name,
        categoryId: only.id,
        departmentId: only.id ? (category?.departmentId ?? null) : row.departmentId,
        // Paid from the bank after all: it stays in the log, but no longer lowers the balance.
        paymentMode: !fromPettyCash && drawsCash(next.mode) ? PettyCashPaymentMode.OTHER : next.mode,
        updatedBy: userId,
      },
      { transaction },
    )
    return { pettyCashId: row.id, allocationGroupId: null }
  }

  if (rows.length) {
    await PettyCash.update(
      { isDeleted: true, deletedBy: userId, deletionReason: 'Replaced when the expense was edited', updatedBy: userId },
      { where: { id: { [Op.in]: rows.map((r) => r.id) } }, transaction },
    )
  }
  if (!fromPettyCash || splits.length === 0) return { pettyCashId: null, allocationGroupId: null }
  const { allocationGroupId, primaryId } = await createDeductEntries({
    locationId,
    date: next.date,
    paymentMode: next.mode,
    supplierId: next.supplierId,
    otherThanPOVendor: next.vendorName,
    referenceNumber: next.referenceNumber,
    description: next.description,
    // The resident's charge is billed from the expense, so its petty cash rows carry none.
    residentId: null,
    priceToResident: null,
    receiptUrl: rows.find((r) => r.pdfUrl)?.pdfUrl ?? null,
    userId,
    splits,
    transaction,
  })
  return { pettyCashId: allocationGroupId ? null : primaryId, allocationGroupId }
}

export interface PettyCashPayment {
  splits: DeductSplit[]
  date: Date
  paymentMode: PettyCashPaymentMode
  supplierId: string | null
  vendorName: string | null
  referenceNumber: string | null
  description: string
  receiptUrl: string | null
}

/** Writes a further payment from petty cash of an expense paid bit by bit. Returns where the expense now points. */
export async function addPettyCashPayment(
  record: Pick<VendorPayment, 'locationId' | 'pettyCashId' | 'allocationGroupId'>,
  payment: PettyCashPayment,
  userId: string | null,
  transaction: Transaction,
): Promise<{ pettyCashId: string | null; allocationGroupId: string | null }> {
  const { locationId } = record
  // Every row a payment is topped up with joins one group, so the whole payment stays linked.
  let groupId = record.allocationGroupId
  if (!groupId && record.pettyCashId) {
    groupId = randomUUID()
    await PettyCash.update(
      { allocationGroupId: groupId, updatedBy: userId },
      { where: { id: record.pettyCashId, locationId }, transaction },
    )
  }
  const { vendorName, ...details } = payment
  const { allocationGroupId, primaryId } = await createDeductEntries({
    ...(groupId ? { allocationGroupId: groupId } : {}),
    ...details,
    locationId,
    otherThanPOVendor: vendorName,
    // The resident's charge is billed from the expense, so its petty cash rows carry none.
    residentId: null,
    priceToResident: null,
    userId,
    transaction,
  })
  if (groupId) return { pettyCashId: null, allocationGroupId: groupId }
  return { pettyCashId: allocationGroupId ? null : primaryId, allocationGroupId }
}
