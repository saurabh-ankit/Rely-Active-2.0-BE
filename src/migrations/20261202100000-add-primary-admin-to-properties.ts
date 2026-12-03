import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * Managers are retired: employees report to an admin of their property. Each property names a
 * primary admin, who receives the reports of anyone without a chosen admin and of admins who leave.
 * NULL = use the property's longest-serving active admin.
 */
export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const cols = await queryInterface.describeTable('properties')
  if (cols.primaryAdminUserId) return
  await queryInterface.addColumn('properties', 'primaryAdminUserId', {
    type: DataTypes.UUID,
    allowNull: true,
    references: { model: 'users', key: 'id' },
    onUpdate: 'CASCADE',
    onDelete: 'SET NULL',
    comment: 'FK -> users.id; the property admin employees report to by default',
  })
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const cols = await queryInterface.describeTable('properties')
  if (cols.primaryAdminUserId) await queryInterface.removeColumn('properties', 'primaryAdminUserId')
}
