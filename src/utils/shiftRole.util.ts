import type { Transaction } from 'sequelize'
import { Department, Property, Role, User, UserDetail, UserLocation } from '../models/index.js'
import { roleLabelOf } from '../services/userRoles.service.js'

/**
 * Which of a person's roles a shift is for (`shift_assignments.userLocationId`): a user_locations row,
 * i.e. one role in one department at one property. Every roster is for exactly one role. Older rows
 * may still be NULL (all roles); they get a role the next time they are saved.
 */

const isHousekeeping = (dept?: { code?: string | null; name?: string | null } | null) => {
  const code = (dept?.code || '').toUpperCase()
  return code === 'HK' || code === 'HOUSEKEEPING' || /HOUSEKEEPING|CLEANING/i.test(dept?.name || '')
}

type RoleRow = UserLocation & {
  role?: Role | null
  department?: Department | null
}

const roleInclude = [
  { model: Role, as: 'role', attributes: ['code', 'name'] },
  { model: Department, as: 'department', attributes: ['id', 'code', 'name'] },
]

/** The person's active roles at one property. */
export async function rolesAt(employeeId: string, locationId: string, transaction?: Transaction): Promise<RoleRow[]> {
  return (await UserLocation.findAll({
    where: { userId: employeeId, locId: locationId, isActive: true, isDeleted: false },
    include: roleInclude,
    ...(transaction ? { transaction } : {}),
  })) as RoleRow[]
}

/** Label for a role row: "Driver", "Operational Staff", … */
export function shiftRoleLabel(row: RoleRow | null | undefined): string {
  return row ? roleLabelOf(row) : ''
}

/** What a role choice needs from a user_locations row. */
export type RoleChoiceRow = {
  id: string
  departmentId: string | null
  department?: { code?: string | null; name?: string | null } | null
}

export type RoleChoiceProblem =
  | { kind: 'no-role-here' }
  | { kind: 'not-theirs' }
  | { kind: 'not-in-department' }
  | { kind: 'no-department-role' }
  | { kind: 'ambiguous' }

/**
 * The one role a roster row is for, from the person's active roles at the property (pure; see resolveShiftRole).
 * `requested`: the role sent (undefined = not sent). `current`: the row's role so far (edits).
 * `departmentId`: the department the roster is made in; the role must be in it.
 */
export function pickShiftRole(
  rows: RoleChoiceRow[],
  opts: {
    requested?: string | null | undefined
    current?: string | null | undefined
    departmentId?: string | null | undefined
    hasPlace?: boolean | undefined
  },
): { id: string } | { problem: RoleChoiceProblem } {
  const { requested, current, departmentId, hasPlace } = opts
  if (rows.length === 0) return { problem: { kind: 'no-role-here' } }
  const inDepartment = departmentId ? rows.filter((r) => r.departmentId === departmentId) : rows

  if (requested) {
    const row = rows.find((r) => r.id === requested)
    if (!row) return { problem: { kind: 'not-theirs' } }
    if (departmentId && row.departmentId !== departmentId) return { problem: { kind: 'not-in-department' } }
    return { id: row.id }
  }
  // Nothing sent: keep the row's role while it is still valid.
  if (current && inDepartment.some((r) => r.id === current)) return { id: current }
  if (departmentId && inDepartment.length === 0) return { problem: { kind: 'no-department-role' } }
  if (inDepartment.length === 1) return { id: inDepartment[0]!.id }
  // Place work (area, amenity, block / floor / flat) is Housekeeping's when the person holds it.
  if (hasPlace) {
    const hk = inDepartment.find((r) => isHousekeeping(r.department))
    if (hk) return { id: hk.id }
  }
  return { problem: { kind: 'ambiguous' } }
}

const nameOf = async (model: 'department' | 'property', id: string | null | undefined, transaction?: Transaction) => {
  if (!id) return null
  const opts = transaction ? { transaction } : {}
  if (model === 'department')
    return (
      ((await Department.findByPk(id, { attributes: ['name'], ...opts })) as { name?: string } | null)?.name ?? null
    )
  return (
    ((await Property.findByPk(id, { attributes: ['property_name'], ...opts })) as { property_name?: string } | null)
      ?.property_name ?? null
  )
}

/** "First Last" for messages, or "This employee". */
export async function employeeNameFor(employeeId: string, transaction?: Transaction): Promise<string> {
  const user = (await User.findByPk(employeeId, {
    attributes: ['id', 'email', 'username'],
    include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'] }],
    ...(transaction ? { transaction } : {}),
  })) as { email?: string; username?: string; profile?: { firstName?: string; lastName?: string } | null } | null
  if (!user) return 'This employee'
  const name = `${user.profile?.firstName || ''} ${user.profile?.lastName || ''}`.trim()
  return name || user.email || user.username || 'This employee'
}

/**
 * Resolves the one role a roster row is for, or an error that reads after the employee's name
 * ("has no Event role at Green Valley Residency.").
 */
export async function resolveShiftRole(params: {
  employeeId: string
  locationId: string
  /** The role sent: undefined = not sent (keep `current`). */
  requested: string | null | undefined
  /** The department the roster is in; the role must be in it. */
  departmentId?: string | null
  hasPlace: boolean
  current?: string | null
  transaction?: Transaction
}): Promise<{ userLocationId: string; error?: undefined } | { error: string }> {
  const { employeeId, locationId, requested, departmentId, hasPlace, current, transaction } = params
  const rows = await rolesAt(employeeId, locationId, transaction)
  const picked = pickShiftRole(rows, { requested, current, departmentId, hasPlace })
  if ('id' in picked) return { userLocationId: picked.id }

  const property = (await nameOf('property', locationId, transaction)) || 'this property'
  const department = (await nameOf('department', departmentId, transaction)) || 'this department'
  switch (picked.problem.kind) {
    case 'no-role-here':
      return { error: `has no role at ${property}.` }
    case 'not-theirs':
      return { error: `does not hold the chosen role at ${property}.` }
    case 'not-in-department':
      return { error: `does not hold the chosen role in ${department}.` }
    case 'no-department-role':
      return { error: `has no ${department} role at ${property}.` }
    case 'ambiguous':
      return { error: `holds several roles at ${property}; choose the one this roster is for.` }
  }
}

/** The role a role-limited shift is for, or null for an all-roles shift. */
export async function limitedRoleOf(
  assignment: { userLocationId?: string | null } | null | undefined,
  transaction?: Transaction,
): Promise<RoleRow | null> {
  if (!assignment?.userLocationId) return null
  return (await UserLocation.findByPk(assignment.userLocationId, {
    include: roleInclude,
    ...(transaction ? { transaction } : {}),
  })) as RoleRow | null
}

/** Whether the person holds a role in this department at this property. */
export async function holdsDepartmentAt(
  employeeId: string,
  locationId: string,
  departmentId: string | null,
  transaction?: Transaction,
): Promise<boolean> {
  if (!departmentId) return true
  const row = await UserLocation.findOne({
    where: { userId: employeeId, locId: locationId, departmentId, isActive: true, isDeleted: false },
    attributes: ['id'],
    ...(transaction ? { transaction } : {}),
  })
  return !!row
}

/** Include for listing assignments with the role they are for. */
export const shiftRoleListInclude = {
  model: UserLocation,
  as: 'userLocation',
  required: false,
  attributes: ['id', 'roleName', 'departmentId'],
  include: [
    { model: Role, as: 'role', attributes: ['code', 'name'] },
    { model: Department, as: 'department', attributes: ['id', 'code', 'name'] },
  ],
}
