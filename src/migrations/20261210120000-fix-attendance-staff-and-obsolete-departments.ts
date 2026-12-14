import { randomUUID } from 'node:crypto'
import { QueryTypes, type QueryInterface } from 'sequelize'

/**
 * Fixes Attendance staff left without a department, and removes obsolete departments / job categories once.
 *
 * Background: until 2026-12-10 two pieces of code hard-deleted departments over and over.
 * - The seeder (src/scripts/seed.ts), run on every `migrate:up`, deleted the Attendance department (ATT)
 *   and its ATT_OPS job category. GET /departments then recreated ATT with a new id, so staff assigned to
 *   ATT were left pointing at a department that no longer exists. user_locations has no foreign keys,
 *   so nothing cleared or blocked those references.
 * - GET /departments (department.controller ensureStandardDepartmentsAndJobCategories) deleted obsolete
 *   departments and job categories on every request.
 * Both now only create; the cleanup they did runs once, here.
 *
 * Part 1: re-link Attendance staff.
 *   Other deleted departments (NUR, DOC, ADM, FIN) leave orphaned rows too, so an orphaned department id
 *   is treated as a former ATT only when one of its staff marked attendance on or after 2026-10-16, when
 *   ATT was introduced and marking moved to L3 attendance staff. Every row under such a department id is
 *   re-linked to ATT / ATT_OPS (created first if missing). Orphaned department ids without that evidence
 *   are left untouched and logged. Previous values are kept in _att_repoint_20261210 for `down`.
 *
 * Part 2: remove obsolete departments and job categories.
 *   - departments NUR, DOC, ADM, FIN and every job category under them
 *   - job categories with a retired name (OBSOLETE_JOB_CAT_NAMES)
 *   - under SEC, EVT, FNB and HK, every job category other than the single one each keeps
 *   A row still referenced (user_locations, tickets, ticket_auto_assign_settings) is set inactive instead
 *   of deleted, so staff and tickets never point at a missing row. Deleted rows are copied to
 *   _bak_departments_20261210 / _bak_job_categories_20261210 for `down`.
 */

// ── Part 1: re-link Attendance staff ─────────────────────────────────────────

const LOG_TABLE = '_att_repoint_20261210'
const ATT_SINCE = '2026-10-16'

async function repointAttendanceStaff({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const sequelize = queryInterface.sequelize
  const select = <T extends object>(sql: string, replacements: Record<string, unknown> = {}) =>
    sequelize.query<T>(sql, { type: QueryTypes.SELECT, replacements })

  // ── 1. Make sure ATT and ATT_OPS exist, with ATT_OPS under ATT ─────────────
  const now = new Date()
  const [dept] = await select<{ id: string }>("SELECT id FROM departments WHERE code = 'ATT' LIMIT 1")
  const attId = dept?.id ?? randomUUID()
  if (!dept) {
    await queryInterface.bulkInsert('departments', [
      {
        id: attId,
        code: 'ATT',
        name: 'Attendance',
        description: 'Dine-in and event attendance',
        isActive: true,
        createdAt: now,
        updatedAt: now,
      },
    ])
  }

  const [category] = await select<{ id: string; departmentId: string }>(
    "SELECT id, departmentId FROM job_categories WHERE code = 'ATT_OPS' LIMIT 1",
  )
  const attOpsId = category?.id ?? randomUUID()
  if (!category) {
    await queryInterface.bulkInsert('job_categories', [
      {
        id: attOpsId,
        departmentId: attId,
        code: 'ATT_OPS',
        name: 'Attendance Operations',
        description: 'Attendance Operations',
        isActive: true,
        createdAt: now,
        updatedAt: now,
      },
    ])
  } else if (category.departmentId !== attId) {
    await sequelize.query('UPDATE job_categories SET departmentId = :attId, updatedAt = NOW() WHERE id = :attOpsId', {
      replacements: { attId, attOpsId },
    })
  }

  // ── 2. Orphaned department ids whose staff have marked attendance ──────────
  const orphanGroups = await select<{ departmentId: string; rowCount: number; markers: number }>(
    `SELECT ul.departmentId,
            COUNT(*) AS rowCount,
            SUM(EXISTS (SELECT 1 FROM event_registrations er
                         WHERE er.attendanceMarkedBy = ul.userId AND er.updatedAt >= :since)
             OR EXISTS (SELECT 1 FROM event_attendees ea
                         WHERE ea.markedBy = ul.userId AND ea.markedAt >= :since)
             OR EXISTS (SELECT 1 FROM fnb_food_attendances fa
                         WHERE (fa.created_by = ul.userId OR fa.updated_by = ul.userId) AND fa.updated_at >= :since)
            ) AS markers
       FROM user_locations ul
       LEFT JOIN departments d ON d.id = ul.departmentId
      WHERE ul.departmentId IS NOT NULL AND d.id IS NULL
      GROUP BY ul.departmentId`,
    { since: ATT_SINCE },
  )

  const attGroups = orphanGroups.filter((g) => Number(g.markers) > 0).map((g) => g.departmentId)
  for (const g of orphanGroups.filter((g) => Number(g.markers) === 0)) {
    console.log(`  ↳ left as is: ${g.rowCount} user_locations row(s) on deleted department ${g.departmentId}`)
  }
  if (attGroups.length === 0) {
    console.log('  ↳ no orphaned Attendance staff found')
    return
  }

  // ── 3. Keep the old values, then re-link ───────────────────────────────────
  await sequelize.query(
    `CREATE TABLE IF NOT EXISTS ${LOG_TABLE} (
       userLocationId CHAR(36) NOT NULL PRIMARY KEY,
       oldDepartmentId CHAR(36) NULL,
       oldJobCategoryId CHAR(36) NULL,
       repointedAt DATETIME NOT NULL
     )`,
  )
  await sequelize.query(
    `INSERT IGNORE INTO ${LOG_TABLE} (userLocationId, oldDepartmentId, oldJobCategoryId, repointedAt)
     SELECT id, departmentId, jobCategoryId, NOW() FROM user_locations WHERE departmentId IN (:attGroups)`,
    { replacements: { attGroups } },
  )
  const [, meta] = (await sequelize.query(
    `UPDATE user_locations
        SET departmentId = :attId, jobCategoryId = :attOpsId, updatedAt = NOW()
      WHERE departmentId IN (:attGroups)`,
    { replacements: { attId, attOpsId, attGroups } },
  )) as [unknown, { affectedRows?: number } | number]
  const affected = typeof meta === 'number' ? meta : (meta?.affectedRows ?? 0)
  console.log(`  ↳ re-linked ${affected} user_locations row(s) to ATT / ATT_OPS`)
}

async function restoreAttendanceStaff({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const sequelize = queryInterface.sequelize
  const tables = (await queryInterface.showAllTables()).map((t) => String(t).toLowerCase())
  if (!tables.includes(LOG_TABLE)) return

  await sequelize.query(
    `UPDATE user_locations ul
       JOIN ${LOG_TABLE} l ON l.userLocationId = ul.id
        SET ul.departmentId = l.oldDepartmentId, ul.jobCategoryId = l.oldJobCategoryId, ul.updatedAt = NOW()`,
  )
  await queryInterface.dropTable(LOG_TABLE)
}

// ── Part 2: remove obsolete departments and job categories ───────────────────

const DEPT_BAK = '_bak_departments_20261210'
const JOB_BAK = '_bak_job_categories_20261210'

const OBSOLETE_DEPT_CODES = ['NUR', 'DOC', 'ADM', 'FIN']

const OBSOLETE_JOB_CAT_NAMES = [
  'Civil Maintenance',
  'General Maintenance',
  'HVAC',
  'Biomedical Equipment',
  'Front Desk',
  'Resident Services',
  'Guest Services',
  'Event Planning',
  'Community Activities',
  'Recreation',
  'Entertainment',
  'Catering',
  'Nutrition & Dietary',
  'Food Production',
  'Food Service',
  'Kitchen Operations',
  'Stewarding',
  'Chef & Kitchen Staff',
  'Dining Service Staff',
  'F&B Manager / Supervisor',
  'Meal Delivery Executive',
  'Cleaning Services',
  'Room Attendant',
  'Laundry Services',
  'Waste Management',
  'Housekeeper / Cleaner',
  'Housekeeping Supervisor',
  'Linen & Laundry Attendant',
]

/** Departments that keep exactly one job category. */
const SINGLE_CATEGORY_DEPTS: Array<{ dept: string; code: string; name: string }> = [
  { dept: 'SEC', code: 'SEC_VISITOR', name: 'Visitor Management' },
  { dept: 'EVT', code: 'EVT_OPS', name: 'Event Operations' },
  { dept: 'FNB', code: 'FNB_OPS', name: 'F&B Operations' },
  { dept: 'HK', code: 'HK_OPS', name: 'Housekeeping Operations' },
]

/** Tables (and their columns) that point at departments / job categories. */
const DEPT_REFS: Array<[string, string]> = [
  ['user_locations', 'departmentId'],
  ['tickets', 'departmentId'],
  ['ticket_auto_assign_settings', 'departmentId'],
  ['job_categories', 'departmentId'],
]
const JOB_REFS: Array<[string, string]> = [
  ['user_locations', 'jobCategoryId'],
  ['tickets', 'jobCategoryId'],
]

async function removeObsoleteDepartments({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const sequelize = queryInterface.sequelize
  const tables = new Set((await queryInterface.showAllTables()).map((t) => String(t).toLowerCase()))
  const select = <T extends object>(sql: string, replacements: Record<string, unknown> = {}) =>
    sequelize.query<T>(sql, { type: QueryTypes.SELECT, replacements })

  const referenced = async (refs: Array<[string, string]>, ids: string[]) => {
    const used = new Set<string>()
    if (!ids.length) return used
    for (const [table, column] of refs) {
      if (!tables.has(table)) continue
      const rows = await select<{ id: string }>(
        `SELECT DISTINCT ${column} AS id FROM ${table} WHERE ${column} IN (:ids)`,
        { ids },
      )
      rows.forEach((r) => used.add(r.id))
    }
    return used
  }

  // ── Job categories to remove ───────────────────────────────────────────────
  const singleCategoryWhere = SINGLE_CATEGORY_DEPTS.map(
    (_, i) => `(d.code = :dept${i} AND jc.code <> :code${i} AND jc.name <> :name${i})`,
  ).join(' OR ')
  const singleCategoryReplacements = Object.fromEntries(
    SINGLE_CATEGORY_DEPTS.flatMap((s, i) => [
      [`dept${i}`, s.dept],
      [`code${i}`, s.code],
      [`name${i}`, s.name],
    ]),
  )
  const jobRows = await select<{ id: string; code: string; name: string }>(
    `SELECT jc.id, jc.code, jc.name
       FROM job_categories jc
       LEFT JOIN departments d ON d.id = jc.departmentId
      WHERE d.code IN (:obsoleteDepts)
         OR jc.name IN (:obsoleteNames)
         OR ${singleCategoryWhere}`,
    { obsoleteDepts: OBSOLETE_DEPT_CODES, obsoleteNames: OBSOLETE_JOB_CAT_NAMES, ...singleCategoryReplacements },
  )
  const jobIds = jobRows.map((r) => r.id)
  const jobsInUse = await referenced(JOB_REFS, jobIds)
  const jobsToDelete = jobIds.filter((id) => !jobsInUse.has(id))
  const jobsToDeactivate = jobIds.filter((id) => jobsInUse.has(id))

  if (jobsToDelete.length) {
    await sequelize.query(`CREATE TABLE IF NOT EXISTS ${JOB_BAK} AS SELECT * FROM job_categories WHERE 1 = 0`)
    await sequelize.query(`INSERT INTO ${JOB_BAK} SELECT * FROM job_categories WHERE id IN (:ids)`, {
      replacements: { ids: jobsToDelete },
    })
    await sequelize.query('DELETE FROM job_categories WHERE id IN (:ids)', { replacements: { ids: jobsToDelete } })
  }
  if (jobsToDeactivate.length) {
    await sequelize.query('UPDATE job_categories SET isActive = 0, updatedAt = NOW() WHERE id IN (:ids)', {
      replacements: { ids: jobsToDeactivate },
    })
  }
  for (const r of jobRows.filter((r) => jobsInUse.has(r.id))) {
    console.log(`  ↳ job category ${r.code} (${r.name}) still in use: set inactive, not deleted`)
  }

  // ── Departments to remove ──────────────────────────────────────────────────
  const deptRows = await select<{ id: string; code: string }>(
    'SELECT id, code FROM departments WHERE code IN (:codes)',
    { codes: OBSOLETE_DEPT_CODES },
  )
  const deptIds = deptRows.map((r) => r.id)
  const deptsInUse = await referenced(DEPT_REFS, deptIds)
  const deptsToDelete = deptIds.filter((id) => !deptsInUse.has(id))
  const deptsToDeactivate = deptIds.filter((id) => deptsInUse.has(id))

  if (deptsToDelete.length) {
    await sequelize.query(`CREATE TABLE IF NOT EXISTS ${DEPT_BAK} AS SELECT * FROM departments WHERE 1 = 0`)
    await sequelize.query(`INSERT INTO ${DEPT_BAK} SELECT * FROM departments WHERE id IN (:ids)`, {
      replacements: { ids: deptsToDelete },
    })
    await sequelize.query('DELETE FROM departments WHERE id IN (:ids)', { replacements: { ids: deptsToDelete } })
  }
  if (deptsToDeactivate.length) {
    await sequelize.query('UPDATE departments SET isActive = 0, updatedAt = NOW() WHERE id IN (:ids)', {
      replacements: { ids: deptsToDeactivate },
    })
  }
  for (const r of deptRows.filter((r) => deptsInUse.has(r.id))) {
    console.log(`  ↳ department ${r.code} still in use: set inactive, not deleted`)
  }

  console.log(
    `  ↳ obsolete cleanup: deleted ${deptsToDelete.length} department(s), ${jobsToDelete.length} job category(ies); ` +
      `deactivated ${deptsToDeactivate.length} department(s), ${jobsToDeactivate.length} job category(ies)`,
  )
}

async function restoreObsoleteDepartments({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  // Deactivated rows stay inactive: nothing records whether they were active before.
  const sequelize = queryInterface.sequelize
  const tables = new Set((await queryInterface.showAllTables()).map((t) => String(t).toLowerCase()))
  if (tables.has(DEPT_BAK.toLowerCase())) {
    await sequelize.query(`INSERT IGNORE INTO departments SELECT * FROM ${DEPT_BAK}`)
    await queryInterface.dropTable(DEPT_BAK)
  }
  if (tables.has(JOB_BAK.toLowerCase())) {
    await sequelize.query(`INSERT IGNORE INTO job_categories SELECT * FROM ${JOB_BAK}`)
    await queryInterface.dropTable(JOB_BAK)
  }
}

// ── Migration ────────────────────────────────────────────────────────────────

export async function up(args: { context: QueryInterface }): Promise<void> {
  await repointAttendanceStaff(args)
  await removeObsoleteDepartments(args)
}

export async function down(args: { context: QueryInterface }): Promise<void> {
  await restoreObsoleteDepartments(args)
  await restoreAttendanceStaff(args)
}
