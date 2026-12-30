import { randomUUID } from 'node:crypto'
import { Op, Transaction, UniqueConstraintError, literal, type Order, type WhereOptions } from 'sequelize'
import sequelize from '../config/db/index.js'
import { HttpError } from '../middlewares/error/http-error.js'
import {
  InventoryVendor,
  InventoryVendorLocation,
  PettyCash,
  PettyCashCategory,
  Resident,
  User,
  UserDetail,
  VendorPayment,
  VendorPaymentDocument,
  VendorPaymentLineItem,
  Ticket,
  TicketVendorSettlement,
} from '../models/index.js'
import { PettyCashPaymentMode, type PettyCashAttributes } from '../models/pettyCash.model.js'
import {
  NO_VENDOR_NAME,
  isNoVendorName,
  VendorAcknowledgementChannel,
  VendorFundingSource,
  VendorPaymentMode,
  VendorPaymentSourceType,
  VendorPaymentStatus,
  VendorType,
  type VendorPaymentAttributes,
  type VendorPaymentHistoryEntry,
} from '../models/vendorPayment.model.js'
import type { VendorDocumentType } from '../models/vendorPaymentDocument.model.js'
import type {
  CreateVendorPaymentInput,
  UpdateVendorPaymentInput,
  VendorPaymentLineItemInput,
  VendorPaymentListQuery,
} from '../validations/vendorPayment.validation.js'
import { allocateProportionally, splitByPercentage, splitEqually } from '../utils/pettyCashSplit.util.js'
import { ServiceType } from '../enums/billing.enum.js'
import { invoicedSourceIds } from './billing/invoicedSources.js'
import { recoveriesOf, settleExpenseRecovery } from './expenseRecovery.service.js'
import { idsWithStatus, residentDuesOf, type ResidentDue } from './residentDue.service.js'
import { createDeductEntries, type DeductSplit } from './pettyCash.service.js'
import { assertCashCovers } from './pettyCashBalance.service.js'
import {
  addPettyCashPayment,
  correctPayment,
  isPaidInOneGo,
  pettyCashRowsOf,
  sameSplits,
} from './expenseCorrection.service.js'
import { checkSpend, itemsFromCategorySplits, enforceEdit, type ApprovalBypass } from './expenseBudgetGuard.service.js'
import { ExpenseSourceType } from '../models/expenseApprovalRequest.model.js'

// ── Small helpers ─────────────────────────────────────────────────────────────

const round2 = (value: number) => Math.round(value * 100) / 100

export const parseNum = (value: unknown, fallback = 0): number => {
  const parsed = parseFloat(String(value))
  return Number.isFinite(parsed) ? round2(parsed) : fallback
}

export const formatHistoryTimestamp = (date: Date = new Date()): string => {
  const day = date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
  return `${day}, ${date.toTimeString().slice(0, 5)}`
}

const clean = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

const MODE_ALIASES: Record<string, VendorPaymentMode> = {
  NETBANKING: VendorPaymentMode.NET_BANKING,
  NEFT: VendorPaymentMode.NET_BANKING,
  RTGS: VendorPaymentMode.NET_BANKING,
  IMPS: VendorPaymentMode.NET_BANKING,
  DEMAND_DRAFT: VendorPaymentMode.DD,
  CHECK: VendorPaymentMode.CHEQUE,
  CREDIT_CARD: VendorPaymentMode.CARD,
  DEBIT_CARD: VendorPaymentMode.CARD,
}

export const normalizeVendorPaymentMode = (mode?: string | null): VendorPaymentMode | null => {
  if (!mode) return null
  const cleaned = String(mode)
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_')
  if (!cleaned) return null
  const alias = MODE_ALIASES[cleaned]
  if (alias) return alias
  return (Object.values(VendorPaymentMode) as string[]).includes(cleaned)
    ? (cleaned as VendorPaymentMode)
    : VendorPaymentMode.OTHER
}

/** The petty cash mode a vendor payment mode is booked under. */
export const mapToPettyCashPaymentMode = (mode?: string | null): PettyCashPaymentMode => {
  switch (normalizeVendorPaymentMode(mode)) {
    case VendorPaymentMode.CASH:
    case VendorPaymentMode.PETTY_CASH:
      return PettyCashPaymentMode.CASH
    case VendorPaymentMode.UPI:
      return PettyCashPaymentMode.UPI
    case VendorPaymentMode.DD:
      return PettyCashPaymentMode.DD
    case VendorPaymentMode.CHEQUE:
      return PettyCashPaymentMode.CHEQUE
    case VendorPaymentMode.CARD:
      return PettyCashPaymentMode.CARD
    case VendorPaymentMode.NET_BANKING:
    case VendorPaymentMode.ONLINE:
      return PettyCashPaymentMode.NET_BANKING
    default:
      return PettyCashPaymentMode.OTHER
  }
}

export const isCashOrUpiMode = (mode?: string | null): boolean => {
  const normalized = normalizeVendorPaymentMode(mode)
  return (
    normalized === VendorPaymentMode.CASH ||
    normalized === VendorPaymentMode.UPI ||
    normalized === VendorPaymentMode.PETTY_CASH
  )
}

/** VP-YYMMDD-0001: the next number of the day. */
export const generateVendorPaymentNumber = async (transaction?: Transaction): Promise<string> => {
  const now = new Date()
  const prefix = `VP-${String(now.getFullYear()).slice(-2)}${String(now.getMonth() + 1).padStart(2, '0')}${String(
    now.getDate(),
  ).padStart(2, '0')}-`

  const latest = await VendorPayment.findOne({
    where: { paymentNumber: { [Op.like]: `${prefix}%` } },
    order: [['paymentNumber', 'DESC']],
    attributes: ['paymentNumber'],
    ...(transaction ? { transaction } : {}),
  })
  const tail = latest ? parseInt(latest.paymentNumber.slice(prefix.length), 10) : 0
  return `${prefix}${String((Number.isFinite(tail) ? tail : 0) + 1).padStart(4, '0')}`
}

/** Two requests can draw the same number; the unique index refuses the second, which then tries again. */
export async function withPaymentNumberRetry<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run()
    } catch (err) {
      const duplicateNumber = err instanceof UniqueConstraintError && 'paymentNumber' in (err.fields ?? {})
      if (!duplicateNumber || attempt >= 3) throw err
    }
  }
}

export interface Actor {
  id: string | null
  name: string
}

/** Who is acting, by name, for the payment history. */
export async function resolveActor(userId: string | null | undefined, transaction?: Transaction): Promise<Actor> {
  if (!userId) return { id: null, name: 'User' }
  const user = await User.findByPk(userId, {
    transaction: transaction ?? null,
    attributes: ['id', 'username', 'email'],
    include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'], required: false }],
  })
  const profile = (user as (User & { profile?: UserDetail | null }) | null)?.profile
  const name =
    `${profile?.firstName ?? ''} ${profile?.lastName ?? ''}`.trim() || user?.username || user?.email || 'User'
  return { id: userId, name }
}

export interface UploadedDocument {
  documentType: VendorDocumentType
  documentName: string
  fileUrl: string
  mimeType: string
  fileSize: number
}

/** So a balance read under a category's lock is the current one. */
const readCommitted = { isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED }

// ── Category plan (single category, or a split across several) ───────────────

export interface CategoryPlan {
  singleCategoryId: string | null
  joinedCategoryName: string | null
  splits: DeductSplit[]
}

interface CategoryPlanInput {
  locationId: string
  categoryId?: string | null | undefined
  categoryName?: string | null | undefined
  categoryIds: string[]
  categoryDistributions: Array<{ categoryId: string; percentage: number }>
  totalAmount: number
  /** True when money is being paid: it must then be booked to a category, whose department's limit applies. */
  required: boolean
  transaction: Transaction
}

export async function resolveCategoryPlan(input: CategoryPlanInput): Promise<CategoryPlan> {
  const { locationId, transaction } = input
  const ids = [
    ...new Set([
      ...input.categoryIds,
      ...input.categoryDistributions.map((d) => d.categoryId),
      ...(input.categoryId ? [input.categoryId] : []),
    ]),
  ]
  const total = round2(input.totalAmount)

  let singleCategoryId = input.categoryId || null
  let joinedCategoryName = clean(input.categoryName)
  const splits: DeductSplit[] = []

  if (ids.length > 1) {
    const categories = await PettyCashCategory.findAll({
      where: { id: { [Op.in]: ids }, locationId, isDeleted: false },
      transaction,
    })
    const byId = new Map(categories.map((c) => [c.id, c]))
    const ordered = ids.map((id) => byId.get(id)).filter((c): c is PettyCashCategory => Boolean(c))
    if (ordered.length < 2)
      throw new HttpError(400, 'Split allocation requires at least two valid petty cash categories')

    const distribution = new Map(input.categoryDistributions.map((d) => [d.categoryId, d.percentage]))
    const custom = distribution.size > 0
    if (custom) {
      if (ordered.some((c) => !distribution.has(c.id))) {
        throw new HttpError(400, 'Category percentage distribution must be provided for every selected category')
      }
      const totalPct = ordered.reduce((sum, c) => sum + (distribution.get(c.id) ?? 0), 0)
      if (Math.abs(totalPct - 100) > 0.01) {
        throw new HttpError(400, `Category split percentages must add up to 100% (currently ${totalPct.toFixed(2)}%)`)
      }
    }

    const rows = ordered.map((c) => ({ id: c.id, name: c.name.trim() }))
    const shares = custom
      ? splitByPercentage(
          total,
          rows.map((r) => ({ ...r, percentage: distribution.get(r.id) ?? 0 })),
        )
      : splitEqually(total, rows)
    shares.forEach((share) =>
      splits.push({ id: share.id, name: share.name, percentage: share.percentage, allocatedAmount: share.amount }),
    )
    singleCategoryId = null
    joinedCategoryName = splits.map((s) => s.name).join(', ')
  } else if (ids.length === 1) {
    const onlyId = ids[0]!
    const category = await PettyCashCategory.findOne({
      where: { id: onlyId, locationId, isDeleted: false },
      transaction,
    })
    const name = category?.name.trim() || joinedCategoryName
    if (!category && input.required)
      throw new HttpError(400, 'The chosen category is not available. Choose another one.')
    singleCategoryId = onlyId
    joinedCategoryName = name || 'Vendor Payment'
    splits.push({ id: onlyId, name: joinedCategoryName, percentage: null, allocatedAmount: total })
  } else if (joinedCategoryName) {
    splits.push({ id: null, name: joinedCategoryName, percentage: null, allocatedAmount: total })
  }

  if (input.required && (splits.length === 0 || splits.some((split) => !split.id))) {
    throw new HttpError(400, 'Choose the department and category this payment belongs to')
  }

  return { singleCategoryId, joinedCategoryName, splits }
}

// ── Line items ────────────────────────────────────────────────────────────────

interface NormalizedLine {
  itemName: string
  billNumber: string | null
  quantity: number
  unitPrice: number
  payableAmount: number
  notes: string | null
}

function normalizeLineItems(items: VendorPaymentLineItemInput[] | undefined, fallbackName: string): NormalizedLine[] {
  return (items ?? [])
    .map((item) => {
      const quantity = parseNum(item.quantity, 1)
      const amount =
        item.payableAmount !== undefined ? parseNum(item.payableAmount) : round2(quantity * parseNum(item.unitPrice))
      const unitPrice =
        item.unitPrice !== undefined
          ? parseNum(item.unitPrice, amount)
          : quantity > 0
            ? round2(amount / quantity)
            : amount
      return {
        itemName: (item.itemName?.trim() || fallbackName).trim(),
        billNumber: clean(item.billNumber),
        quantity: quantity > 0 ? quantity : 1,
        unitPrice,
        payableAmount: Math.max(0, amount),
        notes: clean(item.notes),
      }
    })
    .filter((line) => line.itemName.length > 0)
}

const sumLines = (lines: NormalizedLine[]) => round2(lines.reduce((sum, line) => sum + line.payableAmount, 0))

// ── Reading ───────────────────────────────────────────────────────────────────

const userInclude = {
  model: User,
  as: 'createdByUser',
  attributes: ['id', 'email', 'username'],
  required: false,
  include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'], required: false }],
}

const fullInclude = [
  { model: VendorPaymentLineItem, as: 'lineItems', required: false },
  { model: VendorPaymentDocument, as: 'documents', where: { isDeleted: false }, required: false },
  {
    model: InventoryVendor,
    as: 'supplier',
    attributes: ['id', 'name', 'contactPerson', 'phone', 'email'],
    required: false,
  },
  { model: Resident, as: 'resident', attributes: ['id', 'firstName', 'lastName'], required: false },
  userInclude,
]

const fullOrder: Order = [[{ model: VendorPaymentLineItem, as: 'lineItems' }, 'sortOrder', 'ASC']]

/**
 * Records that belong to a department: booked to one of its categories, or paid from petty cash
 * entries that were. 'general' is every record with no department behind it.
 */
function departmentCondition(departmentId: string): WhereOptions<VendorPaymentAttributes> {
  const dept = departmentId === 'general' ? null : sequelize.escape(departmentId)
  const categories = dept
    ? `SELECT id FROM petty_cash_categories WHERE departmentId = ${dept}`
    : 'SELECT id FROM petty_cash_categories WHERE departmentId IS NOT NULL'
  const entries = dept
    ? `SELECT id FROM petty_cash WHERE departmentId = ${dept} AND isDeleted = 0`
    : 'SELECT id FROM petty_cash WHERE departmentId IS NOT NULL AND isDeleted = 0'
  const groups = dept
    ? `SELECT allocationGroupId FROM petty_cash WHERE departmentId = ${dept} AND allocationGroupId IS NOT NULL AND isDeleted = 0`
    : 'SELECT allocationGroupId FROM petty_cash WHERE departmentId IS NOT NULL AND allocationGroupId IS NOT NULL AND isDeleted = 0'
  const linked = `(COALESCE(\`VendorPayment\`.\`categoryId\` IN (${categories}), 0)
    OR COALESCE(\`VendorPayment\`.\`pettyCashId\` IN (${entries}), 0)
    OR COALESCE(\`VendorPayment\`.\`allocationGroupId\` IN (${groups}), 0))`
  return literal(dept ? linked : `NOT ${linked}`) as unknown as WhereOptions<VendorPaymentAttributes>
}

function buildFilters(
  locationId: string,
  query: Partial<VendorPaymentListQuery>,
): WhereOptions<VendorPaymentAttributes> {
  const conditions: WhereOptions<VendorPaymentAttributes>[] = [{ locationId, isDeleted: false }]

  if (query.startDate || query.endDate) {
    const column = query.dateField === 'paymentDate' ? 'paymentDate' : 'expenseDate'
    const range: { [Op.gte]?: Date; [Op.lte]?: Date } = {}
    if (query.startDate) range[Op.gte] = new Date(`${query.startDate.slice(0, 10)}T00:00:00.000Z`)
    if (query.endDate) range[Op.lte] = new Date(`${query.endDate.slice(0, 10)}T23:59:59.999Z`)
    conditions.push({ [column]: range })
  }
  if (query.category) conditions.push({ categoryName: { [Op.like]: `%${query.category}%` } })
  if (query.departmentId) conditions.push(departmentCondition(query.departmentId))
  if (query.supplierId) conditions.push({ supplierId: query.supplierId })
  else if (query.vendorName) conditions.push({ vendorName: { [Op.like]: `%${query.vendorName}%` } })
  if (query.residentId) conditions.push({ residentId: query.residentId })
  if (query.paymentStatus) conditions.push({ paymentStatus: query.paymentStatus })
  if (query.paymentMode) {
    const mode = normalizeVendorPaymentMode(query.paymentMode)
    if (mode) conditions.push({ paymentMode: mode })
  }
  if (query.bankName) conditions.push({ bankName: { [Op.like]: `%${query.bankName}%` } })
  if (query.acknowledgementChannel) conditions.push({ acknowledgementChannel: query.acknowledgementChannel })
  if (query.fundingSource) conditions.push({ fundingSource: query.fundingSource })
  if (query.addedBy) conditions.push({ createdBy: query.addedBy })
  if (query.poLinked === 'PO') {
    conditions.push({
      [Op.or]: [{ poId: { [Op.ne]: null } }, { poNumber: { [Op.and]: [{ [Op.ne]: null }, { [Op.ne]: '' }] } }],
    })
  } else if (query.poLinked === 'NON_PO') {
    conditions.push({
      poId: null,
      sourceType: { [Op.ne]: VendorPaymentSourceType.TICKET },
      [Op.or]: [{ poNumber: null }, { poNumber: '' }],
    })
  } else if (query.poLinked === 'OUTSOURCED') {
    conditions.push({ sourceType: VendorPaymentSourceType.TICKET })
  }

  if (query.search) {
    const like = `%${query.search}%`
    conditions.push({
      [Op.or]: [
        { paymentNumber: { [Op.like]: like } },
        { vendorName: { [Op.like]: like } },
        { categoryName: { [Op.like]: like } },
        { billNumber: { [Op.like]: like } },
        { poNumber: { [Op.like]: like } },
        { particulars: { [Op.like]: like } },
        { transactionDetails: { [Op.like]: like } },
        { referenceNumber: { [Op.like]: like } },
        { bankName: { [Op.like]: like } },
        { remarks: { [Op.like]: like } },
        // The resident's name, through the joined resident.
        { '$resident.firstName$': { [Op.like]: like } },
        { '$resident.lastName$': { [Op.like]: like } },
      ] as WhereOptions<VendorPaymentAttributes>[],
    })
  }
  return { [Op.and]: conditions }
}

function buildOrder(sortBy: VendorPaymentListQuery['sortBy'], sortOrder: 'ASC' | 'DESC'): Order {
  if (sortBy === 'resident') {
    return [
      [{ model: Resident, as: 'resident' }, 'firstName', sortOrder],
      ['createdAt', 'DESC'],
    ] as unknown as Order
  }
  if (sortBy === 'addedBy') {
    return [
      [{ model: User, as: 'createdByUser' }, { model: UserDetail, as: 'profile' }, 'firstName', sortOrder],
      ['createdAt', 'DESC'],
    ] as unknown as Order
  }
  if (sortBy)
    return [
      [sortBy, sortOrder],
      ['createdAt', 'DESC'],
    ]
  return [
    ['expenseDate', 'DESC'],
    ['createdAt', 'DESC'],
  ]
}

/** The filter-bar counts and dropdown values, over every record of the property. */
export async function getSummaryAndOptions(locationId: string, dues: Map<string, ResidentDue>) {
  const rows = await VendorPayment.findAll({
    where: { locationId, isDeleted: false },
    attributes: [
      'payableAmount',
      'paidAmount',
      'paymentStatus',
      'fundingSource',
      'paymentMode',
      'vendorName',
      'categoryName',
      'bankName',
      'residentId',
      'createdBy',
    ],
    raw: true,
  })

  let totalPayable = 0
  let totalPaid = 0
  let pettyCashSpent = 0
  const counts: Record<string, number> = {}
  const vendors = new Set<string>()
  const categories = new Set<string>()
  const banks = new Set<string>()
  const residentIds = new Set<string>()
  const userIds = new Set<string>()

  for (const row of rows) {
    totalPayable += parseNum(row.payableAmount)
    totalPaid += parseNum(row.paidAmount)
    counts[row.paymentStatus] = (counts[row.paymentStatus] ?? 0) + 1
    if (row.fundingSource === VendorFundingSource.PETTY_CASH && isCashOrUpiMode(row.paymentMode)) {
      pettyCashSpent += parseNum(row.paidAmount)
    }
    if (row.vendorName) vendors.add(row.vendorName)
    if (row.categoryName) {
      row.categoryName
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean)
        .forEach((c) => categories.add(c))
    }
    if (row.bankName) banks.add(row.bankName)
    if (row.residentId) residentIds.add(row.residentId)
    if (row.createdBy) userIds.add(row.createdBy)
  }

  const [residents, users] = await Promise.all([
    residentIds.size
      ? Resident.findAll({ where: { id: { [Op.in]: [...residentIds] } }, attributes: ['id', 'firstName', 'lastName'] })
      : [],
    userIds.size
      ? User.findAll({
          where: { id: { [Op.in]: [...userIds] } },
          attributes: ['id', 'username', 'email'],
          include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'], required: false }],
        })
      : [],
  ])
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name)

  return {
    summary: {
      totalRecords: rows.length,
      totalPayable: round2(totalPayable),
      totalPaid: round2(totalPaid),
      outstandingPayable: Math.max(0, round2(totalPayable - totalPaid)),
      unpaidCount: counts[VendorPaymentStatus.UNPAID] ?? 0,
      partialCount: counts[VendorPaymentStatus.PARTIALLY_PAID] ?? 0,
      verificationCount: counts[VendorPaymentStatus.UNDER_VERIFICATION] ?? 0,
      paidCount: counts[VendorPaymentStatus.PAID] ?? 0,
      pettyCashSpent: round2(pettyCashSpent),
      // What residents still have to pay back, without GST, and how much of it is on no invoice yet.
      residentOutstanding: round2([...dues.values()].reduce((sum, d) => sum + d.amount - d.received, 0)),
      residentNotBilled: round2([...dues.values()].reduce((sum, d) => sum + d.amount - d.billed, 0)),
    },
    filterOptions: {
      vendors: [...vendors].sort((a, b) => a.localeCompare(b)),
      categories: [...categories].sort((a, b) => a.localeCompare(b)),
      bankNames: [...banks].sort((a, b) => a.localeCompare(b)),
      residents: residents.map((r) => ({ id: r.id, name: `${r.firstName} ${r.lastName ?? ''}`.trim() })).sort(byName),
      addedByUsers: users
        .map((u) => {
          const profile = (u as User & { profile?: UserDetail | null }).profile
          const name = `${profile?.firstName ?? ''} ${profile?.lastName ?? ''}`.trim() || u.username || u.email || '—'
          return { id: u.id, name }
        })
        .sort(byName),
    },
  }
}

/** The ticket (and who did it) behind each register record that comes from one, by record id. */
async function ticketsOfRecords(recordIds: string[]) {
  if (recordIds.length === 0) return new Map<string, { id: string; ticketNumber: string; vendorUserId: string }>()
  const settlements = await TicketVendorSettlement.findAll({
    where: { id: recordIds },
    attributes: ['id', 'ticketId', 'vendorUserId'],
    include: [{ model: Ticket, as: 'ticket', attributes: ['id', 'ticketNumber'], required: true }],
  })
  return new Map(
    settlements.map((s) => {
      const { ticket } = s as TicketVendorSettlement & { ticket: Ticket }
      return [s.id, { id: ticket.id, ticketNumber: ticket.ticketNumber, vendorUserId: s.vendorUserId }]
    }),
  )
}

/** The list's filters, with the one on the resident's payment, which is worked out and not stored. */
async function filtersAndDues(locationId: string, query: VendorPaymentListQuery) {
  const dues = await residentDuesOf({ locationId })
  const filters = buildFilters(locationId, query)
  const where: WhereOptions<VendorPaymentAttributes> = query.residentDue
    ? { [Op.and]: [filters, { id: { [Op.in]: idsWithStatus(dues, query.residentDue) } }] }
    : filters
  return { where, dues }
}

export async function listVendorPayments(locationId: string, query: VendorPaymentListQuery) {
  const { where, dues } = await filtersAndDues(locationId, query)

  // Page the ids first (only to-one joins, so rows are not multiplied), then load those records with their items.
  const { count, rows: idRows } = await VendorPayment.findAndCountAll({
    where,
    attributes: ['id'],
    include: [
      { model: Resident, as: 'resident', attributes: [], required: false },
      {
        model: User,
        as: 'createdByUser',
        attributes: [],
        required: false,
        include: [{ model: UserDetail, as: 'profile', attributes: [], required: false }],
      },
    ],
    order: buildOrder(query.sortBy, query.sortOrder),
    limit: query.limit,
    offset: (query.page - 1) * query.limit,
    distinct: true,
    subQuery: false,
  })

  const ids = idRows.map((row) => row.id)
  const loaded = ids.length
    ? await VendorPayment.findAll({ where: { id: { [Op.in]: ids } }, include: fullInclude, order: fullOrder })
    : []
  const position = new Map(ids.map((id, index) => [id, index]))
  const sorted = loaded.sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0))
  // A resident's charge that is on their invoice is locked.
  const invoiced = await invoicedRecordIds(sorted)
  const recoveries = await recoveriesOf(sorted)
  const tickets = await ticketsOfRecords(
    sorted.filter((r) => r.sourceType === VendorPaymentSourceType.TICKET).map((r) => r.id),
  )
  const records = sorted.map((record) =>
    Object.assign(record.toJSON(), {
      invoiced: invoiced.has(record.id),
      ticket: tickets.get(record.id) ?? null,
      residentDue: dues.get(record.id) ?? null,
      recovery: recoveries.get(record.id) ?? null,
    }),
  )

  const { summary, filterOptions } = await getSummaryAndOptions(locationId, dues)
  return {
    records,
    pagination: {
      total: count,
      page: query.page,
      limit: query.limit,
      totalPages: Math.max(1, Math.ceil(count / query.limit)),
    },
    summary,
    filterOptions,
  }
}

/** Every record matching the filters (for the export). */
export async function listAllVendorPayments(locationId: string, query: VendorPaymentListQuery) {
  const { where, dues } = await filtersAndDues(locationId, query)
  const ids = await VendorPayment.findAll({
    where,
    attributes: ['id'],
    include: [
      { model: Resident, as: 'resident', attributes: [], required: false },
      {
        model: User,
        as: 'createdByUser',
        attributes: [],
        required: false,
        include: [{ model: UserDetail, as: 'profile', attributes: [], required: false }],
      },
    ],
    order: buildOrder(query.sortBy, query.sortOrder),
    subQuery: false,
  })
  const order = ids.map((row) => row.id)
  if (!order.length) return { records: [], dues }
  const loaded = await VendorPayment.findAll({
    where: { id: { [Op.in]: order } },
    include: fullInclude,
    order: fullOrder,
  })
  const position = new Map(order.map((id, index) => [id, index]))
  const records = loaded.sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0))
  return { records, dues }
}

export async function getVendorPayment(locationId: string, id: string) {
  const record = await VendorPayment.findOne({
    where: { id, locationId, isDeleted: false },
    include: fullInclude,
    order: fullOrder,
  })
  if (!record) throw new HttpError(404, 'Vendor payment record not found')
  const [invoiced, recoveries] = [await invoicedRecordIds([record]), await recoveriesOf([record])]
  return Object.assign(record.toJSON(), {
    invoiced: invoiced.has(record.id),
    recovery: recoveries.get(record.id) ?? null,
    residentDue: (await residentDuesOf({ id })).get(id) ?? null,
  })
}

/**
 * Which of these expenses are on a resident's invoice. An expense is billed from its own record; one mirrored
 * from an older petty cash entry is billed through that entry.
 */
async function invoicedRecordIds(records: VendorPayment[], transaction?: Transaction): Promise<Set<string>> {
  const billed = records.filter((r) => r.residentId)
  const mirrors = billed.filter((r) => r.sourceType === VendorPaymentSourceType.PETTY_CASH)
  const groups = mirrors.map((r) => r.allocationGroupId).filter((v): v is string => !!v)
  const groupRows = groups.length
    ? await PettyCash.findAll({
        where: { allocationGroupId: { [Op.in]: groups } },
        attributes: ['id', 'allocationGroupId'],
        ...(transaction ? { transaction } : {}),
      })
    : []
  const own = await invoicedSourceIds(
    ServiceType.VENDOR_EXPENSE,
    billed.map((r) => r.id),
    transaction,
  )
  const entries = await invoicedSourceIds(
    ServiceType.LOCATION_PETTY_CASH,
    [...mirrors.map((r) => r.pettyCashId).filter((v): v is string => !!v), ...groupRows.map((r) => r.id)],
    transaction,
  )
  return new Set(
    billed
      .filter(
        (r) =>
          own.has(r.id) ||
          (r.pettyCashId && entries.has(r.pettyCashId)) ||
          groupRows.some((row) => row.allocationGroupId === r.allocationGroupId && entries.has(row.id)),
      )
      .map((r) => r.id),
  )
}

/** What the expense form offers: the property's registered vendors and its residents. */
export async function getFormOptions(locationId: string) {
  const links = await InventoryVendorLocation.findAll({ where: { locationId }, attributes: ['vendorId'] })
  const [vendors, residents] = await Promise.all([
    links.length
      ? InventoryVendor.findAll({
          where: { id: { [Op.in]: links.map((l) => l.vendorId) }, isDeleted: false, isActive: true },
          attributes: ['id', 'name', 'phone', 'email'],
          order: [['name', 'ASC']],
        })
      : [],
    Resident.findAll({
      where: { locId: locationId, isDeleted: false },
      attributes: ['id', 'firstName', 'lastName'],
      order: [
        ['firstName', 'ASC'],
        ['lastName', 'ASC'],
      ],
    }),
  ])
  return {
    vendors: vendors.map((v) => ({ id: v.id, name: v.name, phone: v.phone, email: v.email })),
    residents: residents.map((r) => ({ id: r.id, name: `${r.firstName} ${r.lastName ?? ''}`.trim() })),
  }
}

// ── Checks shared by create and update ───────────────────────────────────────

const VENDOR_NEEDED = 'Enter who is owed: a vendor is needed until the expense is fully paid'

async function resolveVendor(
  locationId: string,
  input: {
    supplierId?: string | null | undefined
    vendorName?: string | undefined
    vendorPhone?: string | undefined
    vendorEmail?: string | undefined
    vendorAddress?: string | undefined
  },
  /** Someone is still owed money, so it has to be clear who. A paid expense may go without. */
  required: boolean,
  transaction: Transaction,
) {
  let vendorName = input.vendorName?.trim() ?? ''
  if (isNoVendorName(vendorName)) vendorName = ''
  let vendorPhone = clean(input.vendorPhone)
  let vendorEmail = clean(input.vendorEmail)
  let vendorAddress = clean(input.vendorAddress)
  const supplierId = input.supplierId || null

  if (supplierId) {
    const vendor = await InventoryVendor.findOne({ where: { id: supplierId, isDeleted: false }, transaction })
    const linked =
      vendor && (await InventoryVendorLocation.count({ where: { vendorId: supplierId, locationId }, transaction }))
    if (!vendor || !linked) throw new HttpError(400, 'Selected vendor is not available at this property')
    vendorName = vendorName || vendor.name
    vendorPhone = vendorPhone || vendor.phone || null
    vendorEmail = vendorEmail || vendor.email || null
    vendorAddress = vendorAddress || vendor.address || null
  }
  if (!vendorName && required) throw new HttpError(400, VENDOR_NEEDED)
  return {
    supplierId,
    vendorName: vendorName || NO_VENDOR_NAME,
    vendorPhone,
    vendorEmail,
    vendorAddress,
    vendorType: supplierId ? VendorType.REGISTERED : VendorType.DIRECT,
  }
}

async function assertResidentAtProperty(
  locationId: string,
  residentId: string | null | undefined,
  transaction: Transaction,
) {
  if (!residentId) return
  const found = await Resident.count({ where: { id: residentId, locId: locationId }, transaction })
  if (!found) throw new HttpError(400, 'Selected resident does not belong to this property')
}

const paidOrderFields = (status: VendorPaymentStatus, paid: number, payable: number, explicitPaid: boolean) => {
  if (status === VendorPaymentStatus.PAID && !explicitPaid && paid === 0) return payable
  if (status === VendorPaymentStatus.UNPAID && !explicitPaid) return 0
  return paid
}

export function historyEntry(
  actor: Actor,
  entry: Omit<VendorPaymentHistoryEntry, 'id' | 'at' | 'updatedBy' | 'updatedByName' | 'source'>,
): VendorPaymentHistoryEntry {
  return {
    id: `hist-${randomUUID()}`,
    at: formatHistoryTimestamp(),
    updatedBy: actor.id,
    updatedByName: actor.name,
    source: 'VENDOR_PAYMENT',
    ...entry,
  }
}

/** A petty cash row leaves its vendor empty when there was none. */
const namedVendor = (name: string) => (isNoVendorName(name) ? null : name)

const docRows = (vendorPaymentId: string, docs: UploadedDocument[], userId: string | null) =>
  docs.map((doc) => ({
    vendorPaymentId,
    documentType: doc.documentType,
    documentName: doc.documentName,
    fileUrl: doc.fileUrl,
    mimeType: doc.mimeType,
    fileSize: doc.fileSize,
    uploadedBy: userId,
    createdBy: userId,
    updatedBy: userId,
  }))

// ── Create ────────────────────────────────────────────────────────────────────

export async function createVendorPayment(
  locationId: string,
  input: CreateVendorPaymentInput,
  docs: UploadedDocument[],
  actor: Actor,
  /** Set when an approved expense request is being recorded: the budget check is skipped. */
  bypass?: ApprovalBypass,
) {
  const userId = actor.id

  const id = await withPaymentNumberRetry(() =>
    sequelize.transaction(readCommitted, async (transaction) => {
      const status = input.paymentStatus ?? VendorPaymentStatus.UNPAID
      const vendor = await resolveVendor(locationId, input, status !== VendorPaymentStatus.PAID, transaction)
      await assertResidentAtProperty(locationId, input.residentId, transaction)

      const lines = normalizeLineItems(input.lineItems, input.particulars)
      const totalPayable = lines.length ? sumLines(lines) : Math.max(0, input.payableAmount ?? 0)
      const lineItems = lines.length
        ? lines
        : [
            {
              itemName: input.particulars,
              billNumber: clean(input.billNumber),
              quantity: 1,
              unitPrice: totalPayable,
              payableAmount: totalPayable,
              notes: null,
            },
          ]

      const paidAmount = Math.max(
        0,
        paidOrderFields(status, parseNum(input.paidAmount), totalPayable, input.paidAmount !== undefined),
      )
      if (totalPayable > 0 && paidAmount > totalPayable + 0.01) {
        throw new HttpError(
          400,
          `Paid amount ₹${paidAmount.toFixed(2)} cannot exceed the payable amount ₹${totalPayable.toFixed(2)}`,
        )
      }

      const paymentMode = normalizeVendorPaymentMode(input.paymentMode)
      const fundingSource = input.fundingSource ?? VendorFundingSource.BANK_EXTERNAL
      const paymentDate = input.paymentDate ? new Date(input.paymentDate) : paidAmount > 0 ? new Date() : null
      const fromPettyCash = fundingSource === VendorFundingSource.PETTY_CASH && paidAmount > 0

      const plan = await resolveCategoryPlan({
        locationId,
        categoryId: input.categoryId,
        categoryName: input.categoryName,
        categoryIds: input.categoryIds,
        categoryDistributions: input.categoryDistributions,
        totalAmount: paidAmount,
        required: paidAmount > 0,
        transaction,
      })
      if (paidAmount > 0) {
        const takesCash = fromPettyCash && isCashOrUpiMode(paymentMode)
        await checkSpend({ locationId, userId, bypass, transaction, takesCash, splits: plan.splits })
      }

      // A charge needs a resident to bill it to.
      const residentCharge =
        !input.residentId || input.residentCharge === undefined || input.residentCharge === ''
          ? null
          : parseNum(input.residentCharge)
      const referenceNumber = clean(input.referenceNumber)
      const bankName = clean(input.bankName)

      const history: VendorPaymentHistoryEntry[] = []
      if (clean(input.newPaymentDescription)) {
        history.push(
          historyEntry(actor, {
            status,
            amountPaid: paidAmount,
            mode: paymentMode,
            bankName,
            referenceNumber,
            note: input.newPaymentDescription!.trim(),
          }),
        )
      } else if (paidAmount > 0) {
        history.push(
          historyEntry(actor, {
            status,
            amountPaid: paidAmount,
            mode: paymentMode,
            bankName,
            referenceNumber,
            note: `Recorded as ${status.replace(/_/g, ' ')} (${paymentMode ?? '—'}, ₹${paidAmount.toFixed(2)})`,
          }),
        )
      }

      let pettyCashId: string | null = null
      let allocationGroupId: string | null = null
      if (fromPettyCash) {
        const deducted = await createDeductEntries({
          locationId,
          date: paymentDate ?? new Date(input.expenseDate),
          paymentMode: mapToPettyCashPaymentMode(paymentMode),
          supplierId: vendor.supplierId,
          otherThanPOVendor: namedVendor(vendor.vendorName),
          referenceNumber,
          description: input.particulars,
          // The resident's charge is billed from this expense record, so its petty cash rows carry none.
          residentId: null,
          priceToResident: null,
          receiptUrl: docs[0]?.fileUrl ?? null,
          userId,
          splits: plan.splits.length
            ? plan.splits
            : [
                {
                  id: plan.singleCategoryId,
                  name: plan.joinedCategoryName || 'Vendor Payment',
                  percentage: null,
                  allocatedAmount: paidAmount,
                },
              ],
          transaction,
        })
        pettyCashId = deducted.allocationGroupId ? null : deducted.primaryId
        allocationGroupId = deducted.allocationGroupId
      }

      const acknowledgementChannel = input.acknowledgementChannel ?? VendorAcknowledgementChannel.NOT_SHARED
      const record = await VendorPayment.create(
        {
          locationId,
          paymentNumber: await generateVendorPaymentNumber(transaction),
          expenseDate: new Date(input.expenseDate),
          paymentDate,
          categoryId: plan.singleCategoryId,
          categoryName: plan.joinedCategoryName || 'Uncategorized',
          vendorType: vendor.vendorType,
          supplierId: vendor.supplierId,
          vendorName: vendor.vendorName,
          vendorPhone: vendor.vendorPhone,
          vendorEmail: vendor.vendorEmail,
          vendorAddress: vendor.vendorAddress,
          residentId: input.residentId || null,
          residentCharge,
          particulars: input.particulars,
          transactionDetails: clean(input.transactionDetails) ?? 'Direct Vendor Expense',
          billNumber: clean(input.billNumber),
          payableAmount: totalPayable,
          paidAmount,
          paymentMode,
          fundingSource,
          paymentStatus: status,
          bankName,
          referenceNumber,
          remarks: clean(input.remarks),
          paymentHistory: history,
          acknowledgementChannel,
          acknowledgementSentAt:
            acknowledgementChannel === VendorAcknowledgementChannel.MANUAL ||
            acknowledgementChannel === VendorAcknowledgementChannel.OTHER
              ? new Date()
              : null,
          acknowledgementNotes: clean(input.acknowledgementNotes),
          sourceType: VendorPaymentSourceType.MANUAL,
          pettyCashId,
          allocationGroupId,
          createdBy: userId,
          updatedBy: userId,
        },
        { transaction },
      )

      await VendorPaymentLineItem.bulkCreate(
        lineItems.map((line, index) => ({
          vendorPaymentId: record.id,
          itemName: line.itemName,
          billNumber: line.billNumber,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          payableAmount: line.payableAmount,
          paidAmount: totalPayable > 0 ? round2((paidAmount * line.payableAmount) / totalPayable) : 0,
          notes: line.notes,
          sortOrder: index,
          createdBy: userId,
          updatedBy: userId,
        })),
        { transaction },
      )
      if (docs.length) await VendorPaymentDocument.bulkCreate(docRows(record.id, docs, userId), { transaction })

      if (bypass)
        await bypass.onCreated(transaction, { entityType: ExpenseSourceType.VENDOR_PAYMENT, entityId: record.id })
      return record.id
    }),
  )

  return getVendorPayment(locationId, id)
}

/** An expense whose resident charge is on a resident's invoice can no longer change that charge or be deleted. */
async function assertNotInvoiced(record: VendorPayment, transaction: Transaction): Promise<void> {
  if ((await invoicedRecordIds([record], transaction)).size > 0) {
    throw new HttpError(409, 'This expense is already on a resident invoice and can no longer be changed')
  }
}

// ── Update ────────────────────────────────────────────────────────────────────

export async function updateVendorPayment(
  locationId: string,
  id: string,
  input: UpdateVendorPaymentInput,
  docs: UploadedDocument[],
  actor: Actor,
) {
  const userId = actor.id

  await sequelize.transaction(readCommitted, async (transaction) => {
    // Locked: a payment of this bill (billPayment.service) may be running.
    const existing = await VendorPayment.findOne({
      where: { id, locationId, isDeleted: false },
      lock: transaction.LOCK.UPDATE,
      transaction,
    })
    if (!existing) throw new HttpError(404, 'Vendor payment record not found')

    if (existing.sourceType === VendorPaymentSourceType.TICKET) {
      throw new HttpError(400, 'This record comes from an outsourced ticket. Change it from the ticket.')
    }
    if (existing.sourceType === VendorPaymentSourceType.PO || existing.sourceType === VendorPaymentSourceType.ASSET) {
      const touchesMoney =
        input.lineItems?.length ||
        input.payableAmount !== undefined ||
        input.paidAmount !== undefined ||
        input.paymentStatus !== undefined ||
        input.supplierId !== undefined ||
        input.vendorName !== undefined ||
        input.fundingSource !== undefined
      if (touchesMoney) {
        throw new HttpError(
          400,
          existing.sourceType === VendorPaymentSourceType.ASSET
            ? 'This record comes from an asset service. Its amounts follow the service cost; record payments with Pay.'
            : 'This record comes from a purchase order. Its amounts follow the order; record payments with Pay.',
        )
      }
    }

    // Vendor and resident are only re-checked when they change.
    const nextStatus = input.paymentStatus ?? existing.paymentStatus
    const vendorNeeded = nextStatus !== VendorPaymentStatus.PAID
    let vendor: Awaited<ReturnType<typeof resolveVendor>> | null = null
    if (input.supplierId !== undefined || input.vendorName !== undefined) {
      // Another registered vendor brings their own details; the old ones do not stay behind.
      const other = !!input.supplierId && input.supplierId !== existing.supplierId
      const kept = (value: string | null) => (other ? undefined : (value ?? undefined))
      vendor = await resolveVendor(
        locationId,
        {
          supplierId: input.supplierId !== undefined ? input.supplierId : existing.supplierId,
          vendorName: input.vendorName ?? kept(existing.vendorName),
          vendorPhone: input.vendorPhone ?? kept(existing.vendorPhone),
          vendorEmail: input.vendorEmail ?? kept(existing.vendorEmail),
          vendorAddress: input.vendorAddress ?? kept(existing.vendorAddress),
        },
        vendorNeeded,
        transaction,
      )
    } else if (vendorNeeded && isNoVendorName(existing.vendorName)) {
      throw new HttpError(400, VENDOR_NEEDED)
    }
    if (input.residentId !== undefined && input.residentId !== existing.residentId) {
      await assertResidentAtProperty(locationId, input.residentId, transaction)
    }

    // Line items replace the old ones, and their total becomes the payable amount.
    let nextPayable =
      input.payableAmount !== undefined ? Math.max(0, input.payableAmount) : parseNum(existing.payableAmount)
    const lines = normalizeLineItems(input.lineItems, input.particulars ?? existing.particulars)
    if (input.lineItems && lines.length) {
      nextPayable = sumLines(lines)
      await VendorPaymentLineItem.destroy({ where: { vendorPaymentId: existing.id }, transaction })
      await VendorPaymentLineItem.bulkCreate(
        lines.map((line, index) => ({
          vendorPaymentId: existing.id,
          itemName: line.itemName,
          billNumber: line.billNumber,
          poId: existing.poId,
          poNumber: existing.poNumber,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          payableAmount: line.payableAmount,
          paidAmount: 0,
          notes: line.notes,
          sortOrder: index,
          createdBy: existing.createdBy,
          updatedBy: userId,
        })),
        { transaction },
      )
    }

    const prevPaid = parseNum(existing.paidAmount)
    const paidRows = await pettyCashRowsOf(existing, transaction)
    // Paid in one go: a change to the money replaces that payment instead of adding to it.
    const correcting = isPaidInOneGo(existing, paidRows)
    // Without an explicit amount, "Paid" settles the whole bill and "Unpaid" clears it.
    const settledPaid = Math.max(
      0,
      input.paidAmount !== undefined
        ? parseNum(input.paidAmount)
        : nextStatus === VendorPaymentStatus.PAID
          ? nextPayable
          : nextStatus === VendorPaymentStatus.UNPAID
            ? 0
            : prevPaid,
    )

    if (nextPayable > 0 && settledPaid > nextPayable + 0.01) {
      throw new HttpError(
        400,
        `Total paid ₹${settledPaid.toFixed(2)} cannot exceed the payable amount ₹${nextPayable.toFixed(2)}`,
      )
    }
    if (
      !correcting &&
      prevPaid > 0 &&
      settledPaid < prevPaid - 0.01 &&
      (existing.poId || existing.pettyCashId || existing.allocationGroupId)
    ) {
      throw new HttpError(
        400,
        `Total paid ₹${settledPaid.toFixed(2)} cannot be less than the ₹${prevPaid.toFixed(2)} already recorded against petty cash or a purchase order`,
      )
    }

    const nextMode =
      input.paymentMode !== undefined ? normalizeVendorPaymentMode(input.paymentMode) : existing.paymentMode
    const nextFunding = input.fundingSource ?? existing.fundingSource
    const delta = round2(settledPaid - prevPaid)
    const deductNow = !correcting && delta > 0 && nextFunding === VendorFundingSource.PETTY_CASH

    const categoryChanged =
      input.categoryIds.length > 0 ||
      input.categoryDistributions.length > 0 ||
      // Sending the category it already has changes nothing.
      (input.categoryId ? input.categoryId !== existing.categoryId : input.categoryId !== undefined) ||
      input.categoryName !== undefined

    let nextCategoryId = existing.categoryId
    let nextCategoryName = existing.categoryName
    let splits: DeductSplit[] = correcting ? sameSplits(existing, paidRows, settledPaid) : []
    if (correcting && !categoryChanged && delta > 0 && splits.some((s) => !s.id)) {
      throw new HttpError(400, 'Choose the department and category this payment belongs to')
    }
    if (categoryChanged || (!correcting && delta > 0)) {
      const plan = await resolveCategoryPlan({
        locationId,
        categoryId: input.categoryId !== undefined ? input.categoryId : existing.categoryId,
        categoryName:
          input.categoryName !== undefined
            ? input.categoryName
            : input.categoryIds.length === 0 && !existing.categoryId
              ? existing.categoryName
              : undefined,
        categoryIds: input.categoryIds,
        categoryDistributions: input.categoryDistributions,
        totalAmount: correcting ? settledPaid : Math.max(0, delta),
        required: correcting ? settledPaid > 0 : delta > 0,
        transaction,
      })
      if (categoryChanged) {
        nextCategoryId = plan.singleCategoryId
        nextCategoryName = plan.joinedCategoryName || existing.categoryName
      }
      splits = plan.splits
    }

    const nextPaymentDate =
      input.paymentDate !== undefined
        ? input.paymentDate
          ? new Date(input.paymentDate)
          : null
        : settledPaid > prevPaid && !existing.paymentDate
          ? new Date()
          : existing.paymentDate

    const nextReference = input.referenceNumber !== undefined ? clean(input.referenceNumber) : existing.referenceNumber
    const nextBank = input.bankName !== undefined ? clean(input.bankName) : existing.bankName
    const nextResidentId = input.residentId !== undefined ? input.residentId || null : existing.residentId
    const requestedCharge =
      input.residentCharge !== undefined
        ? input.residentCharge === ''
          ? null
          : parseNum(input.residentCharge)
        : existing.residentCharge
    // A charge needs a resident to bill it to; taking the resident off takes the charge with it.
    const nextResidentCharge = nextResidentId ? requestedCharge : null

    // Once the charge is on a resident's invoice, who it is billed to, how much and when stay as invoiced.
    if (
      nextResidentId !== existing.residentId ||
      (nextResidentCharge === null ? null : parseNum(nextResidentCharge)) !==
        (existing.residentCharge === null ? null : parseNum(existing.residentCharge)) ||
      (input.expenseDate && new Date(input.expenseDate).getTime() !== new Date(existing.expenseDate).getTime())
    ) {
      await assertNotInvoiced(existing, transaction)
    }

    // Paying more can't be used to get around the approval check: an increase that breaks the department's
    // limit is refused here, like a new expense of the extra amount.
    if (!correcting && delta > 0) {
      await enforceEdit({
        locationId,
        userId,
        transaction,
        previous: [],
        next: await itemsFromCategorySplits(splits, transaction),
      })
      if (deductNow && isCashOrUpiMode(nextMode)) await assertCashCovers(locationId, splits, transaction)
    }

    // New money from petty cash: write the ledger rows.
    let nextPettyCashId = existing.pettyCashId
    let nextAllocationGroupId = existing.allocationGroupId
    const dayOf = (date: Date | null) => (date ? new Date(date).toISOString().slice(0, 10) : '')
    const paymentChanged =
      Math.abs(delta) > 0.001 ||
      categoryChanged ||
      nextFunding !== existing.fundingSource ||
      nextMode !== existing.paymentMode ||
      dayOf(nextPaymentDate) !== dayOf(existing.paymentDate)
    const corrected = correcting && paymentChanged
    if (corrected) {
      // With no price of its own, an older entry bills the resident what was spent.
      if (existing.sourceType === VendorPaymentSourceType.PETTY_CASH) await assertNotInvoiced(existing, transaction)
      const moved = await correctPayment(
        existing,
        paidRows,
        {
          splits,
          fundingSource: nextFunding,
          mode: mapToPettyCashPaymentMode(nextMode),
          date: nextPaymentDate ?? new Date(input.expenseDate ?? existing.expenseDate),
          supplierId: vendor ? vendor.supplierId : existing.supplierId,
          vendorName: namedVendor(vendor ? vendor.vendorName : existing.vendorName),
          referenceNumber: nextReference,
          description: input.particulars || existing.particulars,
        },
        userId,
        transaction,
      )
      nextPettyCashId = moved.pettyCashId
      nextAllocationGroupId = moved.allocationGroupId
    }
    if (deductNow) {
      const moved = await addPettyCashPayment(
        existing,
        {
          date: nextPaymentDate ?? new Date(),
          paymentMode: mapToPettyCashPaymentMode(nextMode),
          supplierId: vendor ? vendor.supplierId : existing.supplierId,
          vendorName: namedVendor(vendor ? vendor.vendorName : existing.vendorName),
          referenceNumber: nextReference,
          description:
            clean(input.newPaymentDescription) ?? input.particulars ?? existing.particulars ?? 'Vendor Payment',
          receiptUrl: docs[0]?.fileUrl ?? null,
          splits,
        },
        userId,
        transaction,
      )
      nextPettyCashId = moved.pettyCashId
      nextAllocationGroupId = moved.allocationGroupId
    }

    const history: VendorPaymentHistoryEntry[] = Array.isArray(existing.paymentHistory)
      ? [...existing.paymentHistory]
      : []
    if (clean(input.newPaymentDescription)) {
      history.push(
        historyEntry(actor, {
          status: nextStatus,
          amountPaid: delta > 0 ? delta : settledPaid,
          mode: nextMode,
          bankName: nextBank,
          referenceNumber: nextReference,
          note: input.newPaymentDescription!.trim(),
        }),
      )
    } else if (corrected) {
      history.push(
        historyEntry(actor, {
          status: nextStatus,
          amountPaid: settledPaid,
          mode: nextMode,
          bankName: nextBank,
          referenceNumber: nextReference,
          note: `Payment corrected (was ₹${prevPaid.toFixed(2)}, now ₹${settledPaid.toFixed(2)})`,
        }),
      )
    } else if (existing.paymentStatus !== nextStatus || Math.abs(settledPaid - prevPaid) > 0.01) {
      history.push(
        historyEntry(actor, {
          status: nextStatus,
          amountPaid: settledPaid,
          mode: nextMode,
          bankName: nextBank,
          referenceNumber: nextReference,
          note: `Status updated from ${existing.paymentStatus.replace(/_/g, ' ')} to ${nextStatus.replace(/_/g, ' ')} (total paid: ₹${settledPaid.toFixed(2)})`,
        }),
      )
    }

    if (input.removedDocIds?.length) {
      await VendorPaymentDocument.update(
        { isDeleted: true, updatedBy: userId },
        { where: { vendorPaymentId: existing.id, id: { [Op.in]: input.removedDocIds } }, transaction },
      )
    }
    if (docs.length) await VendorPaymentDocument.bulkCreate(docRows(existing.id, docs, userId), { transaction })

    let ackChannel = existing.acknowledgementChannel
    let ackSentAt = existing.acknowledgementSentAt
    if (input.acknowledgementChannel) {
      ackChannel = input.acknowledgementChannel
      ackSentAt =
        ackChannel === VendorAcknowledgementChannel.NOT_SHARED ? null : existing.acknowledgementSentAt || new Date()
    }

    await existing.update(
      {
        ...(input.expenseDate && { expenseDate: new Date(input.expenseDate) }),
        paymentDate: nextPaymentDate,
        categoryId: nextCategoryId,
        categoryName: nextCategoryName,
        ...(vendor && {
          vendorType: vendor.vendorType,
          supplierId: vendor.supplierId,
          vendorName: vendor.vendorName,
          vendorPhone: vendor.vendorPhone,
          vendorEmail: vendor.vendorEmail,
          vendorAddress: vendor.vendorAddress,
        }),
        residentId: nextResidentId,
        residentCharge: nextResidentCharge,
        ...(input.particulars && { particulars: input.particulars }),
        ...(input.transactionDetails !== undefined && { transactionDetails: clean(input.transactionDetails) }),
        ...(input.billNumber !== undefined && { billNumber: clean(input.billNumber) }),
        payableAmount: nextPayable,
        paidAmount: settledPaid,
        paymentMode: nextMode,
        fundingSource: nextFunding,
        paymentStatus: nextStatus,
        bankName: nextBank,
        referenceNumber: nextReference,
        ...(input.remarks !== undefined && { remarks: clean(input.remarks) }),
        paymentHistory: history,
        acknowledgementChannel: ackChannel,
        acknowledgementSentAt: ackSentAt,
        ...(input.acknowledgementNotes !== undefined && { acknowledgementNotes: clean(input.acknowledgementNotes) }),
        pettyCashId: nextPettyCashId,
        allocationGroupId: nextAllocationGroupId,
        updatedBy: userId,
      },
      { transaction },
    )

    // A change of narration, vendor or reference also corrects the petty cash row(s) behind it. A record mirrored
    // from an older petty cash entry shares that entry's date and resident; an expense's own rows keep the day
    // they were paid and carry no resident, or the resident would be billed twice.
    const ledgerFilter = nextAllocationGroupId
      ? { allocationGroupId: nextAllocationGroupId }
      : nextPettyCashId
        ? { id: nextPettyCashId }
        : null
    const mirrored = existing.sourceType === VendorPaymentSourceType.PETTY_CASH
    if (ledgerFilter) {
      await PettyCash.update(
        {
          ...(input.particulars && { description: input.particulars }),
          ...(input.referenceNumber !== undefined && { referenceNumber: nextReference }),
          ...(vendor && {
            supplierId: vendor.supplierId,
            otherThanPOVendor: vendor.supplierId ? null : namedVendor(vendor.vendorName),
          }),
          ...(mirrored && input.expenseDate && { date: new Date(input.expenseDate) }),
          ...(mirrored && input.residentId !== undefined && { residentId: nextResidentId }),
          updatedBy: userId,
        },
        { where: { ...ledgerFilter, locationId, isDeleted: false }, transaction },
      )
    }
    if (mirrored && (input.residentCharge !== undefined || input.residentId !== undefined)) {
      // An entry with a resident and no price is billed at cost, so "bill nothing" is a price of 0.
      const live = await pettyCashRowsOf(existing, transaction)
      const prices = nextResidentId
        ? allocateProportionally(
            parseNum(nextResidentCharge ?? 0),
            live.map((row) => Number(row.amount)),
          )
        : null
      for (const [i, row] of live.entries()) {
        await row.update({ priceToResident: prices ? (prices[i] ?? 0) : null }, { transaction })
      }
    }
    // What the resident already paid for it follows the money: another category, more paid, or the bank after all.
    await settleExpenseRecovery(existing, userId, transaction)
  })

  return getVendorPayment(locationId, id)
}

// ── Delete & documents ───────────────────────────────────────────────────────

/** Soft delete. The petty cash rows it was paid from go too, unless another payment still points at them. */
export async function deleteVendorPayment(locationId: string, id: string, reason: string, userId: string | null) {
  await sequelize.transaction(async (transaction) => {
    const record = await VendorPayment.findOne({ where: { id, locationId, isDeleted: false }, transaction })
    if (!record) throw new HttpError(404, 'Vendor payment record not found')
    if (record.sourceType === VendorPaymentSourceType.PO) {
      throw new HttpError(
        400,
        'This record comes from a purchase order. Cancel the order, or void its payments, instead.',
      )
    }
    if (record.sourceType === VendorPaymentSourceType.ASSET) {
      throw new HttpError(400, 'This record comes from an asset service. Void its payments instead.')
    }
    if (record.sourceType === VendorPaymentSourceType.TICKET) {
      throw new HttpError(400, 'This record comes from an outsourced ticket. Void its payments on the ticket instead.')
    }
    await assertNotInvoiced(record, transaction)

    await record.update(
      { isDeleted: true, deletedBy: userId, deletionReason: reason, updatedBy: userId },
      { transaction },
    )

    if (record.pettyCashId || record.allocationGroupId) {
      const siblings: WhereOptions<VendorPaymentAttributes>[] = []
      if (record.allocationGroupId) siblings.push({ allocationGroupId: record.allocationGroupId })
      if (record.pettyCashId) siblings.push({ pettyCashId: record.pettyCashId })
      const others = await VendorPayment.count({
        where: { locationId, isDeleted: false, id: { [Op.ne]: record.id }, [Op.or]: siblings },
        transaction,
      })
      if (others === 0) {
        const pettyCashWhere: WhereOptions<PettyCashAttributes> = record.allocationGroupId
          ? { locationId, isDeleted: false, allocationGroupId: record.allocationGroupId }
          : { locationId, isDeleted: false, id: record.pettyCashId! }
        await PettyCash.update(
          { isDeleted: true, deletedBy: userId, deletionReason: reason, updatedBy: userId },
          { where: pettyCashWhere, transaction },
        )
      }
    }
  })
}

export async function addDocuments(locationId: string, id: string, docs: UploadedDocument[], userId: string | null) {
  const record = await VendorPayment.findOne({ where: { id, locationId, isDeleted: false } })
  if (!record) throw new HttpError(404, 'Vendor payment record not found')
  return VendorPaymentDocument.bulkCreate(docRows(record.id, docs, userId))
}

export async function removeDocument(locationId: string, id: string, docId: string, userId: string | null) {
  const record = await VendorPayment.findOne({ where: { id, locationId, isDeleted: false } })
  if (!record) throw new HttpError(404, 'Vendor payment record not found')
  const doc = await VendorPaymentDocument.findOne({
    where: { id: docId, vendorPaymentId: record.id, isDeleted: false },
  })
  if (!doc) throw new HttpError(404, 'Document not found')
  await doc.update({ isDeleted: true, updatedBy: userId })
  return doc
}
