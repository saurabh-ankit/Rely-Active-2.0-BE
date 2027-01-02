import { DataTypes, type QueryInterface } from 'sequelize'

async function getTableNames(queryInterface: QueryInterface): Promise<string[]> {
  const tables = await queryInterface.showAllTables()
  return tables.map((t) => (typeof t === 'string' ? t : (t as { tableName?: string }).tableName || String(t)))
}

/**
 * Amenity type: STANDARD or TRANSPORTATION.
 * Existing rows default to STANDARD, then known transportation rows are backfilled.
 */
export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const tableNames = await getTableNames(queryInterface)
  if (!tableNames.includes('amenities')) return

  const columns = await queryInterface.describeTable('amenities')
  if (!columns.amenityKind) {
    await queryInterface.addColumn('amenities', 'amenityKind', {
      type: DataTypes.ENUM('STANDARD', 'TRANSPORTATION'),
      allowNull: false,
      defaultValue: 'STANDARD',
    })
  }

  await queryInterface.sequelize.query(
    `UPDATE amenities
     SET amenityKind = 'TRANSPORTATION'
     WHERE LOWER(TRIM(name)) = 'transportation'`,
  )
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const tableNames = await getTableNames(queryInterface)
  if (!tableNames.includes('amenities')) return

  const columns = await queryInterface.describeTable('amenities')
  if (columns.amenityKind) {
    await queryInterface.removeColumn('amenities', 'amenityKind')
  }
}
