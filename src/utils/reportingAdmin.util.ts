import { Op } from 'sequelize'
import { EmployeeManager, Property, Role, User, UserLocation } from '../models/index.js'

/**
 * Reporting without managers: an employee reports to the admin chosen for them at each property
 * they work at (employee_managers.managerId, per locId). No chosen admin = "Not reporting".
 */

/** Roles no one can be given any more (their holders were moved to other roles). */
export const RETIRED_ROLE_CODES = ['MANAGER', 'OTHER', 'VENDOR']

export function retiredRoleMessage(code: string): string {
  switch (code.toUpperCase()) {
    case 'OTHER':
      return 'The Other role is retired. Use Operational Staff and give the role a name.'
    case 'VENDOR':
      return 'The Vendor role is no longer available.'
    default:
      return 'The Manager role is retired. Use Admin or an employee role.'
  }
}

/** Active admins of a property, longest-serving first. */
export async function locationAdminIds(locId: string, excludeUserIds: string[] = []): Promise<string[]> {
  const rows = await UserLocation.findAll({
    where: {
      locId,
      isDeleted: false,
      isActive: true,
      ...(excludeUserIds.length ? { userId: { [Op.notIn]: excludeUserIds } } : {}),
    },
    include: [
      { model: Role, as: 'role', attributes: ['code'], where: { code: 'ADMIN' }, required: true },
      {
        model: User,
        as: 'user',
        attributes: ['id'],
        where: { isDeleted: false, isActive: true },
        required: true,
      },
    ],
    order: [['createdAt', 'ASC']],
  })
  return [...new Set(rows.map((r) => r.userId))]
}

/**
 * Checks a { locId: adminUserId | null } reporting map: each chosen person must be an active admin
 * of that same property. Returns the problem, or null when it's fine.
 */
export async function validateReportingAdmins(map: Record<string, string | null | undefined>): Promise<string | null> {
  for (const [locId, adminId] of Object.entries(map)) {
    if (!adminId) continue
    const admins = await locationAdminIds(locId)
    if (!admins.includes(adminId)) {
      const property = await Property.findByPk(locId, { attributes: ['property_name'] })
      return `Reports to must be an admin of ${property?.property_name || 'this property'}.`
    }
  }
  return null
}

/**
 * An admin is leaving some properties (removed from them, or no longer admin there): the people
 * who reported to them there become "Not reporting". Returns how many were cleared.
 */
export async function clearReportsTo(adminUserId: string, locIds: string[]): Promise<number> {
  if (locIds.length === 0) return 0
  return EmployeeManager.destroy({
    where: { managerId: adminUserId, locId: { [Op.in]: locIds } },
    force: true,
  })
}

/** Properties where the user is currently an active admin. */
export async function adminLocIdsOf(userId: string): Promise<string[]> {
  const rows = await UserLocation.findAll({
    where: { userId, isDeleted: false, isActive: true },
    include: [{ model: Role, as: 'role', attributes: ['code'], where: { code: 'ADMIN' }, required: true }],
    attributes: ['locId'],
  })
  return [...new Set(rows.map((r) => r.locId))]
}

/** After a user's properties / role change: clear reports at properties where they stopped being admin. */
export async function clearReportsAfterAdminChange(userId: string, adminLocsBefore: string[]): Promise<number> {
  if (adminLocsBefore.length === 0) return 0
  const after = new Set(await adminLocIdsOf(userId))
  return clearReportsTo(
    userId,
    adminLocsBefore.filter((l) => !after.has(l)),
  )
}
