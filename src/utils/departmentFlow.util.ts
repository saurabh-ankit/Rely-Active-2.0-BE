import { Op, type Transaction } from 'sequelize'
import { Department } from '../models/index.js'

/**
 * A department's flow is the set of L3 screens and web modules its staff work in. The standard
 * departments are their own flow (HK is Housekeeping, RNM is Repair & Maintenance, ...); a
 * department created later ("Night Cleaning Crew") picks one of them and then behaves like it.
 */
export const DEPARTMENT_FLOWS = {
  FNB: 'Food & Beverage',
  SEC: 'Gate & Security',
  CON: 'Concierge (tickets)',
  RNM: 'Repair & Maintenance (tickets)',
  HK: 'Housekeeping',
  EVT: 'Events',
  ATT: 'Attendance',
  MED: 'Medical',
  AMN: 'Amenities (booking check-in)',
} as const

export type DepartmentFlow = keyof typeof DEPARTMENT_FLOWS

/** Flows a new department can use. Medical belongs to the Doctor, Nurse and Caregiver roles. */
export const CUSTOM_DEPARTMENT_FLOWS: DepartmentFlow[] = ['FNB', 'SEC', 'CON', 'RNM', 'HK', 'EVT', 'ATT', 'AMN']

/** Flows whose staff work tickets. */
export const TICKET_FLOWS: DepartmentFlow[] = ['RNM', 'CON']

export const isDepartmentFlow = (v: unknown): v is DepartmentFlow =>
  typeof v === 'string' && Object.prototype.hasOwnProperty.call(DEPARTMENT_FLOWS, v)

/** Older codes that mean a standard flow. */
const CODE_ALIASES: Record<string, DepartmentFlow> = {
  HOUSEKEEPING: 'HK',
  EVENT: 'EVT',
  EVENTS: 'EVT',
  GNS: 'SEC',
  AMENITIES: 'AMN',
  AMENITY: 'AMN',
}

type DeptLike = { code?: string | null; flowCode?: string | null; name?: string | null } | null | undefined

/** Departments created in Global Settings have codes like D_NIGHT_CREW. */
export const CUSTOM_DEPARTMENT_CODE_PREFIX = 'D_'

/**
 * The flow of a department: its flowCode; else its code when that is a standard one. Older departments
 * without either are matched on their name, as before flows existed. A department created in Global
 * Settings without a workflow has none: it is for Admins only (see isAdminOnlyDepartment).
 */
export function flowOf(dept: DeptLike): DepartmentFlow | null {
  if (!dept) return null
  const flow = (dept.flowCode || '').toUpperCase()
  if (isDepartmentFlow(flow)) return flow
  if (dept.flowCode) return null
  const code = (dept.code || '').toUpperCase()
  if (isDepartmentFlow(code)) return code
  if (code.startsWith(CUSTOM_DEPARTMENT_CODE_PREFIX)) return null
  if (CODE_ALIASES[code]) return CODE_ALIASES[code]!
  const n = (dept.name || '').toUpperCase()
  if (n.includes('REPAIR') || n.includes('MAINTENANCE') || n.includes('R&M')) return 'RNM'
  if (n.includes('CONCIERGE')) return 'CON'
  if (n.includes('FOOD') || n.includes('BEVERAGE') || n.includes('F&B') || n.includes('FNB')) return 'FNB'
  if (n.includes('HOUSEKEEPING') || n.includes('CLEANING')) return 'HK'
  if (n.includes('EVENT')) return 'EVT'
  if (n.includes('GATE') || n.includes('SECURITY')) return 'SEC'
  if (n.includes('ATTENDANCE')) return 'ATT'
  if (n.includes('MEDICAL')) return 'MED'
  if (n.includes('AMENIT')) return 'AMN'
  return null
}

/** A department with no workflow: only Admins can hold its designations, never Operational Staff. */
export const isAdminOnlyDepartment = (dept: DeptLike): boolean => !!dept && flowOf(dept) === null

/** `where` for departments of one or more flows. */
export function flowWhere(flows: DepartmentFlow | DepartmentFlow[]) {
  const list = Array.isArray(flows) ? flows : [flows]
  return { [Op.or]: [{ flowCode: { [Op.in]: list } }, { flowCode: null, code: { [Op.in]: list } }] }
}

/** Ids of the departments in these flows (standard and custom). */
export async function departmentIdsOfFlow(
  flows: DepartmentFlow | DepartmentFlow[],
  transaction?: Transaction,
): Promise<string[]> {
  const rows = await Department.findAll({
    where: flowWhere(flows),
    attributes: ['id'],
    ...(transaction ? { transaction } : {}),
  })
  return rows.map((d) => d.id)
}

/** The department and every other department in its flow (just itself when it has none). */
export async function sameFlowDepartmentIds(departmentId: string, transaction?: Transaction): Promise<string[]> {
  const dept = await Department.findByPk(departmentId, {
    attributes: ['id', 'code', 'flowCode', 'name'],
    ...(transaction ? { transaction } : {}),
  })
  const flow = flowOf(dept)
  if (!dept || !flow) return [departmentId]
  const ids = await departmentIdsOfFlow(flow, transaction)
  return ids.includes(departmentId) ? ids : [departmentId, ...ids]
}
