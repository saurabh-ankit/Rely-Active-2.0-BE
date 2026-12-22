import { Op, type Transaction } from 'sequelize'
import sequelize from '../config/db/index.js'
import { HttpError } from '../middlewares/error/http-error.js'
import {
  InventoryPurchaseOrder,
  InventoryPurchaseOrderLine,
  InventoryVendor,
  PettyCash,
  PettyCashPoAllocation,
  PoPayment,
  User,
  UserDetail,
  VendorPayment,
  VendorPaymentDocument,
  VendorPaymentLineItem,
} from '../models/index.js'
import { PettyCashSourceType } from '../models/pettyCash.model.js'
import { PoPaymentMethod } from '../models/poPayment.model.js'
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
import type { RecordPoPaymentInput } from '../validations/poPayment.validation.js'
import { createDeductEntries } from './pettyCash.service.js'
import {
  debitItems,
  enforceBudget,
  itemsFromCategorySplits,
  reverseSources,
  type ApprovalBypass,
} from './expenseBudgetGuard.service.js'
import { ExpenseSourceType } from '../models/departmentBudgetTransaction.model.js'
import {
  generateVendorPaymentNumber,
  formatHistoryTimestamp,
  isCashOrUpiMode,
  mapToPettyCashPaymentMode,
  normalizeVendorPaymentMode,
  parseNum,
  resolveCategoryPlan,
  withPaymentNumberRetry,
  type Actor,
} from './vendorPayment.service.js'

const round2 = (value: number) => Math.round(value * 100) / 100

/** A purchase order can be paid once it is approved; drafts awaiting approval and cancelled orders cannot. */
const PAYABLE_STATUSES = ['approved', 'partially_received', 'received']

const lower = (value: string) => value.toLowerCase()

/** What a PO costs: each line's ordered packs times the price agreed per pack. */
export const poTotalFromLines = (
  lines: Array<{ orderedQuantity: number; packQuantity: number; agreedPrice: number | string }>,
): number =>
  round2(
    lines.reduce((sum, l) => {
      const packs = Number(l.packQuantity) > 0 ? Number(l.orderedQuantity) / Number(l.packQuantity) : 0
      return sum + packs * Number(l.agreedPrice)
    }, 0),
  )

const sumPaid = (payments: Array<{ amountPaid: number | string }>) =>
  round2(payments.reduce((sum, p) => sum + parseNum(p.amountPaid), 0))

interface PoSnapshot {
  po: InventoryPurchaseOrder
  lines: InventoryPurchaseOrderLine[]
  supplier: InventoryVendor | null
  payments: PoPayment[]
  total: number
  paid: number
  outstanding: number
}

async function loadSnapshots(
  locationId: string,
  poIds: string[] | null,
  transaction?: Transaction,
  extraWhere: object = {},
): Promise<PoSnapshot[]> {
  const tx = transaction ? { transaction } : {}
  const pos = await InventoryPurchaseOrder.findAll({
    where: { locationId, ...(poIds ? { id: { [Op.in]: poIds } } : {}), ...extraWhere },
    order: [['createdAt', 'DESC']],
    ...tx,
  })
  if (pos.length === 0) return []
  const ids = pos.map((p) => p.id)
  const [lines, payments, suppliers] = await Promise.all([
    InventoryPurchaseOrderLine.findAll({ where: { purchaseOrderId: { [Op.in]: ids } }, ...tx }),
    PoPayment.findAll({
      where: { poId: { [Op.in]: ids }, isDeleted: false },
      order: [['createdAt', 'ASC']],
      ...tx,
    }),
    InventoryVendor.findAll({ where: { id: { [Op.in]: [...new Set(pos.map((p) => p.supplierId))] } }, ...tx }),
  ])
  return pos.map((po) => {
    const poLines = lines.filter((l) => l.purchaseOrderId === po.id)
    const poPayments = payments.filter((p) => p.poId === po.id)
    const total = poTotalFromLines(poLines)
    const paid = sumPaid(poPayments)
    return {
      po,
      lines: poLines,
      supplier: suppliers.find((s) => s.id === po.supplierId) ?? null,
      payments: poPayments,
      total,
      paid,
      outstanding: Math.max(0, round2(total - paid)),
    }
  })
}

const summarize = (s: PoSnapshot) => ({
  id: s.po.id,
  poNumber: s.po.poNumber,
  status: s.po.status,
  supplierId: s.po.supplierId,
  supplierName: s.supplier?.name ?? '—',
  createdAt: s.po.createdAt,
  total: s.total,
  paid: s.paid,
  outstanding: s.outstanding,
})

// ── Reading ───────────────────────────────────────────────────────────────────

/** Purchase orders of the property that still have something to pay. */
export async function listPayablePurchaseOrders(locationId: string, supplierId?: string) {
  const snapshots = await loadSnapshots(locationId, null, undefined, {
    status: { [Op.in]: PAYABLE_STATUSES },
    ...(supplierId ? { supplierId } : {}),
  })
  return snapshots.filter((s) => s.total > 0 && s.outstanding > 0.01).map(summarize)
}

export async function listPoPayments(locationId: string, poId: string) {
  const [snapshot] = await loadSnapshots(locationId, [poId])
  if (!snapshot) throw new HttpError(404, 'Purchase order not found at this property')
  const users = await User.findAll({
    where: { id: { [Op.in]: snapshot.payments.map((p) => p.createdBy).filter((v): v is string => Boolean(v)) } },
    attributes: ['id', 'username', 'email'],
    include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'], required: false }],
  })
  const nameOf = (id: string | null) => {
    const user = users.find((u) => u.id === id) as (User & { profile?: UserDetail | null }) | undefined
    return (
      `${user?.profile?.firstName ?? ''} ${user?.profile?.lastName ?? ''}`.trim() ||
      user?.username ||
      user?.email ||
      null
    )
  }
  return {
    purchaseOrder: summarize(snapshot),
    payments: snapshot.payments.map((p) => ({ ...p.toJSON(), createdByName: nameOf(p.createdBy) })),
  }
}

// ── Payment numbers ──────────────────────────────────────────────────────────

/** POPAY-YYMMDD-0001: the next number of the day. */
async function nextPoPaymentNumber(transaction: Transaction): Promise<string> {
  const now = new Date()
  const prefix = `POPAY-${String(now.getFullYear()).slice(-2)}${String(now.getMonth() + 1).padStart(2, '0')}${String(
    now.getDate(),
  ).padStart(2, '0')}-`
  const latest = await PoPayment.findOne({
    where: { paymentNumber: { [Op.like]: `${prefix}%` } },
    order: [['paymentNumber', 'DESC']],
    attributes: ['paymentNumber'],
    transaction,
  })
  const tail = latest ? parseInt(latest.paymentNumber.slice(prefix.length), 10) : 0
  return `${prefix}${String((Number.isFinite(tail) ? tail : 0) + 1).padStart(4, '0')}`
}

const toPoPaymentMethod = (mode: string): PoPaymentMethod => {
  const mapped = mapToPettyCashPaymentMode(mode)
  return (Object.values(PoPaymentMethod) as string[]).includes(mapped)
    ? (mapped as unknown as PoPaymentMethod)
    : PoPaymentMethod.OTHER
}

// ── Recording a payment ──────────────────────────────────────────────────────

/** Splits `amount` across weights so the parts add up to exactly `amount`. */
export function splitProportionally(amount: number, weights: number[]): number[] {
  const total = weights.reduce((a, b) => a + b, 0)
  let given = 0
  return weights.map((w, i) => {
    const part = i === weights.length - 1 ? round2(amount - given) : round2((amount * w) / (total || 1))
    given = round2(given + part)
    return part
  })
}

export async function recordPoPayments(
  locationId: string,
  input: RecordPoPaymentInput,
  invoiceUrl: string | null,
  actor: Actor,
  /** Set when an approved expense request is being recorded: the budget check is skipped. */
  bypass?: ApprovalBypass,
) {
  const userId = actor.id
  const wanted = new Map<string, number>()
  for (const a of input.poAllocations) wanted.set(a.poId, round2((wanted.get(a.poId) ?? 0) + a.amount))
  const poIds = [...wanted.keys()]

  const mode = normalizeVendorPaymentMode(input.paymentMode)
  if (!mode) throw new HttpError(400, 'Payment mode is required')
  const fromPettyCash = input.fundingSource === VendorFundingSource.PETTY_CASH
  // Only cash and UPI lower the petty cash balance; any other mode would be logged but never deducted.
  if (fromPettyCash && !isCashOrUpiMode(mode)) {
    throw new HttpError(
      400,
      'A petty cash payment must be made in cash or UPI so it is deducted from the petty cash balance. Choose "Bank / external" for other payment modes.',
    )
  }
  const paymentDate = input.paymentDate ? new Date(input.paymentDate) : new Date()
  const reference = input.paymentReference?.trim() || null
  const bankName = input.bankName?.trim() || null

  const created = await withPaymentNumberRetry(() =>
    sequelize.transaction(async (transaction) => {
      // Lock the orders so two payments cannot both spend the same outstanding balance.
      await InventoryPurchaseOrder.findAll({
        where: { id: { [Op.in]: poIds }, locationId },
        lock: transaction.LOCK.UPDATE,
        transaction,
      })
      const snapshots = await loadSnapshots(locationId, poIds, transaction)
      if (snapshots.length !== poIds.length) throw new HttpError(404, 'A purchase order was not found at this property')

      const supplierIds = new Set(snapshots.map((s) => s.po.supplierId))
      if (supplierIds.size > 1)
        throw new HttpError(400, 'One payment can only cover purchase orders of the same vendor')

      for (const s of snapshots) {
        if (!PAYABLE_STATUSES.includes(lower(s.po.status))) {
          throw new HttpError(
            400,
            `Purchase order ${s.po.poNumber} is ${s.po.status.replace(/_/g, ' ')} and cannot be paid`,
          )
        }
        const amount = wanted.get(s.po.id)!
        if (input.paymentStatus === VendorPaymentStatus.PAID && Math.abs(amount - s.outstanding) > 0.01) {
          throw new HttpError(
            400,
            `Fully paid must settle the whole outstanding ₹${s.outstanding.toFixed(2)} on purchase order ${s.po.poNumber}`,
          )
        }
        if (s.outstanding <= 0.01)
          throw new HttpError(400, `Purchase order ${s.po.poNumber} has no outstanding balance`)
        if (amount > s.outstanding + 0.01) {
          throw new HttpError(
            400,
            `Payment ₹${amount.toFixed(2)} exceeds the outstanding ₹${s.outstanding.toFixed(2)} on purchase order ${s.po.poNumber}`,
          )
        }
      }

      const total = round2([...wanted.values()].reduce((a, b) => a + b, 0))
      const supplier = snapshots[0]!.supplier

      // Where the money comes from: petty cash needs a category (or a split) with enough balance.
      let deducted: Awaited<ReturnType<typeof createDeductEntries>> | null = null
      let plan: Awaited<ReturnType<typeof resolveCategoryPlan>> | null = null
      if (fromPettyCash) {
        plan = await resolveCategoryPlan({
          locationId,
          categoryId: input.categoryId || null,
          categoryName: input.categoryName,
          categoryIds: input.categoryIds,
          categoryDistributions: input.categoryDistributions,
          totalAmount: total,
          validateBalance: isCashOrUpiMode(mode),
          transaction,
        })
        if (plan.splits.length === 0)
          throw new HttpError(400, 'A petty cash category is required when paying from petty cash')
      }

      // Only a petty cash payment names a category, so only it belongs to a department's budget.
      // It is held for approval when over a department's limit or available budget.
      const budgetItems = plan ? await itemsFromCategorySplits(plan.splits, transaction) : []
      await enforceBudget({ locationId, userId, bypass, transaction, items: budgetItems })

      const payments: PoPayment[] = []
      for (const s of snapshots) {
        payments.push(
          await PoPayment.create(
            {
              locationId,
              paymentNumber: await nextPoPaymentNumber(transaction),
              poId: s.po.id,
              amountPaid: wanted.get(s.po.id)!,
              paymentMethod: toPoPaymentMethod(mode),
              paymentReference: reference,
              bankName,
              paymentDate,
              notes: input.notes?.trim() || null,
              invoiceUrl,
              createdBy: userId,
              updatedBy: userId,
            },
            { transaction },
          ),
        )
      }

      // Each payment takes its own share from the departments, so voiding one gives back just that share.
      if (plan) {
        const weights = plan.splits.map((s) => s.allocatedAmount)
        for (const p of payments) {
          const shares = splitProportionally(parseNum(p.amountPaid), weights)
          await debitItems({
            locationId,
            items: budgetItems.map((item, i) => ({ departmentId: item.departmentId, amount: shares[i] ?? 0 })),
            source: { sourceType: ExpenseSourceType.PO_PAYMENT, sourceId: p.id },
            requestId: bypass?.requestId,
            userId,
            transaction,
          })
        }
      }

      if (fromPettyCash && plan) {
        const poNumbers = snapshots.map((s) => s.po.poNumber).join(', ')
        const description = `Amount deducted for supplier ${supplier?.name ?? 'Vendor'} against the following POs: ${poNumbers}`
        deducted = await createDeductEntries({
          locationId,
          date: paymentDate,
          paymentMode: mapToPettyCashPaymentMode(mode),
          supplierId: snapshots[0]!.po.supplierId,
          otherThanPOVendor: null,
          referenceNumber: reference ?? payments[0]!.paymentNumber,
          description,
          residentId: null,
          priceToResident: null,
          receiptUrl: invoiceUrl,
          userId,
          sourceType: PettyCashSourceType.PO_PAYMENT,
          poId: snapshots.length === 1 ? snapshots[0]!.po.id : null,
          splits: plan.splits,
          transaction,
        })

        // Link the payments to the ledger rows, then record who each row paid for.
        const rows = deducted.entries
        const single = rows.length === 1
        for (const p of payments) {
          await p.update(
            { pettyCashId: single ? rows[0]!.id : null, allocationGroupId: deducted.allocationGroupId },
            { transaction },
          )
        }
        for (const row of rows) {
          const shares = splitProportionally(
            parseNum(row.amount),
            payments.map((p) => parseNum(p.amountPaid)),
          )
          for (const [i, p] of payments.entries()) {
            await PettyCashPoAllocation.create(
              {
                pettyCashId: row.id,
                categoryId: row.categoryId,
                poId: p.poId,
                poPaymentId: p.id,
                supplierId: snapshots[0]!.po.supplierId,
                allocatedAmount: shares[i]!,
                allocationPercentage: row.categoryPercentage === null ? 100 : parseNum(row.categoryPercentage),
                allocationGroupId: deducted.allocationGroupId,
                notes: description,
                createdBy: userId,
                updatedBy: userId,
              },
              { transaction },
            )
          }
        }
      }

      for (const s of snapshots) {
        await syncPurchaseOrderToVendorPayment(s.po.id, {
          transaction,
          userId,
          paymentDate,
          bankName,
          ...(input.paymentStatus ? { paymentStatus: input.paymentStatus } : {}),
          ...(input.acknowledgementChannel ? { acknowledgementChannel: input.acknowledgementChannel } : {}),
          actorName: actor.name,
        })
      }
      if (bypass && payments[0]) {
        await bypass.onCreated(transaction, { entityType: ExpenseSourceType.PO_PAYMENT, entityId: payments[0].id })
      }
      return payments.map((p) => p.id)
    }),
  )

  const payments = await PoPayment.findAll({ where: { id: { [Op.in]: created } }, order: [['createdAt', 'ASC']] })
  const snapshots = await loadSnapshots(locationId, poIds)
  return { payments, summaries: snapshots.map(summarize) }
}

/** Takes a payment back: the PO owes it again, and the petty cash it came from returns to the balance. */
export async function voidPoPayment(locationId: string, paymentId: string, reason: string, actor: Actor) {
  const userId = actor.id
  await sequelize.transaction(async (transaction) => {
    const payment = await PoPayment.findOne({ where: { id: paymentId, locationId, isDeleted: false }, transaction })
    if (!payment) throw new HttpError(404, 'PO payment not found')

    const allocations = await PettyCashPoAllocation.findAll({
      where: { poPaymentId: payment.id, isDeleted: false },
      transaction,
    })
    for (const allocation of allocations) {
      const row = await PettyCash.findOne({ where: { id: allocation.pettyCashId, isDeleted: false }, transaction })
      if (row) {
        const remaining = round2(parseNum(row.amount) - parseNum(allocation.allocatedAmount))
        if (remaining <= 0.009) {
          await row.update(
            {
              isDeleted: true,
              deletedBy: userId,
              deletionReason: `PO payment ${payment.paymentNumber} voided: ${reason}`,
              updatedBy: userId,
            },
            { transaction },
          )
        } else {
          await row.update({ amount: remaining, updatedBy: userId }, { transaction })
        }
      }
      await allocation.update({ isDeleted: true, isActive: false, updatedBy: userId }, { transaction })
    }

    await payment.update(
      { isDeleted: true, isActive: false, deletedBy: userId, deletionReason: reason, updatedBy: userId },
      { transaction },
    )
    // What the payment took from its departments' budgets goes back.
    await reverseSources({
      sources: [{ sourceType: ExpenseSourceType.PO_PAYMENT, sourceId: payment.id }],
      note: `Payment ${payment.paymentNumber} voided`,
      userId,
      transaction,
    })
    await syncPurchaseOrderToVendorPayment(payment.poId, { transaction, userId, actorName: actor.name })
  })
}

// ── Register mirror ──────────────────────────────────────────────────────────

interface SyncOptions {
  transaction?: Transaction
  userId?: string | null
  bankName?: string | null
  paymentDate?: Date | null
  acknowledgementChannel?: VendorAcknowledgementChannel
  actorName?: string | null
  /** The status chosen on the payment being recorded; otherwise it follows what is paid. */
  paymentStatus?: VendorPaymentStatus
}

const orNull = <T>(v: T | undefined | null): T | null => (v === undefined ? null : v)

/** Mirrors a purchase order into the vendor payment register: what is payable, what is paid, and its history. */
export async function syncPurchaseOrderToVendorPayment(
  poId: string,
  options: SyncOptions = {},
): Promise<VendorPayment | null> {
  const { transaction } = options
  const tx = transaction ? { transaction } : {}

  const po = await InventoryPurchaseOrder.findByPk(poId, tx)
  const existing = await VendorPayment.findOne({
    where: { poId, sourceType: VendorPaymentSourceType.PO, isDeleted: false },
    ...tx,
  })
  if (!po) return null

  if (lower(po.status) === 'cancelled') {
    if (existing) {
      await existing.update(
        {
          isDeleted: true,
          deletionReason: 'Purchase order cancelled',
          updatedBy: options.userId ?? existing.updatedBy,
        },
        tx,
      )
    }
    return null
  }

  const [snapshot] = await loadSnapshots(po.locationId, [poId], transaction)
  if (!snapshot) return null
  const { lines, supplier, payments, total: payable, paid } = snapshot

  // An order still awaiting approval is not a bill yet, unless money has already gone against it.
  if (lower(po.status) === 'approval_pending' && payments.length === 0) return existing

  const requested = options.paymentStatus
  let status = VendorPaymentStatus.UNPAID
  if (requested === VendorPaymentStatus.UNDER_VERIFICATION && paid > 0) {
    // Money was recorded but is not confirmed yet, even if it covers the whole order.
    status = VendorPaymentStatus.UNDER_VERIFICATION
  } else if (payable > 0 && paid >= payable - 0.01) status = VendorPaymentStatus.PAID
  else if (paid > 0) {
    // A payment recorded as partly paid also clears an earlier "under verification".
    status =
      !requested && existing?.paymentStatus === VendorPaymentStatus.UNDER_VERIFICATION
        ? VendorPaymentStatus.UNDER_VERIFICATION
        : VendorPaymentStatus.PARTIALLY_PAID
  } else if (existing?.paymentStatus === VendorPaymentStatus.UNDER_VERIFICATION) {
    status = VendorPaymentStatus.UNDER_VERIFICATION
  }

  const latest = payments.length ? payments[payments.length - 1]! : null

  // The ledger rows behind these payments name the categories the money came from.
  const allocations = await PettyCashPoAllocation.findAll({ where: { poId, isDeleted: false }, ...tx })
  const ledgerRows = allocations.length
    ? await PettyCash.findAll({
        where: { id: { [Op.in]: [...new Set(allocations.map((a) => a.pettyCashId))] }, isDeleted: false },
        ...tx,
      })
    : []
  const categoryNames = [...new Set(ledgerRows.map((r) => r.category).filter(Boolean))]
  const fromPettyCash = payments.some((p) => p.pettyCashId || p.allocationGroupId)

  const paymentMode: VendorPaymentMode | null = latest
    ? normalizeVendorPaymentMode(latest.paymentMethod)
    : (existing?.paymentMode ?? null)

  // History: keep what is already there, add each live payment once, and drop voided ones.
  const livePaymentIds = new Set(payments.map((p) => `pp-${p.id}`))
  const history: VendorPaymentHistoryEntry[] = (
    Array.isArray(existing?.paymentHistory) ? existing!.paymentHistory : []
  ).filter((h) => !h.id.startsWith('pp-') || livePaymentIds.has(h.id))
  const known = new Set(history.map((h) => h.id))
  let runningPaid = 0
  for (const p of payments) {
    runningPaid = round2(runningPaid + parseNum(p.amountPaid))
    const id = `pp-${p.id}`
    if (known.has(id)) continue
    history.push({
      id,
      at: formatHistoryTimestamp(new Date(p.paymentDate ?? p.createdAt)),
      status:
        requested === VendorPaymentStatus.UNDER_VERIFICATION
          ? 'Under Verification'
          : runningPaid >= payable - 0.01
            ? 'Paid'
            : 'Partially Paid',
      amountPaid: parseNum(p.amountPaid),
      mode: p.paymentMethod,
      bankName: p.bankName,
      referenceNumber: p.paymentReference ?? p.paymentNumber,
      note:
        p.notes ||
        `Payment ${p.paymentNumber} recorded (${p.paymentMethod}${p.paymentReference ? `, Ref: ${p.paymentReference}` : ''})`,
      updatedBy: p.createdBy,
      updatedByName: p.createdBy === options.userId ? (options.actorName ?? null) : null,
      source: 'PO_PAYMENT',
    })
  }

  const itemText =
    lines.length > 0
      ? lines
          .slice(0, 4)
          .map((l) => `${l.itemName} × ${l.orderedQuantity}`)
          .join(', ') + (lines.length > 4 ? ` (+${lines.length - 4} more)` : '')
      : `Purchase Order ${po.poNumber}`

  const ack =
    options.acknowledgementChannel ?? existing?.acknowledgementChannel ?? VendorAcknowledgementChannel.NOT_SHARED
  const paymentDate =
    options.paymentDate ?? (latest ? (latest.paymentDate ?? latest.createdAt) : (existing?.paymentDate ?? null))

  const fields = {
    expenseDate: existing?.expenseDate ?? new Date(po.createdAt),
    paymentDate,
    categoryId: ledgerRows.length === 1 ? ledgerRows[0]!.categoryId : (existing?.categoryId ?? null),
    categoryName: categoryNames.length ? categoryNames.join(', ') : (existing?.categoryName ?? 'Inventory / PO'),
    vendorType: VendorType.REGISTERED,
    supplierId: po.supplierId,
    vendorName: supplier?.name ?? existing?.vendorName ?? 'Registered Vendor',
    vendorPhone: supplier?.phone ?? existing?.vendorPhone ?? null,
    vendorEmail: supplier?.email ?? existing?.vendorEmail ?? null,
    vendorAddress: supplier?.address ?? existing?.vendorAddress ?? null,
    particulars: existing?.particulars ?? itemText,
    transactionDetails: `Purchase Order ${po.poNumber} (${po.status.replace(/_/g, ' ')})`,
    poId: po.id,
    poNumber: po.poNumber,
    payableAmount: payable,
    paidAmount: paid,
    paymentMode,
    fundingSource: fromPettyCash
      ? VendorFundingSource.PETTY_CASH
      : (existing?.fundingSource ?? VendorFundingSource.BANK_EXTERNAL),
    paymentStatus: status,
    bankName: options.bankName ?? latest?.bankName ?? existing?.bankName ?? null,
    referenceNumber: latest?.paymentReference ?? latest?.paymentNumber ?? existing?.referenceNumber ?? null,
    remarks: existing?.remarks ?? latest?.notes ?? null,
    paymentHistory: history,
    acknowledgementChannel: ack,
    acknowledgementSentAt:
      ack !== VendorAcknowledgementChannel.NOT_SHARED
        ? (existing?.acknowledgementSentAt ?? paymentDate ?? new Date())
        : null,
    sourceType: VendorPaymentSourceType.PO,
    pettyCashId: latest?.pettyCashId ?? null,
    allocationGroupId: latest?.allocationGroupId ?? null,
    poPaymentId: latest?.id ?? null,
    updatedBy: options.userId ?? existing?.updatedBy ?? po.updatedBy ?? null,
  }

  let record: VendorPayment
  if (existing) {
    await existing.update(fields, tx)
    record = existing
  } else {
    record = await VendorPayment.create(
      {
        ...fields,
        locationId: po.locationId,
        paymentNumber: await generateVendorPaymentNumber(transaction),
        createdBy: po.createdBy ?? options.userId ?? null,
      },
      tx,
    )
  }

  // Items come from the order itself.
  await VendorPaymentLineItem.destroy({ where: { vendorPaymentId: record.id }, ...tx })
  if (lines.length) {
    await VendorPaymentLineItem.bulkCreate(
      lines.map((l, index) => {
        const quantity =
          Number(l.packQuantity) > 0 ? Number(l.orderedQuantity) / Number(l.packQuantity) : Number(l.orderedQuantity)
        const linePayable = round2(quantity * Number(l.agreedPrice))
        return {
          vendorPaymentId: record.id,
          itemName: l.itemName,
          poId: po.id,
          poNumber: po.poNumber,
          quantity,
          unitPrice: Number(l.agreedPrice),
          payableAmount: linePayable,
          paidAmount: payable > 0 ? round2((paid * linePayable) / payable) : 0,
          sortOrder: index,
          createdBy: record.createdBy,
          updatedBy: record.updatedBy,
        }
      }),
      tx,
    )
  }

  // Each vendor invoice uploaded with a payment is a bill document of the record (once).
  const urls = [...new Set(payments.map((p) => p.invoiceUrl).filter((v): v is string => Boolean(v)))]
  if (urls.length) {
    const have = new Set(
      (await VendorPaymentDocument.findAll({ where: { vendorPaymentId: record.id, isDeleted: false }, ...tx })).map(
        (d) => d.fileUrl,
      ),
    )
    for (const url of urls.filter((u) => !have.has(u))) {
      const owner = payments.find((p) => p.invoiceUrl === url)!
      await VendorPaymentDocument.create(
        {
          vendorPaymentId: record.id,
          documentType: VendorDocumentType.BILL,
          documentName: `${po.poNumber}_Invoice_${owner.paymentNumber}`,
          fileUrl: url,
          uploadedBy: orNull(owner.createdBy),
          createdBy: orNull(owner.createdBy),
          updatedBy: orNull(owner.createdBy),
        },
        tx,
      )
    }
  }

  return record
}

/** Brings the register in line with the property's purchase orders (new, repriced, cancelled, paid elsewhere). */
export async function ensureLocationPosSynced(locationId: string): Promise<number> {
  const snapshots = await loadSnapshots(locationId, null, undefined, { status: { [Op.ne]: 'approval_pending' } })
  if (snapshots.length === 0) return 0
  const records = await VendorPayment.findAll({
    where: { locationId, sourceType: VendorPaymentSourceType.PO, isDeleted: false },
    attributes: ['id', 'poId', 'payableAmount', 'paidAmount', 'supplierId'],
  })
  const byPo = new Map(records.map((r) => [r.poId, r]))

  let synced = 0
  for (const s of snapshots) {
    const record = byPo.get(s.po.id)
    const cancelled = lower(s.po.status) === 'cancelled'
    const stale = cancelled
      ? Boolean(record)
      : !record ||
        Math.abs(parseNum(record.payableAmount) - s.total) > 0.009 ||
        Math.abs(parseNum(record.paidAmount) - s.paid) > 0.009 ||
        record.supplierId !== s.po.supplierId
    if (!stale) continue
    try {
      await withPaymentNumberRetry(() => syncPurchaseOrderToVendorPayment(s.po.id))
      synced += 1
    } catch (err) {
      console.error(`[vendor-payments] could not sync purchase order ${s.po.id}:`, err)
    }
  }
  return synced
}
