import type { Request, Response } from 'express'
import bcrypt from 'bcryptjs'
import { Op } from 'sequelize'
import { NotificationAppSurface, NotificationRecipientType } from '../../../enums/notification.enum.js'
import { Department, JobCategory, Property, Role, User, UserDetail, UserLocation } from '../../../models/index.js'
import { generateToken, verifyToken } from '../../../utils/jwt.js'
import { AuthorizationService } from '../../../services/authorization.service.js'
import { registerDeviceTokenSafe } from '../../../services/notifications/notificationDeviceToken.service.js'
import type { AuthenticatedRequest } from '../../../middlewares/authenticate.js'
import { describeStaffLocations } from '../../../utils/staffLocation.util.js'
import { groupUserRoles, roleLabelOf } from '../../../services/userRoles.service.js'
import { isOutsourcedOnly } from '../../../services/serviceBilling.service.js'
import { flowOf } from '../../../utils/departmentFlow.util.js'

type DeptRef = { name?: string | null; code?: string | null; flowCode?: string | null } | null | undefined

/** Departments whose staff use the L3 app: every department in a flow (standard or custom). */
export function isAllowedL3Department(dept: DeptRef): boolean {
  return flowOf(dept) !== null
}

export function isHousekeepingDepartment(dept: DeptRef): boolean {
  return flowOf(dept) === 'HK'
}

/**
 * A department as the L3 app sees it: `code` is its flow (the app picks screens from it),
 * `name` is the name the role's department was given (else the department's own name),
 * `departmentCode` its real code.
 */
export function l3Department(
  dept: { id: string; code: string; name: string; flowCode?: string | null },
  label?: string | null,
) {
  return {
    id: dept.id,
    code: flowOf(dept) || dept.code,
    name: label?.trim() || dept.name,
    departmentCode: dept.code,
    flowCode: flowOf(dept),
  }
}

/** Role code/name for Operational Staff (L3 field staff). */
export function isOperationalStaffRole(roleCode?: string | null, roleName?: string | null): boolean {
  const code = (roleCode || '').toUpperCase()
  if (code === 'EMPLOYEE') return true
  const name = (roleName || '').toUpperCase()
  return name.includes('OPERATIONAL STAFF') || name.includes('EMPLOYEE')
}

/** Only Operational Staff use the L3 app for Housekeeping; admins use the web app. */
export function isL3EligibleUserLocation(ul: {
  department?: { name?: string | null; code?: string | null; flowCode?: string | null } | null
  role?: { name?: string | null; code?: string | null } | null
}): boolean {
  const dept = ul.department
  if (!dept || !isAllowedL3Department(dept)) return false
  if (isHousekeepingDepartment(dept)) {
    return isOperationalStaffRole(ul.role?.code, ul.role?.name)
  }
  return true
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * What the L3 app needs to know about a staff member: their flows (one per role: the role's
 * department, at the properties it covers), the primary one (kept as `department` for older
 * app builds), and the properties they work at.
 */
function describeStaffUser(
  user: User,
  userLocs: any[],
  authCtx: Awaited<ReturnType<typeof AuthorizationService.getUserAuthorizationContext>>,
) {
  const activeLocs = userLocs.filter((ul) => ul.isActive !== false && !ul.isDeleted)
  const userDepts = activeLocs
    .map((ul) => ul.department)
    .filter((d): d is Department => Boolean(d && d.isActive !== false))
  const eligibleLocs = activeLocs.filter((ul) => isL3EligibleUserLocation(ul))

  const flows = groupUserRoles(eligibleLocs.filter((ul) => ul.department && ul.department.isActive !== false)).map(
    (r) => ({
      roleCode: r.roleCode,
      roleName: r.roleName,
      label: r.label,
      department: r.department ? l3Department(r.department, r.departmentLabel) : null,
      jobCategory: r.jobCategory,
      locIds: r.locIds,
      locations: r.locations,
    }),
  )

  const primaryFlow = flows[0]
  const primaryDept: ReturnType<typeof l3Department> | null =
    primaryFlow?.department ||
    (() => {
      const d = userDepts.find((x) => isAllowedL3Department(x)) || userDepts[0]
      return d ? l3Department(d, activeLocs.find((ul) => ul.departmentId === d.id)?.departmentLabel) : null
    })()
  const primaryUserLoc =
    eligibleLocs.find((ul) => ul.departmentId === primaryDept?.id) ||
    eligibleLocs[0] ||
    activeLocs.find((ul) => ul.departmentId === primaryDept?.id) ||
    activeLocs[0]

  // A Doctor or Nurse who is also an Admin: admin-only properties are not staff-app properties.
  const isAdminRow = (ul: any) => ['ADMIN', 'SUPER_ADMIN'].includes(String(ul.role?.code || '').toUpperCase())
  const workLocs = activeLocs.some((ul) => !isAdminRow(ul)) ? activeLocs.filter((ul) => !isAdminRow(ul)) : activeLocs

  const seen = new Set<string>()
  const userLocList = workLocs
    .map((ul) => ({
      id: String(ul.locId),
      name: String(ul.property?.property_name || ul.property?.propertyName || ul.property?.name || 'Property'),
    }))
    .filter((l) => Boolean(l.id && l.id !== 'undefined' && l.id !== 'null'))
    .filter((l) => (seen.has(l.id) ? false : (seen.add(l.id), true)))

  // The department name typed for the person's role there, if any.
  const labelOfDept = new Map<string, string>()
  for (const ul of activeLocs)
    if (ul.departmentId && ul.departmentLabel) labelOfDept.set(ul.departmentId, ul.departmentLabel)
  const deptSeen = new Set<string>()
  const assignedDepartments = userDepts
    .filter((d) => (deptSeen.has(d.id) ? false : (deptSeen.add(d.id), true)))
    .map((d) => l3Department(d, labelOfDept.get(d.id)))

  const payload = {
    id: user.id,
    username: user.username,
    email: user.email,
    phone: user.phone,
    companyId: user.companyId,
    defaultLocationId: primaryUserLoc?.locId || user.defaultLocationId,
    department: primaryDept,
    jobCategory: primaryUserLoc?.jobCategory
      ? {
          id: primaryUserLoc.jobCategory.id,
          code: primaryUserLoc.jobCategory.code,
          name: primaryUserLoc.jobCategory.name,
        }
      : null,
    role: primaryUserLoc ? roleLabelOf(primaryUserLoc) || authCtx.roles[0] || 'STAFF' : authCtx.roles[0] || 'STAFF',
    roleCode: primaryUserLoc?.role?.code || null,
    roleName: primaryUserLoc?.roleName || null,
    profile: (user as User & { profile?: unknown }).profile || null,
    assignedDepartments,
    assignedLocations: userLocList,
    assignedLocationIds: userLocList.map((l) => l.id),
    /** One per role the person can work as in the app; the app picks one (the active flow). */
    flows,
    isSuperAdmin: authCtx.isSuperAdmin,
  }
  return { payload, primaryUserLoc, eligibleLocs, primaryDept }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/**
 * POST /api/v1/mobile/l3/auth/login
 * Staff mobile app login for L3 staff replica.
 * Restricted to Food & Beverage, Gate & Security, Concierge, Repair & Maintenance, Housekeeping, and Event.
 */
export async function staffLogin(req: Request, res: Response): Promise<void> {
  try {
    const { username, email, phone, password, fcmToken, deviceId, platform, appVersion } = req.body || {}
    const identifier = (username || email || phone || '').toString().trim()
    const strPassword = password !== undefined && password !== null ? String(password) : ''

    if (!identifier || !strPassword) {
      res.status(400).json({
        success: false,
        message: 'Please provide staff username/email and password.',
      })
      return
    }

    const user = await User.findOne({
      where: {
        [Op.or]: [
          { username: identifier },
          { email: identifier },
          { phone: identifier },
          ...(identifier.toLowerCase() === 'fnbemp' ? [{ username: 'foodEmp' }] : []),
        ],
        isDeleted: false,
      },
      include: [
        { model: UserDetail, as: 'profile' },
        {
          model: UserLocation,
          as: 'userLocations',
          where: { isDeleted: false },
          required: false,
          include: [
            { model: Department, as: 'department' },
            { model: JobCategory, as: 'jobCategory' },
            { model: Role, as: 'role' },
            { model: Property, as: 'property' },
          ],
        },
      ],
    })

    if (!user || !user.passwordHash) {
      res.status(401).json({
        success: false,
        message: 'Invalid staff credentials.',
      })
      return
    }

    if (user.status !== 'ACTIVE' || !user.isActive) {
      res.status(403).json({
        success: false,
        message: 'Staff account is pending approval or inactive.',
      })
      return
    }

    const isMatch = await bcrypt.compare(strPassword, user.passwordHash)
    if (!isMatch) {
      res.status(401).json({
        success: false,
        message: 'Invalid staff credentials.',
      })
      return
    }

    if (await isOutsourcedOnly(user.id)) {
      res.status(403).json({ success: false, message: 'Outsourced staff do not have a login.' })
      return
    }

    await user.update({ lastLogin: new Date() })

    const userWithAssoc = user as User & { profile?: unknown; userLocations?: unknown[] }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const userLocs = (userWithAssoc.userLocations || []) as any[]

    const authCtx = await AuthorizationService.getUserAuthorizationContext(user.id)

    const isNurseOrMedical =
      authCtx.roles.some((r) => /NURSE|MEDICAL|CARE|DOCTOR/i.test(r)) ||
      userLocs.some(
        (ul) =>
          /NURSE|MEDICAL|CARE|DOCTOR/i.test(ul.role?.name || '') ||
          /NURSE|MEDICAL|CARE|DOCTOR/i.test(ul.role?.code || '') ||
          /NURSE|MED/i.test(ul.jobCategory?.name || '') ||
          /NURSE|MED/i.test(ul.jobCategory?.code || ''),
      )

    // L3-eligible locations (HK Department Managers are excluded — they use admin web)
    const eligibleLocs = userLocs.filter((ul) => isL3EligibleUserLocation(ul))
    const eligibleDepts = eligibleLocs
      .map((ul) => ul.department)
      .filter((d): d is Department => Boolean(d && d.isActive !== false))

    const hasAllowedDept =
      authCtx.isSuperAdmin || isNurseOrMedical || eligibleDepts.some((d) => isAllowedL3Department(d))

    if (!hasAllowedDept) {
      res.status(403).json({
        success: false,
        message:
          'Access restricted: Only staff members assigned to Food & Beverage, Gate & Security, Concierge, Repair & Maintenance, Housekeeping (Operational Staff), Event, Attendance, or Medical/Nursing departments can log in to the L3 Mobile App.',
      })
      return
    }

    const { payload: staffPayload, primaryUserLoc } = describeStaffUser(user, userLocs, authCtx)

    const token = generateToken({
      userId: user.id,
      email: user.email,
      companyId: user.companyId,
      defaultLocationId: primaryUserLoc?.locId || user.defaultLocationId,
      roles: authCtx.roles,
    })

    await registerDeviceTokenSafe({
      recipientType: NotificationRecipientType.USER,
      recipientUserId: user.id,
      appSurface: NotificationAppSurface.MOBILE_L3,
      platform,
      fcmToken,
      deviceId,
      appVersion,
      createdBy: user.id,
    })

    res.status(200).json({
      success: true,
      message: 'Staff mobile login successful',
      data: {
        token,
        user: staffPayload,
      },
    })
  } catch (error) {
    console.error('Error in staff mobile login:', error)
    res.status(500).json({
      success: false,
      message: 'Failed to process staff login request.',
    })
  }
}

/**
 * GET /api/v1/mobile/l3/auth/profile
 * Get authenticated L3 staff profile.
 */
export async function getStaffProfile(req: Request, res: Response): Promise<void> {
  try {
    const authHeader = req.headers.authorization
    const token = authHeader && authHeader.startsWith('Bearer ') ? authHeader.substring(7) : null
    const reqAuth = req as AuthenticatedRequest
    const userId = reqAuth.user?.id || (token ? verifyToken(token)?.userId : null)

    if (!userId) {
      res.status(401).json({ success: false, message: 'Authentication required' })
      return
    }

    const user = await User.findByPk(userId, {
      include: [
        { model: UserDetail, as: 'profile' },
        {
          model: UserLocation,
          as: 'userLocations',
          where: { isDeleted: false },
          required: false,
          include: [
            { model: Department, as: 'department' },
            { model: JobCategory, as: 'jobCategory' },
            { model: Role, as: 'role' },
            { model: Property, as: 'property' },
          ],
        },
      ],
    })

    if (!user) {
      res.status(404).json({ success: false, message: 'Staff user profile not found' })
      return
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const userLocs = ((user as User & { userLocations?: unknown[] }).userLocations || []) as any[]
    const authCtx = await AuthorizationService.getUserAuthorizationContext(user.id)
    const { payload } = describeStaffUser(user, userLocs, authCtx)

    res.status(200).json({ success: true, data: payload })
  } catch (err) {
    console.error('Error fetching staff profile:', err)
    res.status(500).json({ success: false, message: 'Failed to fetch staff profile' })
  }
}

/**
 * GET /api/v1/mobile/l3/staff/my-locations
 * The properties this staff member works at, what's on now / next at each, and the one the app
 * is showing (the request's active property; see utils/staffLocation).
 */
export async function getMyLocations(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = req.user?.id
    if (!userId) {
      res.status(401).json({ success: false, message: 'Unauthorized' })
      return
    }
    const locations = await describeStaffLocations(userId)
    res.status(200).json({
      success: true,
      data: { activeLocationId: req.user?.defaultLocationId ?? null, locations },
    })
  } catch (err) {
    res.status(500).json({ success: false, message: err instanceof Error ? err.message : 'Failed to load locations' })
  }
}
