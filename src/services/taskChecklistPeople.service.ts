import { Op } from 'sequelize'
import { TaskAssignmentTarget } from '../enums/taskChecklist.enum.js'
import { Designation, Role, User, UserDetail, UserLocation } from '../models/index.js'
import { SEEDED_SUPER_ADMIN_EMAIL, SEEDED_SUPER_ADMIN_USERNAME, SUPER_ADMIN_ROLE_CODE } from './superAdmin.service.js'

/**
 * Who a task checklist reaches: the people behind an assignment, a person's department(s), their
 * reporting admin and the department's admins. A department's people are its Operational Staff (rows with
 * departmentId) and its Admins (rows without one, whose designation belongs to the department).
 */

export interface AssignmentTargetLike {
  targetType: TaskAssignmentTarget | `${TaskAssignmentTarget}`
  departmentId?: string | null | undefined
  userId?: string | null | undefined
  managerUserId?: string | null | undefined
}

const activeUser = { model: User, as: 'user', attributes: [], where: { isActive: true, isDeleted: false } }

const postingWhere = (locId: string) => ({ locId, isActive: true, isDeleted: false })

/** Ids of the designations of a department. */
async function designationIdsOf(departmentIds: string[]): Promise<string[]> {
  if (departmentIds.length === 0) return []
  const rows = await Designation.findAll({
    where: { departmentId: { [Op.in]: departmentIds } },
    attributes: ['id'],
  })
  return rows.map((r) => r.id)
}

/** Active people working at the property for the department (staff and admins). */
async function departmentMemberIds(locId: string, departmentId: string): Promise<string[]> {
  const designationIds = await designationIdsOf([departmentId])
  const rows = await UserLocation.findAll({
    where: {
      ...postingWhere(locId),
      [Op.or]: [{ departmentId }, ...(designationIds.length ? [{ designationId: { [Op.in]: designationIds } }] : [])],
    },
    attributes: ['userId'],
    include: [activeUser],
  })
  return rows.map((r) => r.userId)
}

export interface DepartmentMember {
  id: string
  username: string | null
  email: string | null
  profile: { firstName: string | null; lastName: string | null } | null
  roles: string[]
}

/** The people of a department at a property with their names and role names, for pickers. */
export async function departmentMembers(locId: string, departmentId: string): Promise<DepartmentMember[]> {
  const designationIds = await designationIdsOf([departmentId])
  const rows = await UserLocation.findAll({
    where: {
      ...postingWhere(locId),
      [Op.or]: [{ departmentId }, ...(designationIds.length ? [{ designationId: { [Op.in]: designationIds } }] : [])],
    },
    attributes: ['userId'],
    include: [
      {
        model: User,
        as: 'user',
        attributes: ['id', 'username', 'email'],
        where: { isActive: true, isDeleted: false },
        required: true,
        include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'], required: false }],
      },
      { model: Role, as: 'role', attributes: ['name'], required: false },
    ],
  })
  const byId = new Map<string, DepartmentMember>()
  for (const row of rows) {
    const user = row.user!
    const entry = byId.get(user.id) ?? {
      id: user.id,
      username: user.username ?? null,
      email: user.email ?? null,
      profile: user.profile
        ? { firstName: user.profile.firstName ?? null, lastName: user.profile.lastName ?? null }
        : null,
      roles: [],
    }
    const role = row.role?.name
    if (role && !entry.roles.includes(role)) entry.roles.push(role)
    byId.set(user.id, entry)
  }
  return [...byId.values()]
}

/** Active people reporting to an admin at the property. */
async function teamMemberIds(locId: string, managerUserId: string): Promise<string[]> {
  const rows = await UserLocation.findAll({
    where: { ...postingWhere(locId), reportingToId: managerUserId },
    attributes: ['userId'],
    include: [activeUser],
  })
  return rows.map((r) => r.userId)
}

/** A person who has an active posting at the property (an ADMIN or USER target). */
async function postedUserIds(locId: string, userId: string): Promise<string[]> {
  const row = await UserLocation.findOne({
    where: { ...postingWhere(locId), userId },
    attributes: ['userId'],
    include: [activeUser],
  })
  return row ? [row.userId] : []
}

/** The people an assignment reaches at a property, each once. */
export async function resolveAssigneeIds(target: AssignmentTargetLike, locId: string): Promise<string[]> {
  let ids: string[] = []
  switch (target.targetType) {
    case TaskAssignmentTarget.DEPARTMENT:
      ids = target.departmentId ? await departmentMemberIds(locId, target.departmentId) : []
      break
    case TaskAssignmentTarget.TEAM:
      ids = target.managerUserId ? await teamMemberIds(locId, target.managerUserId) : []
      break
    case TaskAssignmentTarget.ADMIN:
    case TaskAssignmentTarget.USER:
      ids = target.userId ? await postedUserIds(locId, target.userId) : []
      break
  }
  return [...new Set(ids)]
}

/** The departments a person belongs to at a property: their staff rows' departments and their admin rows' designations'. */
export async function userDepartmentIds(userId: string, locId: string): Promise<string[]> {
  const rows = await UserLocation.findAll({
    where: { ...postingWhere(locId), userId },
    attributes: ['departmentId'],
    include: [{ model: Designation, as: 'designation', attributes: ['departmentId'], required: false }],
  })
  const ids = rows.flatMap((r) => [r.departmentId, r.designation?.departmentId ?? null])
  return [...new Set(ids.filter((id): id is string => !!id))]
}

/** Who the person reports to at a property (null = no one). */
export async function reportingToOf(userId: string, locId: string): Promise<string | null> {
  const row = await UserLocation.findOne({
    where: { ...postingWhere(locId), userId, reportingToId: { [Op.ne]: null } },
    attributes: ['reportingToId'],
  })
  return row?.reportingToId ?? null
}

/** Active Admins of a department at a property. */
export async function departmentAdminIds(locId: string, departmentId: string): Promise<string[]> {
  const designationIds = await designationIdsOf([departmentId])
  if (designationIds.length === 0) return []
  const rows = await UserLocation.findAll({
    where: { ...postingWhere(locId), designationId: { [Op.in]: designationIds } },
    attributes: ['userId'],
    include: [activeUser, { model: Role, as: 'role', attributes: [], where: { code: 'ADMIN' }, required: true }],
  })
  return [...new Set(rows.map((r) => r.userId))]
}

/** Active Super Admins: who approves when there is no reporting or department admin to. */
export async function superAdminIds(): Promise<string[]> {
  const [posted, seeded] = await Promise.all([
    UserLocation.findAll({
      where: { isActive: true, isDeleted: false },
      attributes: ['userId'],
      include: [
        activeUser,
        { model: Role, as: 'role', attributes: [], where: { code: SUPER_ADMIN_ROLE_CODE }, required: true },
      ],
    }),
    User.findAll({
      where: {
        isActive: true,
        isDeleted: false,
        [Op.or]: [{ username: SEEDED_SUPER_ADMIN_USERNAME }, { email: SEEDED_SUPER_ADMIN_EMAIL }],
      },
      attributes: ['id'],
    }),
  ])
  return [...new Set([...posted.map((r) => r.userId), ...seeded.map((u) => u.id)])]
}

/** Is this person one of the people the assignment reaches? Cheaper than resolving the whole group. */
export async function isAssignmentMember(
  target: AssignmentTargetLike,
  userId: string,
  locId: string,
): Promise<boolean> {
  switch (target.targetType) {
    case TaskAssignmentTarget.DEPARTMENT:
      return !!target.departmentId && (await userDepartmentIds(userId, locId)).includes(target.departmentId)
    case TaskAssignmentTarget.TEAM:
      return !!target.managerUserId && (await reportingToOf(userId, locId)) === target.managerUserId
    case TaskAssignmentTarget.ADMIN:
    case TaskAssignmentTarget.USER:
      return target.userId === userId
    default:
      return false
  }
}

/** Do the people's postings include the property? Used to check an assignment target works there. */
export async function usersPostedAt(userIds: string[], locId: string): Promise<Set<string>> {
  if (userIds.length === 0) return new Set()
  const rows = await UserLocation.findAll({
    where: { ...postingWhere(locId), userId: { [Op.in]: userIds } },
    attributes: ['userId'],
    include: [activeUser],
  })
  return new Set(rows.map((r) => r.userId))
}
