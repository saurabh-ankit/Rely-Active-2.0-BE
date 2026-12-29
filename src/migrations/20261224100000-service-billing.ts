import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * Service billing and vendor settlement for Repair & Maintenance and Concierge tickets.
 *
 * - service_billing_rules: how a property bills these services. One row is the property default
 *   (jobCategoryId null, scopeKey DEFAULT); others override it for one job category.
 * - ticket_billing: the rule as it applied to one ticket, so later rule edits leave the ticket alone.
 * - ticket_charges: what a ticket costs, line by line (service and materials apart).
 * - ticket_vendor_settlements: what an outsourced employee is owed for a ticket, and what was paid.
 * - outsourced_vendors: a person's R&M or Concierge role is outsourced, with their vendor details.
 *   No row = in-house. Its own table, so nothing about user_locations changes.
 * - service_billing_audit_logs: one row per changed field; rows of one save share a changeId.
 *
 * - ticket_settlement_entries: each payment to that employee, and each amount a resident's payment put
 *   back into petty cash.
 * - expense_recovery_entries: what residents paid for expenses billed to them, and what of it went back into
 *   petty cash. Payments made before this are not looked at again.
 *
 * - invoices.billingMode also takes IMMEDIATE: an invoice made from one ticket when it closes.
 * - petty_cash.sourceType also takes TICKET_PAYMENT and TICKET_RECOVERY, vendor_payments.sourceType TICKET.
 *
 * - expense_approval_requests.sourceType also takes TICKET_PAYMENT: paying outsourced staff can need approval.
 *
 * No existing row changes. The server's sequelize.sync() may have created the tables first, from the
 * models and so without these indexes: every step checks what is already there, so it can run again.
 */

type Ctx = { context: QueryInterface }

const id = { type: DataTypes.UUID, allowNull: false, primaryKey: true }

const auditColumns = {
  createdBy: { type: DataTypes.CHAR(36), allowNull: true },
  updatedBy: { type: DataTypes.CHAR(36), allowNull: true },
  createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
}

const fk = (table: string, onDelete: 'RESTRICT' | 'SET NULL' | 'CASCADE', allowNull: boolean) => ({
  type: DataTypes.UUID,
  allowNull,
  references: { model: table, key: 'id' },
  onUpdate: 'CASCADE',
  onDelete,
})

const money = { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 }
const optionalMoney = { type: DataTypes.DECIMAL(12, 2), allowNull: true }
const optionalUser = { type: DataTypes.UUID, allowNull: true }
const optionalText = (length: number) => ({ type: DataTypes.STRING(length), allowNull: true })
const oneOf = (values: string[], defaultValue?: string) => ({
  type: DataTypes.ENUM(...values),
  allowNull: false,
  ...(defaultValue ? { defaultValue } : {}),
})

/** The settings a rule holds and a ticket keeps a copy of. */
const ruleColumns = {
  executionType: oneOf(['IN_HOUSE', 'THIRD_PARTY', 'BOTH'], 'BOTH'),
  serviceChargeType: oneOf(['INCLUDED', 'CHARGEABLE'], 'CHARGEABLE'),
  defaultServiceAmount: optionalMoney,
  materialChargeType: oneOf(['CHARGEABLE', 'NON_CHARGEABLE'], 'CHARGEABLE'),
  billingCycle: oneOf(['IMMEDIATE', 'MONTHLY'], 'MONTHLY'),
  paymentResponsibility: oneOf(['CLIENT', 'RESIDENT'], 'RESIDENT'),
  commissionEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  commissionType: { type: DataTypes.ENUM('PERCENTAGE', 'FIXED'), allowNull: true },
  commissionValue: optionalMoney,
  vendorSettlement: oneOf(['PER_TRANSACTION', 'PERIODIC'], 'PER_TRANSACTION'),
  pettyCashCategoryId: fk('petty_cash_categories', 'SET NULL', true),
}

const auditEntityType = oneOf(['RULE', 'TICKET_BILLING', 'CHARGE', 'SETTLEMENT', 'STAFF'])

/** In the order they are made: a table comes after the ones it points at. */
const TABLES = {
  service_billing_rules: {
    id,
    locationId: fk('properties', 'CASCADE', false),
    jobCategoryId: fk('job_categories', 'CASCADE', true),
    // DEFAULT or the job category id. MySQL lets NULLs repeat in a unique index, so jobCategoryId can't do this.
    scopeKey: { type: DataTypes.STRING(36), allowNull: false },
    ...ruleColumns,
    ...auditColumns,
  },
  ticket_billing: {
    id,
    ticketId: { ...fk('tickets', 'CASCADE', false), unique: true },
    // The rule it was copied from; null once that rule is removed, or when the property had none.
    ruleId: fk('service_billing_rules', 'SET NULL', true),
    ...ruleColumns,
    finalizedAt: { type: DataTypes.DATE, allowNull: true },
    ...auditColumns,
  },
  ticket_charges: {
    id,
    ticketId: fk('tickets', 'RESTRICT', false),
    locationId: fk('properties', 'RESTRICT', false),
    chargeType: oneOf(['SERVICE', 'CONSUMABLE', 'REPLACEMENT', 'PURCHASE']),
    description: { type: DataTypes.STRING(255), allowNull: false },
    quantity: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 1 },
    unitPrice: money,
    amount: money,
    payer: oneOf(['CLIENT', 'RESIDENT'], 'RESIDENT'),
    suppliedByVendor: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    status: oneOf(['DRAFT', 'CONFIRMED', 'WAIVED'], 'DRAFT'),
    confirmedAt: { type: DataTypes.DATE, allowNull: true },
    confirmedByUserId: optionalUser,
    waivedAt: { type: DataTypes.DATE, allowNull: true },
    waivedByUserId: optionalUser,
    waiverReason: { type: DataTypes.STRING(500), allowNull: true },
    adjustsChargeId: fk('ticket_charges', 'RESTRICT', true),
    isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    ...auditColumns,
  },
  ticket_vendor_settlements: {
    id,
    ticketId: { ...fk('tickets', 'RESTRICT', false), unique: true },
    locationId: fk('properties', 'RESTRICT', false),
    vendorUserId: fk('users', 'RESTRICT', false),
    serviceAmount: money,
    materialAmount: money,
    commissionType: { type: DataTypes.ENUM('PERCENTAGE', 'FIXED'), allowNull: true },
    commissionValue: optionalMoney,
    commissionAmount: money,
    payableAmount: money,
    paidAmount: money,
    recoveredAmount: money,
    settlementCycle: oneOf(['PER_TRANSACTION', 'PERIODIC'], 'PER_TRANSACTION'),
    status: oneOf(['UNPAID', 'PARTIALLY_PAID', 'PAID'], 'UNPAID'),
    vendorBillNumber: { type: DataTypes.STRING(120), allowNull: true },
    vendorBillUrl: { type: DataTypes.STRING(1024), allowNull: true },
    ...auditColumns,
  },
  ticket_settlement_entries: {
    id,
    settlementId: fk('ticket_vendor_settlements', 'RESTRICT', false),
    locationId: fk('properties', 'RESTRICT', false),
    type: oneOf(['PAYMENT', 'RECOVERY']),
    amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    entryDate: { type: DataTypes.DATE, allowNull: false },
    paymentMode: {
      type: DataTypes.ENUM('CASH', 'UPI', 'DD', 'CHEQUE', 'CARD', 'NET_BANKING', 'OTHER'),
      allowNull: true,
    },
    referenceNumber: optionalText(150),
    notes: optionalText(1000),
    pettyCashId: fk('petty_cash', 'RESTRICT', false),
    receiptId: fk('receipts', 'RESTRICT', true),
    isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    deletionReason: optionalText(500),
    ...auditColumns,
  },
  outsourced_vendors: {
    id,
    userId: fk('users', 'CASCADE', false),
    departmentId: fk('departments', 'CASCADE', false),
    agencyName: optionalText(150),
    gstNumber: optionalText(15),
    upiId: optionalText(100),
    bankAccountName: optionalText(150),
    bankAccountNumber: optionalText(18),
    bankIfsc: optionalText(11),
    commissionType: { type: DataTypes.ENUM('PERCENTAGE', 'FIXED'), allowNull: true },
    commissionValue: optionalMoney,
    ...auditColumns,
  },
  // No foreign keys: the history has to outlive what it describes.
  service_billing_audit_logs: {
    id,
    locationId: { type: DataTypes.UUID, allowNull: false },
    changeId: { type: DataTypes.UUID, allowNull: false },
    entityType: auditEntityType,
    entityId: { type: DataTypes.UUID, allowNull: false },
    entityLabel: { type: DataTypes.STRING(255), allowNull: false },
    ticketId: { type: DataTypes.UUID, allowNull: true },
    action: oneOf(['CREATED', 'UPDATED', 'REMOVED']),
    field: { type: DataTypes.STRING(64), allowNull: false },
    oldValue: { type: DataTypes.STRING(500), allowNull: true },
    newValue: { type: DataTypes.STRING(500), allowNull: true },
    reason: { type: DataTypes.STRING(500), allowNull: true },
    performedByName: { type: DataTypes.STRING(255), allowNull: false },
    ...auditColumns,
  },
  expense_recovery_entries: {
    id,
    locationId: fk('properties', 'RESTRICT', false),
    sourceType: oneOf(['VENDOR_EXPENSE', 'LOCATION_PETTY_CASH']),
    // A vendor payment or a petty cash entry, by sourceType.
    sourceId: { type: DataTypes.UUID, allowNull: false },
    type: oneOf(['RESIDENT_PAID', 'PUT_BACK']),
    amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    receiptId: fk('receipts', 'RESTRICT', true),
    pettyCashId: fk('petty_cash', 'RESTRICT', true),
    ...auditColumns,
  },
}

const INDEXES: { table: keyof typeof TABLES; name: string; fields: string[]; unique?: boolean }[] = [
  {
    table: 'service_billing_rules',
    name: 'uq_service_billing_rules_scope',
    fields: ['locationId', 'scopeKey'],
    unique: true,
  },
  { table: 'ticket_charges', name: 'idx_ticket_charges_ticket', fields: ['ticketId', 'isDeleted'] },
  {
    table: 'ticket_vendor_settlements',
    name: 'idx_ticket_vendor_settlements_vendor',
    fields: ['locationId', 'vendorUserId', 'status'],
  },
  {
    table: 'service_billing_audit_logs',
    name: 'idx_service_billing_audit_location',
    fields: ['locationId', 'entityType', 'createdAt'],
  },
  {
    // Payments have no receipt, and MySQL lets NULLs repeat.
    table: 'ticket_settlement_entries',
    name: 'uq_ticket_settlement_entries_receipt',
    fields: ['settlementId', 'receiptId'],
    unique: true,
  },
  { table: 'outsourced_vendors', name: 'uq_outsourced_vendors_role', fields: ['userId', 'departmentId'], unique: true },
  { table: 'service_billing_audit_logs', name: 'idx_service_billing_audit_change', fields: ['changeId'] },
  { table: 'service_billing_audit_logs', name: 'idx_service_billing_audit_ticket', fields: ['ticketId'] },
  { table: 'expense_recovery_entries', name: 'idx_expense_recovery_source', fields: ['sourceId'] },
]

/** Values added to columns that already exist. They are only taken back when no row uses them. */
const WIDENED = [
  {
    table: 'petty_cash',
    values: ['MANUAL', 'PO_PAYMENT', 'SERVICE_PAYMENT'],
    added: ['TICKET_PAYMENT', 'TICKET_RECOVERY'],
  },
  { table: 'vendor_payments', values: ['MANUAL', 'PO', 'PETTY_CASH', 'ASSET'], added: ['TICKET'] },
]

const APPROVAL_SOURCES = ['PETTY_CASH', 'VENDOR_PAYMENT', 'PO_PAYMENT', 'SERVICE_PAYMENT']

const invoiceBillingMode = (values: string[]) => ({ type: DataTypes.ENUM(...values), allowNull: false })

async function existingTables(queryInterface: QueryInterface): Promise<Set<string>> {
  const tables = await queryInterface.showAllTables()
  return new Set(tables.map((t) => (typeof t === 'string' ? t : (t as { tableName?: string }).tableName || String(t))))
}

export async function up({ context: queryInterface }: Ctx): Promise<void> {
  const have = await existingTables(queryInterface)

  for (const [table, columns] of Object.entries(TABLES)) {
    if (!have.has(table)) await queryInterface.createTable(table, columns)
  }
  // sync() may have made it before STAFF was a value.
  await queryInterface.changeColumn('service_billing_audit_logs', 'entityType', auditEntityType)

  await queryInterface.changeColumn('invoices', 'billingMode', invoiceBillingMode(['MONTHLY', 'CUSTOM', 'IMMEDIATE']))
  for (const { table, values, added } of WIDENED) {
    await queryInterface.changeColumn(table, 'sourceType', oneOf([...values, ...added], 'MANUAL'))
  }
  // Made by 20261223100000-department-budget-available-from-petty-cash, which runs before this one.
  await queryInterface.changeColumn(
    'expense_approval_requests',
    'sourceType',
    oneOf([...APPROVAL_SOURCES, 'TICKET_PAYMENT']),
  )

  for (const { table, name, fields, unique = false } of INDEXES) {
    const present = (await queryInterface.showIndex(table)) as { name: string }[]
    if (!present.some((index) => index.name === name)) {
      await queryInterface.addIndex(table, fields, { name, unique })
    }
  }
}

export async function down({ context: queryInterface }: Ctx): Promise<void> {
  for (const table of Object.keys(TABLES).reverse()) await queryInterface.dropTable(table)
  // Invoices already made this way are kept, and then so is the value.
  const [used] = await queryInterface.sequelize.query("SELECT id FROM invoices WHERE billingMode = 'IMMEDIATE' LIMIT 1")
  if (used.length === 0) {
    await queryInterface.changeColumn('invoices', 'billingMode', invoiceBillingMode(['MONTHLY', 'CUSTOM']))
  }
  for (const { table, values, added } of WIDENED) {
    const [rows] = await queryInterface.sequelize.query(
      `SELECT id FROM ${table} WHERE sourceType IN (${added.map((v) => `'${v}'`).join(', ')}) LIMIT 1`,
    )
    if (rows.length === 0) await queryInterface.changeColumn(table, 'sourceType', oneOf(values, 'MANUAL'))
  }
  const [held] = await queryInterface.sequelize.query(
    "SELECT id FROM expense_approval_requests WHERE sourceType = 'TICKET_PAYMENT' LIMIT 1",
  )
  if (held.length === 0) {
    await queryInterface.changeColumn('expense_approval_requests', 'sourceType', oneOf(APPROVAL_SOURCES))
  }
}
