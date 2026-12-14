import type { QueryInterface } from 'sequelize'

/**
 * Caregiver role for the L3 app (care tasks only):
 * - roles: the old code CARETAKER becomes CAREGIVER (name "Caregiver"); the role keeps its id, so staff keep it.
 * - resident_care_teams.role: adds CAREGIVER so caregivers can have a care team, like nurses.
 * `down` removes CAREGIVER care team rows (soft-deleted or not), narrows the enum back and restores CARETAKER.
 */
export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const sequelize = queryInterface.sequelize
  await sequelize.query(
    "UPDATE roles SET code = 'CAREGIVER', name = 'Caregiver', description = 'Assigned resident caregiver', updatedAt = NOW() WHERE code = 'CARETAKER'",
  )
  await sequelize.query(
    "ALTER TABLE resident_care_teams MODIFY COLUMN role ENUM('DOCTOR','NURSE','CAREGIVER') NOT NULL",
  )
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const sequelize = queryInterface.sequelize
  await sequelize.query("DELETE FROM resident_care_teams WHERE role = 'CAREGIVER'")
  await sequelize.query("ALTER TABLE resident_care_teams MODIFY COLUMN role ENUM('DOCTOR','NURSE') NOT NULL")
  await sequelize.query("UPDATE roles SET code = 'CARETAKER', updatedAt = NOW() WHERE code = 'CAREGIVER'")
}
