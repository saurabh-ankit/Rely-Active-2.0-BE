import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * Employees report only to the admin chosen for them at each property; with none chosen they are
 * "Not reporting". The per-property primary admin (fallback) is no longer used.
 */
export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const cols = await queryInterface.describeTable('properties')
  if (cols.primaryAdminUserId) await queryInterface.removeColumn('properties', 'primaryAdminUserId')
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const cols = await queryInterface.describeTable('properties')
  if (cols.primaryAdminUserId) return
  await queryInterface.addColumn('properties', 'primaryAdminUserId', {
    type: DataTypes.UUID,
    allowNull: true,
    references: { model: 'users', key: 'id' },
    onUpdate: 'CASCADE',
    onDelete: 'SET NULL',
  })
}
