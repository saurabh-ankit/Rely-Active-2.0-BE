import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize'

/**
 * Department Budget & Expense: petty cash, vendor expenses, PO payments, asset service payments and
 * resident petty cash, in one migration.
 *
 * - petty_cash_categories: the categories a property books petty cash against. A category can belong to
 *   a department (none = general); isSystem marks categories created from the Departments settings.
 * - petty_cash: one row per ADD (money into petty cash) or DEDUCT (money spent). A deduction split
 *   across several categories becomes several rows sharing an allocationGroupId. Each entry records the
 *   department of its category so reports stay right if a category is later moved.
 * - po_payments / petty_cash_po_allocations: money paid against inventory purchase orders, and how much
 *   of each petty cash row went to which PO.
 * - asset_service_payments / petty_cash_service_allocations: the same for completed asset service logs.
 * - vendor_payments (+ line items, documents): the vendor expense register. It links back to the PO or
 *   asset service payment behind a record (poPaymentId, assetVendorId, serviceLogId, servicePaymentId).
 * - resident_petty_cash: the money kept for one resident; a separate ledger from the property's petty cash.
 * - services_invoice.serviceType: RESIDENT_PETTY_CASH, LOCATION_PETTY_CASH and VENDOR_EXPENSE, so an
 *   invoice line can say which of these it was billed from.
 *
 * This replaces the earlier per-step migrations (20261217100000 … 20261221140000). Every step is guarded,
 * so it also upgrades a database that already ran some or all of them.
 */

type Ctx = { context: QueryInterface }

async function tableNames(queryInterface: QueryInterface): Promise<string[]> {
  const tables = await queryInterface.showAllTables()
  return tables.map((t) => (typeof t === 'string' ? t : (t as { tableName?: string }).tableName || String(t)))
}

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

const PETTY_CASH_SOURCES = ['MANUAL', 'PO_PAYMENT', 'SERVICE_PAYMENT']

const SERVICE_TYPES_BEFORE = [
  'RENT',
  'CARE_PACKAGE',
  'FOOD_PACKAGE',
  'FOOD_ORDER',
  'ADDITIONAL_TASK',
  'DOCTOR_CONSULTATION',
  'LAB_TEST',
  'INVENTORY_ITEM',
  'EVENT_FEE',
  'VENUE_BOOKING',
  'AMENITY_BOOKING',
  'MAINTENANCE',
  'MISCELLANEOUS_AS_SERVICE',
  'MISCELLANEOUS_AT_BILLING',
  'CARRY_FORWARD',
  'CREDIT_FORWARD',
  'SHORT_STAY',
]
const NEW_SERVICE_TYPES = ['RESIDENT_PETTY_CASH', 'LOCATION_PETTY_CASH', 'VENDOR_EXPENSE']
const SERVICE_TYPES_AFTER = [...SERVICE_TYPES_BEFORE, ...NEW_SERVICE_TYPES]

/** Columns and indexes added to petty_cash_categories / petty_cash after their first version. */
const departmentRef = fk('departments', 'SET NULL', true)
const isSystemColumn = { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false }

/** Links from vendor_payments to the PO payment / asset service payment behind a record. */
const VENDOR_PAYMENT_LINKS = [
  { column: 'poPaymentId', table: 'po_payments', index: 'vendor_payments_po_payment_idx' },
  { column: 'assetVendorId', table: 'asset_vendors', index: 'vendor_payments_asset_vendor_idx' },
  { column: 'serviceLogId', table: 'asset_service_logs', index: 'vendor_payments_service_log_idx' },
  { column: 'servicePaymentId', table: 'asset_service_payments', index: 'vendor_payments_service_payment_idx' },
] as const

export async function up({ context: queryInterface }: Ctx): Promise<void> {
  const tables = await tableNames(queryInterface)

  // ── petty_cash_categories ──────────────────────────────────────────────────
  if (!tables.includes('petty_cash_categories')) {
    await queryInterface.createTable('petty_cash_categories', {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true, allowNull: false },
      locationId: fk('properties', 'RESTRICT', false),
      departmentId: departmentRef,
      name: { type: DataTypes.STRING(100), allowNull: false },
      /** Created from the Departments settings; managed there, not from the Petty Cash Categories popup. */
      isSystem: isSystemColumn,
      isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      ...auditColumns,
    })
    await queryInterface.addIndex('petty_cash_categories', ['locationId', 'isDeleted'], {
      name: 'petty_cash_categories_location_idx',
    })
    await queryInterface.addIndex('petty_cash_categories', ['locationId', 'name'], {
      name: 'petty_cash_categories_location_name_idx',
    })
    await queryInterface.addIndex('petty_cash_categories', ['departmentId'], {
      name: 'petty_cash_categories_department_idx',
    })
  } else {
    const columns = await queryInterface.describeTable('petty_cash_categories')
    if (!columns.departmentId) {
      await queryInterface.addColumn('petty_cash_categories', 'departmentId', departmentRef)
      await queryInterface.addIndex('petty_cash_categories', ['departmentId'], {
        name: 'petty_cash_categories_department_idx',
      })
    }
    if (!columns.isSystem) {
      await queryInterface.addColumn('petty_cash_categories', 'isSystem', isSystemColumn)
      // Categories already created from departments before the flag existed.
      await queryInterface.sequelize.query(
        `UPDATE petty_cash_categories c
         JOIN departments d ON d.id = c.departmentId
         SET c.isSystem = 1
         WHERE c.name = d.name
            OR EXISTS (SELECT 1 FROM job_categories j WHERE j.departmentId = d.id AND j.name = c.name)`,
      )
    }
  }

  // ── petty_cash ─────────────────────────────────────────────────────────────
  if (!tables.includes('petty_cash')) {
    await queryInterface.createTable('petty_cash', {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true, allowNull: false },
      locationId: fk('properties', 'RESTRICT', false),
      date: { type: DataTypes.DATE, allowNull: false },
      amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
      type: { type: DataTypes.ENUM('ADD', 'DEDUCT'), allowNull: false },
      /** The category name when the entry was booked (kept if the category is renamed or removed). */
      category: { type: DataTypes.STRING(100), allowNull: false },
      categoryId: fk('petty_cash_categories', 'SET NULL', true),
      /** The category's department when the entry was booked (none = general). */
      departmentId: departmentRef,
      allocationMode: {
        type: DataTypes.ENUM('SINGLE_CATEGORY', 'SPLIT_BY_PERCENTAGE'),
        allowNull: false,
        defaultValue: 'SINGLE_CATEGORY',
      },
      /** Shared by the rows of one split entry. */
      allocationGroupId: { type: DataTypes.CHAR(36), allowNull: true },
      categoryPercentage: { type: DataTypes.DECIMAL(5, 2), allowNull: true },
      description: { type: DataTypes.TEXT, allowNull: false },
      sourceType: {
        type: DataTypes.ENUM(...PETTY_CASH_SOURCES),
        allowNull: false,
        defaultValue: 'MANUAL',
      },
      paymentMode: {
        type: DataTypes.ENUM('CASH', 'UPI', 'DD', 'CHEQUE', 'CARD', 'NET_BANKING', 'OTHER'),
        allowNull: false,
        defaultValue: 'CASH',
      },
      supplierId: fk('inventory_vendors', 'SET NULL', true),
      poId: fk('inventory_purchase_orders', 'SET NULL', true),
      referenceNumber: { type: DataTypes.STRING(100), allowNull: true },
      /** Vendor name when the spend is not against a registered vendor / PO. */
      otherThanPOVendor: { type: DataTypes.STRING(255), allowNull: true },
      residentId: fk('residents', 'SET NULL', true),
      /** What the resident is charged on their bill for this spend. */
      priceToResident: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
      /** The uploaded receipt. */
      pdfUrl: { type: DataTypes.STRING(500), allowNull: true },
      isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      deletedBy: { type: DataTypes.CHAR(36), allowNull: true },
      deletionReason: { type: DataTypes.TEXT, allowNull: true },
      ...auditColumns,
    })
    await queryInterface.addIndex('petty_cash', ['locationId', 'isDeleted', 'date'], {
      name: 'petty_cash_location_date_idx',
    })
    await queryInterface.addIndex('petty_cash', ['locationId', 'type'], { name: 'petty_cash_location_type_idx' })
    await queryInterface.addIndex('petty_cash', ['categoryId'], { name: 'petty_cash_category_idx' })
    await queryInterface.addIndex('petty_cash', ['departmentId'], { name: 'petty_cash_department_idx' })
    await queryInterface.addIndex('petty_cash', ['allocationGroupId'], { name: 'petty_cash_allocation_group_idx' })
    await queryInterface.addIndex('petty_cash', ['poId'], { name: 'petty_cash_po_idx' })
    await queryInterface.addIndex('petty_cash', ['supplierId'], { name: 'petty_cash_supplier_idx' })
    await queryInterface.addIndex('petty_cash', ['residentId'], { name: 'petty_cash_resident_idx' })
  } else {
    const columns = await queryInterface.describeTable('petty_cash')
    if (!columns.departmentId) {
      await queryInterface.addColumn('petty_cash', 'departmentId', departmentRef)
      await queryInterface.addIndex('petty_cash', ['departmentId'], { name: 'petty_cash_department_idx' })
      // Entries already booked against a category belong to that category's department.
      await queryInterface.sequelize.query(
        `UPDATE petty_cash p JOIN petty_cash_categories c ON c.id = p.categoryId
         SET p.departmentId = c.departmentId WHERE p.departmentId IS NULL`,
      )
    }
    await queryInterface.changeColumn('petty_cash', 'sourceType', {
      type: DataTypes.ENUM(...PETTY_CASH_SOURCES),
      allowNull: false,
      defaultValue: 'MANUAL',
    })
  }

  // ── po_payments / petty_cash_po_allocations ────────────────────────────────
  if (!tables.includes('po_payments')) {
    await queryInterface.createTable('po_payments', {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true, allowNull: false },
      locationId: fk('properties', 'RESTRICT', false),
      paymentNumber: { type: DataTypes.STRING(64), allowNull: false },
      poId: fk('inventory_purchase_orders', 'RESTRICT', false),
      amountPaid: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
      paymentMethod: {
        type: DataTypes.ENUM('CASH', 'UPI', 'DD', 'CHEQUE', 'CARD', 'NET_BANKING', 'OTHER', 'PETTY_CASH'),
        allowNull: false,
        defaultValue: 'CASH',
      },
      paymentReference: { type: DataTypes.STRING(150), allowNull: true },
      bankName: { type: DataTypes.STRING(150), allowNull: true },
      paymentDate: { type: DataTypes.DATE, allowNull: true },
      notes: { type: DataTypes.TEXT, allowNull: true },
      /** The vendor's invoice uploaded with the payment. */
      invoiceUrl: { type: DataTypes.STRING(500), allowNull: true },
      pettyCashId: fk('petty_cash', 'SET NULL', true),
      allocationGroupId: { type: DataTypes.CHAR(36), allowNull: true },
      isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      deletedBy: { type: DataTypes.CHAR(36), allowNull: true },
      deletionReason: { type: DataTypes.TEXT, allowNull: true },
      ...auditColumns,
    })
    await queryInterface.addIndex('po_payments', ['paymentNumber'], {
      name: 'po_payments_number_unique',
      unique: true,
    })
    await queryInterface.addIndex('po_payments', ['locationId'], { name: 'po_payments_location_idx' })
    await queryInterface.addIndex('po_payments', ['poId'], { name: 'po_payments_po_idx' })
    await queryInterface.addIndex('po_payments', ['allocationGroupId'], { name: 'po_payments_group_idx' })
    await queryInterface.addIndex('po_payments', ['isDeleted', 'isActive'], { name: 'po_payments_active_idx' })
  }

  if (!tables.includes('petty_cash_po_allocations')) {
    await queryInterface.createTable('petty_cash_po_allocations', {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true, allowNull: false },
      pettyCashId: fk('petty_cash', 'CASCADE', false),
      categoryId: fk('petty_cash_categories', 'SET NULL', true),
      poId: fk('inventory_purchase_orders', 'RESTRICT', false),
      poPaymentId: fk('po_payments', 'SET NULL', true),
      supplierId: fk('inventory_vendors', 'SET NULL', true),
      allocatedAmount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
      allocationPercentage: { type: DataTypes.DECIMAL(5, 2), allowNull: true },
      allocationGroupId: { type: DataTypes.CHAR(36), allowNull: true },
      notes: { type: DataTypes.TEXT, allowNull: true },
      isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      ...auditColumns,
    })
    await queryInterface.addIndex('petty_cash_po_allocations', ['pettyCashId'], { name: 'pc_po_alloc_petty_cash_idx' })
    await queryInterface.addIndex('petty_cash_po_allocations', ['poId'], { name: 'pc_po_alloc_po_idx' })
    await queryInterface.addIndex('petty_cash_po_allocations', ['poPaymentId'], { name: 'pc_po_alloc_payment_idx' })
    await queryInterface.addIndex('petty_cash_po_allocations', ['allocationGroupId'], { name: 'pc_po_alloc_group_idx' })
  }

  // ── asset_service_payments / petty_cash_service_allocations ────────────────
  if (!tables.includes('asset_service_payments')) {
    await queryInterface.createTable('asset_service_payments', {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true, allowNull: false },
      locationId: fk('properties', 'RESTRICT', false),
      paymentNumber: { type: DataTypes.STRING(64), allowNull: false },
      serviceLogId: fk('asset_service_logs', 'RESTRICT', false),
      amountPaid: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
      paymentMethod: {
        type: DataTypes.ENUM('CASH', 'UPI', 'DD', 'CHEQUE', 'CARD', 'NET_BANKING', 'OTHER', 'PETTY_CASH'),
        allowNull: false,
        defaultValue: 'CASH',
      },
      paymentReference: { type: DataTypes.STRING(150), allowNull: true },
      bankName: { type: DataTypes.STRING(150), allowNull: true },
      paymentDate: { type: DataTypes.DATE, allowNull: true },
      notes: { type: DataTypes.TEXT, allowNull: true },
      /** The vendor's invoice uploaded with the payment. */
      invoiceUrl: { type: DataTypes.STRING(500), allowNull: true },
      pettyCashId: fk('petty_cash', 'SET NULL', true),
      allocationGroupId: { type: DataTypes.CHAR(36), allowNull: true },
      isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      deletedBy: { type: DataTypes.CHAR(36), allowNull: true },
      deletionReason: { type: DataTypes.TEXT, allowNull: true },
      ...auditColumns,
    })
    await queryInterface.addIndex('asset_service_payments', ['paymentNumber'], {
      name: 'asset_service_payments_number_unique',
      unique: true,
    })
    await queryInterface.addIndex('asset_service_payments', ['locationId'], {
      name: 'asset_service_payments_location_idx',
    })
    await queryInterface.addIndex('asset_service_payments', ['serviceLogId'], {
      name: 'asset_service_payments_service_idx',
    })
    await queryInterface.addIndex('asset_service_payments', ['allocationGroupId'], {
      name: 'asset_service_payments_group_idx',
    })
    await queryInterface.addIndex('asset_service_payments', ['isDeleted', 'isActive'], {
      name: 'asset_service_payments_active_idx',
    })
  }

  if (!tables.includes('petty_cash_service_allocations')) {
    await queryInterface.createTable('petty_cash_service_allocations', {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true, allowNull: false },
      pettyCashId: fk('petty_cash', 'CASCADE', false),
      categoryId: fk('petty_cash_categories', 'SET NULL', true),
      serviceLogId: fk('asset_service_logs', 'RESTRICT', false),
      servicePaymentId: fk('asset_service_payments', 'SET NULL', true),
      assetVendorId: fk('asset_vendors', 'SET NULL', true),
      allocatedAmount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
      allocationPercentage: { type: DataTypes.DECIMAL(5, 2), allowNull: true },
      allocationGroupId: { type: DataTypes.CHAR(36), allowNull: true },
      notes: { type: DataTypes.TEXT, allowNull: true },
      isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      ...auditColumns,
    })
    await queryInterface.addIndex('petty_cash_service_allocations', ['pettyCashId'], {
      name: 'pc_svc_alloc_petty_cash_idx',
    })
    await queryInterface.addIndex('petty_cash_service_allocations', ['serviceLogId'], {
      name: 'pc_svc_alloc_service_idx',
    })
    await queryInterface.addIndex('petty_cash_service_allocations', ['servicePaymentId'], {
      name: 'pc_svc_alloc_payment_idx',
    })
    await queryInterface.addIndex('petty_cash_service_allocations', ['allocationGroupId'], {
      name: 'pc_svc_alloc_group_idx',
    })
  }

  // ── vendor_payments (+ line items, documents) ──────────────────────────────
  if (!tables.includes('vendor_payments')) {
    await queryInterface.createTable('vendor_payments', {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true, allowNull: false },
      locationId: fk('properties', 'RESTRICT', false),
      paymentNumber: { type: DataTypes.STRING(64), allowNull: false },
      expenseDate: { type: DataTypes.DATE, allowNull: false },
      paymentDate: { type: DataTypes.DATE, allowNull: true },
      categoryId: fk('petty_cash_categories', 'SET NULL', true),
      /** Category name(s) as booked; a split payment lists them comma-separated. */
      categoryName: { type: DataTypes.STRING(255), allowNull: true },
      vendorType: { type: DataTypes.ENUM('REGISTERED', 'DIRECT'), allowNull: false, defaultValue: 'DIRECT' },
      supplierId: fk('inventory_vendors', 'SET NULL', true),
      /** A completed asset service's vendor (an asset vendor is not an inventory vendor). */
      assetVendorId: fk('asset_vendors', 'SET NULL', true),
      vendorName: { type: DataTypes.STRING(255), allowNull: false },
      vendorPhone: { type: DataTypes.STRING(50), allowNull: true },
      vendorEmail: { type: DataTypes.STRING(255), allowNull: true },
      vendorAddress: { type: DataTypes.TEXT, allowNull: true },
      residentId: fk('residents', 'SET NULL', true),
      /** What the resident is charged on their bill for this expense. */
      residentCharge: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
      particulars: { type: DataTypes.TEXT, allowNull: false },
      transactionDetails: { type: DataTypes.TEXT, allowNull: true },
      billNumber: { type: DataTypes.STRING(120), allowNull: true },
      poId: fk('inventory_purchase_orders', 'SET NULL', true),
      poNumber: { type: DataTypes.STRING(100), allowNull: true },
      /** The latest PO payment behind this record. */
      poPaymentId: fk('po_payments', 'SET NULL', true),
      /** An asset service log is not a purchase order, so it has its own links. */
      serviceLogId: fk('asset_service_logs', 'SET NULL', true),
      servicePaymentId: fk('asset_service_payments', 'SET NULL', true),
      payableAmount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
      paidAmount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
      paymentMode: {
        type: DataTypes.ENUM(
          'CASH',
          'UPI',
          'NET_BANKING',
          'DD',
          'CHEQUE',
          'CARD',
          'ONLINE',
          'OFFLINE',
          'WITHDRAWAL',
          'PETTY_CASH',
          'OTHER',
        ),
        allowNull: true,
      },
      fundingSource: {
        type: DataTypes.ENUM('PETTY_CASH', 'BANK_EXTERNAL'),
        allowNull: false,
        defaultValue: 'BANK_EXTERNAL',
      },
      paymentStatus: {
        type: DataTypes.ENUM('UNPAID', 'PARTIALLY_PAID', 'UNDER_VERIFICATION', 'PAID'),
        allowNull: false,
        defaultValue: 'UNPAID',
      },
      bankName: { type: DataTypes.STRING(150), allowNull: true },
      referenceNumber: { type: DataTypes.STRING(150), allowNull: true },
      remarks: { type: DataTypes.TEXT, allowNull: true },
      /** Every payment and status change, oldest first. */
      paymentHistory: { type: DataTypes.JSON, allowNull: true },
      acknowledgementChannel: {
        type: DataTypes.ENUM('WHATSAPP', 'EMAIL', 'MANUAL', 'OTHER', 'NOT_SHARED'),
        allowNull: false,
        defaultValue: 'NOT_SHARED',
      },
      acknowledgementSentAt: { type: DataTypes.DATE, allowNull: true },
      acknowledgementRecipient: { type: DataTypes.STRING(255), allowNull: true },
      acknowledgementNotes: { type: DataTypes.TEXT, allowNull: true },
      sourceType: {
        type: DataTypes.ENUM('MANUAL', 'PO', 'PETTY_CASH', 'ASSET'),
        allowNull: false,
        defaultValue: 'MANUAL',
      },
      /** The petty_cash row this payment was funded from (a split payment uses allocationGroupId instead). */
      pettyCashId: fk('petty_cash', 'SET NULL', true),
      allocationGroupId: { type: DataTypes.CHAR(36), allowNull: true },
      isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      deletedBy: { type: DataTypes.CHAR(36), allowNull: true },
      deletionReason: { type: DataTypes.TEXT, allowNull: true },
      ...auditColumns,
    })
    await queryInterface.addIndex('vendor_payments', ['paymentNumber'], {
      name: 'vendor_payments_number_unique',
      unique: true,
    })
    await queryInterface.addIndex('vendor_payments', ['locationId', 'isDeleted', 'expenseDate'], {
      name: 'vendor_payments_location_date_idx',
    })
    await queryInterface.addIndex('vendor_payments', ['locationId', 'paymentStatus'], {
      name: 'vendor_payments_location_status_idx',
    })
    await queryInterface.addIndex('vendor_payments', ['pettyCashId'], { name: 'vendor_payments_petty_cash_idx' })
    await queryInterface.addIndex('vendor_payments', ['allocationGroupId'], {
      name: 'vendor_payments_allocation_group_idx',
    })
    await queryInterface.addIndex('vendor_payments', ['supplierId'], { name: 'vendor_payments_supplier_idx' })
    await queryInterface.addIndex('vendor_payments', ['poId'], { name: 'vendor_payments_po_idx' })
    await queryInterface.addIndex('vendor_payments', ['residentId'], { name: 'vendor_payments_resident_idx' })
    for (const link of VENDOR_PAYMENT_LINKS) {
      await queryInterface.addIndex('vendor_payments', [link.column], { name: link.index })
    }
  } else {
    // An older vendor_payments: add what later steps introduced.
    const columns = await queryInterface.describeTable('vendor_payments')
    if (!columns.vendorAddress) {
      await queryInterface.addColumn('vendor_payments', 'vendorAddress', { type: DataTypes.TEXT, allowNull: true })
    }
    for (const link of VENDOR_PAYMENT_LINKS) {
      if (columns[link.column]) continue
      await queryInterface.addColumn('vendor_payments', link.column, fk(link.table, 'SET NULL', true))
      await queryInterface.addIndex('vendor_payments', [link.column], { name: link.index })
    }
  }

  if (!tables.includes('vendor_payment_line_items')) {
    await queryInterface.createTable('vendor_payment_line_items', {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true, allowNull: false },
      vendorPaymentId: fk('vendor_payments', 'CASCADE', false),
      itemName: { type: DataTypes.STRING(255), allowNull: false },
      billNumber: { type: DataTypes.STRING(120), allowNull: true },
      poId: { type: DataTypes.CHAR(36), allowNull: true },
      poNumber: { type: DataTypes.STRING(100), allowNull: true },
      quantity: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 1 },
      unitPrice: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
      payableAmount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
      paidAmount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
      notes: { type: DataTypes.TEXT, allowNull: true },
      sortOrder: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      ...auditColumns,
    })
    await queryInterface.addIndex('vendor_payment_line_items', ['vendorPaymentId', 'sortOrder'], {
      name: 'vendor_payment_line_items_payment_idx',
    })
  }

  if (!tables.includes('vendor_payment_documents')) {
    await queryInterface.createTable('vendor_payment_documents', {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true, allowNull: false },
      vendorPaymentId: fk('vendor_payments', 'CASCADE', false),
      documentType: { type: DataTypes.ENUM('BILL', 'RECEIPT', 'OTHER'), allowNull: false, defaultValue: 'BILL' },
      documentName: { type: DataTypes.STRING(255), allowNull: false },
      fileUrl: { type: DataTypes.STRING(500), allowNull: true },
      mimeType: { type: DataTypes.STRING(120), allowNull: true },
      fileSize: { type: DataTypes.INTEGER, allowNull: true },
      uploadedBy: { type: DataTypes.CHAR(36), allowNull: true },
      isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      ...auditColumns,
    })
    await queryInterface.addIndex('vendor_payment_documents', ['vendorPaymentId', 'isDeleted'], {
      name: 'vendor_payment_documents_payment_idx',
    })
  }

  // ── resident_petty_cash ────────────────────────────────────────────────────
  if (!tables.includes('resident_petty_cash')) {
    await queryInterface.createTable('resident_petty_cash', {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true, allowNull: false },
      residentId: fk('residents', 'RESTRICT', false),
      /** The resident's property when the entry was made; every list is scoped by it. */
      locationId: fk('properties', 'RESTRICT', false),
      date: { type: DataTypes.DATEONLY, allowNull: false },
      amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
      type: { type: DataTypes.ENUM('ADD', 'DEDUCT'), allowNull: false },
      category: { type: DataTypes.STRING(100), allowNull: false },
      description: { type: DataTypes.TEXT, allowNull: false },
      /** Invoice, receipt or other proof of the transaction. */
      proofUrl: { type: DataTypes.STRING(500), allowNull: true },
      isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      deletedBy: { type: DataTypes.CHAR(36), allowNull: true },
      deletionReason: { type: DataTypes.TEXT, allowNull: true },
      ...auditColumns,
    })
    await queryInterface.addIndex('resident_petty_cash', ['residentId', 'date'], {
      name: 'resident_petty_cash_resident_date_idx',
    })
    await queryInterface.addIndex('resident_petty_cash', ['locationId'], { name: 'resident_petty_cash_location_idx' })
    await queryInterface.addIndex('resident_petty_cash', ['type'], { name: 'resident_petty_cash_type_idx' })
    await queryInterface.addIndex('resident_petty_cash', ['isDeleted', 'isActive'], {
      name: 'resident_petty_cash_active_idx',
    })
  }

  // ── services_invoice.serviceType ───────────────────────────────────────────
  await queryInterface.changeColumn('services_invoice', 'serviceType', {
    type: DataTypes.ENUM(...SERVICE_TYPES_AFTER),
    allowNull: false,
  })
}

export async function down({ context: queryInterface }: Ctx): Promise<void> {
  // Refuse to lose data that cannot be re-typed back to the earlier enums.
  const [invoiceLines] = await queryInterface.sequelize.query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM services_invoice WHERE serviceType IN (${NEW_SERVICE_TYPES.map((t) => `'${t}'`).join(', ')})`,
    { type: QueryTypes.SELECT },
  )
  if (Number(invoiceLines?.n) > 0) {
    throw new Error(
      `Cannot roll back: ${invoiceLines?.n} invoice line(s) are billed from petty cash or vendor expenses. Remove or re-type them first.`,
    )
  }
  await queryInterface.changeColumn('services_invoice', 'serviceType', {
    type: DataTypes.ENUM(...SERVICE_TYPES_BEFORE),
    allowNull: false,
  })

  // Dropped in reverse order of creation so every foreign key goes before the table it points at.
  const tables = await tableNames(queryInterface)
  for (const table of [
    'resident_petty_cash',
    'vendor_payment_documents',
    'vendor_payment_line_items',
    'vendor_payments',
    'petty_cash_service_allocations',
    'asset_service_payments',
    'petty_cash_po_allocations',
    'po_payments',
    'petty_cash',
    'petty_cash_categories',
  ]) {
    if (tables.includes(table)) await queryInterface.dropTable(table)
  }
}
