import { DataTypes, type QueryInterface } from 'sequelize'

/** The discharge / return details filled in when a hospitalized resident comes back. */

const TABLE = 'resident_hospitalizations'

const COLUMNS = {
  dischargeDate: { type: DataTypes.DATEONLY, allowNull: true },
  followUpDate: { type: DataTypes.DATEONLY, allowNull: true },
  dischargingPhysicianSignatureDate: { type: DataTypes.DATEONLY, allowNull: true },
  dischargeTime: { type: DataTypes.STRING(5), allowNull: true },
  dischargeDisposition: { type: DataTypes.STRING(255), allowNull: true },
  dischargeCondition: { type: DataTypes.STRING(255), allowNull: true },
  followUpDoctor: { type: DataTypes.STRING(255), allowNull: true },
  dischargingPhysicianName: { type: DataTypes.STRING(255), allowNull: true },
  dischargeNotes: { type: DataTypes.TEXT, allowNull: true },
  primaryDiagnosis: { type: DataTypes.TEXT, allowNull: true },
  secondaryDiagnoses: { type: DataTypes.TEXT, allowNull: true },
  proceduresPerformed: { type: DataTypes.TEXT, allowNull: true },
  dischargeMedications: { type: DataTypes.TEXT, allowNull: true },
  medicationChanges: { type: DataTypes.TEXT, allowNull: true },
  followUpInstructions: { type: DataTypes.TEXT, allowNull: true },
  activityRestrictions: { type: DataTypes.TEXT, allowNull: true },
  dietInstructions: { type: DataTypes.TEXT, allowNull: true },
  hospitalCourseSummary: { type: DataTypes.TEXT, allowNull: true },
  patientEducationProvided: { type: DataTypes.TEXT, allowNull: true },
  warningSignsToWatchFor: { type: DataTypes.TEXT, allowNull: true },
  dischargeDocuments: { type: DataTypes.JSON, allowNull: true },
}

export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const existing = await queryInterface.describeTable(TABLE)
  for (const [name, definition] of Object.entries(COLUMNS)) {
    if (!existing[name]) await queryInterface.addColumn(TABLE, name, definition)
  }
  console.log(`✅ Added discharge columns to ${TABLE}`)
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const existing = await queryInterface.describeTable(TABLE)
  for (const name of Object.keys(COLUMNS)) {
    if (existing[name]) await queryInterface.removeColumn(TABLE, name)
  }
}
