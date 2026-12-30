import { randomUUID } from 'node:crypto'
import { QueryTypes, type QueryInterface } from 'sequelize'

/** Adds Information Technology to the Repair & Maintenance job categories. */

const CODE = 'RNM_IT'

async function hasTables(queryInterface: QueryInterface): Promise<boolean> {
  const tables = (await queryInterface.showAllTables()).map((t) =>
    typeof t === 'string' ? t : (t as { tableName?: string }).tableName || String(t),
  )
  return tables.includes('departments') && tables.includes('job_categories')
}

export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  if (!(await hasTables(queryInterface))) return
  // The department list also creates missing standard categories, so the row may already be there.
  await queryInterface.sequelize.query(
    `INSERT INTO job_categories (id, departmentId, code, name, description, isActive, createdAt, updatedAt)
     SELECT :id, d.id, :code, 'Information Technology', 'Wi-Fi, internet, computer & other IT support', 1,
            UTC_TIMESTAMP(), UTC_TIMESTAMP()
       FROM departments d
      WHERE d.code = 'RNM' AND NOT EXISTS (SELECT 1 FROM job_categories jc WHERE jc.code = :code)
      LIMIT 1`,
    { replacements: { id: randomUUID(), code: CODE }, type: QueryTypes.INSERT },
  )
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  if (!(await hasTables(queryInterface))) return
  // Only switched off: tickets, staff and billing rules may already point at it.
  await queryInterface.sequelize.query('UPDATE job_categories SET isActive = 0 WHERE code = :code', {
    replacements: { code: CODE },
  })
}
