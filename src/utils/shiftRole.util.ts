import type { Transaction } from 'sequelize'
import { Department, Role, UserLocation } from '../models/index.js'
import { roleLabelOf } from '../services/userRoles.service.js'

/**
 * Which of a person's roles a shift is for (`shift_assignments.userLocationId`).
 * NULL = all of their roles at that property: the default, and how every older shift works.
 * Set = only that role (a user_locations row: one role at one property).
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

/**
 * Resolves the role a roster row is for, or an error message.
 * `requested`: undefined = not sent (keep `current`), null = all roles, string = that role.
 * Place-based work (area, amenity, block / floor / flat) with no role chosen defaults to the
 * person's Housekeeping role when they hold several roles at the property.
 */
export async function resolveShiftRole(params: {
  employeeId: string
  locationId: string
  requested: string | null | undefined
  hasPlace: boolean
  current?: string | null
  transaction?: Transaction
}): Promise<{ userLocationId: string | null; error?: undefined } | { error: string }> {
  const { employeeId, locationId, requested, hasPlace, current, transaction } = params
  const rows = await rolesAt(employeeId, locationId, transaction)

  let chosen: string | null = requested === undefined ? (current ?? null) : requested
  if (chosen && !rows.some((r) => r.id === chosen)) {
    if (requested !== undefined) {
      return { error: 'The chosen role is not one this employee holds at this property.' }
    }
    chosen = null // the role was removed since; the shift covers the person's roles again
  }

  // No role chosen: place work defaults to the person's Housekeeping role, so their other roles
  // (e.g. Driver) are not tied up by it. An explicit choice is kept.
  if (!chosen && requested !== null && hasPlace && rows.length > 1) {
    const hk = rows.find((r) => isHousekeeping(r.department))
    if (hk) chosen = hk.id
  }

  return { userLocationId: chosen }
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
