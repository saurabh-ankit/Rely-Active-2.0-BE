import { randomUUID } from 'node:crypto'
import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize'

/**
 * A hospitalization can have several caregivers. Replaces resident_hospitalizations.assignedCaregiverUserId
 * with the join table resident_hospitalization_caregivers, carrying over any caregiver already assigned.
 */

const TABLE = 'resident_hospitalization_caregivers'
const PARENT = 'resident_hospitalizations'

async function getTableNames(queryInterface: QueryInterface): Promise<string[]> {
  const tables = await queryInterface.showAllTables()
  return tables.map((t) => (typeof t === 'string' ? t : (t as { tableName?: string }).tableName || String(t)))
}

export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  if (!(await getTableNames(queryInterface)).includes(TABLE)) {
    await queryInterface.createTable(TABLE, {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      hospitalizationId: {
        type: DataTypes.UUID,
        allowNull: false,
        references: { model: PARENT, key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      userId: {
        type: DataTypes.UUID,
        allowNull: false,
        references: { model: 'users', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      createdBy: { type: DataTypes.CHAR(36), allowNull: true },
      updatedBy: { type: DataTypes.CHAR(36), allowNull: true },
      createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
      updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    })
    await queryInterface.addIndex(TABLE, ['hospitalizationId', 'userId'], {
      unique: true,
      name: 'uq_resident_hospitalization_caregivers_hosp_user',
    })
    console.log(`✅ Created table ${TABLE}`)
  }

  const cols = await queryInterface.describeTable(PARENT)
  if (!cols.assignedCaregiverUserId) return

  const sequelize = queryInterface.sequelize
  const rows = await sequelize.query<{ id: string; assignedCaregiverUserId: string }>(
    `SELECT id, assignedCaregiverUserId FROM ${PARENT} WHERE assignedCaregiverUserId IS NOT NULL`,
    { type: QueryTypes.SELECT },
  )
  const now = new Date()
  if (rows.length > 0) {
    await queryInterface.bulkInsert(
      TABLE,
      rows.map((r) => ({
        id: randomUUID(),
        hospitalizationId: r.id,
        userId: r.assignedCaregiverUserId,
        createdAt: now,
        updatedAt: now,
      })),
    )
  }

  const fks = (await queryInterface.getForeignKeyReferencesForTable(PARENT)) as Array<{
    constraintName?: string
    columnName?: string
  }>
  for (const fk of fks) {
    if (fk.columnName === 'assignedCaregiverUserId' && fk.constraintName) {
      await queryInterface.removeConstraint(PARENT, fk.constraintName)
    }
  }
  await queryInterface.removeColumn(PARENT, 'assignedCaregiverUserId')
  console.log('✅ Moved assignedCaregiverUserId into resident_hospitalization_caregivers')
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const cols = await queryInterface.describeTable(PARENT)
  if (!cols.assignedCaregiverUserId) {
    await queryInterface.addColumn(PARENT, 'assignedCaregiverUserId', { type: DataTypes.UUID, allowNull: true })
  }
  if ((await getTableNames(queryInterface)).includes(TABLE)) await queryInterface.dropTable(TABLE)
}
