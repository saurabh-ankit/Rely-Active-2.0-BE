import { randomUUID } from 'node:crypto'
import { QueryTypes, type QueryInterface, type Transaction } from 'sequelize'

/**
 * Operational Staff no longer type a department name: they pick a department, and custom
 * departments ("Night Crew" in the Housekeeping flow) are made in Global Settings.
 *
 * Each Operational Staff (EMPLOYEE) role with a typed department name (user_locations.departmentLabel)
 * moves to a real department of that name in the same flow, company-wide (locationId NULL):
 * - an active department of that name and flow is reused, else one is created;
 * - if the name is taken by a department of another flow, the new one is called "<name> (<flow>)";
 * - a name equal to the department's own name just clears the label;
 * - custom departments have no job categories of their own: they use their workflow's (the standard
 *   department's), so the role keeps its job category, or gets the workflow's one of the same name.
 * Job categories that custom departments made earlier had are switched off.
 * Rows keep their ids, so shifts that point at them are unaffected. Admin labels stay (Admin rows have
 * no department). Rows changed are backed up in _bak_user_locations_deptlabel_20261216; departments
 * created and job categories switched off are listed in _bak_created_departments_20261216 for down().
 */
const STANDARD_CODES = ['RNM', 'CON', 'FNB', 'SEC', 'HK', 'EVT', 'ATT', 'MED']
const BACKUP = '_bak_user_locations_deptlabel_20261216'
const CREATED = '_bak_created_departments_20261216'

const FLOW_NAMES: Record<string, string> = {
  FNB: 'Food & Beverage',
  SEC: 'Gate & Security',
  CON: 'Concierge',
  RNM: 'Repair & Maintenance',
  HK: 'Housekeeping',
  EVT: 'Events',
  ATT: 'Attendance',
}
const FLOW_DESCRIPTIONS: Record<string, string> = {
  FNB: 'Food & Beverage',
  SEC: 'Gate & Security',
  CON: 'Concierge (tickets)',
  RNM: 'Repair & Maintenance (tickets)',
  HK: 'Housekeeping',
  EVT: 'Events',
  ATT: 'Attendance',
}

const clean = (v: string | null) => (v || '').trim().replace(/\s+/g, ' ')

function slug(name: string): string {
  return (
    name
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'DEPT'
  )
}

interface LabelRow {
  id: string
  userId: string
  locId: string
  departmentId: string
  jobCategoryId: string | null
  departmentLabel: string
  deptName: string
  flow: string | null
  jcName: string | null
}

export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const sequelize = queryInterface.sequelize

  // DDL commits implicitly in MySQL, so the backup tables are made before the transaction.
  await sequelize.query(`CREATE TABLE IF NOT EXISTS ${BACKUP} AS
    SELECT ul.id, ul.departmentId, ul.jobCategoryId, ul.departmentLabel, ul.updatedAt
      FROM user_locations ul WHERE 1 = 0`)
  await sequelize.query(
    `CREATE TABLE IF NOT EXISTS ${CREATED} (id CHAR(36) NOT NULL PRIMARY KEY, kind VARCHAR(20) NOT NULL)`,
  )

  await sequelize.transaction(async (transaction: Transaction) => {
    const q = <T extends object>(sql: string, replacements: Record<string, unknown> = {}) =>
      sequelize.query<T>(sql, { type: QueryTypes.SELECT, replacements, transaction })
    const exec = (sql: string, replacements: Record<string, unknown> = {}) =>
      sequelize.query(sql, { replacements, transaction })

    const rows = await q<LabelRow>(
      `SELECT ul.id, ul.userId, ul.locId, ul.departmentId, ul.jobCategoryId, ul.departmentLabel,
              d.name AS deptName,
              UPPER(COALESCE(NULLIF(d.flowCode, ''), d.code)) AS flow,
              jc.name AS jcName
         FROM user_locations ul
         JOIN roles r ON r.id = ul.roleId AND r.code = 'EMPLOYEE'
         JOIN departments d ON d.id = ul.departmentId
         LEFT JOIN job_categories jc ON jc.id = ul.jobCategoryId
        WHERE ul.departmentLabel IS NOT NULL AND TRIM(ul.departmentLabel) <> ''`,
    )
    if (rows.length === 0) {
      console.log('[custom-departments] no Operational Staff department names to move')
      return
    }

    await exec(
      `INSERT INTO ${BACKUP} (id, departmentId, jobCategoryId, departmentLabel, updatedAt)
       SELECT ul.id, ul.departmentId, ul.jobCategoryId, ul.departmentLabel, ul.updatedAt
         FROM user_locations ul WHERE ul.id IN (:ids) AND ul.id NOT IN (SELECT id FROM ${BACKUP})`,
      { ids: rows.map((r) => r.id) },
    )

    const codeTaken = async (table: 'departments' | 'job_categories', code: string) =>
      (await q<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE code = :code`, { code }))[0]!.n > 0
    const uniqueCode = async (table: 'departments' | 'job_categories', prefix: string, name: string) => {
      const base = `${prefix}${slug(name)}`
      if (!(await codeTaken(table, base))) return base
      for (let i = 2; i < 1000; i++) {
        const code = `${base.slice(0, 45)}_${i}`
        if (!(await codeTaken(table, code))) return code
      }
      throw new Error(`No free code for ${name}`)
    }

    /** Department id for (name, flow): reused or created. */
    const deptFor = new Map<string, string>()
    const target = async (label: string, flow: string): Promise<string> => {
      const key = `${label.toLowerCase()}|${flow}`
      const known = deptFor.get(key)
      if (known) return known
      const same = await q<{ id: string; flow: string }>(
        `SELECT id, UPPER(COALESCE(NULLIF(flowCode, ''), code)) AS flow FROM departments
          WHERE isActive = 1 AND LOWER(name) = LOWER(:label)`,
        { label },
      )
      const match = same.find((d) => d.flow === flow)
      if (match) {
        deptFor.set(key, match.id)
        return match.id
      }
      let name = label
      if (same.length > 0) name = `${label} (${FLOW_NAMES[flow] || flow})`.slice(0, 150)
      const id = randomUUID()
      const code = await uniqueCode('departments', 'D_', name)
      await exec(
        `INSERT INTO departments (id, locationId, name, code, flowCode, description, isActive, createdAt, updatedAt)
         VALUES (:id, NULL, :name, :code, :flow, :description, 1, NOW(), NOW())`,
        { id, name, code, flow, description: `${name} (${FLOW_DESCRIPTIONS[flow] || flow})` },
      )
      await exec(`INSERT INTO ${CREATED} (id, kind) VALUES (:id, 'department')`, { id })
      console.log(`[custom-departments] created "${name}" (${code}) in ${flow}`)
      deptFor.set(key, id)
      return id
    }

    /** The workflow's job category (of the standard department) with this name, else its first one. */
    const workflowJc = async (flow: string, name: string | null): Promise<string | null> => {
      const cats = await q<{ id: string; name: string }>(
        `SELECT jc.id, jc.name FROM job_categories jc JOIN departments d ON d.id = jc.departmentId
          WHERE d.code = :flow AND jc.isActive = 1 ORDER BY jc.name`,
        { flow },
      )
      return (cats.find((c) => c.name.toLowerCase() === (name || '').toLowerCase()) || cats[0])?.id ?? null
    }

    let moved = 0
    let cleared = 0
    const skipped: string[] = []
    for (const r of rows) {
      const label = clean(r.departmentLabel).slice(0, 150)
      if (!r.flow || !FLOW_NAMES[r.flow] || label.toLowerCase() === clean(r.deptName).toLowerCase()) {
        await exec(`UPDATE user_locations SET departmentLabel = NULL, updatedAt = NOW() WHERE id = :id`, { id: r.id })
        cleared++
        continue
      }
      const departmentId = await target(label, r.flow)
      const clash = await q<{ id: string }>(
        `SELECT id FROM user_locations WHERE userId = :userId AND locId = :locId AND departmentId = :departmentId AND id <> :id`,
        { userId: r.userId, locId: r.locId, departmentId, id: r.id },
      )
      if (clash.length > 0) {
        skipped.push(r.id)
        continue
      }
      const jobCategoryId = await workflowJc(r.flow, r.jcName)
      await exec(
        `UPDATE user_locations SET departmentId = :departmentId, jobCategoryId = :jobCategoryId,
                departmentLabel = NULL, updatedAt = NOW() WHERE id = :id`,
        { departmentId, jobCategoryId, id: r.id },
      )
      moved++
    }
    // Custom departments use their workflow's job categories: switch off any of their own.
    const ownCats = await q<{ id: string }>(
      `SELECT jc.id FROM job_categories jc JOIN departments d ON d.id = jc.departmentId
        WHERE jc.isActive = 1 AND UPPER(d.code) NOT IN (:standard)`,
      { standard: STANDARD_CODES },
    )
    if (ownCats.length > 0) {
      await exec(`UPDATE job_categories SET isActive = 0, updatedAt = NOW() WHERE id IN (:ids)`, {
        ids: ownCats.map((c) => c.id),
      })
      await exec(
        `INSERT IGNORE INTO ${CREATED} (id, kind) SELECT id, 'job_category_off' FROM job_categories WHERE id IN (:ids)`,
        {
          ids: ownCats.map((c) => c.id),
        },
      )
      // Roles still on one of them move to the workflow's job category of the same name.
      const onOwn = await q<{ id: string; flow: string; jcName: string }>(
        `SELECT ul.id, UPPER(COALESCE(NULLIF(d.flowCode, ''), d.code)) AS flow, jc.name AS jcName
           FROM user_locations ul JOIN departments d ON d.id = ul.departmentId
           JOIN job_categories jc ON jc.id = ul.jobCategoryId
          WHERE jc.id IN (:ids)`,
        { ids: ownCats.map((c) => c.id) },
      )
      for (const r of onOwn) {
        await exec(
          `INSERT INTO ${BACKUP} (id, departmentId, jobCategoryId, departmentLabel, updatedAt)
           SELECT ul.id, ul.departmentId, ul.jobCategoryId, ul.departmentLabel, ul.updatedAt
             FROM user_locations ul WHERE ul.id = :id AND ul.id NOT IN (SELECT id FROM ${BACKUP})`,
          { id: r.id },
        )
        await exec(`UPDATE user_locations SET jobCategoryId = :jc, updatedAt = NOW() WHERE id = :id`, {
          jc: await workflowJc(r.flow, r.jcName),
          id: r.id,
        })
      }
      console.log(`[custom-departments] switched off ${ownCats.length} job categories of custom departments`)
    }

    console.log(`[custom-departments] moved ${moved} role rows, cleared ${cleared} labels, skipped ${skipped.length}`)
    if (skipped.length > 0)
      console.log(`[custom-departments] skipped (already in that department): ${skipped.join(', ')}`)

    const dupes = await q<{ userId: string; username: string; flow: string; names: string }>(
      `SELECT ul.userId, u.username, UPPER(COALESCE(NULLIF(d.flowCode, ''), d.code)) AS flow,
              GROUP_CONCAT(DISTINCT d.name SEPARATOR ', ') AS names
         FROM user_locations ul
         JOIN departments d ON d.id = ul.departmentId
         JOIN users u ON u.id = ul.userId
        WHERE ul.isDeleted = 0
        GROUP BY ul.userId, u.username, flow
       HAVING COUNT(DISTINCT ul.departmentId) > 1`,
    )
    for (const d of dupes) {
      console.log(
        `[custom-departments] ${d.username} has two roles in the ${d.flow} workflow (${d.names}); fix on their next edit`,
      )
    }
  })
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const sequelize = queryInterface.sequelize
  const [backup] = await sequelize.query(`SHOW TABLES LIKE '${BACKUP}'`)
  if ((backup as unknown[]).length === 0) return

  const [createdTable] = await sequelize.query(`SHOW TABLES LIKE '${CREATED}'`)
  const hasCreated = (createdTable as unknown[]).length > 0

  await sequelize.transaction(async (transaction) => {
    await sequelize.query(
      `UPDATE user_locations ul JOIN ${BACKUP} b ON b.id = ul.id
          SET ul.departmentId = b.departmentId, ul.jobCategoryId = b.jobCategoryId,
              ul.departmentLabel = b.departmentLabel, ul.updatedAt = b.updatedAt`,
      { transaction },
    )
    if (hasCreated) {
      await sequelize.query(
        `UPDATE job_categories jc JOIN ${CREATED} c ON c.id = jc.id AND c.kind = 'job_category_off'
            SET jc.isActive = 1, jc.updatedAt = NOW()`,
        { transaction },
      )
      // Created departments that are still unused go; ones someone has since used are switched off instead.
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
  if (hasCreated) await sequelize.query(`DROP TABLE ${CREATED}`)
  await sequelize.query(`DROP TABLE ${BACKUP}`)
}
