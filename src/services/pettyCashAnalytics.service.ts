import { QueryTypes } from 'sequelize'
import sequelize from '../config/db/index.js'
import { Department } from '../models/department.model.js'
import {
  attributeReceipts,
  buildAnalytics,
  departmentByFlow,
  sumMoneyRows,
  type AllocationInput,
  type CarryLinkInput,
  type InvoiceLineInput,
  type MoneyRow,
  type ReceiptInput,
} from './pettyCashAnalytics.js'

export interface AnalyticsQuery {
  startDate?: string | undefined
  endDate?: string | undefined
  /** A department id, or 'general'. */
  departmentId?: string | undefined
}

const toNumber = (value: unknown): number => {
  const parsed = parseFloat(String(value ?? 0))
  return Number.isFinite(parsed) ? parsed : 0
}

/** The date range as the SQL sees it; a date-only end date means the whole day. */
function dateRange(query: AnalyticsQuery) {
  const start = query.startDate ? new Date(query.startDate) : null
  let end: Date | null = null
  if (query.endDate) {
    end = new Date(query.endDate)
    if (query.endDate.length <= 10) end.setUTCHours(23, 59, 59, 999)
  }
  return { start, end }
}

const rangeSql = (column: string, range: ReturnType<typeof dateRange>) =>
  `${range.start ? ` AND ${column} >= :start` : ''}${range.end ? ` AND ${column} <= :end` : ''}`

const chunks = <T>(items: T[], size = 1000): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size))

const select = <T extends object>(sql: string, replacements: Record<string, unknown>) =>
  sequelize.query<T>(sql, { type: QueryTypes.SELECT, replacements })

/** Petty cash entries (not deleted) summed per month, department and type. */
async function loadPettyCash(locationId: string, range: ReturnType<typeof dateRange>) {
  const rows = await select<{ month: string; departmentId: string | null; type: string; amount: string }>(
    `SELECT DATE_FORMAT(\`date\`, '%Y-%m') AS month, departmentId, \`type\`, SUM(amount) AS amount
       FROM petty_cash
      WHERE locationId = :locationId AND isDeleted = 0${rangeSql('`date`', range)}
      GROUP BY month, departmentId, \`type\``,
    { locationId, start: range.start, end: range.end },
  )
  const toRows = (type: string): MoneyRow[] =>
    rows
      .filter((row) => row.type === type)
      .map((row) => ({ month: row.month, departmentId: row.departmentId, amount: toNumber(row.amount) }))
  return { added: toRows('ADD'), expense: toRows('DEDUCT') }
}

/**
 * Vendor payments that own no petty cash rows (paid from the bank / elsewhere). The ones paid from
 * petty cash are already in the ledger as DEDUCT entries, so counting them here would double them.
 * The department is the one of the payment's category; a split or uncategorised payment is General.
 */
async function loadVendorExpense(locationId: string, range: ReturnType<typeof dateRange>): Promise<MoneyRow[]> {
  const rows = await select<{ month: string; departmentId: string | null; amount: string }>(
    `SELECT DATE_FORMAT(vp.expenseDate, '%Y-%m') AS month, c.departmentId AS departmentId, SUM(vp.paidAmount) AS amount
       FROM vendor_payments vp
       LEFT JOIN petty_cash_categories c ON c.id = vp.categoryId
      WHERE vp.locationId = :locationId AND vp.isDeleted = 0 AND vp.paidAmount > 0
        AND vp.pettyCashId IS NULL AND vp.allocationGroupId IS NULL${rangeSql('vp.expenseDate', range)}
      GROUP BY month, c.departmentId`,
    { locationId, start: range.start, end: range.end },
  )
  return rows.map((row) => ({ month: row.month, departmentId: row.departmentId, amount: toNumber(row.amount) }))
}

/** The money residents paid on this property's invoices, credited to the departments whose services it paid for. */
async function loadResidentPayments(
  locationId: string,
  range: ReturnType<typeof dateRange>,
  departmentOfFlow: Map<string, string>,
): Promise<MoneyRow[]> {
  const receiptRows = await select<{ id: string; invoiceId: string; month: string; amount: string }>(
    `SELECT r.id, r.invoiceId, DATE_FORMAT(r.createdAt, '%Y-%m') AS month, r.paidAmount AS amount
       FROM receipts r
       JOIN invoices i ON i.id = r.invoiceId AND i.propertyId = :locationId AND i.isDeleted = 0
      WHERE r.isDeleted = 0${rangeSql('r.createdAt', range)}`,
    { locationId, start: range.start, end: range.end },
  )
  if (receiptRows.length === 0) return []
  const receipts: ReceiptInput[] = receiptRows.map((r) => ({
    id: r.id,
    invoiceId: r.invoiceId,
    month: r.month,
    amount: toNumber(r.amount),
  }))

  const allocations: AllocationInput[] = []
  for (const ids of chunks(receipts.map((r) => r.id))) {
    const rows = await select<{ receiptId: string; invoiceId: string; amount: string }>(
      'SELECT receiptId, invoiceId, amount FROM receipt_allocations WHERE receiptId IN (:ids)',
      { ids },
    )
    allocations.push(
      ...rows.map((r) => ({ receiptId: r.receiptId, invoiceId: r.invoiceId, amount: toNumber(r.amount) })),
    )
  }

  const invoiceIds = [...new Set([...receipts.map((r) => r.invoiceId), ...allocations.map((a) => a.invoiceId)])]
  const links: CarryLinkInput[] = []
  const lines: InvoiceLineInput[] = []
  for (const ids of chunks(invoiceIds)) {
    links.push(
      ...(await select<CarryLinkInput>(
        'SELECT targetInvoiceId, sourceInvoiceId FROM carried_forward_invoices WHERE targetInvoiceId IN (:ids)',
        { ids },
      )),
    )
    const rows = await select<{ invoiceId: string; serviceType: string; total: string }>(
      'SELECT invoiceId, serviceType, total FROM services_invoice WHERE invoiceId IN (:ids) AND isDeleted = 0',
      { ids },
    )
    lines.push(...rows.map((r) => ({ invoiceId: r.invoiceId, serviceType: r.serviceType, total: toNumber(r.total) })))
  }

  return sumMoneyRows(
    attributeReceipts(receipts, allocations, links, lines).map((share) => ({
      month: share.month,
      departmentId: (share.flow && departmentOfFlow.get(share.flow)) || null,
      amount: share.amount,
    })),
  )
}

/**
 * Department analytics for a property: what was added to each department's budget, what it spent
 * and what residents paid for its services, plus the property totals and a month-by-month trend.
 */
export async function getAnalytics(locationId: string, query: AnalyticsQuery) {
  const range = dateRange(query)
  const departments = await Department.findAll({
    attributes: ['id', 'name', 'code', 'flowCode', 'isActive', 'createdAt'],
  })
  const names = new Map(departments.map((d) => [d.id, d.name]))
  const departmentOfFlow = departmentByFlow(departments.filter((d) => d.isActive))

  const [pettyCash, vendorExpense, residentAdded] = await Promise.all([
    loadPettyCash(locationId, range),
    loadVendorExpense(locationId, range),
    loadResidentPayments(locationId, range, departmentOfFlow),
  ])

  return buildAnalytics(
    { added: pettyCash.added, pettyCashExpense: pettyCash.expense, vendorExpense, residentAdded },
    names,
    query.departmentId,
  )
}
