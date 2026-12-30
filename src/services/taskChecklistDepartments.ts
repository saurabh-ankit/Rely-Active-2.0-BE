import { literal, type Transaction } from 'sequelize'
import sequelize from '../config/db/index.js'
import { Department, TaskChecklistDepartment, TaskOccurrenceDepartment } from '../models/index.js'

/**
 * A checklist, and each task it makes, belongs to any number of departments, one link-table row each. A task
 * keeps its own rows, copied when it is generated.
 */
export interface Departmental {
  departments?: Array<{ id: string; name?: string; code?: string | null }>
}

/** Loads `departments` with a checklist or a task. A new object each time: Sequelize mutates includes. */
export const departmentsInclude = () => ({
  model: Department,
  as: 'departments',
  attributes: ['id', 'name', 'code'],
  through: { attributes: [] },
  required: false,
})

const byName = (row: Departmental) => {
  // Failing loudly: a row loaded without them would otherwise pass for one that has no department
  if (!row.departments) throw new Error('Departments were not loaded: add departmentsInclude() to the query')
  return [...row.departments].sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''))
}

export const departmentsOf = (row: Departmental): string[] => byName(row).map((d) => d.id)

export const sharesDepartment = (row: Departmental, departmentIds: string[]): boolean =>
  departmentsOf(row).some((id) => departmentIds.includes(id))

const LINKS = {
  TaskChecklist: { table: 'task_checklist_departments', key: 'checklistId' },
  TaskOccurrence: { table: 'task_occurrence_departments', key: 'occurrenceId' },
}

/** SQL: is the row (by table alias) in any of the departments listed by `listSql`? */
export const inDepartmentsSql = (model: keyof typeof LINKS, alias: string, listSql: string) =>
  `EXISTS (SELECT 1 FROM ${LINKS[model].table} dl WHERE dl.${LINKS[model].key} = \`${alias}\`.id` +
  ` AND dl.departmentId IN (${listSql}))`

/** The same as a Sequelize condition, for a query on that model. */
export const inDepartments = (model: keyof typeof LINKS, departmentIds: string[]) =>
  literal(inDepartmentsSql(model, model, departmentIds.map((id) => sequelize.escape(id)).join(',') || 'NULL'))

/** SQL condition for a task with no department at all. */
export const withoutDepartment = () =>
  literal('NOT EXISTS (SELECT 1 FROM task_occurrence_departments dl WHERE dl.occurrenceId = `TaskOccurrence`.id)')

export async function setChecklistDepartments(checklistId: string, departmentIds: string[], transaction: Transaction) {
  await TaskChecklistDepartment.destroy({ where: { checklistId }, transaction })
  await TaskChecklistDepartment.bulkCreate(
    departmentIds.map((departmentId) => ({ checklistId, departmentId })),
    { transaction },
  )
}

export async function setOccurrenceDepartments(
  occurrenceIds: string[],
  departmentIds: string[],
  transaction: Transaction,
) {
  if (occurrenceIds.length === 0) return
  await TaskOccurrenceDepartment.destroy({ where: { occurrenceId: occurrenceIds }, transaction })
  await TaskOccurrenceDepartment.bulkCreate(
    occurrenceIds.flatMap((occurrenceId) => departmentIds.map((departmentId) => ({ occurrenceId, departmentId }))),
    { transaction },
  )
}

export async function departmentNames(departmentIds: string[]): Promise<Map<string, string>> {
  if (departmentIds.length === 0) return new Map()
  const rows = await Department.findAll({ where: { id: departmentIds }, attributes: ['id', 'name'] })
  return new Map(rows.map((d) => [d.id, d.name]))
}

/** One entry standing for all of a row's departments: their names joined, with the first one's id and code. */
export function departmentSummary(row: Departmental) {
  const list = byName(row)
  const first = list[0]
  if (!first) return null
  return { id: first.id, name: list.map((d) => d.name).join(', '), code: first.code ?? null }
}

/** Adds `departmentIds` and `department` to rows going out in a response. */
export function nameDepartments(rows: unknown[]): void {
  for (const row of rows as Array<Departmental & { setDataValue(key: string, value: unknown): void }>) {
    row.setDataValue('departmentIds', departmentsOf(row))
    row.setDataValue('department', departmentSummary(row))
  }
}
