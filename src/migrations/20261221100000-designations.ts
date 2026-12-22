import { randomUUID } from 'node:crypto'
import { QueryTypes, type QueryInterface, type Transaction } from 'sequelize'

/**
 * Designations: job titles in a department ("Driver" in Event Organizers, "Nursing manager" in
 * Nursing). Every Operational Staff and Admin role now holds one, instead of a typed role name.
 *
 * - New table `designations` (company-wide, like departments) and `user_locations.designationId`.
 * - Operational Staff (EMPLOYEE) rows with a typed role name (roleName) get a designation of that
 *   name in their department (one per department and name, case ignored).
 * - Admin rows have no department row (no workflow). Their typed department name (departmentLabel)
 *   is matched to an active department of that name, and their typed role name becomes a
 *   designation there. No department is created: an Admin whose department name matches none (or
 *   who has no department name) is left without a designation, to choose on their next edit.
 * - Rows without a typed name get no designation: they show "Designation missing" until edited.
 *
 * Rows changed are backed up in _bak_user_locations_designation_20261221; designations created are
 * listed in _bak_created_designations_20261221.
 */
const BACKUP = '_bak_user_locations_designation_20261221'
const CREATED = '_bak_created_designations_20261221'

const clean = (v: string | null) => (v || '').trim().replace(/\s+/g, ' ')

interface NamedRow {
  id: string
  roleCode: string
  roleName: string | null
  departmentId: string | null
  departmentLabel: string | null
}

async function tableExists(qi: QueryInterface, name: string): Promise<boolean> {
  const [rows] = await qi.sequelize.query(`SHOW TABLES LIKE '${name}'`)
  return (rows as unknown[]).length > 0
}

async function columnExists(qi: QueryInterface, table: string, column: string): Promise<boolean> {
  const [rows] = await qi.sequelize.query(`SHOW COLUMNS FROM ${table} LIKE '${column}'`)
  return (rows as unknown[]).length > 0
}

export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const sequelize = queryInterface.sequelize

  // DDL commits implicitly in MySQL, so tables and columns are made before the transaction.
  if (!(await tableExists(queryInterface, 'designations'))) {
    await sequelize.query(`CREATE TABLE designations (
      id CHAR(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
      createdBy VARCHAR(255) DEFAULT NULL,
      updatedBy VARCHAR(255) DEFAULT NULL,
      departmentId CHAR(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
      name VARCHAR(100) NOT NULL,
      sortOrder INT NOT NULL DEFAULT 0,
      isActive TINYINT(1) NOT NULL DEFAULT 1,
      createdAt DATETIME NOT NULL,
      updatedAt DATETIME NOT NULL,
      PRIMARY KEY (id),
      KEY idx_designations_department (departmentId, isActive)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`)
  }
  if (!(await columnExists(queryInterface, 'user_locations', 'designationId'))) {
    await sequelize.query(
      `ALTER TABLE user_locations
         ADD COLUMN designationId CHAR(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL AFTER jobCategoryId,
         ADD KEY idx_user_locations_designation (designationId)`,
    )
  }
  await sequelize.query(`CREATE TABLE IF NOT EXISTS ${BACKUP} AS
    SELECT ul.id, ul.roleName, ul.departmentLabel, ul.designationId, ul.updatedAt
      FROM user_locations ul WHERE 1 = 0`)
  await sequelize.query(
    `CREATE TABLE IF NOT EXISTS ${CREATED} (id CHAR(36) NOT NULL PRIMARY KEY, kind VARCHAR(20) NOT NULL)`,
  )

  await sequelize.transaction(async (transaction: Transaction) => {
    const q = <T extends object>(sql: string, replacements: Record<string, unknown> = {}) =>
      sequelize.query<T>(sql, { type: QueryTypes.SELECT, replacements, transaction })
    const exec = (sql: string, replacements: Record<string, unknown> = {}) =>
      sequelize.query(sql, { replacements, transaction })

    const rows = await q<NamedRow>(
      `SELECT ul.id, r.code AS roleCode, ul.roleName, ul.departmentId, ul.departmentLabel
         FROM user_locations ul
         JOIN roles r ON r.id = ul.roleId AND r.code IN ('EMPLOYEE', 'ADMIN')
        WHERE ul.isDeleted = 0 AND ul.designationId IS NULL
          AND ((ul.roleName IS NOT NULL AND TRIM(ul.roleName) <> '')
            OR (r.code = 'ADMIN' AND ul.departmentLabel IS NOT NULL AND TRIM(ul.departmentLabel) <> ''))`,
    )
    if (rows.length === 0) {
      console.log('[designations] no typed role or department names to move')
      return
    }

    /** An admin's department: an active one of that name, or null. */
    const deptByName = new Map<string, { id: string; name: string } | null>()
    const adminDepartment = async (label: string): Promise<{ id: string; name: string } | null> => {
      const key = label.toLowerCase()
      if (deptByName.has(key)) return deptByName.get(key)!
      const same = await q<{ id: string; name: string }>(
        `SELECT id, name FROM departments WHERE isActive = 1 AND LOWER(name) = LOWER(:label) ORDER BY createdAt LIMIT 1`,
        { label },
      )
      deptByName.set(key, same[0] ?? null)
      return same[0] ?? null
    }

    /** A designation of this name in the department: reused (case ignored) or created. */
    const designationFor = new Map<string, string>()
    const designation = async (departmentId: string, name: string): Promise<string> => {
      const key = `${departmentId}|${name.toLowerCase()}`
      const known = designationFor.get(key)
      if (known) return known
      const same = await q<{ id: string }>(
        `SELECT id FROM designations WHERE departmentId = :departmentId AND LOWER(name) = LOWER(:name) LIMIT 1`,
        { departmentId, name },
      )
      let id = same[0]?.id
      if (!id) {
        id = randomUUID()
        await exec(
          `INSERT INTO designations (id, departmentId, name, sortOrder, isActive, createdAt, updatedAt)
           VALUES (:id, :departmentId, :name, 0, 1, NOW(), NOW())`,
          { id, departmentId, name },
        )
        await exec(`INSERT INTO ${CREATED} (id, kind) VALUES (:id, 'designation')`, { id })
      }
      designationFor.set(key, id)
      return id
    }

    await exec(
      `INSERT INTO ${BACKUP} (id, roleName, departmentLabel, designationId, updatedAt)
       SELECT ul.id, ul.roleName, ul.departmentLabel, ul.designationId, ul.updatedAt
         FROM user_locations ul WHERE ul.id IN (:ids) AND ul.id NOT IN (SELECT id FROM ${BACKUP})`,
      { ids: rows.map((r) => r.id) },
    )

    let linked = 0
    let departmentsOnly = 0
    const leftOut: string[] = []
    for (const r of rows) {
      const roleName = clean(r.roleName).slice(0, 100)
      if (r.roleCode === 'EMPLOYEE') {
        if (!r.departmentId || !roleName) {
          leftOut.push(r.id)
          continue
        }
        const id = await designation(r.departmentId, roleName)
        await exec(`UPDATE user_locations SET designationId = :id, roleName = :roleName WHERE id = :rowId`, {
          id,
          roleName,
          rowId: r.id,
        })
        linked++
        continue
      }
      // ADMIN
      const label = clean(r.departmentLabel).slice(0, 150)
      if (!label) {
        leftOut.push(r.id)
        continue
      }
      const dept = await adminDepartment(label)
      if (!dept) {
        leftOut.push(r.id)
        continue
      }
      if (!roleName) {
        // Department known, designation still to choose: keep its exact name as the label.
        await exec(`UPDATE user_locations SET departmentLabel = :name WHERE id = :rowId`, {
          name: dept.name,
          rowId: r.id,
        })
        departmentsOnly++
        continue
      }
      const id = await designation(dept.id, roleName)
      await exec(
        `UPDATE user_locations SET designationId = :id, roleName = :roleName, departmentLabel = :name WHERE id = :rowId`,
        { id, roleName, name: dept.name, rowId: r.id },
      )
      linked++
    }
    console.log(
      `[designations] linked ${linked} role rows; ${departmentsOnly} admin rows got a department but still need a designation; ${leftOut.length} left as they were`,
    )
  })
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const sequelize = queryInterface.sequelize
  const hasBackup = await tableExists(queryInterface, BACKUP)
  const hasCreated = await tableExists(queryInterface, CREATED)

  await sequelize.transaction(async (transaction) => {
    if (hasBackup) {
      await sequelize.query(
        `UPDATE user_locations ul JOIN ${BACKUP} b ON b.id = ul.id
            SET ul.roleName = b.roleName, ul.departmentLabel = b.departmentLabel, ul.updatedAt = b.updatedAt`,
        { transaction },
      )
    }
    if (hasCreated) {
      // Departments an earlier version of this migration created (admin-only ones): unused ones go,
      // ones in use are switched off.
      await sequelize.query(
        `DELETE d FROM departments d JOIN ${CREATED} c ON c.id = d.id AND c.kind = 'department'
          WHERE NOT EXISTS (SELECT 1 FROM user_locations ul WHERE ul.departmentId = d.id)
            AND NOT EXISTS (SELECT 1 FROM job_categories jc WHERE jc.departmentId = d.id)`,
        { transaction },
      )
      await sequelize.query(
        `UPDATE departments d JOIN ${CREATED} c ON c.id = d.id AND c.kind = 'department'
            SET d.isActive = 0, d.updatedAt = NOW()`,
        { transaction },
      )
    }
  })
  if (await columnExists(queryInterface, 'user_locations', 'designationId')) {
    await sequelize.query(
      `ALTER TABLE user_locations DROP KEY idx_user_locations_designation, DROP COLUMN designationId`,
    )
  }
  await sequelize.query(`DROP TABLE IF EXISTS designations`)
  if (hasCreated) await sequelize.query(`DROP TABLE ${CREATED}`)
  if (hasBackup) await sequelize.query(`DROP TABLE ${BACKUP}`)
}
