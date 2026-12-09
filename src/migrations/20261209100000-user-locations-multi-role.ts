import { randomUUID } from 'node:crypto'
import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * An employee can hold several roles, each tied to one department (its L3 flow), each at its
 * own properties: Operational Staff (EMPLOYEE) plus any number of named "Other" roles.
 *
 * - roles: seed OTHER; the Caretaker role is shown as "Caregiver" (its code stays CARETAKER).
 * - user_locations: one row per user × role × property. `roleName` holds the name of an OTHER
 *   role ("Driver"). The unique key moves from (userId, locId) to (userId, locId, departmentId):
 *   one flow per property per person.
 * - shift_assignments.userLocationId: NULL = the shift covers all of the person's roles at that
 *   property (every existing shift); set = the shift is only for that role.
 */

const UL = 'user_locations'
const SA = 'shift_assignments'

async function indexExists(qi: QueryInterface, table: string, name: string): Promise<boolean> {
  const [rows] = (await qi.sequelize.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND INDEX_NAME = :name LIMIT 1`,
    { replacements: { table, name } },
  )) as [unknown[], unknown]
  return rows.length > 0
}

export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const existing = await queryInterface.rawSelect('roles', { where: { code: 'OTHER' } }, ['id'])
  if (!existing) {
    const now = new Date()
    await queryInterface.bulkInsert('roles', [
      {
        id: randomUUID(),
        name: 'Other',
        code: 'OTHER',
        description: 'Named operational role mapped to one department (e.g. Driver)',
        isSystem: true,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      },
    ])
  }

  await queryInterface.bulkUpdate(
    'roles',
    { name: 'Caregiver', description: 'Assigned resident caregiver', updatedAt: new Date() },
    { code: 'CARETAKER' },
  )

  await queryInterface.addColumn(UL, 'roleName', {
    type: DataTypes.STRING(100),
    allowNull: true,
    comment: 'Name of an OTHER role (e.g. Driver); NULL for every other role',
  })

  // New unique key first: it also starts with userId, so nothing loses its index in between.
  await queryInterface.addIndex(UL, ['userId', 'locId', 'departmentId'], {
    unique: true,
    name: 'uk_user_location_department',
  })
  if (await indexExists(queryInterface, UL, 'uk_user_location')) {
    await queryInterface.removeIndex(UL, 'uk_user_location')
  }
  await queryInterface.addIndex(UL, ['userId', 'departmentId'], { name: 'idx_user_locations_user_department' })
  await queryInterface.addIndex(UL, ['locId', 'departmentId', 'isActive'], {
    name: 'idx_user_locations_loc_department',
  })

  await queryInterface.addColumn(SA, 'userLocationId', {
    type: 'CHAR(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin',
    allowNull: true,
    comment: 'Role this shift is for (user_locations row); NULL = all of the person’s roles at the property',
  })
  await queryInterface.addConstraint(SA, {
    fields: ['userLocationId'],
    type: 'foreign key',
    name: 'fk_shift_assignments_user_location',
    references: { table: UL, field: 'id' },
    onDelete: 'SET NULL',
    onUpdate: 'CASCADE',
  })
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  await queryInterface.removeConstraint(SA, 'fk_shift_assignments_user_location')
  await queryInterface.removeColumn(SA, 'userLocationId')

  await queryInterface.removeIndex(UL, 'idx_user_locations_loc_department')
  await queryInterface.removeIndex(UL, 'idx_user_locations_user_department')
  // Fails if someone now holds two roles at one property; resolve those rows first.
  await queryInterface.addIndex(UL, ['userId', 'locId'], { unique: true, name: 'uk_user_location' })
  await queryInterface.removeIndex(UL, 'uk_user_location_department')
  await queryInterface.removeColumn(UL, 'roleName')
  // The OTHER role row stays: user_locations may still point at it.
  await queryInterface.bulkUpdate(
    'roles',
    { name: 'Caretaker', description: 'Assigned resident caretaker', updatedAt: new Date() },
    { code: 'CARETAKER' },
  )
}
