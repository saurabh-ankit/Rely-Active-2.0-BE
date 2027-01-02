import { DataTypes, type QueryInterface } from 'sequelize'

async function getTableNames(queryInterface: QueryInterface): Promise<string[]> {
  const tables = await queryInterface.showAllTables()
  return tables.map((t) => (typeof t === 'string' ? t : (t as { tableName?: string }).tableName || String(t)))
}

export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const tableNames = await getTableNames(queryInterface)
  if (tableNames.includes('amenity_vehicles')) return

  await queryInterface.createTable('amenity_vehicles', {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true, allowNull: false },
    propertyAmenityId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'property_amenities', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'CASCADE',
    },
    name: { type: DataTypes.STRING(120), allowNull: false },
    vehicleNumber: { type: DataTypes.STRING(50), allowNull: false },
    seatCapacity: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    createdBy: { type: DataTypes.CHAR(36), allowNull: true },
    updatedBy: { type: DataTypes.CHAR(36), allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  })

  await queryInterface.addIndex('amenity_vehicles', ['propertyAmenityId', 'vehicleNumber'], {
    unique: true,
    name: 'amenity_vehicles_property_number_unique',
  })
  await queryInterface.addIndex('amenity_vehicles', ['propertyAmenityId', 'isDeleted'], {
    name: 'amenity_vehicles_property_idx',
  })
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const tableNames = await getTableNames(queryInterface)
  if (tableNames.includes('amenity_vehicles')) {
    await queryInterface.dropTable('amenity_vehicles')
  }
}
