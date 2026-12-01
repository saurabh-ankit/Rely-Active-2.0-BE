import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * Gives every clinical record an owner inside the household: residentId stays the household
 * (owner/tenant) record, familyMemberId says which family member the record is about.
 * NULL familyMemberId = the resident themselves, so all existing rows keep meaning what they did.
 */
const TABLES = [
  'resident_allergies',
  'resident_care_teams',
  'resident_condition_logs',
  'resident_documents',
  'resident_fluid_balances',
  'resident_incidents',
  'resident_insulin',
  'resident_lab_reports',
  'resident_medication_administrations',
  'resident_medications',
  'resident_vitals',
] as const

const indexName = (table: string) => `${table}_resident_family_member_idx`

export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  for (const table of TABLES) {
    const cols = await queryInterface.describeTable(table)
    if (cols.familyMemberId) continue
    await queryInterface.addColumn(table, 'familyMemberId', {
      type: DataTypes.UUID,
      allowNull: true,
      references: { model: 'resident_family_members', key: 'id' },
      onUpdate: 'CASCADE',
      // Never SET NULL: that would silently move a family member's records onto the resident.
      // Family members are soft-deleted, so RESTRICT only blocks an accidental hard delete.
      onDelete: 'RESTRICT',
      comment: 'FK -> resident_family_members.id; NULL = the resident (residentId) themselves',
    })
    await queryInterface.addIndex(table, ['residentId', 'familyMemberId'], { name: indexName(table) })
  }
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  for (const table of TABLES) {
    const cols = await queryInterface.describeTable(table)
    if (!cols.familyMemberId) continue
    await queryInterface.removeIndex(table, indexName(table)).catch(() => undefined)
    await queryInterface.removeColumn(table, 'familyMemberId')
  }
}
