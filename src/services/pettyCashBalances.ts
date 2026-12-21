import { PettyCashType } from '../models/pettyCash.model.js'

const round2 = (value: number) => parseFloat(value.toFixed(2))

/** What the ledger query returns: the entries of one type / payment mode in one category, summed. */
export interface BalanceRow {
  type: string
  category: string | null
  departmentId: string | null
  paymentMode: string
  amount: number
  entries: number
}

export interface CategoryBalance {
  category: string
  departmentId: string | null
  departmentName: string | null
  totalAdded: number
  totalDeducted: number
  totalNonPettyCashRecorded: number
  balance: number
}

export interface DepartmentBalance {
  /** The department id, or 'general' for categories with no department. */
  key: string
  label: string
  /** Most money added first. */
  categories: CategoryBalance[]
  totalAdded: number
  totalDeducted: number
  balance: number
}

export const GENERAL_DEPARTMENT_KEY = 'general'
export const GENERAL_DEPARTMENT_LABEL = 'General'

/**
 * ADD raises the balance. DEDUCT lowers it only when paid in a mode that touches the physical petty cash
 * (`balanceModes`); other modes are recorded but leave the balance alone.
 */
export function totalsFromRows(rows: BalanceRow[], balanceModes: readonly string[]) {
  const totals = {
    totalEntries: 0,
    totalAddedEntries: 0,
    totalDeductedEntries: 0,
    totalAdded: 0,
    totalDeducted: 0,
    totalNonPettyCashRecorded: 0,
  }
  const byCategory = new Map<string, CategoryBalance>()

  for (const entry of rows) {
    const category = String(entry.category || 'Uncategorized')
    const key = `${entry.departmentId ?? ''}|${category}`
    const row = byCategory.get(key) ?? {
      category,
      departmentId: entry.departmentId ?? null,
      departmentName: null,
      totalAdded: 0,
      totalDeducted: 0,
      totalNonPettyCashRecorded: 0,
      balance: 0,
    }
    totals.totalEntries += entry.entries
    if (entry.type === PettyCashType.ADD) {
      totals.totalAddedEntries += entry.entries
      totals.totalAdded += entry.amount
      row.totalAdded += entry.amount
      row.balance += entry.amount
    } else {
      totals.totalDeductedEntries += entry.entries
      if (balanceModes.includes(entry.paymentMode)) {
        totals.totalDeducted += entry.amount
        row.totalDeducted += entry.amount
        row.balance -= entry.amount
      } else {
        totals.totalNonPettyCashRecorded += entry.amount
        row.totalNonPettyCashRecorded += entry.amount
      }
    }
    byCategory.set(key, row)
  }
  return { totals, categories: [...byCategory.values()] }
}

/**
 * The categories under their departments, each department with its own totals, in the order the
 * sidebar lists them: the departments that were given the most money first, "General" last.
 * `names` maps a department id to its name.
 */
export function groupByDepartment(categories: CategoryBalance[], names: Map<string, string>): DepartmentBalance[] {
  const groups = new Map<string, DepartmentBalance>()
  for (const item of categories) {
    const key = item.departmentId ?? GENERAL_DEPARTMENT_KEY
    const label = (item.departmentId && names.get(item.departmentId)) || GENERAL_DEPARTMENT_LABEL
    const group = groups.get(key) ?? { key, label, categories: [], totalAdded: 0, totalDeducted: 0, balance: 0 }
    group.categories.push({
      ...item,
      departmentName: item.departmentId ? (names.get(item.departmentId) ?? null) : null,
      totalAdded: round2(item.totalAdded),
      totalDeducted: round2(item.totalDeducted),
      totalNonPettyCashRecorded: round2(item.totalNonPettyCashRecorded),
      balance: round2(item.balance),
    })
    group.totalAdded += item.totalAdded
    group.totalDeducted += item.totalDeducted
    group.balance += item.balance
    groups.set(key, group)
  }
  return [...groups.values()]
    .map((group) => ({
      ...group,
      categories: [...group.categories].sort(
        (a, b) => b.totalAdded - a.totalAdded || a.category.localeCompare(b.category),
      ),
      totalAdded: round2(group.totalAdded),
      totalDeducted: round2(group.totalDeducted),
      balance: round2(group.balance),
    }))
    .sort(
      (a, b) =>
        Number(a.key === GENERAL_DEPARTMENT_KEY) - Number(b.key === GENERAL_DEPARTMENT_KEY) ||
        b.totalAdded - a.totalAdded ||
        a.label.localeCompare(b.label) ||
        a.key.localeCompare(b.key),
    )
}

export interface Page<T> {
  items: T[]
  pagination: { total: number; page: number; limit: number; totalPages: number; hasMore: boolean }
}

export function paginate<T>(all: T[], page: number, limit: number): Page<T> {
  const total = all.length
  const totalPages = Math.max(1, Math.ceil(total / limit))
  return {
    items: all.slice((page - 1) * limit, page * limit),
    pagination: { total, page, limit, totalPages, hasMore: page * limit < total },
  }
}
