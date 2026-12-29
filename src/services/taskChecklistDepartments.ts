import { literal } from 'sequelize'
import sequelize from '../config/db/index.js'
import { Department } from '../models/index.js'

/**
 * A checklist, and each task it makes, belongs to one or more departments. `departmentIds` holds them all;
 * `departmentId` stays the first of them.
 */
export interface Departmental {
  departmentId?: string | null
  departmentIds?: string[] | string | null
}

export function departmentsOf(row: Departmental): string[] {
  const list = typeof row.departmentIds === 'string' ? (JSON.parse(row.departmentIds) as string[]) : row.departmentIds
  return list?.length ? list : row.departmentId ? [row.departmentId] : []
}

export const sharesDepartment = (row: Departmental, departmentIds: string[]): boolean =>
  departmentsOf(row).some((id) => departmentIds.includes(id))

/** SQL: is the row (by table alias) in any of the departments whose JSON list is `jsonList`? */
export const inDepartmentsSql = (alias: string, jsonList: string) =>
  `JSON_OVERLAPS(COALESCE(\`${alias}\`.departmentIds, JSON_ARRAY(\`${alias}\`.departmentId)), ${jsonList})`

/** The same as a Sequelize condition; `alias` is the model's name in the query. */
export const inDepartments = (alias: 'TaskChecklist' | 'TaskOccurrence', departmentIds: string[]) =>
  literal(inDepartmentsSql(alias, sequelize.escape(JSON.stringify(departmentIds))))

export async function departmentNames(departmentIds: string[]): Promise<Map<string, string>> {
  if (departmentIds.length === 0) return new Map()
  const rows = await Department.findAll({ where: { id: departmentIds }, attributes: ['id', 'name'] })
  return new Map(rows.map((d) => [d.id, d.name]))
}

type Named = Departmental & { department?: Department | null }

/** Makes `department.name` list every department of rows that have several, so screens show them all. */
export async function nameDepartments(rows: unknown[]): Promise<void> {
  const several = (rows as Named[]).filter((row) => row.department && departmentsOf(row).length > 1)
  if (several.length === 0) return
  const names = await departmentNames([...new Set(several.flatMap(departmentsOf))])
  for (const row of several) {
    const joined = departmentsOf(row)
      .map((id) => names.get(id))
      .filter(Boolean)
      .join(', ')
    row.department!.setDataValue('name', joined)
  }
}
