import { DataTypes, type QueryInterface } from 'sequelize'
import { ResidentInOutStatus } from '../enums/residentInOut.enum.js'

const TABLE = 'resident_in_out_logs'
const PAUSES = 'resident_service_pauses'
const INDEX = 'idx_in_out_logs_resident_status'

async function getTableNames(queryInterface: QueryInterface): Promise<string[]> {
  const tables = await queryInterface.showAllTables()
  return tables.map((t) => (typeof t === 'string' ? t : (t as { tableName?: string }).tableName || String(t)))
}

/** One row per resident exit, and a link from each service pause to the exit that created it. */
export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  if (!(await getTableNames(queryInterface)).includes(TABLE)) {
    await queryInterface.createTable(TABLE, {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      residentId: {
        type: DataTypes.UUID,
        allowNull: false,
        references: { model: 'residents', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      locationId: { type: DataTypes.UUID, allowNull: false },
      status: {
        type: DataTypes.ENUM(...Object.values(ResidentInOutStatus)),
        allowNull: false,
        defaultValue: ResidentInOutStatus.OUT,
      },
      outAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
      outBy: { type: DataTypes.UUID, allowNull: true },
      outReason: { type: DataTypes.TEXT, allowNull: true },
      expectedReturnDate: { type: DataTypes.DATEONLY, allowNull: true },
      inAt: { type: DataTypes.DATE, allowNull: true },
      inBy: { type: DataTypes.UUID, allowNull: true },
      inNote: { type: DataTypes.TEXT, allowNull: true },
      createdBy: { type: DataTypes.CHAR(36), allowNull: true },
      updatedBy: { type: DataTypes.CHAR(36), allowNull: true },
      createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
      updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    })
    console.log(`✅ Created table ${TABLE}`)
  }
  // The app's startup sync may have created the table already, without this index.
  const indexes = (await queryInterface.showIndex(TABLE)) as Array<{ name: string }>
  if (!indexes.some((index) => index.name === INDEX)) {
    await queryInterface.addIndex(TABLE, ['residentId', 'status'], { name: INDEX })
  }
  if (!(await queryInterface.describeTable(PAUSES)).inOutId) {
    await queryInterface.addColumn(PAUSES, 'inOutId', { type: DataTypes.UUID, allowNull: true })
    await queryInterface.addIndex(PAUSES, ['inOutId'], { name: 'idx_service_pauses_in_out' })
    console.log(`✅ Added ${PAUSES}.inOutId`)
  }
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  if ((await queryInterface.describeTable(PAUSES)).inOutId) await queryInterface.removeColumn(PAUSES, 'inOutId')
  if ((await getTableNames(queryInterface)).includes(TABLE)) await queryInterface.dropTable(TABLE)
}
