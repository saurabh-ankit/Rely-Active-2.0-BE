import { DataTypes, type QueryInterface } from 'sequelize'

/** The generated hospitalization note (PDF) is stored with the hospitalization. */
export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const cols = await queryInterface.describeTable('resident_hospitalizations')
  if (!cols.pdfUrl) {
    await queryInterface.addColumn('resident_hospitalizations', 'pdfUrl', { type: DataTypes.TEXT, allowNull: true })
    console.log('✅ Added column pdfUrl to resident_hospitalizations')
  }
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const cols = await queryInterface.describeTable('resident_hospitalizations')
  if (cols.pdfUrl) await queryInterface.removeColumn('resident_hospitalizations', 'pdfUrl')
}
