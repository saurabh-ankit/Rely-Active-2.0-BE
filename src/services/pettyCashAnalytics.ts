import { ServiceType } from '../enums/billing.enum.js'
import { GENERAL_DEPARTMENT_KEY, GENERAL_DEPARTMENT_LABEL } from './pettyCashBalances.js'

const round2 = (value: number) => parseFloat(value.toFixed(2))

// ── Which department a billed service belongs to ──────────────────────────────

/**
 * The flow (departments.flowCode) a billed service is credited to. Anything not listed here
 * (rent, short stay, money held for a resident, …) is not a department's service and lands in General.
 * This is the one place to change when a service moves to another department.
 */
export const SERVICE_TYPE_FLOW: Partial<Record<ServiceType, string>> = {
  [ServiceType.FOOD_PACKAGE]: 'FNB',
  [ServiceType.FOOD_ORDER]: 'FNB',
  [ServiceType.EVENT_FEE]: 'EVT',
  [ServiceType.VENUE_BOOKING]: 'EVT',
  // Tickets: a Concierge one says so on its line (InvoiceLineInput.flow).
  [ServiceType.MAINTENANCE]: 'RNM',
  [ServiceType.DOCTOR_CONSULTATION]: 'MED',
  [ServiceType.LAB_TEST]: 'MED',
  [ServiceType.CARE_PACKAGE]: 'MED',
  [ServiceType.AMENITY_BOOKING]: 'CON',
  [ServiceType.ADDITIONAL_TASK]: 'CON',
  [ServiceType.INVENTORY_ITEM]: 'CON',
  [ServiceType.MISCELLANEOUS_AS_SERVICE]: 'CON',
  [ServiceType.MISCELLANEOUS_AT_BILLING]: 'CON',
}

/** Lines that only move an older balance or credit: their money is credited through the older invoice. */
export const PASS_THROUGH_SERVICE_TYPES: readonly string[] = [ServiceType.CARRY_FORWARD, ServiceType.CREDIT_FORWARD]

export const flowForServiceType = (serviceType: string): string | null =>
  SERVICE_TYPE_FLOW[serviceType as ServiceType] ?? null

/**
 * The flow codes in use, to find each flow's department: among the active departments of a flow, the
 * standard one (its code is the flow code) wins, else the oldest.
 */
export function departmentByFlow(
  departments: Array<{ id: string; code: string; flowCode: string | null; createdAt: Date | string }>,
): Map<string, string> {
  const best = new Map<string, (typeof departments)[number]>()
  for (const department of departments) {
    const flow = department.flowCode?.toUpperCase()
    if (!flow) continue
    const current = best.get(flow)
    const standard = department.code.toUpperCase() === flow
    const currentStandard = current ? current.code.toUpperCase() === flow : false
    const older = current ? new Date(department.createdAt).getTime() < new Date(current.createdAt).getTime() : true
    if (!current || (standard && !currentStandard) || (standard === currentStandard && older)) {
      best.set(flow, department)
    }
  }
  return new Map([...best].map(([flow, department]) => [flow, department.id]))
}

// ── What residents paid, by department ───────────────────────────────────────

export interface ReceiptInput {
  id: string
  /** The invoice the payment was made on. */
  invoiceId: string
  month: string
  amount: number
}

export interface AllocationInput {
  receiptId: string
  invoiceId: string
  amount: number
}

/** `sourceInvoiceId` was carried into `targetInvoiceId`. */
export interface CarryLinkInput {
  targetInvoiceId: string
  sourceInvoiceId: string
}

export interface InvoiceLineInput {
  invoiceId: string
  serviceType: string
  total: number
  /** The flow this line is credited to, when its service type alone does not tell. */
  flow?: string | undefined
  /** The department itself, for the charge of an expense: the one of its category. */
  departmentId?: string | undefined
}

export interface FlowShare {
  month: string
  /** The flow whose department is credited, or null for General. */
  flow: string | null
  /** The department, when the line names it. */
  departmentId?: string | undefined
  amount: number
}

/**
 * Splits every payment over the services it paid for.
 *
 * A receipt has an allocation row for its own invoice (the whole payment) and one for each older
 * invoice its payment reached through carried balances. What an invoice kept for itself is its
 * allocation minus what it passed on to the invoices carried into it; that is spread over its own
 * service lines by size. Carry-forward / credit lines carry no money of their own, and refund
 * (negative) lines do not take a share. An invoice with no such line credits General.
 */
export function attributeReceipts(
  receipts: ReceiptInput[],
  allocations: AllocationInput[],
  links: CarryLinkInput[],
  lines: InvoiceLineInput[],
): FlowShare[] {
  const linesByInvoice = new Map<string, InvoiceLineInput[]>()
  for (const line of lines) {
    if (PASS_THROUGH_SERVICE_TYPES.includes(line.serviceType) || !(line.total > 0)) continue
    const list = linesByInvoice.get(line.invoiceId) ?? []
    list.push(line)
    linesByInvoice.set(line.invoiceId, list)
  }
  const sourcesByTarget = new Map<string, string[]>()
  for (const link of links) {
    const list = sourcesByTarget.get(link.targetInvoiceId) ?? []
    list.push(link.sourceInvoiceId)
    sourcesByTarget.set(link.targetInvoiceId, list)
  }
  const allocationsByReceipt = new Map<string, Map<string, number>>()
  for (const allocation of allocations) {
    const byInvoice = allocationsByReceipt.get(allocation.receiptId) ?? new Map<string, number>()
    byInvoice.set(allocation.invoiceId, (byInvoice.get(allocation.invoiceId) ?? 0) + allocation.amount)
    allocationsByReceipt.set(allocation.receiptId, byInvoice)
  }

  const shares: FlowShare[] = []
  for (const receipt of receipts) {
    // Receipts from before allocations were kept: the whole payment belongs to the invoice it was made on.
    const byInvoice = allocationsByReceipt.get(receipt.id) ?? new Map([[receipt.invoiceId, receipt.amount]])
    for (const [invoiceId, allocated] of byInvoice) {
      const passedOn = (sourcesByTarget.get(invoiceId) ?? []).reduce((sum, id) => sum + (byInvoice.get(id) ?? 0), 0)
      const own = Math.max(0, allocated - passedOn)
      if (own <= 0) continue
      const invoiceLines = linesByInvoice.get(invoiceId) ?? []
      const weight = invoiceLines.reduce((sum, line) => sum + line.total, 0)
      if (weight <= 0) {
        shares.push({ month: receipt.month, flow: null, amount: own })
        continue
      }
      for (const line of invoiceLines) {
        shares.push({
          month: receipt.month,
          flow: line.flow ?? flowForServiceType(line.serviceType),
          ...(line.departmentId ? { departmentId: line.departmentId } : {}),
          amount: (own * line.total) / weight,
        })
      }
    }
  }
  return shares
}

// ── Putting the three measures together ──────────────────────────────────────

/** An amount of one measure in one month for one department (null = General). */
export interface MoneyRow {
  month: string
  departmentId: string | null
  amount: number
}

export interface AnalyticsSources {
  /** ADD entries of petty cash, without what residents' payments put back (that is in residentAdded). */
  added: MoneyRow[]
  /** DEDUCT entries of petty cash, whatever the payment mode. */
  pettyCashExpense: MoneyRow[]
  /** Vendor payments that are not already petty cash entries. */
  vendorExpense: MoneyRow[]
  /** What residents paid for the department's services. */
  residentAdded: MoneyRow[]
}

export interface DepartmentAnalytics {
  /** The department id, or 'general'. */
  key: string
  label: string
  added: number
  expense: number
  residentAdded: number
  /** added + residentAdded − expense */
  net: number
  expenseSplit: { pettyCash: number; vendor: number }
}

export interface TrendPoint {
  /** YYYY-MM */
  month: string
  added: number
  expense: number
  residentAdded: number
}

export interface AnalyticsResult {
  totals: { added: number; expense: number; residentAdded: number; net: number }
  departments: DepartmentAnalytics[]
  trend: TrendPoint[]
}

const keyOf = (departmentId: string | null) => departmentId ?? GENERAL_DEPARTMENT_KEY

/**
 * One row per department with its three measures, the property totals and a month-by-month trend.
 * `names` maps a department id to its name; `onlyDepartment` (an id or 'general') narrows everything to it.
 */
export function buildAnalytics(
  sources: AnalyticsSources,
  names: Map<string, string>,
  onlyDepartment?: string | null,
): AnalyticsResult {
  const keep = (row: MoneyRow) => !onlyDepartment || keyOf(row.departmentId) === onlyDepartment
  const departments = new Map<string, DepartmentAnalytics>()
  const trend = new Map<string, TrendPoint>()

  const department = (departmentId: string | null): DepartmentAnalytics => {
    const key = keyOf(departmentId)
    let found = departments.get(key)
    if (!found) {
      found = {
        key,
        label: (departmentId && names.get(departmentId)) || GENERAL_DEPARTMENT_LABEL,
        added: 0,
        expense: 0,
        residentAdded: 0,
        net: 0,
        expenseSplit: { pettyCash: 0, vendor: 0 },
      }
      departments.set(key, found)
    }
    return found
  }
  const month = (value: string): TrendPoint => {
    let found = trend.get(value)
    if (!found) {
      found = { month: value, added: 0, expense: 0, residentAdded: 0 }
      trend.set(value, found)
    }
    return found
  }

  for (const row of sources.added.filter(keep)) {
    department(row.departmentId).added += row.amount
    month(row.month).added += row.amount
  }
  for (const row of sources.residentAdded.filter(keep)) {
    department(row.departmentId).residentAdded += row.amount
    month(row.month).residentAdded += row.amount
  }
  for (const row of sources.pettyCashExpense.filter(keep)) {
    const target = department(row.departmentId)
    target.expense += row.amount
    target.expenseSplit.pettyCash += row.amount
    month(row.month).expense += row.amount
  }
  for (const row of sources.vendorExpense.filter(keep)) {
    const target = department(row.departmentId)
    target.expense += row.amount
    target.expenseSplit.vendor += row.amount
    month(row.month).expense += row.amount
  }

  const rows = [...departments.values()].map((item) => ({
    ...item,
    added: round2(item.added),
    expense: round2(item.expense),
    residentAdded: round2(item.residentAdded),
    net: round2(item.added + item.residentAdded - item.expense),
    expenseSplit: { pettyCash: round2(item.expenseSplit.pettyCash), vendor: round2(item.expenseSplit.vendor) },
  }))
  // Most money moved first, "General" last (like the sidebar).
  rows.sort(
    (a, b) =>
      Number(a.key === GENERAL_DEPARTMENT_KEY) - Number(b.key === GENERAL_DEPARTMENT_KEY) ||
      b.added + b.residentAdded + b.expense - (a.added + a.residentAdded + a.expense) ||
      a.label.localeCompare(b.label) ||
      a.key.localeCompare(b.key),
  )

  const totals = rows.reduce(
    (sum, item) => ({
      added: sum.added + item.added,
      expense: sum.expense + item.expense,
      residentAdded: sum.residentAdded + item.residentAdded,
    }),
    { added: 0, expense: 0, residentAdded: 0 },
  )
  return {
    totals: {
      added: round2(totals.added),
      expense: round2(totals.expense),
      residentAdded: round2(totals.residentAdded),
      net: round2(totals.added + totals.residentAdded - totals.expense),
    },
    departments: rows,
    trend: [...trend.values()]
      .sort((a, b) => a.month.localeCompare(b.month))
      .map((point) => ({
        month: point.month,
        added: round2(point.added),
        expense: round2(point.expense),
        residentAdded: round2(point.residentAdded),
      })),
  }
}

/** Sums rows that share a month and department (the receipts are split per service line first). */
export function sumMoneyRows(rows: MoneyRow[]): MoneyRow[] {
  const sums = new Map<string, MoneyRow>()
  for (const row of rows) {
    const key = `${row.month}|${row.departmentId ?? ''}`
    const found = sums.get(key)
    if (found) found.amount += row.amount
    else sums.set(key, { ...row })
  }
  return [...sums.values()]
}
