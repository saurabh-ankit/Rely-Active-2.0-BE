import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize'

/**
 * Incident SOP steps are managed in Global Settings, so a step's key is no longer a fixed
 * list: `incident_sop_steps.stepKey` becomes a plain string (unique per incident type, as before).
 */

const TABLE = 'incident_sop_steps'

async function hasTable(queryInterface: QueryInterface): Promise<boolean> {
  const tables = await queryInterface.showAllTables()
  return tables
    .map((t) => (typeof t === 'string' ? t : (t as { tableName?: string }).tableName || String(t)))
    .includes(TABLE)
}

export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  if (!(await hasTable(queryInterface))) return
  await queryInterface.changeColumn(TABLE, 'stepKey', { type: DataTypes.STRING(80), allowNull: false })
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  if (!(await hasTable(queryInterface))) return
  // Back to an ENUM of the keys in use, so no existing row is lost.
  const rows = await queryInterface.sequelize.query<{ stepKey: string }>(`SELECT DISTINCT stepKey FROM ${TABLE}`, {
    type: QueryTypes.SELECT,
  })
  const keys = rows.map((row) => row.stepKey)
  if (keys.length === 0) keys.push('step')
  await queryInterface.changeColumn(TABLE, 'stepKey', { type: DataTypes.ENUM(...keys), allowNull: false })
}
