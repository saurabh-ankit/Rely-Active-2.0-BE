import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * Nurse handoff notes: what a nurse leaves for the next shift about one resident (or family member).
 * One row per nurse, per person, per shift; the nurse can edit it until an hour after the shift ends.
 * Shown under "Previous nurse handoff notes" on the resident's details.
 */

async function tableNames(queryInterface: QueryInterface): Promise<string[]> {
  const tables = await queryInterface.showAllTables()
  return tables.map((t) => (typeof t === 'string' ? t : (t as { tableName?: string }).tableName || String(t)))
}

export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const tables = await tableNames(queryInterface)
  if (tables.includes('resident_handoff_notes')) return

  await queryInterface.createTable('resident_handoff_notes', {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true, allowNull: false },
    residentId: { type: DataTypes.CHAR(36), allowNull: false },
    familyMemberId: { type: DataTypes.CHAR(36), allowNull: true },
    subjectKey: { type: DataTypes.STRING(36), allowNull: false },
    locationId: { type: DataTypes.CHAR(36), allowNull: false },
    authorUserId: { type: DataTypes.CHAR(36), allowNull: false },
    shiftAssignmentId: { type: DataTypes.CHAR(36), allowNull: false },
    shiftId: { type: DataTypes.CHAR(36), allowNull: false },
    shiftName: { type: DataTypes.STRING(100), allowNull: true },
    shiftDate: { type: DataTypes.DATEONLY, allowNull: false },
    shiftStartAt: { type: DataTypes.DATE, allowNull: false },
    shiftEndAt: { type: DataTypes.DATE, allowNull: false },
    editableUntil: { type: DataTypes.DATE, allowNull: false },
    note: { type: DataTypes.TEXT, allowNull: false },
    photos: { type: DataTypes.JSON, allowNull: true },
    voiceNotes: { type: DataTypes.JSON, allowNull: true },
    isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    createdBy: { type: DataTypes.CHAR(36), allowNull: true },
    updatedBy: { type: DataTypes.CHAR(36), allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  })
  await queryInterface.addIndex(
    'resident_handoff_notes',
    ['authorUserId', 'residentId', 'subjectKey', 'shiftAssignmentId', 'shiftDate'],
    { name: 'resident_handoff_notes_author_shift_unique', unique: true },
  )
  await queryInterface.addIndex('resident_handoff_notes', ['residentId', 'createdAt'], {
    name: 'resident_handoff_notes_resident_idx',
  })
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const tables = await tableNames(queryInterface)
  if (tables.includes('resident_handoff_notes')) await queryInterface.dropTable('resident_handoff_notes')
}
