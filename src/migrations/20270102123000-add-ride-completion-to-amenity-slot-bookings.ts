import { DataTypes, type QueryInterface } from 'sequelize'

const TABLE = 'amenity_slot_bookings'
const COMPLETED_AT_COLUMN = 'rideCompletedAt'
const COMPLETED_BY_COLUMN = 'rideCompletedBy'
const COMPLETED_AT_INDEX = 'amenity_slot_bookings_ride_completed_at_idx'

async function getTableNames(queryInterface: QueryInterface): Promise<string[]> {
  const tables = await queryInterface.showAllTables()
  return tables.map((t) => (typeof t === 'string' ? t : (t as { tableName?: string }).tableName || String(t)))
}

async function hasIndex(queryInterface: QueryInterface, table: string, indexName: string): Promise<boolean> {
  const indexes = (await queryInterface.showIndex(table)) as Array<{ name?: string }>
  return indexes.some((idx) => idx.name === indexName)
}

export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const tableNames = await getTableNames(queryInterface)
  if (!tableNames.includes(TABLE)) return

  const columns = await queryInterface.describeTable(TABLE)

  if (!columns[COMPLETED_AT_COLUMN]) {
    await queryInterface.addColumn(TABLE, COMPLETED_AT_COLUMN, {
      type: DataTypes.DATE,
      allowNull: true,
    })
  }

  if (!columns[COMPLETED_BY_COLUMN]) {
    await queryInterface.addColumn(TABLE, COMPLETED_BY_COLUMN, {
      type: DataTypes.UUID,
      allowNull: true,
      references: { model: 'users', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    })
  }

  if (!(await hasIndex(queryInterface, TABLE, COMPLETED_AT_INDEX))) {
    await queryInterface.addIndex(TABLE, [COMPLETED_AT_COLUMN], { name: COMPLETED_AT_INDEX })
  }
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const tableNames = await getTableNames(queryInterface)
  if (!tableNames.includes(TABLE)) return

  const columns = await queryInterface.describeTable(TABLE)

  if (columns[COMPLETED_BY_COLUMN]) {
    await queryInterface.removeColumn(TABLE, COMPLETED_BY_COLUMN)
  }

  if (columns[COMPLETED_AT_COLUMN]) {
    if (await hasIndex(queryInterface, TABLE, COMPLETED_AT_INDEX)) {
      await queryInterface.removeIndex(TABLE, COMPLETED_AT_INDEX)
    }
    await queryInterface.removeColumn(TABLE, COMPLETED_AT_COLUMN)
  }
}
