import { Op } from 'sequelize'
import sequelize from '../config/db/index.js'
import {
  PettyCash,
  VendorPayment,
  VendorPaymentDocument,
  VendorPaymentLineItem,
  InventoryVendor,
} from '../models/index.js'
import { PettyCashPaymentMode, PettyCashSourceType, PettyCashType } from '../models/pettyCash.model.js'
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
import { formatHistoryTimestamp, generateVendorPaymentNumber, withPaymentNumberRetry } from './vendorPayment.service.js'

/**
 * Keeps the vendor payment register in step with petty cash: every manual DEDUCT entry shows up
 * in the register exactly once, as a PAID record funded from petty cash.
 */

const round2 = (value: number) => Math.round(value * 100) / 100

const MODE_FOR_PETTY_CASH: Record<PettyCashPaymentMode, VendorPaymentMode> = {
  [PettyCashPaymentMode.CASH]: VendorPaymentMode.CASH,
  [PettyCashPaymentMode.UPI]: VendorPaymentMode.UPI,
  [PettyCashPaymentMode.DD]: VendorPaymentMode.DD,
  [PettyCashPaymentMode.CHEQUE]: VendorPaymentMode.CHEQUE,
  [PettyCashPaymentMode.CARD]: VendorPaymentMode.CARD,
  [PettyCashPaymentMode.NET_BANKING]: VendorPaymentMode.NET_BANKING,
  [PettyCashPaymentMode.OTHER]: VendorPaymentMode.OTHER,
}

const DIRECT_VENDOR_FALLBACK = 'Direct / Petty Cash Expense'

async function syncGroup(locationId: string, entry: PettyCash): Promise<void> {
  const groupWhere = entry.allocationGroupId ? { allocationGroupId: entry.allocationGroupId } : { id: entry.id }
  // Deleted rows included: a vendor payment has to notice its last entry going away.
  const groupEntries = await PettyCash.findAll({
    where: { locationId, ...groupWhere },
    order: [['createdAt', 'ASC']],
  })
  if (groupEntries.length === 0) return

  const ids = groupEntries.map((e) => e.id)
  const links = [
    { pettyCashId: { [Op.in]: ids } },
    ...(entry.allocationGroupId ? [{ allocationGroupId: entry.allocationGroupId }] : []),
  ]
  const linked = await VendorPayment.findAll({ where: { locationId, isDeleted: false, [Op.or]: links } })

  // A payment entered in the register already owns its petty cash rows; nothing to mirror.
  if (linked.some((vp) => vp.sourceType !== VendorPaymentSourceType.PETTY_CASH)) return
  const mirror = linked[0] ?? null

  const live = groupEntries.filter(
    (e) => !e.isDeleted && e.type === PettyCashType.DEDUCT && e.sourceType === PettyCashSourceType.MANUAL,
  )

  if (live.length === 0) {
    for (const vp of linked) {
      await vp.update({ isDeleted: true, deletionReason: 'Linked petty cash entry was removed' })
    }
    return
  }

  const first = live[0]!
  const total = round2(live.reduce((sum, e) => sum + Number(e.amount), 0))
  const categoryNames = [...new Set(live.map((e) => e.category.trim()).filter(Boolean))]
  const categoryName = categoryNames.join(', ') || 'Petty Cash Expense'
  const categoryId = live.length === 1 ? first.categoryId : null

  let vendorName = first.otherThanPOVendor?.trim() || ''
  let vendorPhone: string | null = null
  let vendorEmail: string | null = null
  let vendorAddress: string | null = null
  if (first.supplierId) {
    const vendor = await InventoryVendor.findByPk(first.supplierId, {
      attributes: ['name', 'phone', 'email', 'address'],
    })
    if (vendor) {
      vendorName = vendor.name
      vendorPhone = vendor.phone ?? null
      vendorEmail = vendor.email ?? null
      vendorAddress = vendor.address ?? null
    }
  }
  vendorName = vendorName || DIRECT_VENDOR_FALLBACK

  const mode = MODE_FOR_PETTY_CASH[first.paymentMode] ?? VendorPaymentMode.OTHER
  const fundedFromPettyCash =
    first.paymentMode === PettyCashPaymentMode.CASH || first.paymentMode === PettyCashPaymentMode.UPI
  const particulars = first.description?.trim() || categoryName
  const entryDate = first.date

  const historyId = `lpc-${first.id}`
  const history: VendorPaymentHistoryEntry[] = Array.isArray(mirror?.paymentHistory) ? [...mirror.paymentHistory] : []
  const existingHistory = history.find((h) => h.id === historyId)
  if (existingHistory) {
    existingHistory.amountPaid = total
    existingHistory.mode = mode
    existingHistory.referenceNumber = first.referenceNumber
  } else {
    history.push({
      id: historyId,
      at: formatHistoryTimestamp(new Date(first.createdAt ?? Date.now())),
      status: VendorPaymentStatus.PAID,
      amountPaid: total,
      mode,
      bankName: null,
      referenceNumber: first.referenceNumber,
      note: `Paid from petty cash (${first.paymentMode}, ₹${total.toFixed(2)})`,
      updatedBy: first.createdBy,
      updatedByName: null,
      source: 'PETTY_CASH',
    })
  }

  const fields = {
    expenseDate: entryDate,
    paymentDate: entryDate,
    categoryId,
    categoryName,
    vendorType: first.supplierId ? VendorType.REGISTERED : VendorType.DIRECT,
    supplierId: first.supplierId,
    vendorName,
    vendorPhone,
    vendorEmail,
    vendorAddress,
    residentId: first.residentId,
    residentCharge: live.some((e) => e.priceToResident != null)
      ? round2(live.reduce((sum, e) => sum + Number(e.priceToResident ?? 0), 0))
      : null,
    particulars,
    transactionDetails: 'Petty Cash Expense',
    payableAmount: total,
    paidAmount: total,
    paymentMode: mode,
    fundingSource: fundedFromPettyCash ? VendorFundingSource.PETTY_CASH : VendorFundingSource.BANK_EXTERNAL,
    paymentStatus: VendorPaymentStatus.PAID,
    referenceNumber: first.referenceNumber,
    paymentHistory: history,
    sourceType: VendorPaymentSourceType.PETTY_CASH,
    pettyCashId: entry.allocationGroupId ? null : first.id,
    allocationGroupId: entry.allocationGroupId ?? null,
    updatedBy: first.updatedBy ?? first.createdBy,
  }

  await sequelize.transaction(async (transaction) => {
    let record: VendorPayment
    if (mirror) {
      await mirror.update(fields, { transaction })
      record = mirror
      await VendorPaymentLineItem.destroy({ where: { vendorPaymentId: record.id }, transaction })
    } else {
      record = await VendorPayment.create(
        {
          ...fields,
          locationId,
          paymentNumber: await generateVendorPaymentNumber(transaction),
          acknowledgementChannel: VendorAcknowledgementChannel.NOT_SHARED,
          createdBy: first.createdBy,
        },
        { transaction },
      )
    }

    await VendorPaymentLineItem.create(
      {
        vendorPaymentId: record.id,
        itemName: particulars,
        quantity: 1,
        unitPrice: total,
        payableAmount: total,
        paidAmount: total,
        sortOrder: 0,
        createdBy: first.createdBy,
        updatedBy: first.updatedBy ?? first.createdBy,
      },
      { transaction },
    )

    // The receipt on the petty cash row is the bill/receipt document of the register record.
    const receipt = live.find((e) => e.pdfUrl)?.pdfUrl
    if (receipt) {
      const has = await VendorPaymentDocument.count({
        where: { vendorPaymentId: record.id, fileUrl: receipt, isDeleted: false },
        transaction,
      })
      if (!has) {
        await VendorPaymentDocument.create(
          {
            vendorPaymentId: record.id,
            documentType: VendorDocumentType.RECEIPT,
            documentName: 'Petty cash receipt',
            fileUrl: receipt,
            mimeType: null,
            fileSize: null,
            uploadedBy: first.createdBy,
            createdBy: first.createdBy,
            updatedBy: first.createdBy,
          },
          { transaction },
        )
      }
    }
  })
}

/** Mirrors one petty cash entry (and its split group) into the register. Safe to call after any create/update/delete. */
export async function syncPettyCashEntryToVendorPayment(locationId: string, pettyCashId: string): Promise<void> {
  await withPaymentNumberRetry(async () => {
    const entry = await PettyCash.findOne({ where: { id: pettyCashId, locationId } })
    if (!entry) return
    await syncGroup(locationId, entry)
  })
}

/** Brings in manual DEDUCT entries that never reached the register (e.g. recorded before it existed). */
export async function ensureLocationVendorPaymentsSynced(locationId: string): Promise<number> {
  const entries = await PettyCash.findAll({
    where: { locationId, isDeleted: false, type: PettyCashType.DEDUCT, sourceType: PettyCashSourceType.MANUAL },
    attributes: ['id', 'allocationGroupId'],
    order: [['createdAt', 'ASC']],
  })
  if (entries.length === 0) return 0

  const payments = await VendorPayment.findAll({
    where: {
      locationId,
      isDeleted: false,
      [Op.or]: [{ pettyCashId: { [Op.ne]: null } }, { allocationGroupId: { [Op.ne]: null } }],
    },
    attributes: ['pettyCashId', 'allocationGroupId'],
  })
  const coveredIds = new Set(payments.map((p) => p.pettyCashId).filter((v): v is string => Boolean(v)))
  const coveredGroups = new Set(payments.map((p) => p.allocationGroupId).filter((v): v is string => Boolean(v)))

  const pending = new Map<string, string>()
  for (const e of entries) {
    if (coveredIds.has(e.id) || (e.allocationGroupId && coveredGroups.has(e.allocationGroupId))) continue
    pending.set(e.allocationGroupId ?? e.id, e.id)
  }

  let created = 0
  for (const id of pending.values()) {
    try {
      await syncPettyCashEntryToVendorPayment(locationId, id)
      created += 1
    } catch (err) {
      console.error(`[vendor-payments] could not sync petty cash entry ${id}:`, err)
    }
  }
  return created
}
