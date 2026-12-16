import { Op, type Transaction } from 'sequelize'
import { Amenity, Department, PropertyAmenity, StaffAmenityAssignment, UserLocation } from '../models/index.js'
import { HttpError } from '../middlewares/error/http-error.js'
import { flowOf } from '../utils/departmentFlow.util.js'

/**
 * Amenities Staff: which amenities each of their roles looks after.
 *
 * An assignment is one role at one property (a user_locations row) × one amenity of that property
 * (property_amenities). Several staff can look after the same amenity. Assignments are written with
 * the person's roles (userRoles.service syncUserRoles), so removing a role, a property, or moving the
 * role out of the Amenities flow removes them too.
 */

export const AMENITIES_FLOW = 'AMN' as const

type RoleWithAmenities = {
  departmentId: string | null
  locIds: string[]
  roleName?: string | null
  amenityIds?: string[]
}

const isAmenitiesDept = (dept: { code?: string | null; flowCode?: string | null; name?: string | null } | null) =>
  flowOf(dept) === AMENITIES_FLOW

/**
 * Brings a person's amenity assignments in line with their roles. Roles that send `amenityIds`
 * get exactly those (each must be an amenity at one of the role's properties); the others keep
 * theirs, minus any for rows that are gone or no longer in the Amenities flow. Run in the roles' transaction.
 */
export async function syncStaffAmenities(params: {
  userId: string
  roles: RoleWithAmenities[]
  operatingUserId: string | null
  transaction: Transaction
}): Promise<void> {
  const { userId, roles, operatingUserId, transaction } = params

  const rows = (await UserLocation.findAll({
    where: { userId, isDeleted: false },
    attributes: ['id', 'locId', 'departmentId'],
    include: [{ model: Department, as: 'department', attributes: ['id', 'code', 'flowCode', 'name'] }],
    transaction,
  })) as Array<UserLocation & { department?: Department | null }>
  const amenityRows = rows.filter((r) => isAmenitiesDept(r.department ?? null))
  const keepRowIds = new Set(amenityRows.map((r) => r.id))

  const existing = await StaffAmenityAssignment.findAll({ where: { userId }, transaction })
  const stale = existing.filter((a) => !keepRowIds.has(a.userLocationId))
  if (stale.length > 0) {
    await StaffAmenityAssignment.destroy({ where: { id: { [Op.in]: stale.map((a) => a.id) } }, transaction })
  }

  // Roles that sent their amenities, in the Amenities flow.
  const sentRoles = roles.filter(
    (r) => r.amenityIds !== undefined && amenityRows.some((row) => row.departmentId === r.departmentId),
  )
  if (sentRoles.length === 0) return

  const allIds = Array.from(new Set(sentRoles.flatMap((r) => r.amenityIds!)))
  const amenities = allIds.length
    ? await PropertyAmenity.findAll({
        where: { id: { [Op.in]: allIds }, isDeleted: false },
        attributes: ['id', 'propertyId'],
        transaction,
      })
    : []
  const propertyOf = new Map(amenities.map((a) => [a.id, a.propertyId]))

  for (const role of sentRoles) {
    const label = role.roleName || 'Amenities Staff'
    const ids = role.amenityIds!
    if (ids.length === 0) {
      throw new HttpError(400, `Choose at least one amenity for the role "${label}".`)
    }
    for (const id of ids) {
      const propertyId = propertyOf.get(id)
      if (!propertyId) throw new HttpError(400, `One of the amenities chosen for "${label}" does not exist.`)
      if (!role.locIds.includes(propertyId)) {
        throw new HttpError(400, `An amenity chosen for "${label}" is not at one of the role's properties.`)
      }
    }

    for (const row of amenityRows.filter((r) => r.departmentId === role.departmentId)) {
      const wanted = new Set(ids.filter((id) => propertyOf.get(id) === row.locId))
      const have = existing.filter((a) => a.userLocationId === row.id)
      const remove = have.filter((a) => !wanted.has(a.propertyAmenityId))
      if (remove.length > 0) {
        await StaffAmenityAssignment.destroy({ where: { id: { [Op.in]: remove.map((a) => a.id) } }, transaction })
      }
      const haveIds = new Set(have.map((a) => a.propertyAmenityId))
      const add = [...wanted].filter((id) => !haveIds.has(id))
      if (add.length > 0) {
        await StaffAmenityAssignment.bulkCreate(
          add.map((propertyAmenityId) => ({
            userId,
            userLocationId: row.id,
            locationId: row.locId,
            propertyAmenityId,
            createdBy: operatingUserId,
            updatedBy: operatingUserId,
          })),
          { transaction },
        )
      }
    }
  }
}

/** For web reads: include a role row's amenity assignments (with the amenity name). */
export const amenityAssignmentsInclude = {
  model: StaffAmenityAssignment,
  as: 'amenityAssignments',
  attributes: ['id', 'propertyAmenityId'],
  required: false,
  include: [
    {
      model: PropertyAmenity,
      as: 'propertyAmenity',
      attributes: ['id', 'propertyId'],
      include: [{ model: Amenity, as: 'amenity', attributes: ['id', 'name'] }],
    },
  ],
}

/** A staff member's Amenities role rows at one property (normally one). */
export async function amenityRoleRowsAt(userId: string, locationId: string): Promise<UserLocation[]> {
  const rows = (await UserLocation.findAll({
    where: { userId, locId: locationId, isActive: true, isDeleted: false },
    attributes: ['id', 'locId', 'departmentId'],
    include: [{ model: Department, as: 'department', attributes: ['id', 'code', 'flowCode', 'name'] }],
  })) as Array<UserLocation & { department?: Department | null }>
  return rows.filter((r) => isAmenitiesDept(r.department ?? null))
}

/** Whether the person holds an Amenities role anywhere. */
export async function holdsAmenitiesRole(userId: string): Promise<boolean> {
  const rows = (await UserLocation.findAll({
    where: { userId, isActive: true, isDeleted: false },
    attributes: ['id'],
    include: [{ model: Department, as: 'department', attributes: ['id', 'code', 'flowCode', 'name'], required: true }],
  })) as Array<UserLocation & { department?: Department | null }>
  return rows.some((r) => isAmenitiesDept(r.department ?? null))
}

/** The property amenities a staff member looks after at one property (active ones only). */
export async function assignedPropertyAmenityIds(userId: string, locationId: string): Promise<string[]> {
  const rows = await amenityRoleRowsAt(userId, locationId)
  if (rows.length === 0) return []
  const assignments = await StaffAmenityAssignment.findAll({
    where: { userLocationId: { [Op.in]: rows.map((r) => r.id) }, locationId },
    attributes: ['propertyAmenityId'],
    include: [
      {
        model: PropertyAmenity,
        as: 'propertyAmenity',
        attributes: ['id'],
        where: { isActive: true, isDeleted: false },
        required: true,
      },
    ],
  })
  return Array.from(new Set(assignments.map((a) => a.propertyAmenityId)))
}
