import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * Department budgets and expense approvals.
 *
 * - department_budgets: what one department may spend at one property. `availableAmount` is the money
 *   left (topped up any time, no period); `expenseLimit` is the largest single expense that needs no
 *   approval (NULL = no limit). A department without a row is not checked.
 * - department_budget_transactions: the ledger behind `availableAmount` (top-ups, adjustments, expenses
 *   and their reversals). (budgetId, sourceType, sourceId, type) is unique, so an expense is deducted from a department only once.
 * - expense_approval_requests: an expense held for approval by the requester's Reports to. Nothing is
 *   recorded until it is approved; `payload` holds the validated input so it can be replayed.
 *
 * Every step is guarded, so the migration can be re-run on a database that already has some of it.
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

const BUDGET_TRANSACTION_TYPES = ['TOP_UP', 'ADJUSTMENT', 'EXPENSE', 'REVERSAL']
const REQUEST_SOURCE_TYPES = ['PETTY_CASH', 'VENDOR_PAYMENT', 'PO_PAYMENT', 'SERVICE_PAYMENT']
const REQUEST_STATUSES = ['PENDING', 'APPROVED', 'REJECTED']

export async function up({ context: queryInterface }: Ctx): Promise<void> {
  const tables = await tableNames(queryInterface)

  if (!tables.includes('department_budgets')) {
    await queryInterface.createTable('department_budgets', {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true, allowNull: false },
      departmentId: fk('departments', 'CASCADE', false),
      locationId: fk('properties', 'CASCADE', false),
      expenseLimit: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
      availableAmount: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
      isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      ...auditColumns,
    })
    await queryInterface.addIndex('department_budgets', ['departmentId', 'locationId'], {
      unique: true,
      name: 'department_budgets_department_location_uq',
    })
    await queryInterface.addIndex('department_budgets', ['locationId'], { name: 'department_budgets_location_idx' })
  }

  if (!tables.includes('department_budget_transactions')) {
    await queryInterface.createTable('department_budget_transactions', {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true, allowNull: false },
      budgetId: fk('department_budgets', 'CASCADE', false),
      type: { type: DataTypes.ENUM(...BUDGET_TRANSACTION_TYPES), allowNull: false },
      /** Signed: money in is positive, money out is negative. */
      amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
      balanceAfter: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
      /** What caused an EXPENSE / REVERSAL (PETTY_CASH, VENDOR_PAYMENT, PO_PAYMENT, SERVICE_PAYMENT); NULL for top-ups. */
      sourceType: { type: DataTypes.STRING(30), allowNull: true },
      sourceId: { type: DataTypes.CHAR(36), allowNull: true },
      requestId: { type: DataTypes.CHAR(36), allowNull: true },
      note: { type: DataTypes.STRING(500), allowNull: true },
      ...auditColumns,
    })
    await queryInterface.addIndex('department_budget_transactions', ['budgetId', 'createdAt'], {
      name: 'department_budget_tx_budget_idx',
    })
    // One expense can take money from several departments (a split), but only once from each.
    // NULL source columns (top-ups) never collide in a MySQL unique index.
    await queryInterface.addIndex('department_budget_transactions', ['budgetId', 'sourceType', 'sourceId', 'type'], {
      unique: true,
      name: 'department_budget_tx_source_uq',
    })
  }

  if (!tables.includes('expense_approval_requests')) {
    await queryInterface.createTable('expense_approval_requests', {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true, allowNull: false },
      locationId: fk('properties', 'CASCADE', false),
      departmentId: fk('departments', 'RESTRICT', false),
      sourceType: { type: DataTypes.ENUM(...REQUEST_SOURCE_TYPES), allowNull: false },
      amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
      /** LIMIT_EXCEEDED and / or BUDGET_EXCEEDED. */
      reasons: { type: DataTypes.JSON, allowNull: false },
      limitSnapshot: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
      availableSnapshot: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
      /** The validated input (and uploaded file URLs), replayed when the request is approved. */
      payload: { type: DataTypes.JSON, allowNull: false },
      summary: { type: DataTypes.STRING(500), allowNull: false },
      requestedBy: fk('users', 'RESTRICT', false),
      /** The requester's Reports to; NULL = no one, so the property's Admins and Super Admins decide. */
      approverId: fk('users', 'SET NULL', true),
      status: { type: DataTypes.ENUM(...REQUEST_STATUSES), allowNull: false, defaultValue: 'PENDING' },
      decidedBy: fk('users', 'SET NULL', true),
      decidedAt: { type: DataTypes.DATE, allowNull: true },
      decisionNote: { type: DataTypes.TEXT, allowNull: true },
      resultEntityType: { type: DataTypes.STRING(30), allowNull: true },
      resultEntityId: { type: DataTypes.CHAR(36), allowNull: true },
      ...auditColumns,
    })
    await queryInterface.addIndex('expense_approval_requests', ['locationId', 'status', 'createdAt'], {
      name: 'expense_approval_requests_location_status_idx',
    })
    await queryInterface.addIndex('expense_approval_requests', ['requestedBy'], {
      name: 'expense_approval_requests_requester_idx',
    })
    await queryInterface.addIndex('expense_approval_requests', ['approverId', 'status'], {
      name: 'expense_approval_requests_approver_idx',
    })
  }
}

export async function down({ context: queryInterface }: Ctx): Promise<void> {
  const tables = await tableNames(queryInterface)
  // Reverse order of creation so every foreign key goes before the table it points at.
  for (const table of ['expense_approval_requests', 'department_budget_transactions', 'department_budgets']) {
    if (tables.includes(table)) await queryInterface.dropTable(table)
  }
}
