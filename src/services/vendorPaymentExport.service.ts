import ExcelJS from 'exceljs'
import type { VendorPayment } from '../models/index.js'
import { ResidentDueStatus } from '../utils/residentCharging.util.js'
import type { ResidentDue } from './residentDue.service.js'
import { parseNum } from './vendorPayment.service.js'

const DUE_LABELS: Record<ResidentDueStatus, string> = {
  [ResidentDueStatus.NOT_BILLED]: 'Not received, not billed yet',
  [ResidentDueStatus.BILLED]: 'Not received, billed',
  [ResidentDueStatus.PARTLY_RECEIVED]: 'Partly received',
  [ResidentDueStatus.RECEIVED]: 'Received',
}

/** A spreadsheet reads a leading = + - @ as a formula; prefix such text so it stays text. */
export const sanitizeExcelCell = (value: unknown): string | number => {
  if (typeof value === 'number') return value
  const text = value === null || value === undefined ? '' : String(value)
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
}

const formatDate = (value: Date | string | null | undefined): string => {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
}

const personName = (p?: { firstName?: string | null; lastName?: string | null } | null) =>
  `${p?.firstName ?? ''} ${p?.lastName ?? ''}`.trim()

export async function buildVendorPaymentsWorkbook(
  records: VendorPayment[],
  dues: Map<string, ResidentDue>,
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Vendor Payments')

  sheet.columns = [
    { header: 'Payment No.', key: 'paymentNumber', width: 18 },
    { header: 'Expense Date', key: 'expenseDate', width: 14 },
    { header: 'Payment Date', key: 'paymentDate', width: 14 },
    { header: 'Category', key: 'category', width: 24 },
    { header: 'Vendor', key: 'vendor', width: 26 },
    { header: 'Vendor Type', key: 'vendorType', width: 14 },
    { header: 'Resident', key: 'resident', width: 22 },
    { header: 'Flat', key: 'flat', width: 12 },
    { header: 'Resident Charge', key: 'residentCharge', width: 16 },
    { header: 'Resident Payment', key: 'fromResident', width: 28 },
    { header: 'Received from Resident', key: 'residentPaid', width: 22 },
    { header: 'Resident Invoice', key: 'residentInvoice', width: 20 },
    { header: 'Particulars', key: 'particulars', width: 36 },
    { header: 'Bill No.', key: 'billNumber', width: 16 },
    { header: 'PO No.', key: 'poNumber', width: 16 },
    { header: 'Payable (₹)', key: 'payable', width: 14 },
    { header: 'Paid (₹)', key: 'paid', width: 14 },
    { header: 'Outstanding (₹)', key: 'outstanding', width: 16 },
    { header: 'Vendor Payment', key: 'status', width: 18 },
    { header: 'Payment Mode', key: 'mode', width: 16 },
    { header: 'Funding Source', key: 'funding', width: 16 },
    { header: 'Bank', key: 'bank', width: 18 },
    { header: 'Reference No.', key: 'reference', width: 20 },
    { header: 'Acknowledgement', key: 'ack', width: 16 },
    { header: 'Remarks', key: 'remarks', width: 30 },
    { header: 'Source', key: 'source', width: 14 },
    { header: 'Added By', key: 'addedBy', width: 20 },
  ]
  sheet.getRow(1).font = { bold: true }
  sheet.views = [{ state: 'frozen', ySplit: 1 }]

  let totalPayable = 0
  let totalPaid = 0
  for (const record of records) {
    const payable = parseNum(record.payableAmount)
    const paid = parseNum(record.paidAmount)
    totalPayable += payable
    const due = dues.get(record.id)
    totalPaid += paid
    const loaded = record as VendorPayment & {
      resident?: { firstName?: string | null; lastName?: string | null } | null
      createdByUser?: {
        username?: string | null
        email?: string | null
        profile?: { firstName?: string | null; lastName?: string | null } | null
      } | null
    }
    sheet.addRow({
      paymentNumber: sanitizeExcelCell(record.paymentNumber),
      expenseDate: formatDate(record.expenseDate),
      paymentDate: formatDate(record.paymentDate),
      category: sanitizeExcelCell(record.categoryName),
      vendor: sanitizeExcelCell(record.vendorName),
      vendorType: record.vendorType,
      resident: sanitizeExcelCell(personName(loaded.resident) || due?.residents.join(', ')),
      flat: sanitizeExcelCell(due?.flats.join(', ')),
      residentCharge: due?.amount ?? '',
      fromResident: due ? DUE_LABELS[due.status] : '',
      residentPaid: due?.received ?? '',
      residentInvoice: sanitizeExcelCell(due?.invoices.map((i) => i.invoiceNumber).join(', ')),
      particulars: sanitizeExcelCell(record.particulars),
      billNumber: sanitizeExcelCell(record.billNumber),
      poNumber: sanitizeExcelCell(record.poNumber),
      payable,
      paid,
      outstanding: Math.max(0, Math.round((payable - paid) * 100) / 100),
      status: record.paymentStatus.replace(/_/g, ' '),
      mode: record.paymentMode ?? '',
      funding: record.fundingSource.replace(/_/g, ' '),
      bank: sanitizeExcelCell(record.bankName),
      reference: sanitizeExcelCell(record.referenceNumber),
      ack: record.acknowledgementChannel.replace(/_/g, ' '),
      remarks: sanitizeExcelCell(record.remarks),
      source: record.sourceType,
      addedBy: sanitizeExcelCell(
        personName(loaded.createdByUser?.profile) ||
          loaded.createdByUser?.username ||
          loaded.createdByUser?.email ||
          '',
      ),
    })
  }

  const totals = sheet.addRow({
    particulars: 'Total',
    payable: Math.round(totalPayable * 100) / 100,
    paid: Math.round(totalPaid * 100) / 100,
    outstanding: Math.max(0, Math.round((totalPayable - totalPaid) * 100) / 100),
  })
  totals.font = { bold: true }
  for (const key of ['residentCharge', 'residentPaid', 'payable', 'paid', 'outstanding']) {
    sheet.getColumn(key).numFmt = '#,##0.00'
  }

  return Buffer.from(await workbook.xlsx.writeBuffer())
}
