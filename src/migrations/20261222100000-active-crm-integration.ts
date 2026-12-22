import { randomUUID } from 'node:crypto'
import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize'

/**
 * Active ↔ Rely CRM integration (replaces 20261208120000-add-crm-fields-to-users,
 * 20261211120000-crm-users-store-code-and-reporting-email and 20261214120000-create-platform-switch-tokens).
 * Every step checks first, so it is safe on a database that already ran those three.
 *
 * - platform_switch_tokens: one-time tokens for switching between Active and Rely CRM.
 *
 * CRM users: Active stores the CRM job category *code* and the reporting manager's *email*;
 * Rely CRM keeps the IDs. Job categories and managers always come live from the CRM API, so Active no
 * longer keeps its own copy of the CRM job categories.
 *
 * - users: add crmJobCategoryCode + crmReportingToEmail and drop crmRole + crmReportingToId. The old values
 *   are kept in _bak_users_crm_20261211. They are not converted here: job category codes and managers exist
 *   only in the CRM API (Active keeps no mapping), so an existing CRM user's job category and Reporting To are
 *   picked again from the live CRM lists the next time the user is edited.
 * - CRM_USER role and CRM department: created here instead of at server startup.
 * - The CRM department's job categories are removed (user_locations stop pointing at them); one that a
 *   ticket still references is only set inactive. Removed rows are kept in _bak_job_categories_crm_20261211.
 * - CRM users hold no property: users.isCrmUser is what makes someone a CRM user, and they get no
 *   user_locations or employee_managers rows (their manager is crmReportingToEmail, in Rely CRM). Anyone with a
 *   CRM_USER user_locations row is flagged isCrmUser; those rows are removed and kept in
 *   _bak_user_locations_crm_users_20261211, and CRM users' employee_managers rows in
 *   _bak_employee_managers_crm_users_20261211.
 *
 * down() drops platform_switch_tokens and the CRM users columns and puts every removed row back (the CRM_USER
 * role and CRM department are left in place).
 */

const USERS = 'users'
const USERS_BACKUP = '_bak_users_crm_20261211'
const SWITCH_TOKENS = 'platform_switch_tokens'
const JOB_CATEGORIES_BACKUP = '_bak_job_categories_crm_20261211'
const LOC_BACKUP = '_bak_user_locations_crm_users_20261211'
const MGR_BACKUP = '_bak_employee_managers_crm_users_20261211'

async function tableExists(queryInterface: QueryInterface, table: string): Promise<boolean> {
  const rows = await queryInterface.sequelize.query<{ n: number }>(
    'SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = :table',
    { replacements: { table }, type: QueryTypes.SELECT },
  )
  return Number(rows[0]?.n) > 0
}

export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const sequelize = queryInterface.sequelize
  const table = await queryInterface.describeTable(USERS)

  // ── 1. users columns ────────────────────────────────────────────────────────
  if (!table.isCrmUser) {
    await queryInterface.addColumn(USERS, 'isCrmUser', {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    })
  }
  if (!table.sourceSystem) {
    await queryInterface.addColumn(USERS, 'sourceSystem', {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: 'ACTIVE',
    })
  }
  if (!table.crmJobCategoryCode) {
    await queryInterface.addColumn(USERS, 'crmJobCategoryCode', { type: DataTypes.STRING(50), allowNull: true })
  }
  if (!table.crmReportingToEmail) {
    await queryInterface.addColumn(USERS, 'crmReportingToEmail', { type: DataTypes.STRING(255), allowNull: true })
  }

  if (table.crmRole || table.crmReportingToId) {
    const roleCol = table.crmRole ? 'crmRole' : 'NULL'
    const mgrCol = table.crmReportingToId ? 'crmReportingToId' : 'NULL'
    const oldRows = await sequelize.query<{ id: string; crmRole: string | null; crmReportingToId: string | null }>(
      `SELECT id, ${roleCol} AS crmRole, ${mgrCol} AS crmReportingToId FROM ${USERS}
        WHERE ${roleCol} IS NOT NULL OR ${mgrCol} IS NOT NULL`,
      { type: QueryTypes.SELECT },
    )
    if (oldRows.length > 0) {
      if (!(await tableExists(queryInterface, USERS_BACKUP))) {
        await sequelize.query(
          `CREATE TABLE ${USERS_BACKUP} (id CHAR(36) PRIMARY KEY, crmRole VARCHAR(100) NULL, crmReportingToId VARCHAR(36) NULL)`,
        )
      }
      for (const row of oldRows) {
        await sequelize.query(
          `INSERT IGNORE INTO ${USERS_BACKUP} (id, crmRole, crmReportingToId) VALUES (:id, :crmRole, :crmReportingToId)`,
          { replacements: row },
        )
      }
    }
    if (table.crmRole) await queryInterface.removeColumn(USERS, 'crmRole')
    if (table.crmReportingToId) await queryInterface.removeColumn(USERS, 'crmReportingToId')
  }

  // ── 2. CRM_USER role + CRM department ──────────────────────────────────────
  await sequelize.query(
    `INSERT INTO roles (id, name, code, description, isSystem, isActive, createdAt, updatedAt)
     SELECT :id, 'CRM User', 'CRM_USER', 'Rely CRM user: signs in to Rely CRM only', 1, 1, NOW(), NOW()
     FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM roles WHERE code = 'CRM_USER')`,
    { replacements: { id: randomUUID() } },
  )
  await sequelize.query(
    `INSERT INTO departments (id, name, code, description, isActive, createdAt, updatedAt)
     SELECT :id, 'CRM', 'CRM', 'Customer Relationship Management & Sales', 1, NOW(), NOW()
     FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM departments WHERE code = 'CRM')`,
    { replacements: { id: randomUUID() } },
  )

  // ── 3. Drop Active's copy of the CRM job categories ────────────────────────
  await dropCrmJobCategories(queryInterface)

  // ── 4. CRM users hold no property ──────────────────────────────────────────
  await removeCrmUserLocations(queryInterface)

  // ── 5. Platform switch tokens ──────────────────────────────────────────────
  if (!(await tableExists(queryInterface, SWITCH_TOKENS))) {
    await queryInterface.createTable(SWITCH_TOKENS, {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      tokenHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
      userId: {
        type: DataTypes.UUID,
        allowNull: false,
        references: { model: 'users', key: 'id' },
        onDelete: 'CASCADE',
      },
      expiresAt: { type: DataTypes.DATE, allowNull: false },
      createdBy: { type: DataTypes.UUID, allowNull: true },
      updatedBy: { type: DataTypes.UUID, allowNull: true },
      createdAt: { type: DataTypes.DATE, allowNull: false },
      updatedAt: { type: DataTypes.DATE, allowNull: false },
    })
    await queryInterface.addIndex(SWITCH_TOKENS, ['expiresAt'])
    await queryInterface.addIndex(SWITCH_TOKENS, ['userId'])
  }
}

async function dropCrmJobCategories(queryInterface: QueryInterface): Promise<void> {
  const sequelize = queryInterface.sequelize
  const crmJobCategories = await sequelize.query<{ id: string }>(
    `SELECT jc.id FROM job_categories jc JOIN departments d ON d.id = jc.departmentId WHERE d.code = 'CRM'`,
    { type: QueryTypes.SELECT },
  )
  if (crmJobCategories.length === 0) return

  const ids = crmJobCategories.map((r) => r.id)
  if (!(await tableExists(queryInterface, JOB_CATEGORIES_BACKUP))) {
    await sequelize.query(`CREATE TABLE ${JOB_CATEGORIES_BACKUP} LIKE job_categories`)
    await sequelize.query(
      `CREATE TABLE IF NOT EXISTS ${JOB_CATEGORIES_BACKUP}_user_locations (id CHAR(36) PRIMARY KEY, jobCategoryId CHAR(36) NOT NULL)`,
    )
  }
  await sequelize.query(`INSERT IGNORE INTO ${JOB_CATEGORIES_BACKUP} SELECT * FROM job_categories WHERE id IN (:ids)`, {
    replacements: { ids },
  })
  await sequelize.query(
    `INSERT IGNORE INTO ${JOB_CATEGORIES_BACKUP}_user_locations (id, jobCategoryId)
     SELECT id, jobCategoryId FROM user_locations WHERE jobCategoryId IN (:ids)`,
    { replacements: { ids } },
  )
  await sequelize.query(`UPDATE user_locations SET jobCategoryId = NULL WHERE jobCategoryId IN (:ids)`, {
    replacements: { ids },
  })

  const ticketRefs = await sequelize.query<{ jobCategoryId: string }>(
    `SELECT DISTINCT jobCategoryId FROM tickets WHERE jobCategoryId IN (:ids)`,
    { replacements: { ids }, type: QueryTypes.SELECT },
  )
  const referenced = new Set(ticketRefs.map((r) => r.jobCategoryId))
  const deletable = ids.filter((id) => !referenced.has(id))
  if (deletable.length > 0) {
    await sequelize.query(`DELETE FROM job_categories WHERE id IN (:deletable)`, { replacements: { deletable } })
  }
  if (referenced.size > 0) {
    await sequelize.query(`UPDATE job_categories SET isActive = 0 WHERE id IN (:kept)`, {
      replacements: { kept: [...referenced] },
    })
  }
}

async function removeCrmUserLocations(queryInterface: QueryInterface): Promise<void> {
  const sequelize = queryInterface.sequelize
  const crmRoleIds = `SELECT id FROM roles WHERE code = 'CRM_USER'`

  await sequelize.query(
    `UPDATE users SET isCrmUser = 1
     WHERE isCrmUser = 0 AND id IN (SELECT userId FROM user_locations WHERE roleId IN (${crmRoleIds}))`,
  )
  if (!(await tableExists(queryInterface, LOC_BACKUP))) {
    await sequelize.query(`CREATE TABLE ${LOC_BACKUP} AS SELECT * FROM user_locations WHERE roleId IN (${crmRoleIds})`)
  }
  if (!(await tableExists(queryInterface, MGR_BACKUP))) {
    await sequelize.query(
      `CREATE TABLE ${MGR_BACKUP} AS
       SELECT * FROM employee_managers WHERE userId IN (SELECT id FROM users WHERE isCrmUser = 1)`,
    )
  }
  await sequelize.query(`DELETE FROM user_locations WHERE id IN (SELECT id FROM ${LOC_BACKUP})`)
  await sequelize.query(`DELETE FROM employee_managers WHERE id IN (SELECT id FROM ${MGR_BACKUP})`)
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const sequelize = queryInterface.sequelize

  // ── 5. Platform switch tokens ──────────────────────────────────────────────
  if (await tableExists(queryInterface, SWITCH_TOKENS)) await queryInterface.dropTable(SWITCH_TOKENS)

  // ── 4. Restore the CRM users' locations and managers ───────────────────────
  if (await tableExists(queryInterface, LOC_BACKUP)) {
    await sequelize.query(
      `INSERT INTO user_locations SELECT * FROM ${LOC_BACKUP} b
       WHERE NOT EXISTS (SELECT 1 FROM user_locations ul WHERE ul.id = b.id)`,
    )
    await sequelize.query(`DROP TABLE ${LOC_BACKUP}`)
  }
  if (await tableExists(queryInterface, MGR_BACKUP)) {
    await sequelize.query(
      `INSERT INTO employee_managers SELECT * FROM ${MGR_BACKUP} b
       WHERE NOT EXISTS (SELECT 1 FROM employee_managers em WHERE em.id = b.id)`,
    )
    await sequelize.query(`DROP TABLE ${MGR_BACKUP}`)
  }

  // ── 3. Restore the CRM job categories ──────────────────────────────────────
  if (await tableExists(queryInterface, JOB_CATEGORIES_BACKUP)) {
    await sequelize.query(
      `INSERT INTO job_categories SELECT b.* FROM ${JOB_CATEGORIES_BACKUP} b
       WHERE NOT EXISTS (SELECT 1 FROM job_categories jc WHERE jc.id = b.id)`,
    )
    await sequelize.query(
      `UPDATE job_categories jc JOIN ${JOB_CATEGORIES_BACKUP} b ON b.id = jc.id SET jc.isActive = b.isActive`,
    )
    await sequelize.query(
      `UPDATE user_locations ul JOIN ${JOB_CATEGORIES_BACKUP}_user_locations b ON b.id = ul.id
       SET ul.jobCategoryId = b.jobCategoryId WHERE ul.jobCategoryId IS NULL`,
    )
    await sequelize.query(`DROP TABLE ${JOB_CATEGORIES_BACKUP}_user_locations`)
    await sequelize.query(`DROP TABLE ${JOB_CATEGORIES_BACKUP}`)
  }

  // ── 1. users columns (the CRM_USER role and CRM department are left in place) ─
  const table = await queryInterface.describeTable(USERS)
  for (const column of ['crmReportingToEmail', 'crmJobCategoryCode', 'sourceSystem', 'isCrmUser']) {
    if (table[column]) await queryInterface.removeColumn(USERS, column)
  }
  // Legacy values from databases that ran the old CRM migrations; Active no longer reads them.
  if (await tableExists(queryInterface, USERS_BACKUP)) await sequelize.query(`DROP TABLE ${USERS_BACKUP}`)
}
