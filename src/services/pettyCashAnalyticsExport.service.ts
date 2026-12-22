import ExcelJS from 'exceljs'
import { GENERAL_DEPARTMENT_KEY } from './pettyCashBalances.js'
import type { AnalyticsResult } from './pettyCashAnalytics.js'
import { sanitizeExcelCell } from './vendorPaymentExport.service.js'

const MONEY_FORMAT = '#,##0.00'
const round2 = (value: number) => Math.round(value * 100) / 100

const formatDay = (value: string): string => {
  const date = new Date(`${value.slice(0, 10)}T00:00:00Z`)
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

/** "All time", "01 Dec 2026 – 31 Dec 2026", "From 01 Dec 2026" or "Until 31 Dec 2026". */
export function periodLabel(startDate?: string, endDate?: string): string {
  if (startDate && endDate) return `${formatDay(startDate)} – ${formatDay(endDate)}`
  if (startDate) return `From ${formatDay(startDate)}`
  if (endDate) return `Until ${formatDay(endDate)}`
  return 'All time'
}

/** "2026-12" → "Dec 2026". */
const monthName = (month: string): string => {
  const date = new Date(`${month}-01T00:00:00Z`)
  return Number.isNaN(date.getTime())
    ? month
    : date.toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' })
}

/** What share of the funds is spent: a fraction, or a word when there are no funds. */
const spentCell = (added: number, residentAdded: number, expense: number): number | string => {
  const funds = added + residentAdded
  if (funds > 0) return Math.round((expense / funds) * 10000) / 10000
  return expense > 0 ? 'No funds' : ''
}

function addHeading(sheet: ExcelJS.Worksheet, title: string, period: string, generated: string, columns: number) {
  const first = sheet.addRow([title])
  first.font = { bold: true, size: 14 }
  sheet.mergeCells(first.number, 1, first.number, columns)
  sheet.addRow([`Period: ${period}`])
  sheet.addRow([`Generated: ${generated}`])
  sheet.addRow([])
}

function styleHeader(row: ExcelJS.Row) {
  row.font = { bold: true, color: { argb: 'FFFFFFFF' } }
  row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } }
  row.alignment = { vertical: 'middle', wrapText: true }
}

/**
 * The Analytics tab as a spreadsheet: one sheet with every department's figures and a total row,
 * one with the month-by-month trend. Money is written as numbers (formatted), so it can be summed.
 */
export async function buildAnalyticsWorkbook(
  analytics: AnalyticsResult,
  options: { startDate?: string | undefined; endDate?: string | undefined; generatedAt?: Date } = {},
): Promise<Buffer> {
  const period = periodLabel(options.startDate, options.endDate)
  const generated = (options.generatedAt ?? new Date()).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata' })
  const workbook = new ExcelJS.Workbook()

  // ── Departments ──
  const departments = workbook.addWorksheet('Departments')
  const deptHeader = [
    'Department',
    'Budget Added (₹)',
    'Expense (₹)',
    'of which Petty Cash (₹)',
    'of which Vendor Payments (₹)',
    'Added by Resident (₹)',
    'Net (₹)',
    'Funds Spent',
  ]
  addHeading(departments, 'Department Budget & Expense Analytics', period, generated, deptHeader.length)
  styleHeader(departments.addRow(deptHeader))
  const deptHeaderRow = departments.lastRow!.number
  for (const d of analytics.departments) {
    departments.addRow([
      sanitizeExcelCell(d.key === GENERAL_DEPARTMENT_KEY ? 'General' : d.label),
      d.added,
      d.expense,
      d.expenseSplit.pettyCash,
      d.expenseSplit.vendor,
      d.residentAdded,
      d.net,
      spentCell(d.added, d.residentAdded, d.expense),
    ])
  }
  const t = analytics.totals
  const totalsRow = departments.addRow([
    'All departments',
    t.added,
    t.expense,
    round2(analytics.departments.reduce((sum, d) => sum + d.expenseSplit.pettyCash, 0)),
    round2(analytics.departments.reduce((sum, d) => sum + d.expenseSplit.vendor, 0)),
    t.residentAdded,
    t.net,
    spentCell(t.added, t.residentAdded, t.expense),
  ])
  totalsRow.font = { bold: true }
  totalsRow.border = { top: { style: 'thin' } }
  departments.getColumn(1).width = 28
  for (let col = 2; col <= 7; col++) {
    departments.getColumn(col).width = 20
    departments.getColumn(col).numFmt = MONEY_FORMAT
  }
  departments.getColumn(8).width = 14
  departments.getColumn(8).numFmt = '0.0%'
  departments.getColumn(8).alignment = { horizontal: 'right' }
  departments.views = [{ state: 'frozen', ySplit: deptHeaderRow }]

  // ── Month by month ──
  const months = workbook.addWorksheet('Month by Month')
  const monthHeader = ['Month', 'Budget Added (₹)', 'Expense (₹)', 'Added by Resident (₹)', 'Net (₹)']
  addHeading(months, 'Month by Month', period, generated, monthHeader.length)
  styleHeader(months.addRow(monthHeader))
  const monthHeaderRow = months.lastRow!.number
  for (const point of analytics.trend) {
    months.addRow([
      monthName(point.month),
      point.added,
      point.expense,
      point.residentAdded,
      round2(point.added + point.residentAdded - point.expense),
    ])
  }
  months.getColumn(1).width = 16
  for (let col = 2; col <= 5; col++) {
    months.getColumn(col).width = 22
    months.getColumn(col).numFmt = MONEY_FORMAT
  }
  months.views = [{ state: 'frozen', ySplit: monthHeaderRow }]

  return Buffer.from(await workbook.xlsx.writeBuffer())
}
