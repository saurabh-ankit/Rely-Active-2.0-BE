import { DataTypes, type QueryInterface } from 'sequelize'

/** The doctor who acknowledged (approved) the request, and when. */
export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const cols = await queryInterface.describeTable('resident_hospitalizations')
  if (!cols.acknowledgedBy) {
    await queryInterface.addColumn('resident_hospitalizations', 'acknowledgedBy', {
      type: DataTypes.UUID,
      allowNull: true,
      comment: 'FK -> users.id (doctor who approved)',
    })
  }
  if (!cols.acknowledgedAt) {
    await queryInterface.addColumn('resident_hospitalizations', 'acknowledgedAt', {
      type: DataTypes.DATE,
      allowNull: true,
    })
  }
  console.log('✅ Added acknowledgement columns to resident_hospitalizations')
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const cols = await queryInterface.describeTable('resident_hospitalizations')
  if (cols.acknowledgedAt) await queryInterface.removeColumn('resident_hospitalizations', 'acknowledgedAt')
  if (cols.acknowledgedBy) await queryInterface.removeColumn('resident_hospitalizations', 'acknowledgedBy')
}
