import { randomUUID } from 'node:crypto'
import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize'

/**
 * An employee can hold several roles, each tied to one department (its L3 flow), each at its
 * own properties: Operational Staff (EMPLOYEE) plus any number of named "Other" roles.
 *
 * - roles: seed OTHER; the Caretaker role is shown as "Caregiver" (its code stays CARETAKER).
 * - Department Managers are retired: every active MANAGER row becomes a Property Admin row at the
 *   same property (department and job category cleared: admins see every department). Employees
 *   who reported to them keep reporting to them; their own reporting row there is removed,
 *   because admins don't report to anyone.
 * - user_locations: one row per user × role × property. `roleName` holds the name of an OTHER
 *   role ("Driver"). The unique key moves from (userId, locId) to (userId, locId, departmentId):
 *   one flow per property per person.
 * - shift_assignments.userLocationId: NULL = the shift covers all of the person's roles at that
 *   property (every existing shift); set = the shift is only for that role.
 *
 * Every step checks whether it is already done, so this runs safely on any dump.
 */

const UL = 'user_locations'
const SA = 'shift_assignments'
const SHIFT_ROLE_FK = 'fk_shift_assignments_user_location'

async function indexExists(qi: QueryInterface, table: string, name: string): Promise<boolean> {
  const [rows] = (await qi.sequelize.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND INDEX_NAME = :name LIMIT 1`,
    { replacements: { table, name } },
  )) as [unknown[], unknown]
  return rows.length > 0
}

async function constraintExists(qi: QueryInterface, table: string, name: string): Promise<boolean> {
  const [rows] = (await qi.sequelize.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND CONSTRAINT_NAME = :name LIMIT 1`,
    { replacements: { table, name } },
  )) as [unknown[], unknown]
  return rows.length > 0
}

async function roleIdOf(qi: QueryInterface, code: string): Promise<string | null> {
  const rows = await qi.sequelize.query<{ id: string }>('SELECT id FROM roles WHERE code = :code LIMIT 1', {
    replacements: { code },
    type: QueryTypes.SELECT,
  })
  return rows[0]?.id ?? null
}

/** Every active Department Manager row becomes a Property Admin row. */
async function retireManagers(qi: QueryInterface): Promise<void> {
  const [managerId, adminId] = await Promise.all([roleIdOf(qi, 'MANAGER'), roleIdOf(qi, 'ADMIN')])
  if (!managerId || !adminId) return
  const replacements = { managerId, adminId }

  // Admins don't report to anyone: drop the managers' own reporting rows at those properties.
  await qi.sequelize.query(
    `DELETE em FROM employee_managers em
       JOIN user_locations ul ON ul.userId = em.userId AND ul.locId = em.locId
      WHERE ul.roleId = :managerId AND ul.isDeleted = 0`,
    { replacements },
  )
  // Already an admin at that property: the manager row is retired instead of doubled.
  await qi.sequelize.query(
    `UPDATE user_locations ul
       JOIN user_locations a ON a.userId = ul.userId AND a.locId = ul.locId
                            AND a.roleId = :adminId AND a.isDeleted = 0
        SET ul.isDeleted = 1, ul.isActive = 0, ul.updatedAt = NOW()
      WHERE ul.roleId = :managerId AND ul.isDeleted = 0`,
    { replacements },
  )
  await qi.sequelize.query(
    `UPDATE user_locations
        SET roleId = :adminId, departmentId = NULL, jobCategoryId = NULL, updatedAt = NOW()
      WHERE roleId = :managerId AND isDeleted = 0`,
    { replacements },
  )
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

  await retireManagers(queryInterface)

  const ulCols = await queryInterface.describeTable(UL)
  if (!ulCols.roleName) {
    await queryInterface.addColumn(UL, 'roleName', {
      type: DataTypes.STRING(100),
      allowNull: true,
      comment: 'Name of an OTHER role (e.g. Driver); NULL for every other role',
    })
  }

  // New unique key first: it also starts with userId, so nothing loses its index in between.
  if (!(await indexExists(queryInterface, UL, 'uk_user_location_department'))) {
    await queryInterface.addIndex(UL, ['userId', 'locId', 'departmentId'], {
      unique: true,
      name: 'uk_user_location_department',
    })
  }
  if (await indexExists(queryInterface, UL, 'uk_user_location')) {
    await queryInterface.removeIndex(UL, 'uk_user_location')
  }
  if (!(await indexExists(queryInterface, UL, 'idx_user_locations_user_department'))) {
    await queryInterface.addIndex(UL, ['userId', 'departmentId'], { name: 'idx_user_locations_user_department' })
  }
  if (!(await indexExists(queryInterface, UL, 'idx_user_locations_loc_department'))) {
    await queryInterface.addIndex(UL, ['locId', 'departmentId', 'isActive'], {
      name: 'idx_user_locations_loc_department',
    })
  }

  const saCols = await queryInterface.describeTable(SA)
  if (!saCols.userLocationId) {
    await queryInterface.addColumn(SA, 'userLocationId', {
      type: 'CHAR(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin',
      allowNull: true,
      comment: 'Role this shift is for (user_locations row); NULL = all of the person’s roles at the property',
    })
  }
  if (!(await constraintExists(queryInterface, SA, SHIFT_ROLE_FK))) {
    await queryInterface.addConstraint(SA, {
      fields: ['userLocationId'],
      type: 'foreign key',
      name: SHIFT_ROLE_FK,
      references: { table: UL, field: 'id' },
      onDelete: 'SET NULL',
      onUpdate: 'CASCADE',
    })
  }
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  await queryInterface.removeConstraint(SA, SHIFT_ROLE_FK)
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
  // Retired managers stay Property Admins: which admins were managers is not recorded.
}
