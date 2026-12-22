import { Op, type Transaction } from 'sequelize'
import { Property, Role, User, UserLocation } from '../models/index.js'

/**
 * Reporting without managers: each role a person holds at a property reports to someone chosen for it
 * (user_locations.reportingToId, one row per role × property, so per department there). The same person can
 * report to one admin for Housekeeping and another for Concierge at the same property. No one chosen =
 * "Not reporting". An Admin row has no department (departmentId NULL): it is the one row an admin's own
 * reporting lives on, and what the "no loops" check follows.
 * - Operational Staff (and other non-admin roles) report to an Admin of that property.
 * - An Admin reports to a Super Admin or another Admin of that property: never themselves, and
 *   never in a loop (A → B → A).
 * - Super Admins report to no one.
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

/** Role codes that can be reported to by someone holding Admin at the property. */
export const ADMIN_MANAGER_ROLE_CODES = ['ADMIN', 'SUPER_ADMIN']

/** Active admins of a property, longest-serving first. */
export async function locationAdminIds(locId: string, excludeUserIds: string[] = []): Promise<string[]> {
  return locationManagerIds(locId, ['ADMIN'], excludeUserIds)
}

/** Active holders of these roles at a property, longest-serving first. */
export async function locationManagerIds(
  locId: string,
  roleCodes: string[],
  excludeUserIds: string[] = [],
): Promise<string[]> {
  const rows = await UserLocation.findAll({
    where: {
      locId,
      isDeleted: false,
      isActive: true,
      ...(excludeUserIds.length ? { userId: { [Op.notIn]: excludeUserIds } } : {}),
    },
    include: [
      { model: Role, as: 'role', attributes: ['code'], where: { code: { [Op.in]: roleCodes } }, required: true },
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

/** The person being given a Reports to: who they are, and where they hold Admin. */
export interface ReportingSubject {
  /** Unknown while the user is being created. */
  userId?: string | null
  /** Properties where they hold Admin (there they report to an Admin or a Super Admin). */
  adminLocIds: Iterable<string>
}

/**
 * Who an admin reports to at a property (null = not reporting): their Admin row's Reports to. Only
 * Admins and Super Admins are reported to, so a reporting chain runs through Admin rows.
 */
export async function reportsToAt(userId: string, locId: string, transaction?: Transaction): Promise<string | null> {
  const row = await UserLocation.findOne({
    where: { userId, locId, departmentId: null, reportingToId: { [Op.ne]: null } },
    attributes: ['reportingToId'],
    ...(transaction ? { transaction } : {}),
  })
  return row?.reportingToId ?? null
}

/** One role's Reports to at a property: the role is its department there (null = the Admin role). */
export interface RoleReportsTo {
  locId: string
  departmentId: string | null
  managerId: string | null
}

/** Sets who one role (department) of the user reports to at a property (null = not reporting). */
export async function setRoleReportsTo(
  userId: string,
  entry: RoleReportsTo,
  operatingUserId: string | null,
  transaction?: Transaction,
): Promise<void> {
  await UserLocation.update(
    { reportingToId: entry.managerId, ...(operatingUserId ? { updatedBy: operatingUserId } : {}) },
    {
      where: { userId, locId: entry.locId, departmentId: entry.departmentId },
      ...(transaction ? { transaction } : {}),
    },
  )
}

/** Sets who the user reports to for every role they hold at a property (null = not reporting). */
export async function setReportsTo(
  userId: string,
  locId: string,
  managerId: string | null,
  operatingUserId: string | null,
  transaction?: Transaction,
): Promise<void> {
  await UserLocation.update(
    { reportingToId: managerId, ...(operatingUserId ? { updatedBy: operatingUserId } : {}) },
    { where: { userId, locId }, ...(transaction ? { transaction } : {}) },
  )
}

/** Would `managerId` reporting chain at `locId` lead back to `userId`? */
async function leadsBackTo(userId: string, managerId: string, locId: string): Promise<boolean> {
  const seen = new Set<string>()
  let current: string | null = managerId
  while (current && !seen.has(current)) {
    if (current === userId) return true
    seen.add(current)
    current = await reportsToAt(current, locId)
  }
  return false
}

/**
 * Checks one person's Reports to, role by role. The Admin role (departmentId null at a property where
 * they hold Admin) reports to an active Admin or Super Admin there: not themselves, and not someone
 * who reports back to them. Every other role reports to an active Admin there (not themselves).
 * Returns the problem, or null when it's fine.
 */
export async function validateRoleReportsTo(
  entries: RoleReportsTo[],
  subject: ReportingSubject = { adminLocIds: [] },
): Promise<string | null> {
  const adminAt = new Set(subject.adminLocIds)
  const propertyName = async (locId: string) =>
    (await Property.findByPk(locId, { attributes: ['property_name'] }))?.property_name || 'this property'
  for (const { locId, departmentId, managerId } of entries) {
    if (!managerId) continue
    if (subject.userId && managerId === subject.userId) return "A person can't report to themselves."
    const asAdmin = departmentId === null && adminAt.has(locId)
    const allowed = await locationManagerIds(locId, asAdmin ? ADMIN_MANAGER_ROLE_CODES : ['ADMIN'])
    if (!allowed.includes(managerId)) {
      return asAdmin
        ? `An Admin's Reports to must be a Super Admin or an Admin of ${await propertyName(locId)}.`
        : `Reports to must be an admin of ${await propertyName(locId)}.`
    }
    if (asAdmin && subject.userId && (await leadsBackTo(subject.userId, managerId, locId))) {
      return `That person already reports (directly or through others) to this admin at ${await propertyName(locId)}. Choose someone else.`
    }
  }
  return null
}

/**
 * Checks a { locId: managerUserId | null } map that sets every role at each property (the older form
 * of the request). At a property where they hold Admin, their Admin role is checked as such.
 */
export async function validateReportingAdmins(
  map: Record<string, string | null | undefined>,
  subject: ReportingSubject = { adminLocIds: [] },
): Promise<string | null> {
  const adminAt = new Set(subject.adminLocIds)
  return validateRoleReportsTo(
    Object.entries(map).map(([locId, managerId]) => ({
      locId,
      departmentId: adminAt.has(locId) ? null : '',
      managerId: managerId ?? null,
    })),
    subject,
  )
}

/**
 * An admin is leaving some properties (removed from them, or no longer admin there): the people
 * who reported to them there become "Not reporting". Returns how many were cleared.
 */
export async function clearReportsTo(adminUserId: string, locIds: string[]): Promise<number> {
  if (locIds.length === 0) return 0
  const where = { reportingToId: adminUserId, locId: { [Op.in]: locIds } }
  const people = await UserLocation.count({ where, distinct: true, col: 'userId' })
  await UserLocation.update({ reportingToId: null }, { where })
  return people
}

/** Properties where the user is currently an active admin. */
export async function adminLocIdsOf(userId: string): Promise<string[]> {
  return locIdsWithRole(userId, ['ADMIN'])
}

/** Properties where the user currently holds one of these roles. */
async function locIdsWithRole(userId: string, roleCodes: string[]): Promise<string[]> {
  const rows = await UserLocation.findAll({
    where: { userId, isDeleted: false, isActive: true },
    include: [
      { model: Role, as: 'role', attributes: ['code'], where: { code: { [Op.in]: roleCodes } }, required: true },
    ],
    attributes: ['locId'],
  })
  return [...new Set(rows.map((r) => r.locId))]
}

/** Properties where the user can be reported to: where they hold Admin or Super Admin. */
export async function managerLocIdsOf(userId: string): Promise<string[]> {
  return locIdsWithRole(userId, ADMIN_MANAGER_ROLE_CODES)
}

/**
 * After a user's properties / role change:
 * - where they stopped being Admin: staff who reported to them there become "Not reporting";
 * - where they no longer hold Admin or Super Admin: everyone who reported to them there does;
 * - their own Reports to that no longer fits their role is dropped (a Super Admin reports to no
 *   one; a person who is no longer Admin can't report to a Super Admin).
 * Pass adminLocsBefore from adminLocIdsOf and managerLocsBefore from managerLocIdsOf.
 */
export async function clearReportsAfterAdminChange(
  userId: string,
  adminLocsBefore: string[],
  managerLocsBefore: string[] = adminLocsBefore,
): Promise<number> {
  const [adminAfter, managerAfter, superAfter] = await Promise.all([
    adminLocIdsOf(userId).then((l) => new Set(l)),
    managerLocIdsOf(userId).then((l) => new Set(l)),
    locIdsWithRole(userId, ['SUPER_ADMIN']).then((l) => new Set(l)),
  ])
  let cleared = await clearReportsTo(
    userId,
    managerLocsBefore.filter((l) => !managerAfter.has(l)),
  )
  // Still Super Admin there but no longer Admin: only Admins could report to them.
  const lostAdminOnly = adminLocsBefore.filter((l) => !adminAfter.has(l) && managerAfter.has(l))
  if (lostAdminOnly.length > 0) {
    const rows = await UserLocation.findAll({
      where: { reportingToId: userId, locId: { [Op.in]: lostAdminOnly } },
      include: [{ model: Role, as: 'role', attributes: ['code'] }],
    })
    // Only Admin roles can report to a Super Admin: every other role reporting to them is cleared.
    for (const r of rows as Array<UserLocation & { role?: Role | null }>) {
      if ((r.role?.code || '').toUpperCase() !== 'ADMIN') {
        await r.update({ reportingToId: null })
        cleared++
      }
    }
  }
  // Their own reporting.
  const ownRows = (await UserLocation.findAll({
    where: { userId, reportingToId: { [Op.ne]: null } },
    include: [{ model: Role, as: 'role', attributes: ['code'] }],
  })) as Array<UserLocation & { role?: Role | null }>
  for (const r of ownRows) {
    const asAdmin = (r.role?.code || '').toUpperCase() === 'ADMIN'
    const allowed = superAfter.has(r.locId)
      ? []
      : await locationManagerIds(r.locId, asAdmin ? ADMIN_MANAGER_ROLE_CODES : ['ADMIN'])
    if (!allowed.includes(r.reportingToId!)) {
      await r.update({ reportingToId: null })
      cleared++
    }
  }
  return cleared
}
