import { DataTypes, type QueryInterface } from 'sequelize'

const TABLE = 'amenity_vehicles'
const COLUMN = 'driverUserId'
const INDEX = 'amenity_vehicles_driver_idx'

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
  if (!columns[COLUMN]) {
    await queryInterface.addColumn(TABLE, COLUMN, {
      type: DataTypes.UUID,
      allowNull: true,
      references: { model: 'users', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    })
  }

  if (!(await hasIndex(queryInterface, TABLE, INDEX))) {
    await queryInterface.addIndex(TABLE, [COLUMN], { name: INDEX })
  }
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const tableNames = await getTableNames(queryInterface)
  if (!tableNames.includes(TABLE)) return

  const columns = await queryInterface.describeTable(TABLE)
  if (!columns[COLUMN]) return

  if (await hasIndex(queryInterface, TABLE, INDEX)) {
    await queryInterface.removeIndex(TABLE, INDEX)
  }
  await queryInterface.removeColumn(TABLE, COLUMN)
}
