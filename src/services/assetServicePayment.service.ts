import { Op, type Transaction } from 'sequelize'
import sequelize from '../config/db/index.js'
import { HttpError } from '../middlewares/error/http-error.js'
import {
  Asset,
  AssetItem,
  AssetServiceLog,
  AssetServicePayment,
  AssetVendor,
  PettyCash,
  PettyCashServiceAllocation,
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
import type { RecordServicePaymentInput } from '../validations/assetServicePayment.validation.js'
import { createDeductEntries } from './pettyCash.service.js'
import {
  debitItems,
  enforceBudget,
  itemsFromCategorySplits,
  reverseSources,
  type ApprovalBypass,
} from './expenseBudgetGuard.service.js'
import { ExpenseSourceType } from '../models/departmentBudgetTransaction.model.js'
import { splitProportionally } from './poPayment.service.js'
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

/**
 * Payments for completed asset services (Maintenance → Service Logs). The payable amount of a
 * service is the cost stored on its log; it is paid like a purchase order is, and mirrored into the
 * vendor payment register as an ASSET record.
 */

const round2 = (value: number) => Math.round(value * 100) / 100

const titleCase = (value: string) => value.charAt(0).toUpperCase() + value.slice(1)

interface ServiceSnapshot {
  log: AssetServiceLog
  asset: (Asset & { item?: AssetItem | null }) | null
  vendor: AssetVendor | null
  payments: AssetServicePayment[]
  total: number
  paid: number
  outstanding: number
}

const sumPaid = (payments: Array<{ amountPaid: number | string }>) =>
  round2(payments.reduce((sum, p) => sum + parseNum(p.amountPaid), 0))

/** "Laptop · SN123 · TAG-7": what the asset is called wherever a service is listed. */
const assetLabel = (asset: ServiceSnapshot['asset']) =>
  [asset?.item?.name, asset?.serialNumber, asset?.assetTag].filter((v) => v && String(v).trim()).join(' · ') || 'Asset'

/** A service can only be paid when it is done, has a vendor and was priced. */
export const isServicePayable = (log: { completionStatus: string; vendorId: string | null }, total: number): boolean =>
  log.completionStatus === 'completed' && Boolean(log.vendorId) && total > 0

async function loadSnapshots(
  locationId: string,
  logIds: string[] | null,
  transaction?: Transaction,
  extraWhere: object = {},
): Promise<ServiceSnapshot[]> {
  const tx = transaction ? { transaction } : {}
  const logs = await AssetServiceLog.findAll({
    where: { ...(logIds ? { id: { [Op.in]: logIds } } : {}), ...extraWhere },
    include: [
      {
        model: Asset,
        as: 'asset',
        required: true,
        where: { locationId },
        include: [{ model: AssetItem, as: 'item', attributes: ['id', 'name'], required: false }],
      },
    ],
    order: [['createdAt', 'DESC']],
    ...tx,
  })
  if (logs.length === 0) return []
  const ids = logs.map((l) => l.id)
  const vendorIds = [...new Set(logs.map((l) => l.vendorId).filter((v): v is string => Boolean(v)))]
  const [payments, vendors] = await Promise.all([
    AssetServicePayment.findAll({
      where: { serviceLogId: { [Op.in]: ids }, isDeleted: false },
      order: [['createdAt', 'ASC']],
      ...tx,
    }),
    vendorIds.length ? AssetVendor.findAll({ where: { id: { [Op.in]: vendorIds } }, ...tx }) : [],
  ])
  return logs.map((log) => {
    const logPayments = payments.filter((p) => p.serviceLogId === log.id)
    const total = round2(parseNum(log.cost))
    const paid = sumPaid(logPayments)
    return {
      log,
      asset: ((log as AssetServiceLog & { asset?: ServiceSnapshot['asset'] }).asset ??
        null) as ServiceSnapshot['asset'],
      vendor: vendors.find((v) => v.id === log.vendorId) ?? null,
      payments: logPayments,
      total,
      paid,
      outstanding: Math.max(0, round2(total - paid)),
    }
  })
}

const summarize = (s: ServiceSnapshot) => ({
  id: s.log.id,
  serviceType: s.log.serviceType,
  serviceDate: s.log.serviceDate,
  completedDate: s.log.completedDate,
  description: s.log.description,
  assetId: s.log.assetId,
  assetName: s.asset?.item?.name ?? '—',
  assetLabel: assetLabel(s.asset),
  assetVendorId: s.log.vendorId,
  assetVendorName: s.vendor?.name ?? '—',
  total: s.total,
  paid: s.paid,
  outstanding: s.outstanding,
})

// ── Reading ───────────────────────────────────────────────────────────────────

/** Completed services of the property, with a vendor, that still have something to pay. */
export async function listPayableAssetServices(locationId: string, assetVendorId?: string) {
  const snapshots = await loadSnapshots(locationId, null, undefined, {
    completionStatus: 'completed',
    vendorId: assetVendorId ?? { [Op.ne]: null },
  })
  return snapshots.filter((s) => isServicePayable(s.log, s.total) && s.outstanding > 0.01).map(summarize)
}

export async function listServicePayments(locationId: string, serviceLogId: string) {
  const [snapshot] = await loadSnapshots(locationId, [serviceLogId])
  if (!snapshot) throw new HttpError(404, 'Service not found at this property')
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
    service: summarize(snapshot),
    payments: snapshot.payments.map((p) => ({ ...p.toJSON(), createdByName: nameOf(p.createdBy) })),
  }
}

/** The money already paid against a service log: what the log's cost can no longer drop below. */
export async function paidAgainstService(serviceLogId: string, transaction?: Transaction): Promise<number> {
  const payments = await AssetServicePayment.findAll({
    where: { serviceLogId, isDeleted: false },
    attributes: ['amountPaid'],
    ...(transaction ? { transaction } : {}),
  })
  return sumPaid(payments)
}

// ── Payment numbers ──────────────────────────────────────────────────────────

/** SVPAY-YYMMDD-0001: the next number of the day. */
async function nextServicePaymentNumber(transaction: Transaction): Promise<string> {
  const now = new Date()
  const prefix = `SVPAY-${String(now.getFullYear()).slice(-2)}${String(now.getMonth() + 1).padStart(2, '0')}${String(
    now.getDate(),
  ).padStart(2, '0')}-`
  const latest = await AssetServicePayment.findOne({
    where: { paymentNumber: { [Op.like]: `${prefix}%` } },
    order: [['paymentNumber', 'DESC']],
    attributes: ['paymentNumber'],
    transaction,
  })
  const tail = latest ? parseInt(latest.paymentNumber.slice(prefix.length), 10) : 0
  return `${prefix}${String((Number.isFinite(tail) ? tail : 0) + 1).padStart(4, '0')}`
}

const toPaymentMethod = (mode: string): PoPaymentMethod => {
  const mapped = mapToPettyCashPaymentMode(mode)
  return (Object.values(PoPaymentMethod) as string[]).includes(mapped)
    ? (mapped as unknown as PoPaymentMethod)
    : PoPaymentMethod.OTHER
}

// ── Recording a payment ──────────────────────────────────────────────────────

export async function recordServicePayments(
  locationId: string,
  input: RecordServicePaymentInput,
  invoiceUrl: string | null,
  actor: Actor,
  /** Set when an approved expense request is being recorded: the budget check is skipped. */
  bypass?: ApprovalBypass,
) {
  const userId = actor.id
  const wanted = new Map<string, number>()
  for (const a of input.serviceAllocations)
    wanted.set(a.serviceLogId, round2((wanted.get(a.serviceLogId) ?? 0) + a.amount))
  const logIds = [...wanted.keys()]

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
      // Lock the services so two payments cannot both spend the same outstanding balance.
      await AssetServiceLog.findAll({
        where: { id: { [Op.in]: logIds } },
        lock: transaction.LOCK.UPDATE,
        transaction,
      })
      const snapshots = await loadSnapshots(locationId, logIds, transaction)
      if (snapshots.length !== logIds.length) throw new HttpError(404, 'A service was not found at this property')

      const vendorIds = new Set(snapshots.map((s) => s.log.vendorId))
      if (vendorIds.size > 1) throw new HttpError(400, 'One payment can only cover services of the same vendor')

      for (const s of snapshots) {
        const label = `${titleCase(s.log.serviceType)} service of ${assetLabel(s.asset)}`
        if (s.log.completionStatus !== 'completed') {
          throw new HttpError(400, `${label} is not completed yet and cannot be paid`)
        }
        if (!s.log.vendorId) throw new HttpError(400, `${label} has no vendor and cannot be paid`)
        if (s.total <= 0) throw new HttpError(400, `${label} has no service cost to pay`)
        const amount = wanted.get(s.log.id)!
        if (s.outstanding <= 0.01) throw new HttpError(400, `${label} has no outstanding balance`)
        if (input.paymentStatus === VendorPaymentStatus.PAID && Math.abs(amount - s.outstanding) > 0.01) {
          throw new HttpError(
            400,
            `Fully paid must settle the whole outstanding ₹${s.outstanding.toFixed(2)} on ${label}`,
          )
        }
        if (amount > s.outstanding + 0.01) {
          throw new HttpError(
            400,
            `Payment ₹${amount.toFixed(2)} exceeds the outstanding ₹${s.outstanding.toFixed(2)} on ${label}`,
          )
        }
      }

      const total = round2([...wanted.values()].reduce((a, b) => a + b, 0))
      const vendor = snapshots[0]!.vendor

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

      const payments: AssetServicePayment[] = []
      for (const s of snapshots) {
        payments.push(
          await AssetServicePayment.create(
            {
              locationId,
              paymentNumber: await nextServicePaymentNumber(transaction),
              serviceLogId: s.log.id,
              amountPaid: wanted.get(s.log.id)!,
              paymentMethod: toPaymentMethod(mode),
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
            source: { sourceType: ExpenseSourceType.SERVICE_PAYMENT, sourceId: p.id },
            requestId: bypass?.requestId,
            userId,
            transaction,
          })
        }
      }

      if (fromPettyCash && plan) {
        const services = snapshots.map((s) => `${titleCase(s.log.serviceType)} - ${assetLabel(s.asset)}`).join(', ')
        const description = `Amount deducted for asset vendor ${vendor?.name ?? 'Vendor'} against the following services: ${services}`
        deducted = await createDeductEntries({
          locationId,
          date: paymentDate,
          paymentMode: mapToPettyCashPaymentMode(mode),
          // An asset vendor is not an inventory supplier, so it is booked by name.
          supplierId: null,
          otherThanPOVendor: vendor?.name ?? 'Asset vendor',
          referenceNumber: reference ?? payments[0]!.paymentNumber,
          description,
          residentId: null,
          priceToResident: null,
          receiptUrl: invoiceUrl,
          userId,
          sourceType: PettyCashSourceType.SERVICE_PAYMENT,
          poId: null,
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
            await PettyCashServiceAllocation.create(
              {
                pettyCashId: row.id,
                categoryId: row.categoryId,
                serviceLogId: p.serviceLogId,
                servicePaymentId: p.id,
                assetVendorId: snapshots[0]!.log.vendorId,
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
        await syncServiceToVendorPayment(s.log.id, {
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
        await bypass.onCreated(transaction, { entityType: ExpenseSourceType.SERVICE_PAYMENT, entityId: payments[0].id })
      }
      return payments.map((p) => p.id)
    }),
  )

  const payments = await AssetServicePayment.findAll({
    where: { id: { [Op.in]: created } },
    order: [['createdAt', 'ASC']],
  })
  const snapshots = await loadSnapshots(locationId, logIds)
  return { payments, summaries: snapshots.map(summarize) }
}

/** Takes a payment back: the service owes it again, and the petty cash it came from returns to the balance. */
export async function voidServicePayment(locationId: string, paymentId: string, reason: string, actor: Actor) {
  const userId = actor.id
  await sequelize.transaction(async (transaction) => {
    const payment = await AssetServicePayment.findOne({
      where: { id: paymentId, locationId, isDeleted: false },
      transaction,
    })
    if (!payment) throw new HttpError(404, 'Service payment not found')

    const allocations = await PettyCashServiceAllocation.findAll({
      where: { servicePaymentId: payment.id, isDeleted: false },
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
              deletionReason: `Service payment ${payment.paymentNumber} voided: ${reason}`,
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
      sources: [{ sourceType: ExpenseSourceType.SERVICE_PAYMENT, sourceId: payment.id }],
      note: `Payment ${payment.paymentNumber} voided`,
      userId,
      transaction,
    })
    await syncServiceToVendorPayment(payment.serviceLogId, { transaction, userId, actorName: actor.name })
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

/**
 * Mirrors a completed asset service into the vendor payment register: what is payable, what is paid,
 * and its history. A service that is not payable (yet, or any more) has no record unless money
 * already went against it.
 */
export async function syncServiceToVendorPayment(
  serviceLogId: string,
  options: SyncOptions = {},
): Promise<VendorPayment | null> {
  const { transaction } = options
  const tx = transaction ? { transaction } : {}

  const log = await AssetServiceLog.findByPk(serviceLogId, tx)
  const existing = await VendorPayment.findOne({
    where: { serviceLogId, sourceType: VendorPaymentSourceType.ASSET, isDeleted: false },
    ...tx,
  })
  if (!log) return null

  const asset = await Asset.findByPk(log.assetId, {
    include: [{ model: AssetItem, as: 'item', attributes: ['id', 'name'], required: false }],
    ...tx,
  })
  if (!asset) return null
  const [snapshot] = await loadSnapshots(asset.locationId, [serviceLogId], transaction)
  if (!snapshot) return null
  const { vendor, payments, total: payable, paid } = snapshot

  if (!isServicePayable(log, payable) && payments.length === 0) {
    if (existing) {
      await existing.update(
        {
          isDeleted: true,
          deletionReason: 'Service is no longer payable',
          updatedBy: options.userId ?? existing.updatedBy,
        },
        tx,
      )
    }
    return null
  }

  const requested = options.paymentStatus
  let status = VendorPaymentStatus.UNPAID
  if (requested === VendorPaymentStatus.UNDER_VERIFICATION && paid > 0) {
    // Money was recorded but is not confirmed yet, even if it covers the whole service.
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
  const allocations = await PettyCashServiceAllocation.findAll({ where: { serviceLogId, isDeleted: false }, ...tx })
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
  const livePaymentIds = new Set(payments.map((p) => `sp-${p.id}`))
  const history: VendorPaymentHistoryEntry[] = (
    Array.isArray(existing?.paymentHistory) ? existing!.paymentHistory : []
  ).filter((h) => !h.id.startsWith('sp-') || livePaymentIds.has(h.id))
  const known = new Set(history.map((h) => h.id))
  let runningPaid = 0
  for (const p of payments) {
    runningPaid = round2(runningPaid + parseNum(p.amountPaid))
    const id = `sp-${p.id}`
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
      source: 'SERVICE_PAYMENT',
    })
  }

  const serviceName = `${titleCase(log.serviceType)} service`
  const label = assetLabel(snapshot.asset)
  const particulars = `${serviceName} - ${label}`

  const ack =
    options.acknowledgementChannel ?? existing?.acknowledgementChannel ?? VendorAcknowledgementChannel.NOT_SHARED
  const paymentDate =
    options.paymentDate ?? (latest ? (latest.paymentDate ?? latest.createdAt) : (existing?.paymentDate ?? null))

  const fields = {
    expenseDate: existing?.expenseDate ?? new Date(log.completedDate ?? log.serviceDate),
    paymentDate,
    categoryId: ledgerRows.length === 1 ? ledgerRows[0]!.categoryId : (existing?.categoryId ?? null),
    categoryName: categoryNames.length ? categoryNames.join(', ') : (existing?.categoryName ?? 'Asset Service'),
    vendorType: VendorType.REGISTERED,
    supplierId: null,
    assetVendorId: log.vendorId,
    vendorName: vendor?.name ?? existing?.vendorName ?? 'Asset Vendor',
    vendorPhone: vendor?.phone ?? existing?.vendorPhone ?? null,
    vendorEmail: vendor?.email ?? existing?.vendorEmail ?? null,
    vendorAddress: vendor?.address ?? existing?.vendorAddress ?? null,
    particulars: existing?.particulars ?? particulars,
    transactionDetails: `${serviceName} (${label})${log.description ? ` - ${log.description}` : ''}`,
    poId: null,
    poNumber: null,
    serviceLogId: log.id,
    payableAmount: payable,
    paidAmount: paid,
    paymentMode,
    fundingSource: fromPettyCash
      ? VendorFundingSource.PETTY_CASH
      : (existing?.fundingSource ?? VendorFundingSource.BANK_EXTERNAL),
    paymentStatus: status,
    bankName: options.bankName ?? latest?.bankName ?? existing?.bankName ?? null,
    referenceNumber: latest?.paymentReference ?? latest?.paymentNumber ?? existing?.referenceNumber ?? null,
    remarks: existing?.remarks ?? latest?.notes ?? log.completionRemarks ?? null,
    paymentHistory: history,
    acknowledgementChannel: ack,
    acknowledgementSentAt:
      ack !== VendorAcknowledgementChannel.NOT_SHARED
        ? (existing?.acknowledgementSentAt ?? paymentDate ?? new Date())
        : null,
    sourceType: VendorPaymentSourceType.ASSET,
    pettyCashId: latest?.pettyCashId ?? null,
    allocationGroupId: latest?.allocationGroupId ?? null,
    servicePaymentId: latest?.id ?? null,
    updatedBy: options.userId ?? existing?.updatedBy ?? log.updatedBy ?? null,
  }

  let record: VendorPayment
  if (existing) {
    await existing.update(fields, tx)
    record = existing
  } else {
    record = await VendorPayment.create(
      {
        ...fields,
        locationId: asset.locationId,
        paymentNumber: await generateVendorPaymentNumber(transaction),
        createdBy: log.updatedBy ?? log.createdBy ?? options.userId ?? null,
      },
      tx,
    )
  }

  // One line: the service itself, priced at its cost.
  await VendorPaymentLineItem.destroy({ where: { vendorPaymentId: record.id }, ...tx })
  await VendorPaymentLineItem.create(
    {
      vendorPaymentId: record.id,
      itemName: particulars,
      quantity: 1,
      unitPrice: payable,
      payableAmount: payable,
      paidAmount: paid,
      sortOrder: 0,
      createdBy: record.createdBy,
      updatedBy: record.updatedBy,
    },
    tx,
  )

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
          documentName: `${serviceName.replace(/\s+/g, '_')}_Invoice_${owner.paymentNumber}`,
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

/** Brings the register in line with the property's completed services (new, repriced, re-vendored). */
export async function ensureLocationServicesSynced(locationId: string): Promise<number> {
  const snapshots = await loadSnapshots(locationId, null, undefined, { completionStatus: 'completed' })
  if (snapshots.length === 0) return 0
  const records = await VendorPayment.findAll({
    where: { locationId, sourceType: VendorPaymentSourceType.ASSET, isDeleted: false },
    attributes: ['id', 'serviceLogId', 'payableAmount', 'paidAmount', 'assetVendorId'],
  })
  const byLog = new Map(records.map((r) => [r.serviceLogId, r]))

  let synced = 0
  for (const s of snapshots) {
    const record = byLog.get(s.log.id)
    const payable = isServicePayable(s.log, s.total) || s.payments.length > 0
    const stale = payable
      ? !record ||
        Math.abs(parseNum(record.payableAmount) - s.total) > 0.009 ||
        Math.abs(parseNum(record.paidAmount) - s.paid) > 0.009 ||
        record.assetVendorId !== s.log.vendorId
      : Boolean(record)
    if (!stale) continue
    try {
      await withPaymentNumberRetry(() => syncServiceToVendorPayment(s.log.id))
      synced += 1
    } catch (err) {
      console.error(`[vendor-payments] could not sync asset service ${s.log.id}:`, err)
    }
  }
  return synced
}
