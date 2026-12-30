import type { Request, Response } from 'express'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import bcrypt from 'bcryptjs'
import { Op } from 'sequelize'
import { checkUsernameAvailability } from '../../utils/usernameValidation.js'
import {
  adminLocIdsOf,
  clearReportsAfterAdminChange,
  managerLocIdsOf,
  RETIRED_ROLE_CODES,
  retiredRoleMessage,
  setReportsTo,
  setRoleReportsTo,
  validateReportingAdmins,
  validateRoleReportsTo,
  type RoleReportsTo,
} from '../../utils/reportingAdmin.util.js'
import {
  Department,
  Designation,
  JobCategory,
  Property,
  Role,
  User,
  UserDetail,
  UserLocation,
} from '../../models/index.js'
import { AuthorizationService } from '../../services/authorization.service.js'
import sequelize from '../../config/db/index.js'
import { uploadFileToS3, uploadBase64ToS3 } from '../../middlewares/s3/index.js'
import {
  getDoctorSpecializations,
  getSpecializationsForUsers,
  readSpecializationInput,
  syncDoctorSpecializations,
} from '../../services/doctorSpecialization.service.js'
import { HttpError } from '../../middlewares/error/http-error.js'
import {
  assertCallerIsSuperAdmin,
  assertCanDemoteSuperAdmin,
  isSeededSuperAdmin,
  isSuperAdminRoleCode,
  isUserSuperAdmin,
  syncSuperAdminLocations,
} from '../../services/superAdmin.service.js'
import type { Transaction } from 'sequelize'
import {
  type CrmAssignment,
  CRM_USER_ROLE_CODE,
  getCrmLinkState,
  getCrmUserOptions as fetchCrmUserOptionsFromCrm,
  isCrmIntegrationEnabled,
  isCrmLinked,
  pushUserToCrm,
  validateCrmAssignment,
} from '../../services/crmIntegration.service.js'
import type { WeekDay } from '../../enums/roster.enum.js'
import {
  DEFAULT_PASSWORD,
  currentDesignationIds,
  currentRoleInputs,
  groupUserRoles,
  readRolesInput,
  resolveRoles,
  syncUserRoles,
  type ResolvedRole,
  type RoleInput,
} from '../../services/userRoles.service.js'
import { amenityAssignmentsInclude } from '../../services/staffAmenity.service.js'
import { outsourcedInclude } from '../../services/serviceBilling.service.js'
import { getPermissionSet } from '../../services/permission.service.js'
import { resolveLocationId } from '../../middlewares/authorizeResource.js'

function sanitizeUuid(id: string | null | undefined): string | null {
  if (!id || typeof id !== 'string') return null
  const trimmed = id.trim()
  if (!trimmed || trimmed === '00000000-0000-0000-0000-000000000000') return null
  return trimmed
}

/** Normalizes an optional email and ensures no other non-deleted user holds it. */
async function normalizeAndEnsureUniqueEmail(rawEmail: unknown, excludeUserId?: string): Promise<string | null> {
  if (typeof rawEmail !== 'string') return null
  const normalized = rawEmail.trim().toLowerCase()
  if (!normalized) return null
  const conflict = await User.findOne({
    where: {
      email: normalized,
      isDeleted: false,
      ...(excludeUserId ? { id: { [Op.ne]: excludeUserId } } : {}),
    },
    attributes: ['id'],
  })
  if (conflict) {
    throw new HttpError(409, 'Email address is already in use by another user')
  }
  return normalized
}

/** Normalize weekOffDays / week_off_days from request body into a unique weekday array or null. */
function normalizeWeekOffDays(body: Record<string, unknown>): WeekDay[] | null | undefined {
  const hasCamel = Object.prototype.hasOwnProperty.call(body, 'weekOffDays')
  const hasSnake = Object.prototype.hasOwnProperty.call(body, 'week_off_days')
  if (!hasCamel && !hasSnake) return undefined
  const raw = hasCamel ? body.weekOffDays : body.week_off_days
  if (raw === null) return null
  if (!Array.isArray(raw)) return null
  const days = Array.from(
    new Set(
      raw.filter((d): d is string => typeof d === 'string' && d.trim() !== '').map((d) => d.trim().toLowerCase()),
    ),
  ) as WeekDay[]
  return days.length > 0 ? days : null
}

/** CRM job category code + reporting manager email from a request body (undefined when not sent). */
function readCrmAssignmentInput(body: Record<string, unknown>): {
  jobCategoryCode: string | null | undefined
  reportingToEmail: string | null | undefined
} {
  const pick = (a: string, b: string) => {
    const v = body[a] !== undefined ? body[a] : body[b]
    return v === undefined ? undefined : typeof v === 'string' ? v : null
  }
  return {
    jobCategoryCode: pick('crmJobCategoryCode', 'crm_job_category_code'),
    reportingToEmail: pick('crmReportingToEmail', 'crm_reporting_to_email'),
  }
}

/** Validates a CRM user's job category + Reporting To against the live Rely CRM lists. */
async function requireCrmAssignment(
  input: { jobCategoryCode: string | null | undefined; reportingToEmail: string | null | undefined },
  selfEmail: string | null,
): Promise<CrmAssignment> {
  if (!isCrmIntegrationEnabled()) {
    throw new HttpError(503, 'Rely CRM integration is not configured, so CRM users cannot be created or changed.')
  }
  if (!selfEmail) throw new HttpError(400, 'An email address is required for a CRM user.')
  return validateCrmAssignment({ ...input, selfEmail })
}

/**
 * Writes the user's Rely CRM account inside the Active transaction (super admins and CRM users have one).
 * Throws on any CRM failure so the transaction rolls back: the change lands in both databases or neither.
 */
async function writeCrmSide(userId: string, transaction: Transaction, wasLinked: boolean): Promise<void> {
  if (!isCrmIntegrationEnabled()) return
  await pushUserToCrm(userId, { transaction, wasLinked })
}

/**
 * CRM users are added and edited only from Global Settings -> Employee Directory, which only super admins
 * can open. Applies to creating one, editing one, and moving anyone into or out of the CRM_USER role.
 */
async function assertCanManageCrmUsers(callerId?: string | null): Promise<void> {
  if (!(await isUserSuperAdmin(callerId))) {
    throw new HttpError(
      403,
      'CRM users can be added or edited only from Global Settings > Employee Directory, by a Super Admin.',
    )
  }
}

const isCrmUserRoleCode = (code?: string | null) => (code || '').toUpperCase() === CRM_USER_ROLE_CODE

function parseConsultantFee(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim())
  if (!Number.isFinite(n)) return null
  return n
}

async function isVisitingJobCategory(jobCatId: string | null): Promise<boolean> {
  if (!jobCatId) return false
  const jc = await JobCategory.findByPk(jobCatId)
  if (!jc) return false
  return (jc.code || '').toUpperCase() === 'MED_VISITING' || jc.name.toLowerCase().includes('visiting')
}

/**
 * Visiting doctors require a positive consultant fee; all other job categories clear it.
 * When `feeProvided` is false (update without the field), keep an existing positive fee.
 */
/**
 * The job category the consultant fee follows: the Doctor role's (a Doctor can also be a
 * Admin), else the only role's.
 */
function feeJobCategoryOf(roles: Array<{ roleCode?: string | null; jobCategoryId?: string | null }>): string | null {
  const doctor = roles.find((r) => (r.roleCode || '').toUpperCase() === 'DOCTOR')
  if (doctor) return doctor.jobCategoryId ?? null
  return roles.length === 1 ? (roles[0]!.jobCategoryId ?? null) : null
}

async function resolveConsultantFeeForJobCat(
  jobCatId: string | null,
  rawFee: unknown,
  options?: { feeProvided?: boolean; existingFee?: unknown },
): Promise<{ ok: true; value: number | null } | { ok: false; error: string }> {
  const visiting = await isVisitingJobCategory(jobCatId)
  if (!visiting) {
    return { ok: true, value: null }
  }

  if (options?.feeProvided === false) {
    const existing = parseConsultantFee(options.existingFee)
    if (existing === null || existing <= 0) {
      return { ok: false, error: 'Consultant fee is required for Visiting doctors' }
    }
    return { ok: true, value: existing }
  }

  const fee = parseConsultantFee(rawFee)
  if (fee === null || fee <= 0) {
    return { ok: false, error: 'Consultant fee is required for Visiting doctors' }
  }
  return { ok: true, value: fee }
}

/**
 * Reports to per role from a request: body.reportsTo = [{ locId, departmentId, managerId }], one per
 * role at a property (departmentId null = the Admin role). Malformed entries are dropped.
 */
function readRoleReportsTo(body: Record<string, unknown>): RoleReportsTo[] {
  const raw = body.reportsTo ?? body.reports_to
  if (!Array.isArray(raw)) return []
  const out: RoleReportsTo[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const o = item as Record<string, unknown>
    const rawLoc = o.locId ?? o.loc_id
    const locId = typeof rawLoc === 'string' ? sanitizeUuid(rawLoc) : null
    if (!locId) continue
    const dept = o.departmentId ?? o.department_id
    out.push({
      locId,
      departmentId: typeof dept === 'string' && dept.trim() ? sanitizeUuid(dept) : null,
      managerId: typeof o.managerId === 'string' && o.managerId.trim() ? sanitizeUuid(o.managerId) : null,
    })
  }
  return out
}

function formatUserResponse(user: unknown): Record<string, unknown> | null {
  if (!user) return null
  const uObj = user as Record<string, unknown>
  const plain = (
    typeof uObj.toJSON === 'function' ? (user as { toJSON: () => Record<string, unknown> }).toJSON() : { ...uObj }
  ) as Record<string, unknown>
  const uLocs = (plain.userLocations || []) as Array<Record<string, unknown>>
  const { outsourcedRoles, ...rest } = plain
  const outsourced = (outsourcedRoles || []) as Array<Record<string, unknown> & { departmentId: string }>

  // Reports to, per property (user_locations.reportingToId), sent as managerId / manager on each row.
  const enrichedULocs = uLocs.map(({ reportingTo, ...ul }) => ({
    ...ul,
    managerId: ul.reportingToId ?? null,
    manager: reportingTo ?? null,
  }))

  return {
    ...rest,
    userLocations: enrichedULocs,
    userRoles: enrichedULocs,
    // The person's roles (one per department), each with the properties it covers.
    roles: groupUserRoles(uLocs.filter((ul) => !ul.isDeleted) as unknown as Parameters<typeof groupUserRoles>[0]).map(
      (role) => ({
        ...role,
        // R&M and Concierge staff: null = in-house.
        outsourced: outsourced.find((o) => o.departmentId === role.departmentId) ?? null,
      }),
    ),
  }
}

const userLocationInclude = [
  { model: Role, as: 'role' },
  { model: Property, as: 'property' },
  { model: Department, as: 'department' },
  { model: JobCategory, as: 'jobCategory' },
  { model: Designation, as: 'designation', attributes: ['id', 'name', 'departmentId', 'isActive'] },
  // Amenities Staff: the amenities each role looks after (roles[].amenityIds / amenities)
  amenityAssignmentsInclude,
]

/** Who the person reports to at each property (user_locations.reportingToId). */
const reportingToInclude = {
  model: User,
  as: 'reportingTo',
  include: [
    { model: UserDetail, as: 'profile' },
    {
      model: UserLocation,
      as: 'userLocations',
      include: [
        { model: Department, as: 'department' },
        { model: JobCategory, as: 'jobCategory' },
      ],
    },
  ],
}

const userLocationWithReportingInclude = [...userLocationInclude, reportingToInclude]

export async function getAllUsers(req: Request, res: Response): Promise<void> {
  try {
    const isGlobalQuery =
      req.query.allLocations === 'true' || req.query.global === 'true' || req.headers['x-global'] === 'true'

    const rawLocId = isGlobalQuery
      ? null
      : (req.headers['x-location-id'] as string) ||
        (req.headers['x-property-id'] as string) ||
        (req.query.locationId as string) ||
        (req.query.locId as string) ||
        (req.query.propertyId as string)

    const targetLocId = rawLocId && rawLocId.trim() !== '' ? rawLocId.trim() : null

    // Optional role filter: ?roleCodes=DOCTOR,NURSE
    const roleCodesParam = (req.query.roleCodes as string) || ''
    const filterRoleCodes = roleCodesParam
      ? roleCodesParam
          .split(',')
          .map((r) => r.trim().toUpperCase())
          .filter(Boolean)
      : []

    const andConditions: Array<Record<string | symbol, unknown>> = [{ isDeleted: false }]

    if (targetLocId) {
      let locQuery: Record<string, unknown> = { locId: targetLocId }

      // If filtering by role codes, narrow the UserLocation query
      if (filterRoleCodes.length > 0) {
        const matchingRoles = await Role.findAll({ where: { code: filterRoleCodes } })
        const matchingRoleIds = matchingRoles.map((r) => r.id)
        locQuery = { locId: targetLocId, roleId: matchingRoleIds }
      }

      const locUserRecords = await UserLocation.findAll({
        where: locQuery,
        attributes: ['userId'],
      })
      const userIdsInLoc = locUserRecords.map((u) => u.userId)
      // CRM users hold no property, so a property's list never includes them: they are listed globally only.
      andConditions.push({ id: { [Op.in]: userIdsInLoc } })
    } else if (filterRoleCodes.length > 0) {
      // Global role filter without location
      const matchingRoles = await Role.findAll({ where: { code: filterRoleCodes } })
      const matchingRoleIds = matchingRoles.map((r) => r.id)
      const locUserRecords = await UserLocation.findAll({
        where: { roleId: matchingRoleIds },
        attributes: ['userId'],
      })
      const userIdsInLoc = locUserRecords.map((u) => u.userId)
      // CRM users are marked by users.isCrmUser (they hold no user_locations rows).
      if (filterRoleCodes.includes(CRM_USER_ROLE_CODE)) {
        andConditions.push({ [Op.or]: [{ id: { [Op.in]: userIdsInLoc } }, { isCrmUser: true }] })
      } else {
        andConditions.push({ id: { [Op.in]: userIdsInLoc } })
      }
    }

    // ?search= matches name (first, last or full), username, email, phone or employee code.
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : ''
    if (search) {
      const like = `%${search}%`
      andConditions.push({
        [Op.or]: [
          { username: { [Op.like]: like } },
          { email: { [Op.like]: like } },
          { phone: { [Op.like]: like } },
          { '$profile.firstName$': { [Op.like]: like } },
          { '$profile.lastName$': { [Op.like]: like } },
          { '$profile.phone$': { [Op.like]: like } },
          { '$profile.employeeCode$': { [Op.like]: like } },
          sequelize.where(
            sequelize.fn('CONCAT_WS', ' ', sequelize.col('profile.firstName'), sequelize.col('profile.lastName')),
            { [Op.like]: like },
          ),
        ],
      })
    }
    const userWhere: Record<string | symbol, unknown> =
      andConditions.length === 1 ? andConditions[0]! : { [Op.and]: andConditions }

    const users = (await User.findAll({
      where: userWhere,
      include: [
        { model: UserDetail, as: 'profile' },
        outsourcedInclude(false),
        {
          model: UserLocation,
          as: 'userLocations',
          // Reporting is per property: only a property's list carries who each person reports to there.
          // The global list (every property) leaves it out; a person's own record (getUserById) has it all.
          include: isGlobalQuery ? userLocationInclude : userLocationWithReportingInclude,
        },
        {
          model: Property,
          as: 'assignedProperties',
          through: { attributes: [] },
        },
      ],
      order: [['createdAt', 'DESC']],
    })) as Array<User & { userLocations?: Array<UserLocation & { role?: Role }> }>

    const superAdminRole = await Role.findOne({ where: { code: 'SUPER_ADMIN' } })
    const isSuperAdminUser = (u: (typeof users)[number]) =>
      isSeededSuperAdmin(u) ||
      !!u.userLocations?.some((ul) => ul.roleId === superAdminRole?.id || ul.role?.code === 'SUPER_ADMIN')

    // Super admins are listed only in the global settings employee list (global query asking for them),
    // and only to other super admins. Every property-level list, roster and picker leaves them out.
    const includeSuperAdmins =
      isGlobalQuery &&
      req.query.includeSuperAdmins === 'true' &&
      (await isUserSuperAdmin((req as AuthenticatedRequest).user?.id))

    // ?limit= returns only the first N (newest first), e.g. for pickers that search for the rest.
    const limitRaw = Number(req.query.limit)
    const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 200) : null
    const visibleUsers = includeSuperAdmins ? users : users.filter((u) => !isSuperAdminUser(u))
    const listedUsers = limit ? visibleUsers.slice(0, limit) : visibleUsers

    const specializationsByUser = await getSpecializationsForUsers(listedUsers.map((u) => u.id))

    res.status(200).json({
      success: true,
      data: listedUsers.map((u) => ({
        ...formatUserResponse(u),
        specializations: specializationsByUser[u.id] || [],
        isSuperAdmin: isSuperAdminUser(u),
        isSeededSuperAdmin: isSeededSuperAdmin(u),
      })),
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    res.status(500).json({ success: false, message })
  }
}

/** Payment details are for people who manage employees; the rest of a user record is open to pickers. */
async function canSeeVendorDetails(req: Request): Promise<boolean> {
  const callerId = (req as AuthenticatedRequest).user?.id
  if (!callerId) return false
  const permissions = await getPermissionSet(callerId, resolveLocationId(req))
  return permissions.can('EMPLOYEE.DIRECTORY', 'view') || permissions.can('EMPLOYEE.DIRECTORY', 'update')
}

export async function getUserById(req: Request, res: Response): Promise<void> {
  try {
    const id = req.params.id as string
    const user = await User.findByPk(id, {
      include: [
        { model: UserDetail, as: 'profile' },
        outsourcedInclude(await canSeeVendorDetails(req)),
        {
          model: UserLocation,
          as: 'userLocations',
          include: userLocationWithReportingInclude,
        },
        {
          model: Property,
          as: 'assignedProperties',
          through: { attributes: [] },
        },
      ],
    })

    if (!user) {
      res.status(404).json({ success: false, message: 'User not found' })
      return
    }

    const authCtx = await AuthorizationService.getUserAuthorizationContext(user.id)

    res.status(200).json({
      success: true,
      data: {
        ...formatUserResponse(user),
        specializations: await getDoctorSpecializations(user.id),
        authorizationContext: authCtx,
      },
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    res.status(500).json({ success: false, message })
  }
}

/** GET /crm/options: CRM job categories and reporting managers, live from Rely CRM. */
export async function getCrmUserOptions(req: Request, res: Response): Promise<void> {
  try {
    const excludeUserId = typeof req.query.excludeUserId === 'string' ? sanitizeUuid(req.query.excludeUserId) : null
    const excludeUser = excludeUserId ? await User.findByPk(excludeUserId, { attributes: ['email'] }) : null
    const options = await fetchCrmUserOptionsFromCrm({ excludeEmail: excludeUser?.email || null })
    res.status(200).json({ success: true, data: options })
  } catch (err: unknown) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ success: false, message: err.message })
      return
    }
    const message = err instanceof Error ? err.message : 'Failed to fetch CRM job categories and reporting managers'
    res.status(500).json({ success: false, message })
  }
}

export async function createUser(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const {
      username,
      email,
      phone,
      password,
      companyId,
      defaultLocationId,
      departmentId,
      jobCategoryId,
      job_category_id,
      managerId,
      manager_id,
      first_name,
      firstName,
      last_name,
      lastName,
      employee_code,
      employeeCode,
      roleCode,
      propertyIds,
    } = req.body

    const fName = firstName || first_name
    const lName = lastName || last_name
    const empCode = employeeCode || employee_code
    let uName = username ? username.trim() : null
    const jCategoryId = jobCategoryId || job_category_id || null
    const mgrId = managerId || manager_id || null

    // Roles: `roles` (one entry per role, each with its own properties), or the single-role
    // fields (roleCode, departmentId, jobCategoryId, propertyIds) as one role.
    const rolesInput = readRolesInput(req.body as Record<string, unknown>)
    const legacyLocIds = (() => {
      const raw = propertyIds !== undefined ? propertyIds : (req.body.locIds ?? req.body.locationIds)
      if (Array.isArray(raw)) {
        return Array.from(
          new Set(raw.filter((id: unknown): id is string => typeof id === 'string' && id.trim() !== '')),
        )
      }
      return defaultLocationId ? [String(defaultLocationId)] : []
    })()
    const roleInputs: RoleInput[] = rolesInput ?? [
      { roleCode: String(roleCode || ''), departmentId, jobCategoryId: jCategoryId, locIds: legacyLocIds },
    ]
    const isSuperAdminTarget = roleInputs.some((r) => isSuperAdminRoleCode(r.roleCode))
    const isCrmUserTarget = roleInputs.some((r) => isCrmUserRoleCode(r.roleCode))
    const operatingUserIdForGuard = (req as AuthenticatedRequest).user?.id || null

    if (isCrmUserTarget) {
      await assertCanManageCrmUsers(operatingUserIdForGuard)
      if (roleInputs.length > 1) {
        res.status(400).json({ success: false, message: 'A CRM user cannot hold other roles.' })
        return
      }
      // A CRM user works only in Rely CRM: no property, so no user_locations rows (users.isCrmUser marks them).
      roleInputs[0]!.locIds = []
    }

    if (isSuperAdminTarget) {
      await assertCallerIsSuperAdmin(operatingUserIdForGuard)
      if (roleInputs.length > 1) {
        res.status(400).json({ success: false, message: 'A Super Admin cannot hold other roles.' })
        return
      }
      if (!password || (!uName && !email)) {
        res.status(400).json({
          success: false,
          message: 'A Super Admin needs a username (or email) and a password to log in.',
        })
        return
      }
      if (isCrmIntegrationEnabled() && !email) {
        res.status(400).json({
          success: false,
          message: 'A Super Admin needs an email address: it is also their Rely CRM login.',
        })
        return
      }
      // Super admins get every property; syncSuperAdminLocations below writes the final rows.
      const allProperties = await Property.findAll({ where: { isDeleted: false }, attributes: ['id'] })
      roleInputs[0]!.locIds = allProperties.map((p) => p.id)
    }

    if (!isCrmUserTarget && roleInputs.every((r) => r.locIds.length === 0)) {
      res.status(400).json({ success: false, message: 'At least one property location is required' })
      return
    }

    // Checked before anything is written, so a bad role never leaves a half-made user behind.
    const resolvedRoles: ResolvedRole[] = isCrmUserTarget
      ? []
      : await resolveRoles(roleInputs, { requireDesignation: true })
    // CRM users: job category + Reporting To are checked against Rely CRM before anything is written.
    const crmAssignment = isCrmUserTarget
      ? await requireCrmAssignment(
          readCrmAssignmentInput(req.body as Record<string, unknown>),
          email ? String(email).trim().toLowerCase() : null,
        )
      : null
    // Outsourced staff do not use the app: no username or password is kept for them.
    const hasNoLogin = resolvedRoles.length > 0 && resolvedRoles.every((r) => r.outsourced)
    if (hasNoLogin) uName = null
    const allLocIds = Array.from(new Set(resolvedRoles.flatMap((r) => r.locIds)))
    // Consultant fee follows the Doctor role's job category (Visiting needs a fee).
    const feeJobCatId = feeJobCategoryOf(resolvedRoles)
    const feeResult = await resolveConsultantFeeForJobCat(
      feeJobCatId,
      req.body.consultantFee ?? req.body.consultant_fee,
    )
    if (!feeResult.ok) {
      res.status(400).json({ success: false, message: feeResult.error })
      return
    }

    // A CRM user reports to their Rely CRM manager (crmReportingToEmail), not to an Active admin.
    const hasPropMgrMap =
      !isCrmUserTarget &&
      ((req.body.propertyManagers && typeof req.body.propertyManagers === 'object') ||
        (req.body.property_managers && typeof req.body.property_managers === 'object'))
    const propMgrMap = (hasPropMgrMap ? req.body.propertyManagers || req.body.property_managers || {} : {}) as Record<
      string,
      unknown
    >
    const cleanMgrId = isCrmUserTarget ? null : sanitizeUuid(mgrId)
    const roleReportsTo = isCrmUserTarget ? [] : readRoleReportsTo(req.body as Record<string, unknown>)
    const managerFor = (pId: string): string | null => {
      // Super Admins report to no one.
      if (isSuperAdminTarget) return null
      if (!hasPropMgrMap) return cleanMgrId
      const raw = propMgrMap[pId]
      return typeof raw === 'string' && raw.trim() !== '' ? sanitizeUuid(raw) : null
    }
    {
      // Reports to, checked before the user is created: an admin of each property (an Admin can
      // also report to a Super Admin there). Super Admins report to no one.
      const reportMap: Record<string, string | null> = {}
      if (isSuperAdminTarget) {
        // nothing to check
      } else if (hasPropMgrMap) {
        for (const [l, m] of Object.entries(propMgrMap)) {
          reportMap[l] = typeof m === 'string' && m.trim() ? m.trim() : null
        }
      } else if (cleanMgrId) {
        for (const l of allLocIds) reportMap[l] = cleanMgrId
      }
      const subject = {
        adminLocIds: resolvedRoles.filter((r) => r.roleCode === 'ADMIN').flatMap((r) => r.locIds),
      }
      const reportError =
        (await validateReportingAdmins(reportMap, subject)) ||
        (isSuperAdminTarget ? null : await validateRoleReportsTo(roleReportsTo, subject))
      if (reportError) {
        res.status(400).json({ success: false, message: reportError })
        return
      }
    }

    if (!fName || (!uName && !email && !phone)) {
      res.status(400).json({
        success: false,
        message: 'firstName and username, email, or phone are required.',
      })
      return
    }

    if (uName) {
      const taken = await checkUsernameAvailability(uName)
      if (taken) {
        res.status(400).json({
          success: false,
          message: 'Username is already existing',
        })
        return
      }
    }

    const normalizedEmail = await normalizeAndEnsureUniqueEmail(email)

    const passwordHash = hasNoLogin ? null : await bcrypt.hash(password || DEFAULT_PASSWORD, 10)
    const operatingUserId = (req as AuthenticatedRequest).user?.id || null

    let photoUrl: string | null = req.body.photoUrl || req.body.photo_url || null
    const uploadedFile =
      req.file ||
      (req.files && typeof req.files === 'object' && ('photo' in req.files || 'avatar' in req.files)
        ? (req.files as Record<string, Express.Multer.File[]>).photo?.[0] ||
          (req.files as Record<string, Express.Multer.File[]>).avatar?.[0]
        : undefined)

    if (uploadedFile) {
      const s3Res = await uploadFileToS3(uploadedFile, 'users/avatars')
      photoUrl = s3Res.location
    } else if (photoUrl) {
      photoUrl = await uploadBase64ToS3(photoUrl, 'users/avatars')
    }

    let finalEmpCode = empCode && String(empCode).trim() ? String(empCode).trim() : null
    if (!finalEmpCode) {
      const todayStr = (new Date().toISOString().split('T')[0] as string).replace(/-/g, '')
      let count = await UserDetail.count()
      let candidate = `EMP-${todayStr}-${String(count + 1).padStart(4, '0')}`
      let exists = await UserDetail.findOne({ where: { employeeCode: candidate } })
      while (exists) {
        count++
        candidate = `EMP-${todayStr}-${String(count + 1).padStart(4, '0')}`
        exists = await UserDetail.findOne({ where: { employeeCode: candidate } })
      }
      finalEmpCode = candidate
    }

    const cleanCompId = sanitizeUuid(companyId)
    const transaction = await sequelize.transaction()
    let userId: string
    try {
      const user = await User.create(
        {
          username: uName || undefined,
          email: normalizedEmail,
          phone: phone || undefined,
          passwordHash,
          status: 'ACTIVE',
          isCrmUser: isCrmUserTarget,
          crmJobCategoryCode: crmAssignment?.jobCategoryCode ?? null,
          crmReportingToEmail: crmAssignment?.reportingToEmail ?? null,
          createdBy: operatingUserId,
          updatedBy: operatingUserId,
        },
        { transaction },
      )
      userId = user.id

      await UserDetail.create(
        {
          userId: user.id,
          firstName: fName,
          lastName: lName || null,
          employeeCode: finalEmpCode,
          dateOfJoining: req.body.dateOfJoining || req.body.date_of_joining || new Date().toISOString().split('T')[0],
          phone: phone || null,
          gender: req.body.gender || null,
          dateOfBirth: req.body.dateOfBirth || req.body.date_of_birth || null,
          emergencyContact: req.body.emergencyContact || req.body.emergency_contact || null,
          bloodGroup: req.body.bloodGroup || req.body.blood_group || null,
          qualification: req.body.qualification || null,
          experience: req.body.experience || null,
          address: req.body.address || null,
          photoUrl: photoUrl || null,
          weekOffDays: normalizeWeekOffDays(req.body as Record<string, unknown>) ?? null,
          consultantFee: feeResult.value,
          createdBy: operatingUserId,
          updatedBy: operatingUserId,
        },
        { transaction },
      )

      if (isSuperAdminTarget) {
        // Inside the transaction: the super admin's roles must exist before their Rely CRM account is written.
        await syncSuperAdminLocations(user.id, operatingUserId, transaction)
      } else if (!isCrmUserTarget) {
        // One user_locations row per role × property.
        await syncUserRoles({
          userId: user.id,
          roles: resolvedRoles,
          companyId: cleanCompId,
          operatingUserId,
          transaction,
        })
        // Reports to: per property for every role there (older form), then role by role.
        for (const pId of allLocIds) {
          const specificMgrId = managerFor(pId)
          if (specificMgrId) await setReportsTo(user.id, pId, specificMgrId, operatingUserId, transaction)
        }
        for (const entry of roleReportsTo) await setRoleReportsTo(user.id, entry, operatingUserId, transaction)
      }

      // Super admin -> the CRM's super-admin job category; CRM user -> CRM role + manager. Throws (and rolls back) on failure.
      await writeCrmSide(user.id, transaction, false)
      await transaction.commit()
    } catch (tErr) {
      await transaction.rollback()
      throw tErr
    }

    // Doctors can carry specializations in the same request as the user.
    let specializations: Awaited<ReturnType<typeof syncDoctorSpecializations>> = []
    const specializationInput = readSpecializationInput(req.body)
    if (
      specializationInput.specializationIds &&
      resolvedRoles.some((r) => (r.roleCode || '').toUpperCase() === 'DOCTOR')
    ) {
      specializations = await syncDoctorSpecializations({
        userId,
        specializationIds: specializationInput.specializationIds,
        primarySpecializationId: specializationInput.primarySpecializationId ?? null,
        operatingUserId,
      })
    }

    const createdUser = await User.findByPk(userId, {
      include: [
        { model: UserDetail, as: 'profile' },
        outsourcedInclude(true),
        {
          model: UserLocation,
          as: 'userLocations',
          include: userLocationWithReportingInclude,
        },
        { model: Property, as: 'assignedProperties', through: { attributes: [] } },
      ],
    })

    res.status(201).json({
      success: true,
      message: 'User created successfully',
      data: { ...formatUserResponse(createdUser), specializations },
    })
  } catch (err: unknown) {
    if (err instanceof HttpError) {
      res
        .status(err.status)
        .json({ success: false, message: err.message, ...(err.details ? { details: err.details } : {}) })
      return
    }
    const message = err instanceof Error ? err.message : 'Unknown error'
    res.status(500).json({ success: false, message })
  }
}

export async function getUserAccessibleProperties(req: Request, res: Response): Promise<void> {
  try {
    const userPayload = (req as AuthenticatedRequest).user
    const userId = userPayload?.id || ''

    let isSuperAdmin = userPayload?.roles?.includes('SUPER_ADMIN') || false
    if (!isSuperAdmin && userId) {
      const dbUser = (await User.findByPk(userId, {
        include: [{ model: UserLocation, as: 'userLocations', include: [{ model: Role, as: 'role' }] }],
      })) as (User & { userLocations?: Array<UserLocation & { role?: Role }> }) | null

      if (dbUser?.username === 'superadmin') {
        isSuperAdmin = true
      } else {
        const uLocs = dbUser?.userLocations || []
        isSuperAdmin = uLocs.some((ul) => ul.role?.code === 'SUPER_ADMIN')
      }
    }

    if (isSuperAdmin) {
      // Super Admin automatically gets access to ALL properties
      const allProperties = await Property.findAll({
        where: { isDeleted: false },
        order: [['property_name', 'ASC']],
      })

      // Ensure user_locations has entries for all properties for this superadmin
      if (userId) {
        try {
          const superAdminRole = await Role.findOne({ where: { code: 'SUPER_ADMIN' } })
          for (const prop of allProperties) {
            const exists = await UserLocation.findOne({ where: { userId, locId: prop.id, isDeleted: false } })
            if (!exists) {
              await UserLocation.create({
                userId,
                locId: prop.id,
                roleId: superAdminRole?.id || null,
                companyId: prop.companyId || null,
                createdBy: userId,
                updatedBy: userId,
              })
            }
          }
        } catch (dbErr) {
          console.warn('Note: Could not sync all superadmin locations:', dbErr)
        }
      }

      res.status(200).json({
        success: true,
        data: allProperties,
      })
      return
    }

    // Regular users: Fetch properties mapped in user_locations
    const user = (await User.findByPk(userId, {
      include: [
        {
          model: Property,
          as: 'assignedProperties',
          through: { attributes: [] },
        },
      ],
    })) as (User & { assignedProperties?: Property[] }) | null

    let assigned = user?.assignedProperties || []
    // Admin web works by admin role: a Doctor or Nurse who is also an Admin sees only the
    // properties they administer.
    const adminRows = await UserLocation.findAll({
      where: { userId, isDeleted: false },
      attributes: ['locId'],
      include: [{ model: Role, as: 'role', attributes: ['code'], where: { code: 'ADMIN' }, required: true }],
    })
    if (adminRows.length > 0) {
      const adminLocIds = new Set(adminRows.map((r) => r.locId))
      assigned = assigned.filter((p) => adminLocIds.has(p.id))
    }
    if (assigned.length > 0) {
      res.status(200).json({
        success: true,
        data: assigned,
      })
      return
    }

    // Fallback: If no explicit mapping, return all active properties
    const fallbackProperties = await Property.findAll({
      where: { isDeleted: false },
      order: [['property_name', 'ASC']],
    })
    res.status(200).json({
      success: true,
      data: fallbackProperties,
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    res.status(500).json({ success: false, message })
  }
}

export async function updateUserProperties(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = req.params.id as string
    const { propertyIds, defaultLocationId, locIds } = req.body
    const operatingUserId = (req as AuthenticatedRequest).user?.id || null

    const target = await User.findByPk(userId, { attributes: ['id', 'isCrmUser'] })
    if (target?.isCrmUser) {
      res.status(400).json({ success: false, message: 'CRM users work only in Rely CRM and hold no property.' })
      return
    }

    // Super admins always hold every property; the list cannot be narrowed.
    if (await isUserSuperAdmin(userId)) {
      await assertCallerIsSuperAdmin(operatingUserId)
      await syncSuperAdminLocations(userId, operatingUserId)
      res.status(200).json({ success: true, message: 'Super Admins always have access to every property' })
      return
    }

    const adminLocsBefore = await adminLocIdsOf(userId)
    const managerLocsBefore = await managerLocIdsOf(userId)
    const rawPIds = propertyIds !== undefined ? propertyIds : locIds !== undefined ? locIds : undefined
    let pIdsArray: string[] = []
    if (Array.isArray(rawPIds)) {
      pIdsArray = rawPIds.filter((id) => typeof id === 'string' && id.trim() !== '')
    } else if (defaultLocationId) {
      pIdsArray = [defaultLocationId]
    }

    const pIds = Array.from(new Set(pIdsArray))

    if (pIds.length === 0) {
      res.status(400).json({ success: false, message: 'At least one property location is required' })
      return
    }

    // The property list belongs to the primary role; the person's other roles keep theirs.
    const roleInputs = await currentRoleInputs(userId)
    if (roleInputs.length === 0) {
      res.status(400).json({ success: false, message: 'Give this user a role before choosing properties.' })
      return
    }
    roleInputs[0]!.locIds = pIds
    const resolvedRoles = await resolveRoles(roleInputs)
    const firstRow = await UserLocation.findOne({ where: { userId }, attributes: ['companyId'] })

    const transaction = await sequelize.transaction()
    try {
      await syncUserRoles({
        userId,
        roles: resolvedRoles,
        companyId: firstRow?.companyId ?? null,
        operatingUserId,
        transaction,
      })
      await transaction.commit()
    } catch (tErr) {
      await transaction.rollback()
      throw tErr
    }

    const updatedUser = await User.findByPk(userId, {
      include: [
        { model: UserDetail, as: 'profile' },
        outsourcedInclude(false),
        {
          model: UserLocation,
          as: 'userLocations',
          include: userLocationWithReportingInclude,
        },
        { model: Property, as: 'assignedProperties', through: { attributes: [] } },
      ],
    })

    await clearReportsAfterAdminChange(userId, adminLocsBefore, managerLocsBefore)

    res.status(200).json({
      success: true,
      message: 'User property locations updated successfully',
      data: formatUserResponse(updatedUser),
    })
  } catch (err: unknown) {
    if (err instanceof HttpError) {
      res
        .status(err.status)
        .json({ success: false, message: err.message, ...(err.details ? { details: err.details } : {}) })
      return
    }
    const message = err instanceof Error ? err.message : 'Unknown error'
    res.status(500).json({ success: false, message })
  }
}

export async function assignUserRole(req: Request, res: Response): Promise<void> {
  try {
    const userId = req.params.id as string
    const { roleId, roleCode, companyId, locationId, locId, departmentId, jobCategoryId, job_category_id } = req.body
    const operatingUserId = (req as AuthenticatedRequest).user?.id || null
    const adminLocsBefore = await adminLocIdsOf(userId)
    const managerLocsBefore = await managerLocIdsOf(userId)

    let targetRole = null
    if (roleId) targetRole = await Role.findByPk(roleId)
    else if (roleCode) targetRole = await Role.findOne({ where: { code: roleCode } })

    if (!targetRole) {
      res.status(400).json({ success: false, message: 'Valid roleId or roleCode is required' })
      return
    }
    if (RETIRED_ROLE_CODES.includes(targetRole.code)) {
      res.status(400).json({ success: false, message: retiredRoleMessage(targetRole.code) })
      return
    }

    const targetUser = await User.findByPk(userId)
    if (!targetUser) {
      res.status(404).json({ success: false, message: 'User not found' })
      return
    }
    const wasCrmLinked = isCrmLinked(await getCrmLinkState(userId))
    const becomesCrmUser = isCrmUserRoleCode(targetRole.code)
    if (targetUser.isCrmUser || becomesCrmUser) await assertCanManageCrmUsers(operatingUserId)
    const isCurrentlySuperAdmin = await isUserSuperAdmin(userId)
    const becomesSuperAdmin = isSuperAdminRoleCode(targetRole.code)
    if (isCurrentlySuperAdmin || becomesSuperAdmin) await assertCallerIsSuperAdmin(operatingUserId)
    if (becomesSuperAdmin) {
      if (isCrmIntegrationEnabled() && !targetUser.email) {
        res.status(400).json({
          success: false,
          message: 'A Super Admin needs an email address: it is also their Rely CRM login.',
        })
        return
      }
      await sequelize.transaction(async (transaction) => {
        await syncSuperAdminLocations(userId, operatingUserId, transaction)
        await writeCrmSide(userId, transaction, wasCrmLinked)
      })
      res.status(200).json({ success: true, message: 'Role assigned to user successfully' })
      return
    }
    if (isCurrentlySuperAdmin) {
      await assertCanDemoteSuperAdmin(targetUser, operatingUserId)
      if (!becomesCrmUser) {
        res.status(400).json({
          success: false,
          message: 'A Super Admin can only be changed to a CRM User role.',
        })
        return
      }
    }

    if (becomesCrmUser) {
      // CRM users: job category + Reporting To are checked against Rely CRM before anything is written.
      const input = readCrmAssignmentInput(req.body as Record<string, unknown>)
      const crmAssignment = await requireCrmAssignment(
        {
          jobCategoryCode: input.jobCategoryCode !== undefined ? input.jobCategoryCode : targetUser.crmJobCategoryCode,
          reportingToEmail:
            input.reportingToEmail !== undefined ? input.reportingToEmail : targetUser.crmReportingToEmail,
        },
        targetUser.email,
      )
      const adminLocsBeforeCrm = await adminLocIdsOf(userId)
      await sequelize.transaction(async (transaction) => {
        // A CRM user holds no property and no Active manager: users.isCrmUser is their role.
        await UserLocation.destroy({ where: { userId }, force: true, transaction })
        await targetUser.update(
          {
            isCrmUser: true,
            crmJobCategoryCode: crmAssignment.jobCategoryCode,
            crmReportingToEmail: crmAssignment.reportingToEmail,
          },
          { transaction },
        )
        await writeCrmSide(userId, transaction, wasCrmLinked)
      })
      await clearReportsAfterAdminChange(userId, adminLocsBeforeCrm)
      res.status(200).json({ success: true, message: 'Role assigned to user successfully' })
      return
    }

    const jCategoryId = jobCategoryId || job_category_id || undefined

    // The role replaces the person's primary role; their other roles stay.
    const roleInputs = await currentRoleInputs(userId)
    if (roleInputs.length > 0) {
      roleInputs[0] = {
        ...roleInputs[0]!,
        roleCode: targetRole.code,
        roleName: null,
        departmentLabel: null,
        designationId: null,
        departmentId: departmentId ?? null,
        jobCategoryId: jCategoryId ?? null,
      }
    } else {
      const pId = locationId || locId
      if (!pId) {
        res.status(400).json({
          success: false,
          message: 'locationId is required when user has no existing locations',
        })
        return
      }
      roleInputs.push({
        roleCode: targetRole.code,
        departmentId: departmentId ?? null,
        jobCategoryId: jCategoryId ?? null,
        locIds: [String(pId)],
      })
    }
    const resolvedRoles = await resolveRoles(roleInputs)

    const transaction = await sequelize.transaction()
    try {
      await syncUserRoles({
        userId,
        roles: resolvedRoles,
        companyId: sanitizeUuid(companyId),
        operatingUserId,
        transaction,
      })
      if (targetUser.isCrmUser || targetUser.crmJobCategoryCode || targetUser.crmReportingToEmail) {
        // Leaving the CRM: the user's Rely CRM account is deactivated below.
        await targetUser.update(
          {
            isCrmUser: false,
            crmJobCategoryCode: null,
            crmReportingToEmail: null,
            ...(targetUser.sourceSystem === 'CRM' ? { sourceSystem: 'ACTIVE' } : {}),
          },
          { transaction },
        )
      }
      await writeCrmSide(userId, transaction, wasCrmLinked)
      await transaction.commit()
    } catch (tErr) {
      await transaction.rollback()
      throw tErr
    }

    // Reporting that no longer fits the new role goes ("Not reporting").
    await clearReportsAfterAdminChange(userId, adminLocsBefore, managerLocsBefore)

    res.status(200).json({
      success: true,
      message: 'Role assigned to user successfully',
    })
  } catch (err: unknown) {
    if (err instanceof HttpError) {
      res
        .status(err.status)
        .json({ success: false, message: err.message, ...(err.details ? { details: err.details } : {}) })
      return
    }
    const message = err instanceof Error ? err.message : 'Unknown error'
    res.status(500).json({ success: false, message })
  }
}

export async function updateUser(req: Request, res: Response): Promise<void> {
  try {
    const id = req.params.id as string
    const user = await User.findByPk(id)
    if (!user) {
      res.status(404).json({ success: false, message: 'User not found' })
      return
    }

    const operatingUserId = (req as AuthenticatedRequest).user?.id || null
    const {
      username,
      email,
      phone,
      password,
      companyId,
      defaultLocationId,
      departmentId,
      roleCode,
      roleId,
      jobCategoryId,
      job_category_id,
      managerId,
      manager_id,
      firstName,
      first_name,
      lastName,
      last_name,
      employeeCode,
      employee_code,
      propertyIds,
      property_ids,
      properties,
      locIds,
      loc_ids,
      locationIds,
      location_ids,
      locations,
    } = req.body

    const fName = firstName || first_name
    const lName = lastName || last_name
    const empCode = employeeCode || employee_code
    const uName = username ? username.trim() : null
    const jCategoryId = jobCategoryId || job_category_id || undefined
    const rolesInput = readRolesInput(req.body as Record<string, unknown>)

    // Super admin role changes: only super admins may make them, and the last / seeded / own
    // super admin role cannot be removed.
    const adminLocsBefore = await adminLocIdsOf(user.id)
    const managerLocsBefore = await managerLocIdsOf(user.id)
    let requestedRoleCode: string | null = roleCode ? String(roleCode).toUpperCase() : null
    if (!requestedRoleCode && roleId) {
      const requestedRole = await Role.findByPk(sanitizeUuid(roleId) || undefined)
      requestedRoleCode = requestedRole?.code?.toUpperCase() || null
    }
    if (rolesInput && rolesInput.length > 0) requestedRoleCode = rolesInput[0]!.roleCode.toUpperCase() || null
    // A CRM user holds no locations, so users.isCrmUser is their role. Read it before anything changes it.
    const wasCrmUserFlag = Boolean(user.isCrmUser)
    const wasCrmLinked = isCrmLinked(await getCrmLinkState(user.id))
    const requestsCrmUser =
      isCrmUserRoleCode(requestedRoleCode) || !!rolesInput?.some((r) => isCrmUserRoleCode(r.roleCode))
    if (wasCrmUserFlag || requestsCrmUser) await assertCanManageCrmUsers(operatingUserId)
    if (requestsCrmUser && rolesInput && rolesInput.length > 1) {
      res.status(400).json({ success: false, message: 'A CRM user cannot hold other roles.' })
      return
    }
    const isCurrentlySuperAdmin = await isUserSuperAdmin(user.id)
    const becomesSuperAdmin =
      isSuperAdminRoleCode(requestedRoleCode) || !!rolesInput?.some((r) => isSuperAdminRoleCode(r.roleCode))
    const isSuperAdminDemotion = isCurrentlySuperAdmin && !!requestedRoleCode && !becomesSuperAdmin
    const finalIsSuperAdmin = becomesSuperAdmin || (isCurrentlySuperAdmin && !isSuperAdminDemotion)
    if (isCurrentlySuperAdmin || becomesSuperAdmin) await assertCallerIsSuperAdmin(operatingUserId)
    if (becomesSuperAdmin && rolesInput && rolesInput.length > 1) {
      res.status(400).json({ success: false, message: 'A Super Admin cannot hold other roles.' })
      return
    }
    if (isSuperAdminDemotion) {
      await assertCanDemoteSuperAdmin(user, operatingUserId)
      if (!requestsCrmUser) {
        res.status(400).json({
          success: false,
          message: 'A Super Admin can only be changed to a CRM User role.',
        })
        return
      }
    }
    if (becomesSuperAdmin && !isCurrentlySuperAdmin && !password && !user.passwordHash) {
      res.status(400).json({ success: false, message: 'A Super Admin needs a password to log in.' })
      return
    }
    if (requestedRoleCode && RETIRED_ROLE_CODES.includes(requestedRoleCode)) {
      res.status(400).json({ success: false, message: retiredRoleMessage(requestedRoleCode) })
      return
    }
    if (finalIsSuperAdmin && isCrmIntegrationEnabled() && !(email !== undefined ? email : user.email)) {
      res.status(400).json({
        success: false,
        message: 'A Super Admin needs an email address: it is also their Rely CRM login.',
      })
      return
    }
    // Stays (or becomes) a CRM user: asked for the CRM_USER role, or already one and no other role was asked for.
    const finalIsCrmUser =
      !finalIsSuperAdmin && (requestsCrmUser || (wasCrmUserFlag && !requestedRoleCode && !rolesInput))

    if (uName && uName !== user.username) {
      const taken = await checkUsernameAvailability(uName, { excludeUserId: user.id })
      if (taken) {
        res.status(400).json({ success: false, message: 'Username is already existing' })
        return
      }
    }

    let targetRoleCode: string | null = roleCode || null
    if (!targetRoleCode && roleId) {
      const roleObj = await Role.findByPk(sanitizeUuid(roleId) || undefined)
      if (roleObj) targetRoleCode = roleObj.code
    }

    const rawPIds =
      propertyIds !== undefined
        ? propertyIds
        : property_ids !== undefined
          ? property_ids
          : properties !== undefined
            ? properties
            : locIds !== undefined
              ? locIds
              : loc_ids !== undefined
                ? loc_ids
                : locationIds !== undefined
                  ? locationIds
                  : location_ids !== undefined
                    ? location_ids
                    : locations !== undefined
                      ? locations
                      : undefined

    let pIdsArray: string[] | undefined = undefined
    if (rawPIds !== undefined) {
      if (Array.isArray(rawPIds)) {
        pIdsArray = rawPIds.filter((pid) => typeof pid === 'string' && pid.trim() !== '')
      } else if (typeof rawPIds === 'string' && rawPIds.trim() !== '') {
        pIdsArray = [rawPIds.trim()]
      }
    }

    const currentRoles = await currentRoleInputs(user.id)
    if (pIdsArray === undefined && currentRoles.length === 0 && !rolesInput) {
      const headerLocId =
        (req.headers['x-location-id'] as string) ||
        (req.headers['x-property-id'] as string) ||
        (req.query.locationId as string) ||
        (req.query.propertyId as string)
      if (headerLocId && headerLocId.trim() !== '') {
        pIdsArray = [headerLocId.trim()]
      }
    }
    if (pIdsArray !== undefined) pIdsArray = Array.from(new Set(pIdsArray))

    // The roles to save, or null when this request leaves them alone. `roles` replaces the
    // whole set; the single-role fields change only the primary role (the others stay).
    const touchesLegacyRole =
      !!targetRoleCode || departmentId !== undefined || jCategoryId !== undefined || pIdsArray !== undefined
    let roleInputs: RoleInput[] | null = null
    if (rolesInput) {
      roleInputs = rolesInput
    } else if (touchesLegacyRole) {
      const primary = currentRoles[0]
      if (pIdsArray !== undefined && pIdsArray.length === 0) {
        res.status(400).json({ success: false, message: 'At least one property location is required' })
        return
      }
      const merged: RoleInput = {
        roleCode: targetRoleCode || primary?.roleCode || '',
        roleName: primary?.roleName ?? null,
        departmentLabel: primary?.departmentLabel ?? null,
        // A changed department or role drops the designation (it belongs to the old one).
        designationId:
          (departmentId === undefined || departmentId === primary?.departmentId) &&
          (!targetRoleCode || targetRoleCode.toUpperCase() === (primary?.roleCode || '').toUpperCase())
            ? (primary?.designationId ?? null)
            : null,
        departmentId: departmentId !== undefined ? departmentId : (primary?.departmentId ?? null),
        ...(primary ? { originalDepartmentId: primary.departmentId ?? null } : {}),
        jobCategoryId: jCategoryId !== undefined ? jCategoryId : (primary?.jobCategoryId ?? null),
        locIds: pIdsArray ?? primary?.locIds ?? [],
      }
      if (!merged.roleCode) {
        res.status(400).json({ success: false, message: 'Choose a role for this user.' })
        return
      }
      roleInputs = [merged, ...currentRoles.slice(1)]
    }
    if (finalIsSuperAdmin || finalIsCrmUser) roleInputs = null
    if (wasCrmUserFlag && !finalIsCrmUser && !finalIsSuperAdmin && !roleInputs) {
      // Leaving the CRM: a CRM user had no property, so the new role needs one.
      res.status(400).json({ success: false, message: 'At least one property location is required' })
      return
    }

    // CRM users: job category + Reporting To come live from Rely CRM; Active stores the code and the manager's email.
    const crmInput = readCrmAssignmentInput(req.body as Record<string, unknown>)
    const crmAssignment = finalIsCrmUser
      ? await requireCrmAssignment(
          {
            jobCategoryCode:
              crmInput.jobCategoryCode !== undefined ? crmInput.jobCategoryCode : user.crmJobCategoryCode,
            reportingToEmail:
              crmInput.reportingToEmail !== undefined ? crmInput.reportingToEmail : user.crmReportingToEmail,
          },
          ((email !== undefined ? email : user.email) || '').trim().toLowerCase() || null,
        )
      : null

    // Validate before writing anything.
    // Roles from the form must each have a designation; the single-role fields keep what is stored.
    const resolvedRoles = roleInputs
      ? await resolveRoles(
          roleInputs,
          rolesInput ? { requireDesignation: true, currentDesignationIds: await currentDesignationIds(user.id) } : {},
        )
      : null
    const allLocIds = resolvedRoles ? Array.from(new Set(resolvedRoles.flatMap((r) => r.locIds))) : null

    // Consultant fee follows the Doctor role's job category (Visiting needs a fee).
    const feeJobCatId = feeJobCategoryOf(resolvedRoles ?? currentRoles)
    const feeProvided =
      Object.prototype.hasOwnProperty.call(req.body, 'consultantFee') ||
      Object.prototype.hasOwnProperty.call(req.body, 'consultant_fee')
    const existingDetailForFee = await UserDetail.findOne({ where: { userId: user.id } })
    const feeResult = await resolveConsultantFeeForJobCat(
      feeJobCatId,
      req.body.consultantFee ?? req.body.consultant_fee,
      {
        feeProvided,
        existingFee: existingDetailForFee?.consultantFee,
      },
    )
    if (!feeResult.ok) {
      res.status(400).json({ success: false, message: feeResult.error })
      return
    }

    // Reports to (user_locations.reportingToId), per property.
    const firstRow = await UserLocation.findOne({ where: { userId: user.id }, attributes: ['locId', 'companyId'] })
    const cleanCompId = sanitizeUuid(companyId || user.companyId || firstRow?.companyId)
    const cleanMgrId =
      managerId !== undefined || manager_id !== undefined ? sanitizeUuid(managerId || manager_id) : null
    const targetSinglePropId = sanitizeUuid(
      req.body.propertyId ||
        req.body.property_id ||
        req.body.property ||
        req.body.locId ||
        req.body.loc_id ||
        req.body.locationId ||
        req.body.location_id,
    )
    const hasManagerIdInBody =
      Object.prototype.hasOwnProperty.call(req.body, 'managerId') ||
      Object.prototype.hasOwnProperty.call(req.body, 'manager_id')

    const propMgrMap: Record<string, string | null> = {}
    const rawPropMgrInput = req.body.propertyManagers || req.body.property_managers
    if (rawPropMgrInput && typeof rawPropMgrInput === 'object') {
      Object.entries(rawPropMgrInput).forEach(([pId, mId]) => {
        if (typeof pId === 'string' && pId.trim()) {
          propMgrMap[pId.trim()] = typeof mId === 'string' && mId.trim() ? sanitizeUuid(mId) : null
        }
      })
    }
    let effectivePropId = targetSinglePropId
    if (!effectivePropId && hasManagerIdInBody) {
      const headerLoc = (req.headers['x-location-id'] as string) || (req.headers['x-property-id'] as string)
      effectivePropId = sanitizeUuid(headerLoc || firstRow?.locId)
    }
    if (effectivePropId && hasManagerIdInBody) {
      const rawMgrVal = req.body.managerId ?? req.body.manager_id
      propMgrMap[effectivePropId] = typeof rawMgrVal === 'string' && rawMgrVal.trim() ? sanitizeUuid(rawMgrVal) : null
    }
    // A CRM user reports to their Rely CRM manager, not to an Active admin.
    if (finalIsCrmUser) for (const k of Object.keys(propMgrMap)) delete propMgrMap[k]
    const hasPropMgrMap = Object.keys(propMgrMap).length > 0
    const roleReportsTo = finalIsCrmUser ? [] : readRoleReportsTo(req.body as Record<string, unknown>)
    if (!finalIsCrmUser) {
      // Reports to must be an admin of that same property.
      const reportMap: Record<string, string | null> = { ...propMgrMap }
      if (!hasPropMgrMap && hasManagerIdInBody && cleanMgrId) {
        const currentLocIds = Array.from(new Set(currentRoles.flatMap((r) => r.locIds)))
        for (const l of allLocIds ?? currentLocIds) reportMap[l] = cleanMgrId
      }
      // Super Admins report to no one (nothing is written for them below).
      const subject = {
        userId: user.id,
        adminLocIds: resolvedRoles
          ? resolvedRoles.filter((r) => r.roleCode === 'ADMIN').flatMap((r) => r.locIds)
          : await adminLocIdsOf(user.id),
      }
      const reportError = finalIsSuperAdmin
        ? null
        : (await validateReportingAdmins(reportMap, subject)) || (await validateRoleReportsTo(roleReportsTo, subject))
      if (reportError) {
        res.status(400).json({ success: false, message: reportError })
        return
      }
    }

    // Update User main record
    const userUpdatePayload: Record<string, unknown> = { updatedBy: operatingUserId }
    if (uName !== undefined && uName !== null) userUpdatePayload.username = uName
    if (email !== undefined) {
      userUpdatePayload.email = await normalizeAndEnsureUniqueEmail(email, user.id)
    }
    if (phone !== undefined) userUpdatePayload.phone = phone || null
    if (password) userUpdatePayload.passwordHash = await bcrypt.hash(password, 10)
    if (defaultLocationId !== undefined) userUpdatePayload.defaultLocationId = sanitizeUuid(defaultLocationId)

    // Update UserDetail record
    const detailUpdatePayload: Record<string, unknown> = { updatedBy: operatingUserId }
    if (fName !== undefined) detailUpdatePayload.firstName = fName
    if (lName !== undefined) detailUpdatePayload.lastName = lName || null
    if (empCode !== undefined) detailUpdatePayload.employeeCode = empCode || null
    if (req.body.dateOfJoining !== undefined || req.body.date_of_joining !== undefined) {
      detailUpdatePayload.dateOfJoining = req.body.dateOfJoining || req.body.date_of_joining || null
    }
    if (phone !== undefined) detailUpdatePayload.phone = phone || null
    if (req.body.gender !== undefined) detailUpdatePayload.gender = req.body.gender || null
    if (req.body.dateOfBirth !== undefined || req.body.date_of_birth !== undefined) {
      detailUpdatePayload.dateOfBirth = req.body.dateOfBirth || req.body.date_of_birth || null
    }
    if (req.body.emergencyContact !== undefined || req.body.emergency_contact !== undefined) {
      detailUpdatePayload.emergencyContact = req.body.emergencyContact || req.body.emergency_contact || null
    }
    if (req.body.bloodGroup !== undefined || req.body.blood_group !== undefined) {
      detailUpdatePayload.bloodGroup = req.body.bloodGroup || req.body.blood_group || null
    }
    if (req.body.qualification !== undefined) detailUpdatePayload.qualification = req.body.qualification || null
    if (req.body.experience !== undefined) detailUpdatePayload.experience = req.body.experience || null
    if (req.body.address !== undefined) detailUpdatePayload.address = req.body.address || null
    const weekOffDaysUpdate = normalizeWeekOffDays(req.body as Record<string, unknown>)
    if (weekOffDaysUpdate !== undefined) detailUpdatePayload.weekOffDays = weekOffDaysUpdate
    detailUpdatePayload.consultantFee = feeResult.value
    const uploadedFile =
      req.file ||
      (req.files && typeof req.files === 'object' && ('photo' in req.files || 'avatar' in req.files)
        ? (req.files as Record<string, Express.Multer.File[]>).photo?.[0] ||
          (req.files as Record<string, Express.Multer.File[]>).avatar?.[0]
        : undefined)

    if (uploadedFile) {
      const s3Res = await uploadFileToS3(uploadedFile, 'users/avatars')
      detailUpdatePayload.photoUrl = s3Res.location
    } else if (req.body.photoUrl !== undefined || req.body.photo_url !== undefined) {
      const rawPhoto = req.body.photoUrl || req.body.photo_url || null
      detailUpdatePayload.photoUrl = await uploadBase64ToS3(rawPhoto, 'users/avatars')
    }

    if (finalIsCrmUser && crmAssignment) {
      userUpdatePayload.isCrmUser = true
      userUpdatePayload.crmJobCategoryCode = crmAssignment.jobCategoryCode
      userUpdatePayload.crmReportingToEmail = crmAssignment.reportingToEmail
    } else if (!finalIsSuperAdmin && (wasCrmUserFlag || user.crmJobCategoryCode || user.crmReportingToEmail)) {
      // Leaving the CRM: the user's Rely CRM account is deactivated below.
      userUpdatePayload.isCrmUser = false
      userUpdatePayload.crmJobCategoryCode = null
      userUpdatePayload.crmReportingToEmail = null
      if (user.sourceSystem === 'CRM') userUpdatePayload.sourceSystem = 'ACTIVE'
    }

    const transaction = await sequelize.transaction()
    try {
      await user.update(userUpdatePayload, { transaction })

      if (existingDetailForFee) {
        await existingDetailForFee.update(detailUpdatePayload, { transaction })
      } else {
        await UserDetail.create(
          {
            userId: user.id,
            firstName: fName || 'DefaultFirst',
            lastName: lName || null,
            employeeCode: empCode || null,
            dateOfJoining: req.body.dateOfJoining || req.body.date_of_joining || new Date().toISOString().split('T')[0],
            phone: phone || null,
            gender: req.body.gender || null,
            dateOfBirth: req.body.dateOfBirth || req.body.date_of_birth || null,
            emergencyContact: req.body.emergencyContact || req.body.emergency_contact || null,
            bloodGroup: req.body.bloodGroup || req.body.blood_group || null,
            qualification: req.body.qualification || null,
            experience: req.body.experience || null,
            address: req.body.address || null,
            photoUrl: (detailUpdatePayload.photoUrl as string) || null,
            weekOffDays: weekOffDaysUpdate ?? null,
            consultantFee: feeResult.value,
            createdBy: operatingUserId,
            updatedBy: operatingUserId,
          },
          { transaction },
        )
      }

      if (finalIsSuperAdmin) {
        // Super admins hold every property, whatever list was sent.
        await syncSuperAdminLocations(user.id, operatingUserId, transaction)
      } else if (finalIsCrmUser) {
        // A CRM user works only in Rely CRM: no property and no Active manager (reports-to lives on user_locations), whatever was sent.
        await UserLocation.destroy({ where: { userId: user.id }, force: true, transaction })
      } else if (resolvedRoles && allLocIds) {
        // One user_locations row per role × property; rows that stay keep their id.
        await syncUserRoles({
          userId: user.id,
          roles: resolvedRoles,
          companyId: cleanCompId,
          operatingUserId,
          transaction,
        })

        // Reports to is per role: rows that stay keep theirs and new roles start "Not reporting".
        // Only what the request sends changes: a { locId: managerId } map (every role at that property,
        // the older form) or a single managerId (every property), then role by role.
        if (hasPropMgrMap || (hasManagerIdInBody && cleanMgrId)) {
          for (const pId of allLocIds) {
            if (hasPropMgrMap && !(pId in propMgrMap)) continue
            const specificMgrId = hasPropMgrMap ? (propMgrMap[pId] ?? null) : cleanMgrId
            await setReportsTo(user.id, pId, specificMgrId, operatingUserId, transaction)
          }
        }
        for (const entry of roleReportsTo) await setRoleReportsTo(user.id, entry, operatingUserId, transaction)
      } else {
        if (companyId !== undefined) {
          await UserLocation.update(
            { companyId: cleanCompId, updatedBy: operatingUserId },
            { where: { userId: user.id }, transaction },
          )
        }
        if (hasPropMgrMap) {
          // Only these properties' reporting changes; the others keep theirs.
          for (const [pId, mId] of Object.entries(propMgrMap)) {
            await setReportsTo(user.id, pId, mId ?? null, operatingUserId, transaction)
          }
        } else if (cleanMgrId) {
          const currentLocIds = Array.from(new Set(currentRoles.flatMap((r) => r.locIds)))
          for (const pId of currentLocIds) {
            await setReportsTo(user.id, pId, cleanMgrId, operatingUserId, transaction)
          }
        }
        for (const entry of roleReportsTo) await setRoleReportsTo(user.id, entry, operatingUserId, transaction)
      }

      // Creates / updates the CRM account, or deactivates it when the user loses CRM access.
      await writeCrmSide(user.id, transaction, wasCrmLinked)
      await transaction.commit()
    } catch (tErr) {
      await transaction.rollback()
      throw tErr
    }

    const specializationInput = readSpecializationInput(req.body)
    if (specializationInput.specializationIds) {
      await syncDoctorSpecializations({
        userId: user.id,
        specializationIds: specializationInput.specializationIds,
        primarySpecializationId: specializationInput.primarySpecializationId ?? null,
        operatingUserId,
      })
    }

    const updatedUser = await User.findByPk(user.id, {
      include: [
        { model: UserDetail, as: 'profile' },
        outsourcedInclude(true),
        {
          model: UserLocation,
          as: 'userLocations',
          include: userLocationWithReportingInclude,
        },
        { model: Property, as: 'assignedProperties', through: { attributes: [] } },
      ],
    })

    // Stopped being admin somewhere: whoever reported to them there becomes "Not reporting".
    await clearReportsAfterAdminChange(user.id, adminLocsBefore, managerLocsBefore)

    res.status(200).json({
      success: true,
      message: 'User updated successfully',
      data: {
        ...formatUserResponse(updatedUser),
        specializations: await getDoctorSpecializations(user.id),
      },
    })
  } catch (err: unknown) {
    if (err instanceof HttpError) {
      res
        .status(err.status)
        .json({ success: false, message: err.message, ...(err.details ? { details: err.details } : {}) })
      return
    }
    const message = err instanceof Error ? err.message : 'Unknown error'
    res.status(500).json({ success: false, message })
  }
}

export async function getSelfProfile(req: Request, res: Response): Promise<void> {
  try {
    const userId = (req as AuthenticatedRequest).user?.id
    if (!userId) {
      res.status(401).json({ success: false, message: 'Authentication required' })
      return
    }

    const user = await User.findByPk(userId, {
      include: [
        { model: UserDetail, as: 'profile' },
        outsourcedInclude(false),
        {
          model: UserLocation,
          as: 'userLocations',
          include: userLocationWithReportingInclude,
        },
        {
          model: Property,
          as: 'assignedProperties',
          through: { attributes: [] },
        },
      ],
    })

    if (!user) {
      res.status(404).json({ success: false, message: 'User profile not found' })
      return
    }

    res.status(200).json({
      success: true,
      data: formatUserResponse(user),
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    res.status(500).json({ success: false, message })
  }
}

export async function updateSelfProfile(req: Request, res: Response): Promise<void> {
  try {
    const userId = (req as AuthenticatedRequest).user?.id
    if (!userId) {
      res.status(401).json({ success: false, message: 'Authentication required' })
      return
    }

    const user = await User.findByPk(userId)
    if (!user) {
      res.status(404).json({ success: false, message: 'User not found' })
      return
    }

    const { firstName, first_name, lastName, last_name, phone, email, password } = req.body

    const fName = firstName || first_name
    const lName = lastName || last_name

    // Update User core record
    const userPayload: Record<string, unknown> = { updatedBy: userId }
    if (email !== undefined && email) {
      userPayload.email = await normalizeAndEnsureUniqueEmail(email, userId)
    }
    if (phone !== undefined) userPayload.phone = phone || null
    if (password) userPayload.passwordHash = await bcrypt.hash(password, 10)

    // Handle photo upload if file or base64 provided
    const detailPayload: Record<string, unknown> = { updatedBy: userId }
    if (fName !== undefined) detailPayload.firstName = fName
    if (lName !== undefined) detailPayload.lastName = lName || null
    if (phone !== undefined) detailPayload.phone = phone || null

    const uploadedFile =
      req.file ||
      (req.files && typeof req.files === 'object' && ('photo' in req.files || 'avatar' in req.files)
        ? (req.files as Record<string, Express.Multer.File[]>).photo?.[0] ||
          (req.files as Record<string, Express.Multer.File[]>).avatar?.[0]
        : undefined)

    if (uploadedFile) {
      const s3Res = await uploadFileToS3(uploadedFile, 'users/avatars')
      detailPayload.photoUrl = s3Res.location
    } else if (req.body.photoUrl !== undefined || req.body.photo_url !== undefined) {
      const rawPhoto = req.body.photoUrl || req.body.photo_url || null
      detailPayload.photoUrl = await uploadBase64ToS3(rawPhoto, 'users/avatars')
    }

    const wasCrmLinked = isCrmLinked(await getCrmLinkState(user.id))

    // Profile + password reach Rely CRM in the same transaction (super admins and CRM users have an account there).
    await sequelize.transaction(async (transaction) => {
      await user.update(userPayload, { transaction })

      const existingDetail = await UserDetail.findOne({ where: { userId: user.id }, transaction })
      if (existingDetail) {
        await existingDetail.update(detailPayload, { transaction })
      } else {
        await UserDetail.create(
          {
            userId: user.id,
            firstName: fName || 'Admin',
            lastName: lName || null,
            phone: phone || null,
            photoUrl: (detailPayload.photoUrl as string) || null,
            createdBy: userId,
            updatedBy: userId,
          },
          { transaction },
        )
      }

      await writeCrmSide(user.id, transaction, wasCrmLinked)
    })

    const updatedUser = await User.findByPk(user.id, {
      include: [
        { model: UserDetail, as: 'profile' },
        {
          model: UserLocation,
          as: 'userLocations',
          include: userLocationWithReportingInclude,
        },
        { model: Property, as: 'assignedProperties', through: { attributes: [] } },
      ],
    })

    res.status(200).json({
      success: true,
      message: 'Profile updated successfully',
      data: formatUserResponse(updatedUser),
    })
  } catch (err: unknown) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ success: false, message: err.message })
      return
    }
    const message = err instanceof Error ? err.message : 'Unknown error'
    res.status(500).json({ success: false, message })
  }
}
