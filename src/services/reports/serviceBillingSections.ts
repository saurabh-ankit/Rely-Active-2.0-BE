import { VOID_INVOICE_STATUSES } from '../../enums/billing.enum.js'
import { userNameSql } from '../dashboardQuery.service.js'
import {
  flatIs,
  inRange,
  localDateTime,
  localDay,
  options,
  residentFlatSql,
  unitSql,
  yesNo,
  ymd,
  type ReportExtraFilter,
  type ReportSection,
} from './reportSql.js'

/** A ticket's flat: the one it was raised for, else its resident's. */
const ticketFlat = `COALESCE(t.unitId, ${residentFlatSql('t.residentId')})`

/** The day the work counts for, as in the outsourced staff ledger. */
const CLOSED_AT = 'COALESCE(t.closedAt, s.createdAt)'

const agencySql = (userCol: string) => `(SELECT GROUP_CONCAT(DISTINCT NULLIF(TRIM(o.agencyName), '') SEPARATOR ', ')
  FROM outsourced_vendors o WHERE o.userId = ${userCol})`

const voidStatuses = VOID_INVOICE_STATUSES.map((s) => `'${s}'`).join(', ')
/** The number of the live invoice a charge line is on. */
const invoiceOf = (chargeId: string) => `(SELECT inv.invoiceNumber FROM services_invoice si
  JOIN invoices inv ON inv.id = si.invoiceId AND inv.isDeleted = 0 AND inv.status NOT IN (${voidStatuses})
  WHERE si.serviceType = 'MAINTENANCE' AND si.sourceId = ${chargeId} AND si.isDeleted = 0 LIMIT 1)`

const department: ReportExtraFilter = {
  key: 'department',
  label: 'Department',
  column: 't.departmentId',
  optionsSql: `SELECT DISTINCT d.id AS value, d.name AS label FROM tickets t JOIN departments d ON d.id = t.departmentId
    JOIN ticket_charges c ON c.ticketId = t.id WHERE t.locId = :loc ORDER BY label`,
}
const person: ReportExtraFilter = {
  key: 'person',
  label: 'Outsourced Person',
  column: 's.vendorUserId',
  optionsSql: `SELECT x.id AS value, ${userNameSql('x.id')} AS label FROM (
    SELECT DISTINCT vendorUserId AS id FROM ticket_vendor_settlements WHERE locationId = :loc) x ORDER BY label`,
}
const settlementStatus = {
  label: 'Payment',
  column: 's.status',
  options: [
    { value: 'UNPAID', label: 'Unpaid' },
    { value: 'PARTIALLY_PAID', label: 'Partly paid' },
    { value: 'PAID', label: 'Paid' },
  ],
}

/** The Service Billing & Vendors report. All amounts are before GST. */
export const SERVICE_BILLING_SECTIONS: ReportSection[] = [
  {
    key: 'people',
    title: 'By Person',
    description:
      'Each outsourced person: the tickets closed in the range, what they earned, the commission kept, and what was paid for those tickets so far.',
    dateBasis: 'Date the ticket was closed',
    filters: [department],
    columns: [
      { key: 'person', header: 'Outsourced Person' },
      { key: 'agency', header: 'Agency' },
      { key: 'tickets', header: 'Tickets', type: 'number', total: true },
      { key: 'serviceAmount', header: 'Service (₹)', type: 'money', total: true },
      { key: 'commissionAmount', header: 'Commission Kept (₹)', type: 'money', total: true },
      { key: 'materialAmount', header: 'Materials Supplied (₹)', type: 'money', total: true },
      { key: 'payableAmount', header: 'Earned (₹)', type: 'money', total: true },
      { key: 'paidAmount', header: 'Paid (₹)', type: 'money', total: true },
      { key: 'balance', header: 'Still Owed (₹)', type: 'money', total: true },
      { key: 'recoveredAmount', header: 'Back into Petty Cash (₹)', type: 'money', total: true },
    ],
    sql: (where) => `
      SELECT ${userNameSql('x.vendorUserId')} AS person, ${agencySql('x.vendorUserId')} AS agency, x.* FROM (
        SELECT s.vendorUserId, COUNT(*) AS tickets, SUM(s.serviceAmount) AS serviceAmount,
          SUM(s.commissionAmount) AS commissionAmount, SUM(s.materialAmount) AS materialAmount,
          SUM(s.payableAmount) AS payableAmount, SUM(s.paidAmount) AS paidAmount,
          SUM(s.payableAmount - s.paidAmount) AS balance, SUM(s.recoveredAmount) AS recoveredAmount
        FROM ticket_vendor_settlements s
        JOIN tickets t ON t.id = s.ticketId
        WHERE s.locationId = :loc AND ${inRange(CLOSED_AT)} ${where}
        GROUP BY s.vendorUserId
      ) x
      ORDER BY person, x.vendorUserId`,
  },
  {
    key: 'tickets',
    title: 'Outsourced Tickets',
    description: 'Every closed ticket an outsourced person did: what they are owed, what was paid and what came back.',
    dateBasis: 'Date the ticket was closed',
    flat: flatIs(ticketFlat),
    filter: settlementStatus,
    filters: [person, department],
    columns: [
      { key: 'closedAt', header: 'Closed At', type: 'datetime' },
      { key: 'ticketNumber', header: 'Ticket No.' },
      { key: 'title', header: 'Title' },
      { key: 'department', header: 'Department' },
      { key: 'jobCategory', header: 'Service' },
      { key: 'unit', header: 'Flat' },
      { key: 'person', header: 'Outsourced Person' },
      { key: 'agency', header: 'Agency' },
      { key: 'serviceAmount', header: 'Service (₹)', type: 'money', total: true },
      { key: 'commissionAmount', header: 'Commission Kept (₹)', type: 'money', total: true },
      { key: 'materialAmount', header: 'Materials Supplied (₹)', type: 'money', total: true },
      { key: 'payableAmount', header: 'Owed (₹)', type: 'money', total: true },
      { key: 'paidAmount', header: 'Paid (₹)', type: 'money', total: true },
      { key: 'balance', header: 'Still Owed (₹)', type: 'money', total: true },
      { key: 'status', header: 'Payment', humanize: true },
      { key: 'vendorBillNumber', header: 'Their Bill No.' },
      { key: 'recoveredAmount', header: 'Back into Petty Cash (₹)', type: 'money', total: true },
    ],
    sql: (where) => `
      SELECT ${localDateTime(CLOSED_AT)} AS closedAt, t.ticketNumber, t.title, dp.name AS department,
        jc.name AS jobCategory, ${unitSql(ticketFlat)} AS unit, ${userNameSql('s.vendorUserId')} AS person,
        ${agencySql('s.vendorUserId')} AS agency, s.serviceAmount, s.commissionAmount,
        s.materialAmount, s.payableAmount, s.paidAmount, s.payableAmount - s.paidAmount AS balance, s.status,
        s.vendorBillNumber, s.recoveredAmount
      FROM ticket_vendor_settlements s
      JOIN tickets t ON t.id = s.ticketId
      LEFT JOIN departments dp ON dp.id = t.departmentId
      LEFT JOIN job_categories jc ON jc.id = t.jobCategoryId
      WHERE s.locationId = :loc AND ${inRange(CLOSED_AT)} ${where}
      ORDER BY ${CLOSED_AT}, t.ticketNumber`,
  },
  {
    key: 'payments',
    title: 'Payments',
    description:
      'What outsourced people were paid, ticket by ticket. Tickets paid together share one petty cash entry and reference.',
    dateBasis: 'Payment date',
    filter: { label: 'Paid by', column: 'e.paymentMode', options: options('CASH', 'UPI') },
    filters: [person, department],
    columns: [
      { key: 'date', header: 'Date', type: 'date' },
      { key: 'person', header: 'Outsourced Person' },
      { key: 'ticketNumber', header: 'Ticket No.' },
      { key: 'department', header: 'Department' },
      { key: 'amount', header: 'Amount (₹)', type: 'money', total: true },
      { key: 'ticketsTogether', header: 'Tickets Paid Together', type: 'number' },
      { key: 'paymentTotal', header: 'Whole Payment (₹)', type: 'money' },
      { key: 'paymentMode', header: 'Paid By', humanize: true },
      { key: 'category', header: 'Petty Cash Category' },
      { key: 'referenceNumber', header: 'Reference' },
      { key: 'notes', header: 'Notes' },
      { key: 'recordedBy', header: 'Recorded By' },
    ],
    sql: (where) => `
      SELECT ${ymd('e.entryDate')} AS date, ${userNameSql('s.vendorUserId')} AS person, t.ticketNumber,
        dp.name AS department, e.amount,
        (SELECT COUNT(*) FROM ticket_settlement_entries e2
          WHERE e2.pettyCashId = e.pettyCashId AND e2.type = 'PAYMENT' AND e2.isDeleted = 0) AS ticketsTogether,
        pc.amount AS paymentTotal, e.paymentMode, pc.category, e.referenceNumber, e.notes,
        ${userNameSql('e.createdBy')} AS recordedBy
      FROM ticket_settlement_entries e
      JOIN ticket_vendor_settlements s ON s.id = e.settlementId
      JOIN tickets t ON t.id = s.ticketId
      JOIN petty_cash pc ON pc.id = e.pettyCashId
      LEFT JOIN departments dp ON dp.id = t.departmentId
      WHERE e.locationId = :loc AND e.type = 'PAYMENT' AND e.isDeleted = 0
        AND DATE(e.entryDate) BETWEEN :from AND :to ${where}
      ORDER BY e.entryDate, e.pettyCashId, t.ticketNumber`,
  },
  {
    key: 'charges',
    title: 'Ticket Charges',
    description:
      'Every service and material charge on tickets, in-house and outsourced: who pays it and the invoice it is on.',
    dateBasis: 'Date the charge was entered',
    flat: flatIs(ticketFlat),
    filter: { label: 'Charge Status', column: 'c.status', options: options('DRAFT', 'CONFIRMED', 'WAIVED') },
    filters: [
      { key: 'payer', label: 'Paid By', column: 'c.payer', options: options('RESIDENT', 'CLIENT') },
      {
        key: 'chargeType',
        label: 'Charge Type',
        column: 'c.chargeType',
        options: options('SERVICE', 'CONSUMABLE', 'REPLACEMENT', 'PURCHASE'),
      },
      department,
    ],
    columns: [
      { key: 'date', header: 'Date', type: 'date' },
      { key: 'ticketNumber', header: 'Ticket No.' },
      { key: 'department', header: 'Department' },
      { key: 'jobCategory', header: 'Service' },
      { key: 'unit', header: 'Flat' },
      { key: 'doneBy', header: 'Done By' },
      { key: 'outsourced', header: 'Outsourced' },
      { key: 'chargeType', header: 'Charge Type', humanize: true },
      { key: 'description', header: 'Description' },
      { key: 'quantity', header: 'Quantity', type: 'number' },
      { key: 'unitPrice', header: 'Price (₹)', type: 'money' },
      { key: 'amount', header: 'Amount (₹)', type: 'money', total: true },
      { key: 'payer', header: 'Paid By', humanize: true },
      { key: 'suppliedByVendor', header: 'Supplied by Outsourced Person' },
      { key: 'status', header: 'Status', humanize: true },
      { key: 'waiverReason', header: 'Waiver Reason' },
      { key: 'invoiceNumber', header: 'Invoice No.' },
    ],
    sql: (where) => `
      SELECT ${ymd(localDay('c.createdAt'))} AS date, t.ticketNumber, dp.name AS department, jc.name AS jobCategory,
        ${unitSql(ticketFlat)} AS unit, ${userNameSql('t.assignedToUserId')} AS doneBy,
        IF(EXISTS (SELECT 1 FROM ticket_vendor_settlements s WHERE s.ticketId = t.id), 'Yes', 'No') AS outsourced,
        c.chargeType, c.description, c.quantity, c.unitPrice, c.amount, c.payer,
        ${yesNo('c.suppliedByVendor')} AS suppliedByVendor, c.status, c.waiverReason,
        ${invoiceOf('c.id')} AS invoiceNumber
      FROM ticket_charges c
      JOIN tickets t ON t.id = c.ticketId
      LEFT JOIN departments dp ON dp.id = t.departmentId
      LEFT JOIN job_categories jc ON jc.id = t.jobCategoryId
      WHERE c.locationId = :loc AND c.isDeleted = 0 AND ${inRange('c.createdAt')} ${where}
      ORDER BY c.createdAt, t.ticketNumber, c.id`,
  },
]
