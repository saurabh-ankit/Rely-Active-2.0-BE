import { DataTypes, type QueryInterface } from 'sequelize'
import type { Migration } from '../config/migrations/umzug.js'

/**
 * The departments of a checklist, and of each task, move to link tables: one row per department. The old
 * departmentId and departmentIds columns are copied from and left in place, to be dropped by a later migration.
 */

const LINKS = [
  { table: 'task_checklist_departments', key: 'checklistId', source: 'task_checklists' },
  { table: 'task_occurrence_departments', key: 'occurrenceId', source: 'task_occurrences' },
]

const fk = (table: string) => ({
  type: DataTypes.UUID,
  allowNull: false,
  primaryKey: true,
  references: { model: table, key: 'id' },
  onUpdate: 'CASCADE',
  onDelete: 'CASCADE',
})

async function create(context: QueryInterface, { table, key, source }: (typeof LINKS)[number]) {
  if (!(await context.tableExists(table))) {
    await context.createTable(table, { [key]: fk(source), departmentId: fk('departments') })
    await context.addIndex(table, ['departmentId'], { name: `${table}_department_idx` })
  }
  // departmentId is absent when sequelize.sync() created the source table from a later model
  const hasSingle = Boolean((await context.describeTable(source)).departmentId)
  const departments = hasSingle
    ? 'IF(JSON_LENGTH(s.departmentIds) > 0, s.departmentIds, JSON_ARRAY(s.departmentId))'
    : 's.departmentIds'
  // IDs of departments that no longer exist are left out by the join
  await context.sequelize.query(
    `INSERT IGNORE INTO ${table} (${key}, departmentId)
     SELECT s.id, d.id FROM ${source} s
     JOIN departments d ON JSON_CONTAINS(${departments}, JSON_QUOTE(d.id))`,
  )
}

export const up: Migration = async ({ context }) => {
  for (const link of LINKS) await create(context, link)
}

/** Departments changed since `up` are written back to the old columns before the link tables go. */
export const down: Migration = async ({ context }) => {
  for (const { table, key, source } of LINKS) {
    const hasSingle = Boolean((await context.describeTable(source)).departmentId)
    const single = hasSingle
      ? `s.departmentId = (SELECT MIN(l.departmentId) FROM ${table} l WHERE l.${key} = s.id),`
      : ''
    await context.sequelize.query(
      `UPDATE ${source} s SET
         s.departmentIds = (SELECT JSON_ARRAYAGG(l.departmentId) FROM ${table} l WHERE l.${key} = s.id),
         ${single}
         s.updatedAt = s.updatedAt`,
    )
    await context.dropTable(table)
  }
}
