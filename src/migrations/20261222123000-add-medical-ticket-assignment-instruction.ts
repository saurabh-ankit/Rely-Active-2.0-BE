import { DataTypes, type QueryInterface } from 'sequelize'

export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const columns = await queryInterface.describeTable('medical_tickets')
  if (!columns.assignmentInstruction) {
    await queryInterface.addColumn('medical_tickets', 'assignmentInstruction', {
      type: DataTypes.TEXT,
      allowNull: true,
    })
  }
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const columns = await queryInterface.describeTable('medical_tickets')
  if (columns.assignmentInstruction) {
    await queryInterface.removeColumn('medical_tickets', 'assignmentInstruction')
  }
}
