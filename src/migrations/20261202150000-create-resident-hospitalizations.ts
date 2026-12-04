import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * Resident hospitalizations: the request (reason, suggested hospital, doctor approval) and the
 * hospitalization note filled before transfer. Also adds residents.isHospitalized, set when the note
 * is submitted and cleared when the resident returns.
 */

const TABLE = 'resident_hospitalizations'

const STATUSES = ['pending_doctor_review', 'hospitalization_pending', 'note_created', 'hospitalised', 'returned']

async function getTableNames(queryInterface: QueryInterface): Promise<string[]> {
  const tables = await queryInterface.showAllTables()
  return tables.map((t) => (typeof t === 'string' ? t : (t as { tableName?: string }).tableName || String(t)))
}

export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const residentCols = await queryInterface.describeTable('residents')
  if (!residentCols.isHospitalized) {
    await queryInterface.addColumn('residents', 'isHospitalized', {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    })
    console.log('✅ Added column isHospitalized to residents')
  }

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
    locationId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'properties', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'CASCADE',
    },
    status: { type: DataTypes.ENUM(...STATUSES), allowNull: false, defaultValue: 'pending_doctor_review' },
    isDoctorApprovalNeeded: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    reasonForHospitalization: { type: DataTypes.TEXT, allowNull: true },
    doctorSuggestedHospital: { type: DataTypes.STRING(500), allowNull: true },
    internalNotes: { type: DataTypes.TEXT, allowNull: true },

    initiatingPhysicianName: { type: DataTypes.STRING(255), allowNull: true },
    hospitalName: { type: DataTypes.STRING(255), allowNull: true },
    hospitalContact: { type: DataTypes.STRING(50), allowNull: true },
    hospitalAddress: { type: DataTypes.TEXT, allowNull: true },
    hospitalEmail: { type: DataTypes.STRING(255), allowNull: true },
    hospitalWebsite: { type: DataTypes.STRING(255), allowNull: true },

    emergencyHotline: { type: DataTypes.STRING(50), allowNull: true },
    ambulanceDirectLine: { type: DataTypes.STRING(50), allowNull: true },
    ambulanceMobile: { type: DataTypes.STRING(50), allowNull: true },
    ambulanceDriverName: { type: DataTypes.STRING(255), allowNull: true },
    ambulanceDriverPhone: { type: DataTypes.STRING(50), allowNull: true },
    ambulancePickupAddress: { type: DataTypes.STRING(500), allowNull: true },
    ambulanceNotes: { type: DataTypes.TEXT, allowNull: true },

    timeRange: { type: DataTypes.STRING(20), allowNull: false, defaultValue: '7d' },
    includeVitals: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    includeMedications: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    includeDoctorNotes: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    includeCriticalInfo: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    includeLastHospitalization: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    includeMedicalReports: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },

    assignedCaregiverUserId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: { model: 'users', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    },
    additionalNotes: { type: DataTypes.TEXT, allowNull: true },
    documents: { type: DataTypes.JSON, allowNull: false },

    submittedAt: { type: DataTypes.DATE, allowNull: true },
    submittedBy: { type: DataTypes.CHAR(36), allowNull: true },
    returnedAt: { type: DataTypes.DATE, allowNull: true },
    isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    createdBy: { type: DataTypes.CHAR(36), allowNull: true },
    updatedBy: { type: DataTypes.CHAR(36), allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  })

  await queryInterface.addIndex(TABLE, ['residentId', 'status'], {
    name: 'idx_resident_hospitalizations_resident_status',
  })
  console.log(`✅ Created table ${TABLE}`)
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  if ((await getTableNames(queryInterface)).includes(TABLE)) await queryInterface.dropTable(TABLE)
  const residentCols = await queryInterface.describeTable('residents')
  if (residentCols.isHospitalized) await queryInterface.removeColumn('residents', 'isHospitalized')
}
