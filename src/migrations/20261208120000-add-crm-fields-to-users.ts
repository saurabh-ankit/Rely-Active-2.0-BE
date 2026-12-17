import { DataTypes, type QueryInterface } from 'sequelize'

const USERS = 'users'

export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const table = await queryInterface.describeTable(USERS)
  if (!table.isCrmUser) {
    await queryInterface.addColumn(USERS, 'isCrmUser', {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    })
  }
  if (!table.crmRole) {
    await queryInterface.addColumn(USERS, 'crmRole', {
      type: DataTypes.STRING(100),
      allowNull: true,
    })
  }
  if (!table.sourceSystem) {
    await queryInterface.addColumn(USERS, 'sourceSystem', {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: 'ACTIVE',
    })
  }
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const table = await queryInterface.describeTable(USERS)
  if (table.sourceSystem) {
    await queryInterface.removeColumn(USERS, 'sourceSystem')
  }
  if (table.crmRole) {
    await queryInterface.removeColumn(USERS, 'crmRole')
  }
  if (table.isCrmUser) {
    await queryInterface.removeColumn(USERS, 'isCrmUser')
  }
}
