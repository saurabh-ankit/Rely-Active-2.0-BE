import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'
import type { AnalyticsResult } from './pettyCashAnalytics.js'
import { buildAnalyticsWorkbook, periodLabel } from './pettyCashAnalyticsExport.service.js'

const analytics: AnalyticsResult = {
  totals: { added: 45233, expense: 30850, residentAdded: 9441.52, net: 23824.52 },
  departments: [
    {
      key: 'd1',
      label: 'Event',
      added: 45000,
      expense: 20750,
      residentAdded: 0,
      net: 24250,
      expenseSplit: { pettyCash: 20500, vendor: 250 },
    },
    {
      key: 'd2',
      label: '=HYPERLINK("http://x")',
      added: 0,
      expense: 5550,
      residentAdded: 9441.52,
      net: 3891.52,
      expenseSplit: { pettyCash: 5550, vendor: 0 },
    },
    {
      key: 'general',
      label: 'General',
      added: 233,
      expense: 4550,
      residentAdded: 0,
      net: -4317,
      expenseSplit: { pettyCash: 4550, vendor: 0 },
    },
  ],
  trend: [{ month: '2026-12', added: 45233, expense: 30850, residentAdded: 9441.52 }],
}

const load = async (buffer: Buffer) => {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer)
  return workbook
}

describe('periodLabel', () => {
  it('says all time, a range, or an open end', () => {
    expect(periodLabel()).toBe('All time')
    expect(periodLabel('2026-12-01', '2026-12-31')).toBe('01 Dec 2026 – 31 Dec 2026')
    expect(periodLabel('2026-12-01')).toBe('From 01 Dec 2026')
    expect(periodLabel(undefined, '2026-12-31')).toBe('Until 31 Dec 2026')
  })
})

describe('buildAnalyticsWorkbook', () => {
  it('writes a Departments sheet and a Month by Month sheet', async () => {
    const workbook = await load(await buildAnalyticsWorkbook(analytics))
    expect(workbook.worksheets.map((s) => s.name)).toEqual(['Departments', 'Month by Month'])
  })

  it('has the period and the figures per department as numbers, with a total row', async () => {
    const sheet = (
      await load(await buildAnalyticsWorkbook(analytics, { startDate: '2026-12-01', endDate: '2026-12-31' }))
    ).getWorksheet('Departments')!
    expect(sheet.getRow(2).getCell(1).value).toBe('Period: 01 Dec 2026 – 31 Dec 2026')

    const header = sheet.getRow(5).values as unknown[]
    expect(header.slice(1)).toEqual([
      'Department',
      'Budget Added (₹)',
      'Expense (₹)',
      'of which Petty Cash (₹)',
      'of which Vendor Payments (₹)',
      'Added by Resident (₹)',
      'Net (₹)',
      'Funds Spent',
    ])

    const event = sheet.getRow(6).values as unknown[]
    expect(event.slice(1)).toEqual(['Event', 45000, 20750, 20500, 250, 0, 24250, 0.4611])
    const total = sheet.getRow(9).values as unknown[]
    expect(total.slice(1)).toEqual(['All departments', 45233, 30850, 30600, 250, 9441.52, 23824.52, 0.5642])
  })

  it('keeps text that looks like a formula as text, and says "No funds" without funds', async () => {
    const noFunds: AnalyticsResult = {
      ...analytics,
      departments: [{ ...analytics.departments[1]!, added: 0, residentAdded: 0 }],
    }
    const sheet = (await load(await buildAnalyticsWorkbook(noFunds))).getWorksheet('Departments')!
    const row = sheet.getRow(6).values as unknown[]
    expect(row[1]).toBe(`'=HYPERLINK("http://x")`)
    expect(row[8]).toBe('No funds')
  })

  it('lists the months with their net', async () => {
    const sheet = (await load(await buildAnalyticsWorkbook(analytics))).getWorksheet('Month by Month')!
    const row = sheet.getRow(6).values as unknown[]
    expect(row.slice(1)).toEqual(['Dec 2026', 45233, 30850, 9441.52, 23824.52])
  })

  it('still makes a valid file when there is nothing', async () => {
    const empty: AnalyticsResult = {
      totals: { added: 0, expense: 0, residentAdded: 0, net: 0 },
      departments: [],
      trend: [],
    }
    const workbook = await load(await buildAnalyticsWorkbook(empty))
    expect(workbook.getWorksheet('Departments')!.getRow(6).getCell(1).value).toBe('All departments')
  })
})
