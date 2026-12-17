import { DataTypes, type QueryInterface } from 'sequelize'

const TABLE = 'resident_service_pauses'
const COLUMN = 'timeOfDay'

/**
 * A medication / insulin can be paused for one time of its day (e.g. only the 10:00 AM dose).
 * `timeOfDay` is null when the whole item is paused, which is how every existing pause is stored.
 */
export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const columns = await queryInterface.describeTable(TABLE)
  if (columns[COLUMN]) return
  await queryInterface.addColumn(TABLE, COLUMN, { type: DataTypes.STRING(16), allowNull: true })
  console.log(`✅ Added ${TABLE}.${COLUMN}`)
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const columns = await queryInterface.describeTable(TABLE)
  if (columns[COLUMN]) await queryInterface.removeColumn(TABLE, COLUMN)
}
