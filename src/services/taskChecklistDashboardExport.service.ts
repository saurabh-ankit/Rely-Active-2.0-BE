import ExcelJS from 'exceljs'
import type { DashboardGroup, TaskDashboard } from './taskChecklistDashboard.service.js'
import { sanitizeExcelCell } from './vendorPaymentExport.service.js'

const PERCENT_FORMAT = '0.0"%"'

const GROUP_COLUMNS = [
  'Total',
  'Completed',
  'On time',
  'Late',
  'Pending',
  'Overdue',
  'Missed',
  'Completion %',
  'On-time %',
] as const

const groupRow = (g: DashboardGroup) => [
  sanitizeExcelCell(g.name),
  g.total,
  g.completed,
  g.completedOnTime,
  g.completedLate,
  g.pending,
  g.overdue,
  g.missed,
  g.completionRate,
  g.onTimeRate,
]

function addGroupSheet(workbook: ExcelJS.Workbook, name: string, label: string, groups: DashboardGroup[]) {
  const sheet = workbook.addWorksheet(name)
  sheet.addRow([label, ...GROUP_COLUMNS]).font = { bold: true }
  for (const g of groups) sheet.addRow(groupRow(g))
  sheet.getColumn(1).width = 34
  for (let c = 2; c <= GROUP_COLUMNS.length + 1; c += 1) sheet.getColumn(c).width = 13
  sheet.getColumn(9).numFmt = PERCENT_FORMAT
  sheet.getColumn(10).numFmt = PERCENT_FORMAT
}

/** The task dashboard as a spreadsheet: one sheet per breakdown. */
export async function buildTaskDashboardWorkbook(data: TaskDashboard): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const summary = workbook.addWorksheet('Summary')
  summary.addRow(['Task checklist report']).font = { bold: true, size: 14 }
  summary.addRow(['Period', `${data.range.from} to ${data.range.to}`])
  summary.addRow([])
  const s = data.summary
  for (const [label, value] of [
    ['Total tasks', s.total],
    ['Completed', s.completed],
    ['Completed on time', s.completedOnTime],
    ['Completed late', s.completedLate],
    ['Pending', s.pending],
    ['Overdue', s.overdue],
    ['Missed', s.missed],
    ['Completion rate (%)', s.completionRate],
    ['On-time rate (%)', s.onTimeRate],
  ] as const) {
    summary.addRow([label, value])
  }
  summary.getColumn(1).width = 26
  summary.getColumn(2).width = 24

  addGroupSheet(workbook, 'Departments', 'Department', data.byDepartment)
  addGroupSheet(workbook, 'Staff', 'Staff member', data.byStaff)
  addGroupSheet(workbook, 'Teams', 'Team (reports to)', data.byTeam)
  addGroupSheet(workbook, 'Checklists', 'Checklist', data.byChecklist)

  const trend = workbook.addWorksheet('Trend')
  trend.addRow(['Date', 'Total', 'Completed', 'Completion %']).font = { bold: true }
  for (const day of data.trend) trend.addRow([day.date, day.total, day.completed, day.completionRate])
  trend.getColumn(1).width = 14
  trend.getColumn(4).numFmt = PERCENT_FORMAT

  const attention = workbook.addWorksheet('Needs attention')
  attention.addRow(['Checklist', 'Department', 'Assignee', 'Status', 'Due']).font = { bold: true }
  for (const item of data.attention) {
    attention.addRow([
      sanitizeExcelCell(item.checklistTitle),
      sanitizeExcelCell(item.departmentName ?? ''),
      sanitizeExcelCell(item.assigneeName ?? 'Group task'),
      item.status,
      new Date(item.dueAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
    ])
  }
  for (let c = 1; c <= 5; c += 1) attention.getColumn(c).width = 26

  return Buffer.from(await workbook.xlsx.writeBuffer())
}
