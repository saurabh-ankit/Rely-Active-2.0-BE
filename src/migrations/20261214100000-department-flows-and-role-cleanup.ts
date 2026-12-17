import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * Departments you can name yourself, and a smaller set of roles:
 * - departments.flowCode: the L3 / web flow a department works in (FNB, SEC, CON, RNM, HK, EVT, MED, ATT).
 *   The standard departments get their own code; a department created later picks one.
 * - user_locations.departmentLabel: free-text department of an Admin role (Admin rows have no departmentId).
 * - OTHER is retired: its rows become Operational Staff (EMPLOYEE) and keep their role name
 *   (backed up in _bak_user_locations_other_20261214). VENDOR is switched off (no one holds it).
 * - "Property Admin" is renamed "Admin" (code stays ADMIN).
 */
const STANDARD_FLOWS = ['FNB', 'SEC', 'CON', 'RNM', 'HK', 'EVT', 'MED', 'ATT']
const BACKUP = '_bak_user_locations_other_20261214'

async function hasColumn(qi: QueryInterface, table: string, column: string): Promise<boolean> {
  const desc = await qi.describeTable(table)
  return Object.prototype.hasOwnProperty.call(desc, column)
}

export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const sequelize = queryInterface.sequelize

  if (!(await hasColumn(queryInterface, 'departments', 'flowCode'))) {
    await queryInterface.addColumn('departments', 'flowCode', {
      type: DataTypes.STRING(20),
      allowNull: true,
    })
  }
  await sequelize.query(
    `UPDATE departments SET flowCode = UPPER(code) WHERE flowCode IS NULL AND UPPER(code) IN (${STANDARD_FLOWS.map(
      (c) => `'${c}'`,
    ).join(',')})`,
  )
  await sequelize.query(
    "UPDATE departments SET flowCode = 'HK' WHERE flowCode IS NULL AND UPPER(code) = 'HOUSEKEEPING'",
  )
  await sequelize.query(
    "UPDATE departments SET flowCode = 'EVT' WHERE flowCode IS NULL AND UPPER(code) IN ('EVENT','EVENTS')",
  )

  if (!(await hasColumn(queryInterface, 'user_locations', 'departmentLabel'))) {
    await queryInterface.addColumn('user_locations', 'departmentLabel', {
      type: DataTypes.STRING(150),
      allowNull: true,
    })
  }

  // OTHER → EMPLOYEE. Rows keep their department and role name ("Driver" stays "Driver").
  await sequelize.query(`CREATE TABLE IF NOT EXISTS ${BACKUP} AS
    SELECT ul.id, ul.roleId, ul.roleName FROM user_locations ul
    JOIN roles r ON r.id = ul.roleId WHERE r.code = 'OTHER'`)
  await sequelize.query(`UPDATE user_locations ul
    JOIN roles o ON o.id = ul.roleId AND o.code = 'OTHER'
    JOIN roles e ON e.code = 'EMPLOYEE'
    SET ul.roleId = e.id, ul.roleName = COALESCE(NULLIF(TRIM(ul.roleName), ''), o.name), ul.updatedAt = NOW()`)
  await sequelize.query("UPDATE roles SET isActive = 0, updatedAt = NOW() WHERE code IN ('OTHER', 'VENDOR')")

  await sequelize.query("UPDATE roles SET name = 'Admin', updatedAt = NOW() WHERE code = 'ADMIN'")
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const sequelize = queryInterface.sequelize

  await sequelize.query("UPDATE roles SET name = 'Property Admin', updatedAt = NOW() WHERE code = 'ADMIN'")
  await sequelize.query("UPDATE roles SET isActive = 1, updatedAt = NOW() WHERE code IN ('OTHER', 'VENDOR')")

  const [tables] = await sequelize.query(`SHOW TABLES LIKE '${BACKUP}'`)
  if ((tables as unknown[]).length > 0) {
    await sequelize.query(`UPDATE user_locations ul JOIN ${BACKUP} b ON b.id = ul.id
      SET ul.roleId = b.roleId, ul.roleName = b.roleName, ul.updatedAt = NOW()`)
    await sequelize.query(`DROP TABLE ${BACKUP}`)
  }

  if (await hasColumn(queryInterface, 'user_locations', 'departmentLabel')) {
    await queryInterface.removeColumn('user_locations', 'departmentLabel')
  }
  // Departments created with a flow stay; without flowCode they fall back to the code/name rules.
  if (await hasColumn(queryInterface, 'departments', 'flowCode')) {
    await queryInterface.removeColumn('departments', 'flowCode')
  }
}
