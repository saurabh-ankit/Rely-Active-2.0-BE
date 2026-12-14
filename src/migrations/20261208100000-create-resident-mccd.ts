import { DataTypes, type QueryInterface } from 'sequelize'
import { LifeRecordStatus } from '../enums/lifeRecord.enum.js'

const TABLE = 'resident_MCCD'
const PEOPLE = ['residents', 'resident_family_members']
const INDEXES = [
  { name: 'idx_life_records_person', fields: ['residentId', 'familyMemberId'] },
  { name: 'idx_life_records_location_status', fields: ['locationId', 'status'] },
]

async function hasTable(queryInterface: QueryInterface): Promise<boolean> {
  const tables = await queryInterface.showAllTables()
  // Some MySQL servers store table names in lower case.
  return tables.some(
    (t) => (typeof t === 'string' ? t : (t as { tableName?: string }).tableName)?.toLowerCase() === TABLE.toLowerCase(),
  )
}

/** The death certificate details, filled in after the doctor's confirmation. */
const text = (length: number) => ({ type: DataTypes.STRING(length), allowNull: true })
const DOCUMENT_COLUMNS = {
  patientName: text(255),
  placeOfDeath: text(255),
  dateOfDeath: { type: DataTypes.DATEONLY, allowNull: true },
  timeOfDeath: text(5),
  patientAddress: { type: DataTypes.TEXT, allowNull: true },
  primaryCauseOfDeath: text(500),
  secondaryCauseOfDeath: text(500),
  ancillaryCauseOfDeath: text(500),
  certificateNumber: text(100),
  certificateIssuedBy: text(255),
  certificateFile: { type: DataTypes.JSON, allowNull: true },
  documentSavedBy: { type: DataTypes.UUID, allowNull: true },
  documentSavedAt: { type: DataTypes.DATE, allowNull: true },
}

/** One row per MCCD request, and a deceased flag on each person of a household. */
export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  for (const table of PEOPLE) {
    if (!(await queryInterface.describeTable(table)).isDeceased) {
      await queryInterface.addColumn(table, 'isDeceased', {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      })
      console.log(`✅ Added ${table}.isDeceased`)
    }
  }
  if (!(await hasTable(queryInterface))) {
    await queryInterface.createTable(TABLE, {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      residentId: {
        type: DataTypes.UUID,
        allowNull: false,
        references: { model: 'residents', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      familyMemberId: { type: DataTypes.UUID, allowNull: true },
      locationId: { type: DataTypes.UUID, allowNull: false },
      status: {
        type: DataTypes.ENUM(...Object.values(LifeRecordStatus)),
        allowNull: false,
        defaultValue: LifeRecordStatus.DEATH_INITIATED,
      },
      incidentAt: { type: DataTypes.DATE, allowNull: false },
      initiatedBy: { type: DataTypes.UUID, allowNull: true },
      confirmedDeathAt: { type: DataTypes.DATE, allowNull: true },
      confirmedBy: { type: DataTypes.UUID, allowNull: true },
      confirmedAt: { type: DataTypes.DATE, allowNull: true },
      rejectedBy: { type: DataTypes.UUID, allowNull: true },
      rejectedAt: { type: DataTypes.DATE, allowNull: true },
      stoppedServices: { type: DataTypes.JSON, allowNull: true },
      createdBy: { type: DataTypes.CHAR(36), allowNull: true },
      updatedBy: { type: DataTypes.CHAR(36), allowNull: true },
      createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
      updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    })
    console.log(`✅ Created table ${TABLE}`)
  }
  const columns = await queryInterface.describeTable(TABLE)
  for (const [name, definition] of Object.entries(DOCUMENT_COLUMNS)) {
    if (!columns[name]) await queryInterface.addColumn(TABLE, name, definition)
  }
  if (!String(columns.status?.type).includes(LifeRecordStatus.MCCD_COMPLETED)) {
    await queryInterface.changeColumn(TABLE, 'status', {
      type: DataTypes.ENUM(...Object.values(LifeRecordStatus)),
      allowNull: false,
      defaultValue: LifeRecordStatus.DEATH_INITIATED,
    })
  }
  // The app's startup sync may have created the table already, without these indexes.
  const existing = (await queryInterface.showIndex(TABLE)) as Array<{ name: string }>
  for (const { name, fields } of INDEXES) {
    if (!existing.some((index) => index.name === name)) await queryInterface.addIndex(TABLE, fields, { name })
  }
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  if (await hasTable(queryInterface)) await queryInterface.dropTable(TABLE)
  for (const table of PEOPLE) {
    if ((await queryInterface.describeTable(table)).isDeceased) {
      await queryInterface.removeColumn(table, 'isDeceased')
    }
  }
}
