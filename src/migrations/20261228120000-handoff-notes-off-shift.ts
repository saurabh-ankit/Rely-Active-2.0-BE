import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * Nurses can write a handoff note outside their shift too: such a note has no shift
 * (shiftAssignmentId, shiftId, shiftStartAt, shiftEndAt are null) and is editable for an hour.
 */

const COLUMNS = {
  shiftAssignmentId: DataTypes.CHAR(36),
  shiftId: DataTypes.CHAR(36),
  shiftStartAt: DataTypes.DATE,
  shiftEndAt: DataTypes.DATE,
} as const

async function hasTable(queryInterface: QueryInterface): Promise<boolean> {
  const tables = await queryInterface.showAllTables()
  return tables
    .map((t) => (typeof t === 'string' ? t : (t as { tableName?: string }).tableName || String(t)))
    .includes('resident_handoff_notes')
}

export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  if (!(await hasTable(queryInterface))) return
  for (const [column, type] of Object.entries(COLUMNS)) {
    await queryInterface.changeColumn('resident_handoff_notes', column, { type, allowNull: true })
  }
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  if (!(await hasTable(queryInterface))) return
  // Off-shift notes cannot keep empty shift columns: remove them before making the columns required.
  await queryInterface.bulkDelete('resident_handoff_notes', { shiftAssignmentId: null })
  for (const [column, type] of Object.entries(COLUMNS)) {
    await queryInterface.changeColumn('resident_handoff_notes', column, { type, allowNull: false })
  }
}
