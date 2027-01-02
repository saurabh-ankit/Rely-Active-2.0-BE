import { DataTypes, type QueryInterface } from 'sequelize'

const TABLE = 'amenity_slot_bookings'
const VEHICLE_COLUMN = 'vehicleId'
const DRIVER_COLUMN = 'driverUserId'
const VEHICLE_INDEX = 'amenity_slot_bookings_vehicle_idx'
const DRIVER_INDEX = 'amenity_slot_bookings_driver_idx'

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

  if (!columns[VEHICLE_COLUMN]) {
    await queryInterface.addColumn(TABLE, VEHICLE_COLUMN, {
      type: DataTypes.UUID,
      allowNull: true,
      references: { model: 'amenity_vehicles', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    })
  }

  if (!columns[DRIVER_COLUMN]) {
    await queryInterface.addColumn(TABLE, DRIVER_COLUMN, {
      type: DataTypes.UUID,
      allowNull: true,
      references: { model: 'users', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    })
  }

  if (!(await hasIndex(queryInterface, TABLE, VEHICLE_INDEX))) {
    await queryInterface.addIndex(TABLE, [VEHICLE_COLUMN], { name: VEHICLE_INDEX })
  }
  if (!(await hasIndex(queryInterface, TABLE, DRIVER_INDEX))) {
    await queryInterface.addIndex(TABLE, [DRIVER_COLUMN], { name: DRIVER_INDEX })
  }
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const tableNames = await getTableNames(queryInterface)
  if (!tableNames.includes(TABLE)) return

  const columns = await queryInterface.describeTable(TABLE)

  if (columns[DRIVER_COLUMN]) {
    if (await hasIndex(queryInterface, TABLE, DRIVER_INDEX)) {
      await queryInterface.removeIndex(TABLE, DRIVER_INDEX)
    }
    await queryInterface.removeColumn(TABLE, DRIVER_COLUMN)
  }

  if (columns[VEHICLE_COLUMN]) {
    if (await hasIndex(queryInterface, TABLE, VEHICLE_INDEX)) {
      await queryInterface.removeIndex(TABLE, VEHICLE_INDEX)
    }
    await queryInterface.removeColumn(TABLE, VEHICLE_COLUMN)
  }
}
