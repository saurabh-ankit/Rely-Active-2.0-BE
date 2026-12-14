import { DataTypes, type QueryInterface } from 'sequelize'
import { PausableServiceType, ServicePauseStatus } from '../enums/residentServicePause.enum.js'

const TABLE = 'resident_service_pauses'

async function getTableNames(queryInterface: QueryInterface): Promise<string[]> {
  const tables = await queryInterface.showAllTables()
  return tables.map((t) => (typeof t === 'string' ? t : (t as { tableName?: string }).tableName || String(t)))
}

/** One row per paused service item; resuming closes the row, so the pause history is kept. */
export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  if ((await getTableNames(queryInterface)).includes(TABLE)) return
  await queryInterface.createTable(TABLE, {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    residentId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'residents', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'CASCADE',
    },
    familyMemberId: { type: DataTypes.UUID, allowNull: true },
    locationId: { type: DataTypes.UUID, allowNull: false },
    serviceType: { type: DataTypes.ENUM(...Object.values(PausableServiceType)), allowNull: false },
    sourceId: { type: DataTypes.UUID, allowNull: false },
    sourceLabel: { type: DataTypes.STRING(255), allowNull: false },
    status: {
      type: DataTypes.ENUM(...Object.values(ServicePauseStatus)),
      allowNull: false,
      defaultValue: ServicePauseStatus.PAUSED,
    },
    reason: { type: DataTypes.TEXT, allowNull: true },
    expectedResumeDate: { type: DataTypes.DATEONLY, allowNull: true },
    pausedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    pausedBy: { type: DataTypes.UUID, allowNull: true },
    resumedAt: { type: DataTypes.DATE, allowNull: true },
    resumedBy: { type: DataTypes.UUID, allowNull: true },
    createdBy: { type: DataTypes.CHAR(36), allowNull: true },
    updatedBy: { type: DataTypes.CHAR(36), allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  })
  await queryInterface.addIndex(TABLE, ['residentId', 'status'], { name: 'idx_service_pauses_resident_status' })
  await queryInterface.addIndex(TABLE, ['serviceType', 'sourceId', 'status'], {
    name: 'idx_service_pauses_source_status',
  })
  console.log(`✅ Created table ${TABLE}`)
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  if ((await getTableNames(queryInterface)).includes(TABLE)) await queryInterface.dropTable(TABLE)
}
