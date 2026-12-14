import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * Global structural change:
 * Add nullable `tenureType` (RTL, RENTAL, SHORT_STAY) and `contractEndDate` on `residents`,
 * and backfill existing residents (`OWNER` -> `RTL`, `TENANT` -> `RENTAL`).
 */
export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const table = await queryInterface.describeTable('residents')
  if (!table.tenureType) {
    await queryInterface.addColumn('residents', 'tenureType', {
      type: DataTypes.ENUM('RTL', 'RENTAL', 'SHORT_STAY'),
      allowNull: true,
    })
  }
  if (!table.contractEndDate) {
    await queryInterface.addColumn('residents', 'contractEndDate', {
      type: DataTypes.DATEONLY,
      allowNull: true,
    })
  }

  await queryInterface.sequelize.query(
    `UPDATE residents
     SET tenureType = IF(residentType = 'OWNER', 'RTL', 'RENTAL')
     WHERE tenureType IS NULL`,
  )
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const table = await queryInterface.describeTable('residents')
  if (table.contractEndDate) {
    await queryInterface.removeColumn('residents', 'contractEndDate')
  }
  if (table.tenureType) {
    await queryInterface.removeColumn('residents', 'tenureType')
  }
}
