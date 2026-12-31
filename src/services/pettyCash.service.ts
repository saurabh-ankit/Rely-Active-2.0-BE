import { randomUUID } from 'node:crypto'
import { Op, Transaction, col, fn, where, type WhereOptions } from 'sequelize'
import sequelize from '../config/db/index.js'
import { HttpError } from '../middlewares/error/http-error.js'
import {
  PETTY_CASH_BALANCE_MODES,
  PettyCash,
  PettyCashAllocationMode,
  PettyCashPaymentMode,
  PettyCashSourceType,
  PettyCashType,
  type PettyCashAttributes,
} from '../models/pettyCash.model.js'
import { Department } from '../models/department.model.js'
import { JobCategory } from '../models/jobCategory.model.js'
import { PettyCashCategory } from '../models/pettyCashCategory.model.js'
import {
  InventoryPurchaseOrder,
  PettyCashPoAllocation,
  Resident,
  User,
  UserDetail,
  VendorPayment,
} from '../models/index.js'
import { VendorPaymentSourceType } from '../models/vendorPayment.model.js'
import { ServiceType } from '../enums/billing.enum.js'
import { groupByDepartment, paginate, totalsFromRows, type BalanceRow } from './pettyCashBalances.js'
import { allocateProportionally, splitByPercentage, splitEqually } from '../utils/pettyCashSplit.util.js'
import { invoicedSourceIds } from './billing/invoicedSources.js'
import { assertResidentAtProperty } from './residentPettyCash.service.js'
import { idsWithStatus, residentDuesOfEntries } from './residentDue.service.js'
import { assertCashCovers } from './pettyCashBalance.service.js'
import { checkSpend, enforceEdit, type ApprovalBypass } from './expenseBudgetGuard.service.js'
import { ExpenseSourceType } from '../models/expenseApprovalRequest.model.js'
import type {
  CreatePettyCashInput,
  PettyCashListQuery,
  UpdatePettyCashInput,
} from '../validations/pettyCash.validation.js'
import { renameBookedCategory } from './pettyCashCategoryRename.js'

const round2 = (value: number) => parseFloat(value.toFixed(2))

const toNullableNumber = (value: unknown): number | null => (value == null ? null : toNumber(value))

const toNumber = (value: unknown): number => {
  const parsed = parseFloat(String(value ?? 0))
  return Number.isFinite(parsed) ? parsed : 0
}

// ── Categories ────────────────────────────────────────────────────────────────

const categoryInclude = [{ model: Department, as: 'department', attributes: ['id', 'name', 'code'], required: false }]

/**
 * Every active department is bookable: its job categories (from Global Settings → Departments)
 * become petty cash categories under it, and a department without any gets one named after itself.
 * Only what is missing is created, and a category the user has deleted stays deleted.
 */
async function createDepartmentCategories(locationId: string): Promise<void> {
  const departments = await Department.findAll({
    where: { isActive: true },
    attributes: ['id', 'name'],
    include: [
      { model: JobCategory, as: 'jobCategories', attributes: ['name'], where: { isActive: true }, required: false },
    ],
  })
  const existing = await PettyCashCategory.findAll({ where: { locationId }, attributes: ['departmentId', 'name'] })
  const have = new Set(existing.map((c) => `${c.departmentId ?? ''}|${c.name.trim().toLowerCase()}`))

  const missing: { locationId: string; departmentId: string; name: string; isSystem: true }[] = []
  for (const department of departments) {
    const jobs = (department as Department & { jobCategories?: JobCategory[] }).jobCategories ?? []
    const names = jobs.length ? jobs.map((job) => job.name.trim()) : [department.name.trim()]
    for (const name of new Set(names)) {
      if (!name || name.length > 100 || have.has(`${department.id}|${name.toLowerCase()}`)) continue
      missing.push({ locationId, departmentId: department.id, name, isSystem: true })
    }
  }
  if (missing.length) await PettyCashCategory.bulkCreate(missing)
}

// A property's categories are filled in one at a time, so two screens opening together do not both insert them.
const categorySync = new Map<string, Promise<void>>()
function syncDepartmentCategories(locationId: string): Promise<void> {
  const running = categorySync.get(locationId)
  if (running) return running
  const next = createDepartmentCategories(locationId).finally(() => categorySync.delete(locationId))
  categorySync.set(locationId, next)
  return next
}

export async function listCategories(locationId: string) {
  await syncDepartmentCategories(locationId)
  return PettyCashCategory.findAll({
    where: { locationId, isDeleted: false },
    include: categoryInclude,
    order: [['createdAt', 'ASC']],
  })
}

/** Departments a category can belong to. */
export async function listDepartments() {
  return Department.findAll({
    where: { isActive: true },
    attributes: ['id', 'name', 'code'],
    order: [['name', 'ASC']],
  })
}

const sameName = (name: string) => where(fn('LOWER', col('name')), name.toLowerCase())

/** A category must sit under a department that exists and is active (null = general). */
async function assertDepartment(departmentId: string | null | undefined): Promise<void> {
  if (!departmentId) return
  const department = await Department.findOne({ where: { id: departmentId, isActive: true }, attributes: ['id'] })
  if (!department) throw new HttpError(400, 'Selected department is invalid')
}

/** Names are unique within a department (and within "general"), so two departments can share one. */
const duplicateCategory = (locationId: string, departmentId: string | null, name: string, exceptId?: string) =>
  PettyCashCategory.findOne({
    where: {
      locationId,
      departmentId,
      isDeleted: false,
      ...(exceptId ? { id: { [Op.ne]: exceptId } } : {}),
      [Op.and]: [sameName(name)],
    },
  })

export async function createCategory(
  locationId: string,
  input: { name: string; departmentId?: string | null; isActive?: boolean },
  userId: string,
) {
  const departmentId = input.departmentId ?? null
  await assertDepartment(departmentId)
  if (await duplicateCategory(locationId, departmentId, input.name)) {
    throw new HttpError(400, 'Category name already exists in this department')
  }
  return PettyCashCategory.create({
    locationId,
    departmentId,
    name: input.name,
    isActive: input.isActive ?? true,
    createdBy: userId,
    updatedBy: userId,
  })
}

export async function updateCategory(
  locationId: string,
  categoryId: string,
  input: { name?: string; departmentId?: string | null | undefined; isActive?: boolean },
  userId: string,
) {
  const category = await PettyCashCategory.findOne({ where: { id: categoryId, locationId, isDeleted: false } })
  if (!category) throw new HttpError(404, 'Petty cash category not found')

  if (
    category.isSystem &&
    ((input.name !== undefined && input.name !== category.name) || input.departmentId !== undefined)
  ) {
    throw new HttpError(400, 'This category follows the Departments settings and cannot be renamed or moved')
  }
  const nextName = input.name ?? category.name
  const nextDepartmentId = input.departmentId === undefined ? category.departmentId : input.departmentId
  if (nextDepartmentId !== category.departmentId) await assertDepartment(nextDepartmentId)
  if (await duplicateCategory(locationId, nextDepartmentId, nextName, categoryId)) {
    throw new HttpError(400, 'Category name already exists in this department')
  }

  const renamed = nextName !== category.name
  await sequelize.transaction(async (transaction) => {
    await category.update(
      {
        name: nextName,
        departmentId: nextDepartmentId,
        isActive: input.isActive ?? category.isActive,
        updatedBy: userId,
      },
      { transaction },
    )
    if (renamed) await renameBookedCategory(category.id, nextName, transaction)
  })
  return category
}

export async function deleteCategory(locationId: string, categoryId: string, userId: string) {
  const category = await PettyCashCategory.findOne({ where: { id: categoryId, locationId, isDeleted: false } })
  if (!category) throw new HttpError(404, 'Petty cash category not found')
  if (category.isSystem) {
    throw new HttpError(400, 'This category follows the Departments settings. Switch it off instead of deleting it.')
  }

  const used = await PettyCash.count({ where: { categoryId, locationId, isDeleted: false } })
  if (used > 0) throw new HttpError(400, 'Category cannot be deleted because it is used in petty cash entries')

  await category.update({ isDeleted: true, isActive: false, updatedBy: userId })
}

// ── Summary ───────────────────────────────────────────────────────────────────

/** The ledger summed per type, payment mode and category: a handful of rows however many entries there are. */
async function loadBalanceRows(locationId: string): Promise<BalanceRow[]> {
  const rows = (await PettyCash.findAll({
    where: { locationId, isDeleted: false },
    attributes: [
      'type',
      'category',
      'departmentId',
      'paymentMode',
      [fn('SUM', col('amount')), 'amount'],
      [fn('COUNT', col('id')), 'entries'],
    ],
    group: ['type', 'category', 'departmentId', 'paymentMode'],
    raw: true,
  })) as unknown as Array<Record<string, unknown>>
  return rows.map((row) => ({
    type: String(row.type),
    category: (row.category as string | null) ?? null,
    departmentId: (row.departmentId as string | null) ?? null,
    paymentMode: String(row.paymentMode),
    amount: toNumber(row.amount),
    entries: toNumber(row.entries),
  }))
}

/**
 * ADD raises the balance. DEDUCT lowers it only when paid in cash or UPI; other modes
 * (cheque, card, net banking…) are recorded but do not touch the physical petty cash.
 * The totals only: the balance of each department comes page by page from `getDepartmentBalances`.
 */
export async function getSummary(locationId: string) {
  const { totals } = totalsFromRows(await loadBalanceRows(locationId), PETTY_CASH_BALANCE_MODES)
  return {
    totalEntries: totals.totalEntries,
    totalAddedEntries: totals.totalAddedEntries,
    totalDeductedEntries: totals.totalDeductedEntries,
    totalAdded: round2(totals.totalAdded),
    totalDeducted: round2(totals.totalDeducted),
    totalNonPettyCashRecorded: round2(totals.totalNonPettyCashRecorded),
    totalOverallExpenses: round2(totals.totalDeducted + totals.totalNonPettyCashRecorded),
    balance: round2(totals.totalAdded - totals.totalDeducted),
  }
}

/** "Balance by department", a page of departments at a time (with their categories). */
export async function getDepartmentBalances(locationId: string, page: number, limit: number) {
  const { categories } = totalsFromRows(await loadBalanceRows(locationId), PETTY_CASH_BALANCE_MODES)
  const departmentIds = [...new Set(categories.map((row) => row.departmentId).filter(Boolean))] as string[]
  const departments = departmentIds.length
    ? await Department.findAll({ where: { id: departmentIds }, attributes: ['id', 'name'] })
    : []
  const names = new Map(departments.map((d) => [d.id, d.name]))
  const { items, pagination } = paginate(groupByDepartment(categories, names), page, limit)
  return { departments: items, pagination }
}

// ── Entries ───────────────────────────────────────────────────────────────────

const entryInclude = [
  {
    model: User,
    as: 'createdByUser',
    attributes: ['id', 'email', 'username'],
    required: false,
    include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'], required: false }],
  },
  {
    model: User,
    as: 'deletedByUser',
    attributes: ['id', 'email', 'username'],
    required: false,
    include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'], required: false }],
  },
  { model: Resident, as: 'resident', attributes: ['id', 'firstName', 'lastName'], required: false },
  { model: Department, as: 'department', attributes: ['id', 'name'], required: false },
]

export async function listEntries(locationId: string, query: PettyCashListQuery) {
  const { page, limit, type, startDate, endDate, category, categoryId, departmentId, paymentMode, search, isDeleted } =
    query
  const filters: WhereOptions<PettyCashAttributes>[] = [{ locationId }]

  // Deleted rows are hidden unless the caller asks for them.
  filters.push({ isDeleted: isDeleted === 'true' })
  if (type) filters.push({ type })
  if (categoryId) filters.push({ categoryId })
  if (departmentId) filters.push({ departmentId: departmentId === 'general' ? null : departmentId })
  if (category) filters.push({ category: { [Op.like]: `%${category}%` } })

  const mode = paymentMode?.toUpperCase()
  if (mode && (Object.values(PettyCashPaymentMode) as string[]).includes(mode)) {
    filters.push({ paymentMode: mode as PettyCashPaymentMode })
  }

  if (search) {
    const like = `%${search}%`
    filters.push({
      [Op.or]: [
        { description: { [Op.like]: like } },
        { referenceNumber: { [Op.like]: like } },
        { otherThanPOVendor: { [Op.like]: like } },
        { category: { [Op.like]: like } },
        { paymentMode: { [Op.like]: like } },
      ],
    })
  }

  if (startDate || endDate) {
    const range: { [Op.gte]?: Date; [Op.lte]?: Date } = {}
    if (startDate) range[Op.gte] = new Date(startDate)
    if (endDate) {
      // A date-only end date means the whole day.
      const end = new Date(endDate)
      if (endDate.length <= 10) end.setUTCHours(23, 59, 59, 999)
      range[Op.lte] = end
    }
    filters.push({ date: range })
  }

  // Worked out from the invoices and payments, not stored on the entry.
  const dues = await residentDuesOfEntries(locationId)
  if (query.residentDue) filters.push({ id: { [Op.in]: idsWithStatus(dues, query.residentDue) } })

  const { count, rows } = await PettyCash.findAndCountAll({
    where: { [Op.and]: filters },
    include: entryInclude,
    order: [
      ['date', 'DESC'],
      ['createdAt', 'DESC'],
    ],
    limit,
    offset: (page - 1) * limit,
    distinct: true,
  })

  // Rows paid against purchase orders name them (a payment can cover several orders).
  const allocations = rows.length
    ? await PettyCashPoAllocation.findAll({
        where: { pettyCashId: { [Op.in]: rows.map((r) => r.id) }, isDeleted: false },
        attributes: ['pettyCashId', 'poId'],
      })
    : []
  const orders = allocations.length
    ? await InventoryPurchaseOrder.findAll({
        where: { id: { [Op.in]: [...new Set(allocations.map((a) => a.poId))] } },
        attributes: ['id', 'poNumber'],
      })
    : []
  const poNumberById = new Map(orders.map((o) => [o.id, o.poNumber]))
  const poNumbersByEntry = new Map<string, string[]>()
  for (const a of allocations) {
    const number = poNumberById.get(a.poId)
    if (!number) continue
    const list = poNumbersByEntry.get(a.pettyCashId) ?? []
    if (!list.includes(number)) list.push(number)
    poNumbersByEntry.set(a.pettyCashId, list)
  }

  const expenseOf = await expensesOfEntries(rows)

  // A spend billed to a resident is locked once it is on their invoice.
  const invoiced = await invoicedSourceIds(
    ServiceType.LOCATION_PETTY_CASH,
    rows.filter((r) => r.type === PettyCashType.DEDUCT && r.residentId).map((r) => r.id),
  )

  return {
    entries: rows.map((row) => ({
      ...row.toJSON(),
      poNumbers: poNumbersByEntry.get(row.id) ?? [],
      invoiced: invoiced.has(row.id),
      expense: expenseOf(row),
      residentDue: dues.get(row.id) ?? null,
    })),
    pagination: { total: count, page, limit, totalPages: Math.ceil(count / limit) },
  }
}

/** The expense behind each spend in the log: every spend is one, and is changed there. */
async function expensesOfEntries(rows: Array<Pick<PettyCash, 'id' | 'allocationGroupId' | 'type' | 'sourceType'>>) {
  const spends = rows.filter((r) => r.type === PettyCashType.DEDUCT && r.sourceType === PettyCashSourceType.MANUAL)
  const groups = spends.map((r) => r.allocationGroupId).filter((v): v is string => !!v)
  const expenses = spends.length
    ? await VendorPayment.findAll({
        where: {
          isDeleted: false,
          sourceType: [VendorPaymentSourceType.MANUAL, VendorPaymentSourceType.PETTY_CASH],
          [Op.or]: [
            { pettyCashId: { [Op.in]: spends.map((r) => r.id) } },
            ...(groups.length ? [{ allocationGroupId: { [Op.in]: groups } }] : []),
          ],
        },
        attributes: ['id', 'paymentNumber', 'pettyCashId', 'allocationGroupId', 'sourceType'],
      })
    : []
  return (row: Pick<PettyCash, 'id' | 'allocationGroupId'>) => {
    const found = expenses.find(
      (e) => e.pettyCashId === row.id || (!!row.allocationGroupId && e.allocationGroupId === row.allocationGroupId),
    )
    return found ? { id: found.id, paymentNumber: found.paymentNumber, sourceType: found.sourceType } : null
  }
}

export async function getEntry(locationId: string, id: string) {
  const entry = await PettyCash.findOne({ where: { id, locationId }, include: entryInclude })
  if (!entry) throw new HttpError(404, 'Petty cash entry not found')
  return entry
}

async function loadEntries(ids: string[]) {
  return PettyCash.findAll({
    where: { id: { [Op.in]: ids } },
    include: entryInclude,
    order: [['createdAt', 'ASC']],
  })
}

const optionalValue = <T>(value: T | null | undefined): T | null =>
  value == null || value === ('' as T) ? null : value

/**
 * A spend can be billed to a resident: the resident, and the price to bill them (cost ₹100, bill ₹120;
 * with no price the cost is billed). The price needs a resident, and the resident must be at this property.
 * Money added is never billed.
 */
async function checkResidentBilling(
  locationId: string,
  isAdd: boolean,
  residentId: string | null,
  price: number | null,
): Promise<{ residentId: string | null; priceToResident: number | null }> {
  if (isAdd) return { residentId: null, priceToResident: null }
  if (price != null && !residentId) throw new HttpError(400, 'Select a resident to bill the price to')
  if (residentId) await assertResidentAtProperty(residentId, locationId)
  return { residentId, priceToResident: residentId ? price : null }
}

/** Entries of a resident's bill that are already on an invoice can no longer change. */
async function assertNotInvoiced(ids: string[]): Promise<void> {
  if ((await invoicedSourceIds(ServiceType.LOCATION_PETTY_CASH, ids)).size > 0) {
    throw new HttpError(409, 'This entry is already on a resident invoice and can no longer be changed')
  }
}

/** Only cash and UPI spends come out of the box; other modes are written down but leave the balance alone. */
const lowersBalance = (mode: PettyCashPaymentMode) => PETTY_CASH_BALANCE_MODES.includes(mode)

const readCommitted = { isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED }

export async function createEntry(
  locationId: string,
  input: CreatePettyCashInput,
  userId: string,
  receiptUrl: string | null,
  /** Set when an approved expense request is being recorded: the budget check is skipped. */
  bypass?: ApprovalBypass,
) {
  const categoryIds = [
    ...new Set([
      ...input.categoryIds,
      ...input.categoryDistributions.map((d) => d.categoryId),
      ...(input.categoryId ? [input.categoryId] : []),
    ]),
  ]
  const isSplit = categoryIds.length > 1 || input.allocationMode === PettyCashAllocationMode.SPLIT_BY_PERCENTAGE
  // Money added has no payment mode, reference or vendor: those describe a spend.
  const isAdd = input.type === PettyCashType.ADD
  const paymentMode =
    input.paymentMode && !isAdd ? (input.paymentMode as PettyCashPaymentMode) : PettyCashPaymentMode.CASH

  const takesCash = !isAdd && lowersBalance(paymentMode)

  const base = {
    locationId,
    date: new Date(input.date),
    type: input.type,
    paymentMode,
    description: input.description,
    referenceNumber: isAdd ? null : optionalValue(input.referenceNumber),
    otherThanPOVendor: isAdd ? null : optionalValue(input.otherThanPOVendor),
    pdfUrl: receiptUrl,
    createdBy: userId,
    updatedBy: userId,
  }

  const billing = await checkResidentBilling(
    locationId,
    isAdd,
    optionalValue(input.residentId),
    input.priceToResident ?? null,
  )

  const ids = await sequelize.transaction(readCommitted, async (transaction) => {
    if (isSplit) {
      if (categoryIds.length < 2) throw new HttpError(400, 'Split allocation requires at least two selected categories')

      const categories = await PettyCashCategory.findAll({
        where: { locationId, isDeleted: false, id: { [Op.in]: categoryIds } },
        order: [['createdAt', 'ASC']],
        transaction,
      })
      if (categories.length !== categoryIds.length) {
        throw new HttpError(400, 'Split allocation requires at least two valid categories')
      }
      const rows = categories.map((c) => ({ id: c.id, name: c.name.trim(), departmentId: c.departmentId }))

      const distribution = new Map(input.categoryDistributions.map((d) => [d.categoryId, d.percentage]))
      const custom = distribution.size > 0
      if (custom && (distribution.size !== rows.length || rows.some((r) => !distribution.has(r.id)))) {
        throw new HttpError(400, 'Category distribution must be provided for each selected category')
      }

      const split = custom
        ? splitByPercentage(
            input.amount,
            rows.map((r) => ({ ...r, percentage: distribution.get(r.id) ?? 0 })),
          )
        : splitEqually(input.amount, rows)
      if (!split.length) throw new HttpError(400, 'No valid category distributions available for split')

      const allocationGroupId = randomUUID()
      if (!isAdd) {
        await checkSpend({
          locationId,
          userId,
          bypass,
          transaction,
          takesCash,
          splits: split.map((row) => ({ id: row.id, name: row.name, allocatedAmount: row.amount })),
        })
      }
      // The resident's price is spread over the rows, so the split entry bills the price once, not once per row.
      const prices =
        billing.priceToResident != null
          ? allocateProportionally(
              billing.priceToResident,
              split.map((row) => row.amount),
            )
          : null
      const created = await PettyCash.bulkCreate(
        split.map((row, index) => ({
          ...base,
          residentId: billing.residentId,
          priceToResident: prices ? (prices[index] ?? 0) : null,
          amount: row.amount,
          category: row.name,
          categoryId: row.id,
          departmentId: categories.find((c) => c.id === row.id)?.departmentId ?? null,
          categoryPercentage: row.percentage,
          allocationMode: PettyCashAllocationMode.SPLIT_BY_PERCENTAGE,
          allocationGroupId,
        })),
        { transaction },
      )
      if (!isAdd) {
        if (bypass && created[0]) {
          await bypass.onCreated(transaction, { entityType: ExpenseSourceType.PETTY_CASH, entityId: created[0].id })
        }
      }
      return created.map((e) => e.id)
    }

    let category = input.category?.trim() ?? ''
    let categoryId: string | null = null
    let departmentId: string | null = null
    if (input.categoryId) {
      const mapped = await PettyCashCategory.findOne({
        where: { id: input.categoryId, locationId, isDeleted: false },
        transaction,
      })
      if (!mapped) throw new HttpError(400, 'Selected category is invalid')
      category = mapped.name
      categoryId = mapped.id
      departmentId = mapped.departmentId
    }
    if (!category) throw new HttpError(400, 'Category is required')
    if (!isAdd) {
      await checkSpend({
        locationId,
        userId,
        bypass,
        transaction,
        takesCash,
        splits: [{ id: categoryId, name: category, allocatedAmount: input.amount }],
      })
    }

    const created = await PettyCash.create(
      {
        ...base,
        residentId: billing.residentId,
        priceToResident: billing.priceToResident,
        amount: input.amount,
        category,
        categoryId,
        departmentId,
        allocationMode: PettyCashAllocationMode.SINGLE_CATEGORY,
      },
      { transaction },
    )
    if (!isAdd) {
      if (bypass)
        await bypass.onCreated(transaction, { entityType: ExpenseSourceType.PETTY_CASH, entityId: created.id })
    }
    return [created.id]
  })

  const entries = await loadEntries(ids)
  return entries.length === 1 ? entries[0]! : entries
}

/** Entries that follow something else are changed there, not in the log. */
const SOURCE_LOCKS: Partial<Record<PettyCashSourceType, string>> = {
  [PettyCashSourceType.PO_PAYMENT]: 'This entry was created by a purchase order payment. Void the PO payment instead.',
  [PettyCashSourceType.SERVICE_PAYMENT]:
    'This entry was created by an asset service payment. Void the service payment instead.',
  [PettyCashSourceType.TICKET_PAYMENT]:
    'This entry was created by paying an outsourced person for a ticket. Void that payment on the ticket instead.',
  [PettyCashSourceType.TICKET_RECOVERY]:
    'This entry is what a resident paid, put back into petty cash, so it cannot be changed here.',
}

async function assertOwnEntry(entry: PettyCash): Promise<void> {
  const lock = SOURCE_LOCKS[entry.sourceType]
  if (lock) throw new HttpError(400, lock)
  // Changing the row alone would leave the expense saying something else than the cash log.
  const expense = (await expensesOfEntries([entry]))(entry)
  if (expense?.sourceType === VendorPaymentSourceType.MANUAL) {
    throw new HttpError(400, `This entry belongs to expense ${expense.paymentNumber}. Change or delete that expense.`)
  }
}

export async function updateEntry(
  locationId: string,
  id: string,
  input: UpdatePettyCashInput,
  userId: string,
  receiptUrl: string | null,
) {
  const entry = await PettyCash.findOne({ where: { id, locationId, isDeleted: false } })
  if (!entry) throw new HttpError(404, 'Petty cash entry not found')

  await assertOwnEntry(entry)

  if (entry.allocationMode === PettyCashAllocationMode.SPLIT_BY_PERCENTAGE || entry.allocationGroupId) {
    throw new HttpError(
      400,
      'Split allocated entries cannot be edited individually. Delete and recreate the transaction.',
    )
  }
  if (input.allocationMode === PettyCashAllocationMode.SPLIT_BY_PERCENTAGE) {
    throw new HttpError(
      400,
      'Switching to split allocation via update is not supported. Delete and recreate the transaction.',
    )
  }

  await assertNotInvoiced([entry.id])

  const nextType = input.type ?? entry.type
  const providedResident = input.residentId !== undefined
  const nextResident = providedResident ? optionalValue(input.residentId) : entry.residentId
  const nextPrice =
    input.priceToResident !== undefined ? input.priceToResident : toNullableNumber(entry.priceToResident)
  const billing = await checkResidentBilling(
    locationId,
    nextType === PettyCashType.ADD,
    nextResident,
    // Taking the resident off the entry takes the price with it.
    providedResident && !nextResident && input.priceToResident === undefined ? null : nextPrice,
  )

  let category = input.category !== undefined ? input.category : entry.category
  let categoryId: string | null = entry.categoryId
  let departmentId: string | null = entry.departmentId

  if (input.categoryId) {
    const mapped = await PettyCashCategory.findOne({ where: { id: input.categoryId, locationId, isDeleted: false } })
    if (!mapped) throw new HttpError(400, 'Selected category is invalid')
    category = mapped.name
    categoryId = mapped.id
    departmentId = mapped.departmentId
  } else if (input.category !== undefined) {
    // A typed-in category name replaces the linked master category.
    categoryId = null
    departmentId = null
  }
  if (!category) throw new HttpError(400, 'Category is required')

  const previousAmount = Number(entry.amount)
  const nextAmount = input.amount !== undefined ? Number(input.amount) : previousAmount

  const nextMode = (input.paymentMode as PettyCashPaymentMode | undefined) ?? entry.paymentMode
  await sequelize.transaction(readCommitted, async (transaction) => {
    // A higher spend is checked against the department's limit like a new one.
    await enforceEdit({
      locationId,
      userId,
      transaction,
      previous:
        entry.type === PettyCashType.DEDUCT ? [{ departmentId: entry.departmentId, amount: previousAmount }] : [],
      next: nextType === PettyCashType.DEDUCT ? [{ departmentId, amount: nextAmount }] : [],
    })
    if (nextType === PettyCashType.DEDUCT && lowersBalance(nextMode)) {
      // The category's balance already counts this entry as it was: only what it takes on top has to be there.
      const sameCategory = categoryId
        ? categoryId === entry.categoryId
        : !entry.categoryId && category === entry.category
      let counted = 0
      if (sameCategory && entry.type === PettyCashType.ADD) counted = -previousAmount
      else if (sameCategory && lowersBalance(entry.paymentMode)) counted = previousAmount
      await assertCashCovers(
        locationId,
        [{ id: categoryId, name: category, allocatedAmount: round2(nextAmount - counted) }],
        transaction,
      )
    }
    await entry.update(
      {
        ...(input.date && { date: new Date(input.date) }),
        ...(input.amount !== undefined && { amount: input.amount }),
        ...(input.type && { type: input.type }),
        category,
        categoryId,
        departmentId,
        allocationMode: PettyCashAllocationMode.SINGLE_CATEGORY,
        ...(input.description !== undefined && { description: input.description }),
        ...((input.type ?? entry.type) === PettyCashType.ADD
          ? { paymentMode: PettyCashPaymentMode.CASH, referenceNumber: null, otherThanPOVendor: null }
          : {
              ...(input.paymentMode && { paymentMode: input.paymentMode as PettyCashPaymentMode }),
              ...(input.referenceNumber !== undefined && { referenceNumber: optionalValue(input.referenceNumber) }),
              ...(input.otherThanPOVendor !== undefined && {
                otherThanPOVendor: optionalValue(input.otherThanPOVendor),
              }),
            }),
        residentId: billing.residentId,
        priceToResident: billing.priceToResident,
        ...(receiptUrl && { pdfUrl: receiptUrl }),
        updatedBy: userId,
      },
      { transaction },
    )
  })

  return getEntry(locationId, id)
}

/** Soft delete. A split entry is deleted as a whole (every row of its allocation group). */
export async function deleteEntry(locationId: string, id: string, reason: string, userId: string) {
  const entry = await PettyCash.findOne({ where: { id, locationId, isDeleted: false } })
  if (!entry) throw new HttpError(404, 'Petty cash entry not found')

  await assertOwnEntry(entry)

  const target: WhereOptions<PettyCashAttributes> = entry.allocationGroupId
    ? { locationId, isDeleted: false, allocationGroupId: entry.allocationGroupId }
    : { locationId, isDeleted: false, id: entry.id }

  const affected = await PettyCash.findAll({ where: target, attributes: ['id'] })
  await assertNotInvoiced(affected.map((row) => row.id))
  await PettyCash.update(
    { isDeleted: true, deletedBy: userId, deletionReason: reason, updatedBy: userId },
    { where: target },
  )

  const deleted = await loadEntries(affected.map((row) => row.id))
  return deleted.length === 1 ? deleted[0]! : deleted
}

// ── Used by payments funded from petty cash ──────────────────────────────────

export interface DeductSplit {
  id: string | null
  name: string
  percentage: number | null
  allocatedAmount: number
}

export interface DeductEntriesInput {
  locationId: string
  date: Date
  paymentMode: PettyCashPaymentMode
  supplierId: string | null
  otherThanPOVendor: string | null
  referenceNumber: string | null
  description: string
  residentId: string | null
  priceToResident: number | null
  receiptUrl: string | null
  userId: string | null
  /** Put every row into this allocation group (a payment topped up over time keeps all its rows together). */
  allocationGroupId?: string | null
  /** Rows paid against a purchase order are booked as PO_PAYMENT; everything else is MANUAL. */
  sourceType?: PettyCashSourceType
  poId?: string | null
  /** One split = one entry; several = a split entry sharing an allocationGroupId. */
  splits: DeductSplit[]
  transaction: Transaction
}

/** Writes the DEDUCT row(s) for money spent from petty cash. Returns them with their allocation group (if split). */
export async function createDeductEntries(input: DeductEntriesInput) {
  const { splits, transaction, userId } = input
  const base = {
    locationId: input.locationId,
    date: input.date,
    type: PettyCashType.DEDUCT,
    paymentMode: input.paymentMode,
    sourceType: input.sourceType ?? PettyCashSourceType.MANUAL,
    poId: input.poId ?? null,
    supplierId: input.supplierId,
    otherThanPOVendor: input.supplierId ? null : input.otherThanPOVendor,
    referenceNumber: input.referenceNumber,
    description: input.description,
    residentId: input.residentId,
    priceToResident: input.priceToResident,
    pdfUrl: input.receiptUrl,
    createdBy: userId,
    updatedBy: userId,
  }

  const categoryIds = splits.map((split) => split.id).filter((id): id is string => !!id)
  const categories = categoryIds.length
    ? await PettyCashCategory.findAll({ where: { id: categoryIds }, attributes: ['id', 'departmentId'], transaction })
    : []
  const departmentOf = (categoryId: string | null | undefined) =>
    categories.find((c) => c.id === categoryId)?.departmentId ?? null

  if (splits.length > 1 || input.allocationGroupId) {
    const allocationGroupId = input.allocationGroupId ?? randomUUID()
    const created = await PettyCash.bulkCreate(
      splits.map((split) => ({
        ...base,
        amount: split.allocatedAmount,
        category: split.name,
        categoryId: split.id,
        departmentId: departmentOf(split.id),
        categoryPercentage: split.percentage,
        allocationMode:
          splits.length > 1 ? PettyCashAllocationMode.SPLIT_BY_PERCENTAGE : PettyCashAllocationMode.SINGLE_CATEGORY,
        allocationGroupId,
      })),
      { transaction },
    )
    return { entries: created, allocationGroupId, primaryId: created[0]?.id ?? null }
  }

  const only = splits[0]
  const entry = await PettyCash.create(
    {
      ...base,
      amount: only?.allocatedAmount ?? 0,
      category: only?.name || 'Vendor Payment',
      categoryId: only?.id ?? null,
      departmentId: departmentOf(only?.id),
      allocationMode: PettyCashAllocationMode.SINGLE_CATEGORY,
    },
    { transaction },
  )
  return { entries: [entry], allocationGroupId: null, primaryId: entry.id }
}
