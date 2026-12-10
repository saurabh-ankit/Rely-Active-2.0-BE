import { DataTypes } from 'sequelize'
import sequelize from '../config/db/index.js'
import { logger } from '../config/logger.js'
import { Department, EmployeeManager, JobCategory, Role, User, UserDetail, UserLocation } from '../models/index.js'

export interface CrmReportingManager {
  crmUserId: string
  activeUserId: string | null
  fullName: string
  email: string
  role: string
  roleName: string
  accessScope?: string | null
}

export interface CrmJobCategoryDto {
  roleCode: string
  jobCategoryCode: string
  name: string
  description?: string | null
  accessScope?: string | null
  requiresReportingTo: boolean
  isSystem?: boolean
}

export interface CrmJobCategoriesAndManagersResponse {
  jobCategories: CrmJobCategoryDto[]
  reportingManagers: CrmReportingManager[]
}

export interface ActiveCrmJobCategoryOption {
  id: string
  code: string
  name: string
  description: string | null
  crmRole: string
  requiresReportingTo: boolean
  accessScope: string | null
}

export interface ActiveCrmUserOptions {
  departmentId: string
  jobCategories: ActiveCrmJobCategoryOption[]
  reportingManagers: CrmReportingManager[]
}

export interface CrmAccessInfo {
  hasAccess: boolean
  crmUserId?: string | null
  email?: string | null
  role?: string | null
  isCrmAdmin?: boolean
}

export interface PlatformAccessInfo {
  crmEnabled: boolean
  canAccessActive: boolean
  canAccessCrm: boolean
  isActiveAdmin: boolean
  isDualAdmin: boolean
  canSwitchPlatform: boolean
  targetPlatform: 'ACTIVE' | 'CRM' | 'SELECT'
  crmEmail?: string | null
  crmRole?: string | null
  crmRedirectUrl?: string | null
}

export function isCrmIntegrationEnabled(): boolean {
  return process.env.CRM_INTEGRATION_ENABLED === 'true'
}

export function getCrmApiBaseUrl(): string {
  return (process.env.CRM_API_BASE_URL || 'http://localhost:3001/v1').replace(/\/+$/, '')
}

export function getCrmFrontendUrl(): string {
  return (process.env.CRM_FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '')
}

export function getInternalSyncApiKey(): string {
  return process.env.INTERNAL_SYNC_API_KEY || 'rely-active-crm-sync-secret-2026'
}

export function buildCrmRedirectUrl(requestOrigin?: string | undefined): string {
  let base = getCrmFrontendUrl()
  if (requestOrigin) {
    try {
      const originHost = new URL(requestOrigin).hostname
      const targetUrl = new URL(base)
      if (originHost && targetUrl.hostname === 'localhost' && originHost !== 'localhost') {
        targetUrl.hostname = originHost
        base = targetUrl.toString().replace(/\/+$/, '')
      }
    } catch {
      // ignore invalid origin
    }
  }
  return `${base}/login`
}

export const CRM_DEPARTMENT_CODE = 'CRM'

export const CRM_JOB_CATEGORIES = [
  {
    code: 'CRM_SALES_ADMIN',
    name: 'Sales Admin',
    crmRole: 'salesadmin',
    description: 'CRM Sales Admin (Full access)',
  },
  {
    code: 'CRM_PRESALES',
    name: 'Pre-Sales',
    crmRole: 'presales',
    description: 'CRM Pre-Sales executive',
  },
  {
    code: 'CRM_SALES_MANAGER',
    name: 'Sales Manager',
    crmRole: 'salesmanager',
    description: 'CRM Sales Manager',
  },
  {
    code: 'CRM_POSTSALES',
    name: 'Post Sales',
    crmRole: 'postsales',
    description: 'CRM Post Sales',
  },
] as const

export function mapCrmRoleToJobCategoryCode(crmRole?: string | null): string {
  const normalized = (crmRole || '').trim().toLowerCase()
  const match = CRM_JOB_CATEGORIES.find((jc) => jc.crmRole === normalized)
  if (match) return match.code
  if (normalized) {
    const sanitized = normalized
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .toUpperCase()
    if (sanitized) return `CRM_${sanitized}`.slice(0, 50)
  }
  return 'CRM_PRESALES'
}

export function mapJobCategoryCodeToCrmRole(jcCode?: string | null, remoteJobCategories?: CrmJobCategoryDto[]): string {
  const normalized = (jcCode || '').trim().toUpperCase()
  if (remoteJobCategories && remoteJobCategories.length > 0) {
    const remoteMatch = remoteJobCategories.find((jc) => jc.jobCategoryCode.trim().toUpperCase() === normalized)
    if (remoteMatch) return remoteMatch.roleCode
  }
  const match = CRM_JOB_CATEGORIES.find((jc) => jc.code === normalized)
  if (match) return match.crmRole
  if (normalized.startsWith('CRM_') && normalized.length > 4) {
    return normalized.slice(4).toLowerCase()
  }
  return 'presales'
}

export function crmRoleRequiresReporting(crmRole?: string | null, remoteJobCategories?: CrmJobCategoryDto[]): boolean {
  const normalized = (crmRole || '').trim().toLowerCase()
  if (remoteJobCategories && remoteJobCategories.length > 0) {
    const remoteMatch = remoteJobCategories.find((jc) => jc.roleCode.trim().toLowerCase() === normalized)
    if (remoteMatch) return Boolean(remoteMatch.requiresReportingTo)
  }
  return normalized === 'presales' || normalized === 'salesmanager'
}

export async function ensureCrmDepartmentAndJobCategories(remoteJobCategories?: CrmJobCategoryDto[]): Promise<{
  department: Department
  jobCategories: JobCategory[]
}> {
  const [dept] = await Department.findOrCreate({
    where: { code: CRM_DEPARTMENT_CODE },
    defaults: {
      code: CRM_DEPARTMENT_CODE,
      name: 'CRM',
      description: 'Customer Relationship Management & Sales',
      isActive: true,
    },
  })

  if (!dept.isActive || dept.name !== 'CRM') {
    await dept.update({ name: 'CRM', isActive: true })
  }

  if (remoteJobCategories && remoteJobCategories.length > 0) {
    const jobCategories: JobCategory[] = []
    const activeCodes = new Set<string>()

    for (const remoteJc of remoteJobCategories) {
      const code = (remoteJc.jobCategoryCode || mapCrmRoleToJobCategoryCode(remoteJc.roleCode))
        .trim()
        .toUpperCase()
        .slice(0, 50)
      const name = (remoteJc.name || remoteJc.roleCode).trim().slice(0, 150)
      const description = (remoteJc.description || name).trim().slice(0, 500)
      activeCodes.add(code)

      const [jc] = await JobCategory.findOrCreate({
        where: { code },
        defaults: {
          departmentId: dept.id,
          code,
          name,
          description,
          isActive: true,
        },
      })
      if (jc.departmentId !== dept.id || jc.name !== name || jc.description !== description || !jc.isActive) {
        await jc.update({ departmentId: dept.id, name, description, isActive: true })
      }
      jobCategories.push(jc)
    }

    const existingCrmJobCats = await JobCategory.findAll({
      where: { departmentId: dept.id, isActive: true },
    })
    for (const existing of existingCrmJobCats) {
      if (!activeCodes.has((existing.code || '').toUpperCase())) {
        await existing.update({ isActive: false })
      }
    }

    return { department: dept, jobCategories }
  }

  const existingActive = await JobCategory.findAll({
    where: { departmentId: dept.id, isActive: true },
    order: [['name', 'ASC']],
  })
  if (existingActive.length > 0) {
    return { department: dept, jobCategories: existingActive }
  }

  const jobCategories: JobCategory[] = []
  for (const jcData of CRM_JOB_CATEGORIES) {
    const [jc] = await JobCategory.findOrCreate({
      where: { code: jcData.code },
      defaults: {
        departmentId: dept.id,
        code: jcData.code,
        name: jcData.name,
        description: jcData.description,
        isActive: true,
      },
    })
    if (jc.departmentId !== dept.id || jc.name !== jcData.name || !jc.isActive) {
      await jc.update({ departmentId: dept.id, name: jcData.name, isActive: true })
    }
    jobCategories.push(jc)
  }

  return { department: dept, jobCategories }
}

/**
 * Ensures the `users` table has CRM sync columns, the `CRM_USER` role, and the `CRM` department + 4 job categories exist.
 */
export async function ensureCrmSchemaAndRole(): Promise<void> {
  try {
    const queryInterface = sequelize.getQueryInterface()
    const table = await queryInterface.describeTable('users')

    if (!table.isCrmUser) {
      await queryInterface.addColumn('users', 'isCrmUser', {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      })
    }
    if (!table.crmRole) {
      await queryInterface.addColumn('users', 'crmRole', {
        type: DataTypes.STRING(100),
        allowNull: true,
      })
    }
    if (!table.crmReportingToId) {
      await queryInterface.addColumn('users', 'crmReportingToId', {
        type: DataTypes.STRING(36),
        allowNull: true,
      })
    }
    if (!table.sourceSystem) {
      await queryInterface.addColumn('users', 'sourceSystem', {
        type: DataTypes.STRING(20),
        allowNull: false,
        defaultValue: 'ACTIVE',
      })
    }

    await Role.findOrCreate({
      where: { code: 'CRM_USER' },
      defaults: {
        name: 'CRM User',
        code: 'CRM_USER',
        description: 'CRM user synced from Rely CRM',
        isSystem: true,
        isActive: true,
      },
    })

    await ensureCrmDepartmentAndJobCategories()
  } catch (err) {
    logger.warn({ err }, 'ensureCrmSchemaAndRole failed (deferred)')
  }
}

async function getFromCrm<T>(path: string, timeoutMs = 4000): Promise<T | null> {
  if (!isCrmIntegrationEnabled()) return null
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetch(`${getCrmApiBaseUrl()}${path}`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          'x-sync-key': getInternalSyncApiKey(),
        },
        signal: controller.signal,
      })
      if (!res.ok) {
        logger.warn({ status: res.status, path }, 'CRM integration GET returned non-OK status')
        return null
      }
      const json = (await res.json()) as { data?: T } & T
      return (json?.data ?? json) as T
    } catch (err) {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 400))
        continue
      }
      logger.warn({ err, path }, 'CRM integration GET request failed')
      return null
    } finally {
      clearTimeout(timer)
    }
  }
  return null
}

export async function fetchCrmJobCategoriesAndReportingManagers(params?: {
  targetRole?: string | null | undefined
  excludeActiveUserId?: string | null | undefined
}): Promise<CrmJobCategoriesAndManagersResponse | null> {
  if (!isCrmIntegrationEnabled()) return null
  const search = new URLSearchParams()
  if (params?.targetRole) search.set('targetRole', params.targetRole)
  if (params?.excludeActiveUserId) search.set('excludeActiveUserId', params.excludeActiveUserId)
  const qs = search.toString()
  const path = qs
    ? `/auth/internal/job-categories-and-reporting-managers?${qs}`
    : '/auth/internal/job-categories-and-reporting-managers'
  const result = await getFromCrm<CrmJobCategoriesAndManagersResponse>(path)
  if (!result) return null
  return {
    jobCategories: Array.isArray(result.jobCategories) ? result.jobCategories : [],
    reportingManagers: Array.isArray(result.reportingManagers) ? result.reportingManagers : [],
  }
}

export async function getCrmUserOptions(params?: {
  targetRole?: string | null | undefined
  excludeActiveUserId?: string | null | undefined
}): Promise<ActiveCrmUserOptions> {
  const remote = await fetchCrmJobCategoriesAndReportingManagers(params)
  const remoteJobCategories =
    remote?.jobCategories && remote.jobCategories.length > 0 ? remote.jobCategories : undefined

  const { department, jobCategories } = await ensureCrmDepartmentAndJobCategories(remoteJobCategories)

  const mappedJobCategories: ActiveCrmJobCategoryOption[] = jobCategories.map((jc) => {
    const remoteMatch = remoteJobCategories?.find(
      (r) => r.jobCategoryCode.trim().toUpperCase() === (jc.code || '').trim().toUpperCase(),
    )
    const crmRole = remoteMatch?.roleCode || mapJobCategoryCodeToCrmRole(jc.code, remoteJobCategories)
    const requiresReportingTo = remoteMatch
      ? Boolean(remoteMatch.requiresReportingTo)
      : crmRoleRequiresReporting(crmRole, remoteJobCategories)

    return {
      id: jc.id,
      code: jc.code,
      name: jc.name,
      description: jc.description || jc.name,
      crmRole,
      requiresReportingTo,
      accessScope: remoteMatch?.accessScope || null,
    }
  })

  return {
    departmentId: department.id,
    jobCategories: mappedJobCategories,
    reportingManagers: remote?.reportingManagers || [],
  }
}

export async function getCrmReportingManagers(params?: {
  targetRole?: string | null | undefined
  excludeActiveUserId?: string | null | undefined
}): Promise<CrmReportingManager[]> {
  if (!isCrmIntegrationEnabled()) return []
  const search = new URLSearchParams()
  if (params?.targetRole) search.set('targetRole', params.targetRole)
  if (params?.excludeActiveUserId) search.set('excludeActiveUserId', params.excludeActiveUserId)
  const qs = search.toString()
  const path = qs ? `/auth/internal/reporting-managers?${qs}` : '/auth/internal/reporting-managers'
  const result = await getFromCrm<CrmReportingManager[]>(path)
  return Array.isArray(result) ? result : []
}

async function postToCrm<T>(path: string, body: unknown, timeoutMs = 4000): Promise<T | null> {
  if (!isCrmIntegrationEnabled()) return null
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetch(`${getCrmApiBaseUrl()}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-sync-key': getInternalSyncApiKey(),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      if (!res.ok) {
        const errBody = await res.text().catch(() => '')
        logger.warn({ status: res.status, path, errBody }, 'CRM integration returned non-OK status')
        return null
      }
      const json = (await res.json()) as { data?: T } & T
      return (json?.data ?? json) as T
    } catch (err) {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 400))
        continue
      }
      logger.warn({ err, path }, 'CRM integration request failed')
      return null
    } finally {
      clearTimeout(timer)
    }
  }
  return null
}

export async function checkCrmUserAccess(params: {
  email?: string | null
  activeUserId?: string | null
  username?: string | null
}): Promise<CrmAccessInfo> {
  if (!isCrmIntegrationEnabled()) {
    return { hasAccess: false }
  }
  const result = await postToCrm<CrmAccessInfo>('/auth/internal/user-access', params)
  return result || { hasAccess: false }
}

export async function verifyCrmCredentials(params: { username: string; password: string }): Promise<{
  valid: boolean
  user?: {
    id: string
    email: string
    fullName?: string | null
    phoneNumber?: string | null
    role: string
    activeUserId?: string | null
    isCrmAdmin?: boolean
  }
}> {
  if (!isCrmIntegrationEnabled()) {
    return { valid: false }
  }
  const result = await postToCrm<{
    valid: boolean
    user?: {
      id: string
      email: string
      fullName?: string | null
      phoneNumber?: string | null
      role: string
      activeUserId?: string | null
      isCrmAdmin?: boolean
    }
  }>('/auth/internal/verify-credentials', params)
  return result || { valid: false }
}

export async function syncActiveUserToCrm(userId: string): Promise<void> {
  if (!isCrmIntegrationEnabled()) return
  try {
    const user = (await User.findByPk(userId, {
      include: [
        { model: UserDetail, as: 'profile' },
        {
          model: UserLocation,
          as: 'userLocations',
          where: { isActive: true, isDeleted: false },
          required: false,
          include: [
            { model: Role, as: 'role' },
            { model: JobCategory, as: 'jobCategory' },
          ],
        },
      ],
    })) as
      | (User & {
          profile?: UserDetail | null
          userLocations?: Array<UserLocation & { role?: Role | null; jobCategory?: JobCategory | null }>
        })
      | null

    if (!user) return

    const roles = Array.from(
      new Set((user.userLocations || []).map((ul) => ul.role?.code).filter((c): c is string => Boolean(c))),
    )
    const crmJcCode = (user.userLocations || []).find((ul) => ul.role?.code === 'CRM_USER')?.jobCategory?.code
    const derivedCrmRole =
      user.crmRole && crmJcCode && mapCrmRoleToJobCategoryCode(user.crmRole) === crmJcCode
        ? user.crmRole
        : crmJcCode
          ? mapJobCategoryCodeToCrmRole(crmJcCode)
          : user.crmRole || null

    const empManager = await EmployeeManager.findOne({
      where: { userId: user.id, isDeleted: false },
      order: [['createdAt', 'ASC']],
    })

    const fullName = [user.profile?.firstName, user.profile?.lastName].filter(Boolean).join(' ').trim()
    await postToCrm('/auth/internal/sync-from-active', {
      activeUserId: user.id,
      username: user.username,
      email: user.email,
      phone: user.phone || user.profile?.phone || null,
      fullName: fullName || user.username || user.email || 'Active Employee',
      gender: user.profile?.gender || null,
      dateOfBirth: user.profile?.dateOfBirth || null,
      address: user.profile?.address || null,
      photoUrl: user.profile?.photoUrl || null,
      passwordHash: user.passwordHash || null,
      isActive: Boolean(user.isActive && user.status === 'ACTIVE' && !user.isDeleted),
      isDeleted: Boolean(user.isDeleted),
      roles,
      isCrmUser: Boolean(user.isCrmUser || roles.includes('CRM_USER')),
      crmRole: derivedCrmRole,
      reportingToId: user.crmReportingToId || null,
      reportingToActiveUserId: empManager?.managerId || null,
    })
  } catch (err) {
    logger.warn({ err, userId }, 'Failed syncing Active user to CRM')
  }
}

export function computePlatformAccess(params: {
  userId: string
  email?: string | null
  username?: string | null
  activeRoles: string[]
  isSuperAdmin: boolean
  isCrmUserFlag?: boolean
  crmRoleFallback?: string | null
  crmAccess: CrmAccessInfo
  requestOrigin?: string | undefined
}): PlatformAccessInfo {
  const crmEnabled = isCrmIntegrationEnabled()
  const nonCrmRoles = params.activeRoles.filter((r) => r.toUpperCase() !== 'CRM_USER')
  const isActiveAdmin = params.isSuperAdmin || nonCrmRoles.some((r) => r.toUpperCase() === 'ADMIN')
  const canAccessActive = params.isSuperAdmin || nonCrmRoles.length > 0
  const canAccessCrm = crmEnabled && (params.crmAccess.hasAccess || Boolean(params.isCrmUserFlag))
  const isDualAdmin = isActiveAdmin && canAccessCrm
  const canSwitchPlatform = isDualAdmin

  let targetPlatform: 'ACTIVE' | 'CRM' | 'SELECT' = 'ACTIVE'
  if (isDualAdmin) {
    targetPlatform = 'SELECT'
  } else if (canAccessActive) {
    targetPlatform = 'ACTIVE'
  } else if (canAccessCrm) {
    targetPlatform = 'CRM'
  }

  let crmRedirectUrl: string | null = null
  if (
    canAccessCrm &&
    (targetPlatform === 'CRM' || targetPlatform === 'SELECT') &&
    (params.crmAccess.email || params.email || params.username)
  ) {
    crmRedirectUrl = buildCrmRedirectUrl(params.requestOrigin)
  }

  return {
    crmEnabled,
    canAccessActive,
    canAccessCrm,
    isActiveAdmin,
    isDualAdmin,
    canSwitchPlatform,
    targetPlatform,
    crmEmail: params.crmAccess.email || params.email || null,
    crmRole: params.crmAccess.role || params.crmRoleFallback || null,
    crmRedirectUrl,
  }
}
