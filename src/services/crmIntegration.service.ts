import type { Transaction } from 'sequelize'
import { logger } from '../config/logger.js'
import { HttpError } from '../middlewares/error/http-error.js'
import { Department, Role, User, UserDetail, UserLocation } from '../models/index.js'
import { SUPER_ADMIN_ROLE_CODE } from './superAdmin.service.js'

/*
 * Rely Active <-> Rely CRM integration.
 *
 * Who goes where:  SUPER_ADMIN -> both platforms (choice page + profile switch)
 *                  CRM_USER    -> Rely CRM only
 *                  everyone else -> Rely Active only
 *
 * What is stored:  Active keeps the CRM job category *code* and the reporting manager's *email*
 *                  (users.crmJobCategoryCode / users.crmReportingToEmail). Rely CRM keeps the IDs.
 *                  Job categories, which one a super admin holds, and who each may report to all come
 *                  live from the CRM API: Active keeps no list or rule of its own, so a job category
 *                  added in the CRM is available here at once.
 *
 * CRM users:       a CRM user is users.isCrmUser = true and has no user_locations rows: no property,
 *                  Active department or Active manager. The CRM_USER role exists only so it can be picked.
 *
 * Writes:          pushUserToCrm() writes the CRM side inside the caller's Active transaction and throws on
 *                  any failure, so a user is created or changed in both databases or in neither.
 */

export const CRM_DEPARTMENT_CODE = 'CRM'
export const CRM_USER_ROLE_CODE = 'CRM_USER'

// ── Types ──────────────────────────────────────────────────────────────────────

/** A job category (CRM role) as the CRM API returns it. */
export interface CrmJobCategoryDto {
  roleCode: string
  jobCategoryCode: string
  name: string
  description?: string | null
  accessScope?: string | null
  requiresReportingTo: boolean
  isSystem?: boolean
  /** The job category an Active super admin holds in the CRM. */
  isSuperAdminRole?: boolean
  /** Emails of the CRM users this job category may report to. */
  reportingManagerEmails?: string[]
}

/** A possible reporting manager as the CRM API returns it. */
export interface CrmReportingManagerDto {
  crmUserId: string
  activeUserId: string | null
  fullName: string
  email: string
  role: string
  roleName: string
  accessScope?: string | null
}

interface CrmCatalog {
  jobCategories: CrmJobCategoryDto[]
  reportingManagers: CrmReportingManagerDto[]
}

/** Job category option sent to the Active frontend: identified by its code. */
export interface ActiveCrmJobCategoryOption {
  code: string
  name: string
  description: string | null
  crmRole: string
  requiresReportingTo: boolean
  accessScope: string | null
  /** Emails (from reportingManagers) this job category may report to, as decided by the CRM. */
  reportingManagerEmails: string[]
}

/** Reporting manager option sent to the Active frontend: identified by email (CRM IDs stay in the CRM). */
export interface ActiveCrmReportingManagerOption {
  email: string
  fullName: string
  role: string
  roleName: string
}

export interface ActiveCrmUserOptions {
  /** Active's CRM department, shown on the CRM user form (nothing is stored against it). */
  departmentId: string
  jobCategories: ActiveCrmJobCategoryOption[]
  reportingManagers: ActiveCrmReportingManagerOption[]
}

/** A validated CRM assignment: what Active stores plus the IDs the CRM stores. */
export interface CrmAssignment {
  jobCategoryCode: string
  jobCategoryName: string
  crmRole: string
  reportingToEmail: string | null
  crmReportingToId: string | null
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

/** A CRM call failed; carries the HTTP status to answer the Active client with. */
export class CrmIntegrationError extends HttpError {}

// ── Config (.env) ──────────────────────────────────────────────────────────────

/** Shortest INTERNAL_SYNC_API_KEY accepted; anything shorter counts as not configured. */
export const MIN_SYNC_KEY_LENGTH = 32

/** The Active <-> CRM sync key, read from .env only. Null when missing or too short. */
export function getInternalSyncApiKey(): string | null {
  const key = (process.env.INTERNAL_SYNC_API_KEY || '').trim()
  return key.length >= MIN_SYNC_KEY_LENGTH ? key : null
}

/** CRM integration is on only when it is switched on in .env and a valid sync key is set. */
export function isCrmIntegrationEnabled(): boolean {
  return process.env.CRM_INTEGRATION_ENABLED === 'true' && getInternalSyncApiKey() !== null
}

/** Logs, once at startup, why the integration is off when CRM_INTEGRATION_ENABLED=true. */
export function warnIfSyncKeyMisconfigured(): void {
  if (process.env.CRM_INTEGRATION_ENABLED === 'true' && !getInternalSyncApiKey()) {
    logger.error(
      `CRM integration is OFF: INTERNAL_SYNC_API_KEY is missing or shorter than ${MIN_SYNC_KEY_LENGTH} characters`,
    )
  }
}

export function getCrmApiBaseUrl(): string {
  return (process.env.CRM_API_BASE_URL || 'http://localhost:3001/v1').replace(/\/+$/, '')
}

export function getCrmFrontendUrl(): string {
  return (process.env.CRM_FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '')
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

// ── HTTP to the CRM ────────────────────────────────────────────────────────────

const CRM_UNREACHABLE = 'Rely CRM is not reachable right now. Please try again in a moment.'

/**
 * Calls the CRM and throws CrmIntegrationError on any failure:
 * 503 when not configured or unreachable, the CRM's own message (as 400) when it rejects the request.
 * Network failures are retried once; the CRM endpoints used here are safe to repeat.
 */
async function requestCrm<T>(method: 'GET' | 'POST', path: string, body?: unknown, timeoutMs = 6000): Promise<T> {
  const key = getInternalSyncApiKey()
  if (!isCrmIntegrationEnabled() || !key) {
    throw new CrmIntegrationError(503, 'Rely CRM integration is not configured.')
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    let res: globalThis.Response
    try {
      res = await fetch(`${getCrmApiBaseUrl()}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', 'x-sync-key': key },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal,
      })
    } catch (err) {
      clearTimeout(timer)
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 400))
        continue
      }
      logger.warn({ err, path }, 'CRM request failed')
      throw new CrmIntegrationError(503, CRM_UNREACHABLE)
    }
    clearTimeout(timer)

    const json = (await res.json().catch(() => null)) as ({ data?: T; message?: string } & T) | null
    if (!res.ok) {
      logger.warn({ status: res.status, path, message: json?.message }, 'CRM returned an error')
      if (res.status === 401 || res.status === 503) {
        throw new CrmIntegrationError(503, 'Rely CRM refused the request: check INTERNAL_SYNC_API_KEY on both servers.')
      }
      if (res.status >= 400 && res.status < 500) {
        throw new CrmIntegrationError(400, `Rely CRM: ${json?.message || 'request rejected'}`)
      }
      throw new CrmIntegrationError(
        502,
        `Rely CRM could not complete the request${json?.message ? `: ${json.message}` : ''}`,
      )
    }
    return (json?.data ?? json) as T
  }
  throw new CrmIntegrationError(503, CRM_UNREACHABLE)
}

/** Lenient POST for read-only checks at login: any failure is treated as "no CRM answer". */
async function postToCrmOrNull<T>(path: string, body: unknown): Promise<T | null> {
  try {
    return await requestCrm<T>('POST', path, body, 4000)
  } catch {
    return null
  }
}

// ── Options (job categories + reporting managers), live from the CRM ──────────

async function fetchCrmCatalog(): Promise<CrmCatalog> {
  const data = await requestCrm<Partial<CrmCatalog>>('GET', '/auth/internal/job-categories-and-reporting-managers')
  return {
    jobCategories: Array.isArray(data?.jobCategories) ? data.jobCategories : [],
    reportingManagers: Array.isArray(data?.reportingManagers) ? data.reportingManagers : [],
  }
}

/** Active's CRM department (created by migration 20261211120000; recreated here if someone removed it). */
export async function getCrmDepartment(transaction?: Transaction): Promise<Department> {
  const [dept] = await Department.findOrCreate({
    where: { code: CRM_DEPARTMENT_CODE },
    defaults: {
      code: CRM_DEPARTMENT_CODE,
      name: 'CRM',
      description: 'Customer Relationship Management & Sales',
      isActive: true,
    },
    ...(transaction ? { transaction } : {}),
  })
  return dept
}

const normCode = (v: string | null | undefined) => (v || '').trim().toUpperCase()
const normEmail = (v: string | null | undefined) => (v || '').trim().toLowerCase()

/** Who a job category may report to is decided by the CRM (reportingManagerEmails). */
const allowedManagerEmails = (jc: CrmJobCategoryDto) => (jc.reportingManagerEmails || []).map(normEmail)

/** Job categories and reporting managers for the Active user form; throws when the CRM cannot answer. */
export async function getCrmUserOptions(params?: { excludeEmail?: string | null }): Promise<ActiveCrmUserOptions> {
  const [catalog, dept] = await Promise.all([fetchCrmCatalog(), getCrmDepartment()])
  const exclude = normEmail(params?.excludeEmail)
  return {
    departmentId: dept.id,
    jobCategories: catalog.jobCategories.map((jc) => ({
      code: normCode(jc.jobCategoryCode),
      name: jc.name,
      description: jc.description || jc.name,
      crmRole: (jc.roleCode || '').toLowerCase(),
      requiresReportingTo: Boolean(jc.requiresReportingTo),
      accessScope: jc.accessScope || null,
      reportingManagerEmails: allowedManagerEmails(jc).filter((e) => e !== exclude),
    })),
    reportingManagers: catalog.reportingManagers
      .filter((m) => m.email && normEmail(m.email) !== exclude)
      .map((m) => ({ email: normEmail(m.email), fullName: m.fullName, role: m.role, roleName: m.roleName })),
  }
}

function resolveAssignment(
  catalog: CrmCatalog,
  input: {
    jobCategoryCode: string | null | undefined
    reportingToEmail: string | null | undefined
    selfEmail?: string | null
  },
): CrmAssignment {
  const code = normCode(input.jobCategoryCode)
  if (!code) throw new HttpError(400, 'CRM job category is required for a CRM user.')
  const jc = catalog.jobCategories.find((j) => normCode(j.jobCategoryCode) === code)
  if (!jc) throw new HttpError(400, 'Select a valid CRM job category: this one is not available in Rely CRM.')
  const crmRole = (jc.roleCode || '').toLowerCase()

  if (!jc.requiresReportingTo) {
    return { jobCategoryCode: code, jobCategoryName: jc.name, crmRole, reportingToEmail: null, crmReportingToId: null }
  }

  const email = normEmail(input.reportingToEmail)
  if (!email) throw new HttpError(400, `Reporting To is required for the CRM job category "${jc.name}".`)
  if (email === normEmail(input.selfEmail)) throw new HttpError(400, 'A user cannot report to themselves.')
  const manager = catalog.reportingManagers.find((m) => normEmail(m.email) === email)
  if (!manager || !allowedManagerEmails(jc).includes(email)) {
    throw new HttpError(400, 'Select a valid Reporting To manager: this one cannot be a manager in Rely CRM.')
  }
  return {
    jobCategoryCode: code,
    jobCategoryName: jc.name,
    crmRole,
    reportingToEmail: email,
    crmReportingToId: manager.crmUserId,
  }
}

/** Checks a CRM job category code + reporting manager email against the live CRM lists. */
export async function validateCrmAssignment(input: {
  jobCategoryCode: string | null | undefined
  reportingToEmail: string | null | undefined
  selfEmail?: string | null
}): Promise<CrmAssignment> {
  return resolveAssignment(await fetchCrmCatalog(), input)
}

// ── Platform rules ─────────────────────────────────────────────────────────────

interface CrmLinkState {
  isSuperAdmin: boolean
  isCrmUser: boolean
  roles: string[]
}

/**
 * Whether a user has a Rely CRM account: super admins and CRM users do. A super admin is a role on
 * user_locations; a CRM user is users.isCrmUser (they hold no locations).
 */
export async function getCrmLinkState(userId: string, transaction?: Transaction): Promise<CrmLinkState> {
  const tx = transaction ? { transaction } : {}
  const [rows, user] = await Promise.all([
    UserLocation.findAll({
      where: { userId, isActive: true, isDeleted: false },
      include: [{ model: Role, as: 'role', attributes: ['code'] }],
      ...tx,
    }),
    User.findByPk(userId, { attributes: ['id', 'isCrmUser'], ...tx }),
  ])
  const roles = Array.from(
    new Set(
      rows
        .map((r) => (r as UserLocation & { role?: Role | null }).role?.code)
        .filter((c): c is string => Boolean(c))
        .map((c) => c.toUpperCase()),
    ),
  )
  const isSuperAdmin = roles.includes(SUPER_ADMIN_ROLE_CODE)
  const isCrmUser = !isSuperAdmin && (Boolean(user?.isCrmUser) || roles.includes(CRM_USER_ROLE_CODE))
  if (isCrmUser && !roles.includes(CRM_USER_ROLE_CODE)) roles.push(CRM_USER_ROLE_CODE)
  return { roles, isSuperAdmin, isCrmUser }
}

export const isCrmLinked = (s: CrmLinkState) => s.isSuperAdmin || s.isCrmUser

// ── Writing the CRM side ───────────────────────────────────────────────────────

/**
 * Writes the user's CRM account to match Active, inside the caller's transaction:
 *  - super admin   -> the CRM job category flagged isSuperAdminRole, no reporting manager
 *  - CRM_USER      -> CRM role + manager resolved from users.crmJobCategoryCode / crmReportingToEmail
 *  - neither, but `wasLinked` -> CRM account deactivated
 *  - neither and never linked -> nothing to do
 * Validates against the live CRM lists and throws (CrmIntegrationError / HttpError) on any failure, so the
 * caller's transaction rolls back and the user is changed in both databases or in neither.
 */
export async function pushUserToCrm(
  userId: string,
  options: { transaction?: Transaction; wasLinked?: boolean } = {},
): Promise<void> {
  const tx = options.transaction ? { transaction: options.transaction } : {}
  const state = await getCrmLinkState(userId, options.transaction)
  const linked = isCrmLinked(state)
  if (!linked && !options.wasLinked) return

  const user = (await User.findByPk(userId, {
    include: [{ model: UserDetail, as: 'profile' }],
    ...tx,
  })) as (User & { profile?: UserDetail | null }) | null
  if (!user) throw new HttpError(404, 'User not found')

  let assignment: CrmAssignment | null = null
  if (linked) {
    if (!user.email) {
      throw new HttpError(400, 'An email address is required for a user with Rely CRM access.')
    }
    const catalog = await fetchCrmCatalog()
    if (state.isSuperAdmin) {
      // The CRM says which of its job categories a super admin holds.
      const adminJc = catalog.jobCategories.find((j) => j.isSuperAdminRole)
      if (!adminJc) throw new CrmIntegrationError(502, 'Rely CRM did not mark a job category for super admins.')
      assignment = {
        jobCategoryCode: normCode(adminJc.jobCategoryCode),
        jobCategoryName: adminJc.name,
        crmRole: (adminJc.roleCode || '').toLowerCase(),
        reportingToEmail: null,
        crmReportingToId: null,
      }
    } else {
      assignment = resolveAssignment(catalog, {
        jobCategoryCode: user.crmJobCategoryCode,
        reportingToEmail: user.crmReportingToEmail,
        selfEmail: user.email,
      })
    }
    if (
      user.crmJobCategoryCode !== assignment.jobCategoryCode ||
      user.crmReportingToEmail !== assignment.reportingToEmail ||
      user.isCrmUser !== state.isCrmUser
    ) {
      await user.update(
        {
          crmJobCategoryCode: assignment.jobCategoryCode,
          crmReportingToEmail: assignment.reportingToEmail,
          isCrmUser: state.isCrmUser,
        },
        tx,
      )
    }
  } else if (user.isCrmUser || user.crmJobCategoryCode || user.crmReportingToEmail) {
    await user.update({ isCrmUser: false, crmJobCategoryCode: null, crmReportingToEmail: null }, tx)
  }

  const fullName = [user.profile?.firstName, user.profile?.lastName].filter(Boolean).join(' ').trim()
  const result = await requestCrm<{ matched?: boolean; crmUserId?: string | null }>(
    'POST',
    '/auth/internal/sync-from-active',
    {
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
      isActive: Boolean(linked && user.isActive && user.status === 'ACTIVE' && !user.isDeleted),
      isDeleted: Boolean(user.isDeleted),
      roles: state.roles,
      isSuperAdmin: state.isSuperAdmin,
      isCrmUser: linked,
      crmRole: assignment?.crmRole ?? null,
      reportingToId: assignment?.crmReportingToId ?? null,
    },
  )
  if (linked && !result?.matched) {
    throw new CrmIntegrationError(502, 'Rely CRM did not save the user.')
  }
}

// ── Login checks ───────────────────────────────────────────────────────────────

export async function checkCrmUserAccess(params: {
  email?: string | null
  activeUserId?: string | null
  username?: string | null
}): Promise<CrmAccessInfo> {
  if (!isCrmIntegrationEnabled()) return { hasAccess: false }
  return (await postToCrmOrNull<CrmAccessInfo>('/auth/internal/user-access', params)) || { hasAccess: false }
}

export interface CrmCredentialCheck {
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
}

export async function verifyCrmCredentials(params: {
  username: string
  password: string
}): Promise<CrmCredentialCheck> {
  if (!isCrmIntegrationEnabled()) return { valid: false }
  return (await postToCrmOrNull<CrmCredentialCheck>('/auth/internal/verify-credentials', params)) || { valid: false }
}

/**
 * Where a user goes after login:
 *  - super admin with a CRM account -> SELECT (choice page; can switch from the profile menu)
 *  - CRM user (and not a super admin) -> CRM only, no Active session
 *  - everyone else -> ACTIVE only, even if they also have a CRM account
 */
export function computePlatformAccess(params: {
  activeRoles: string[]
  isSuperAdmin: boolean
  isCrmUserFlag?: boolean
  crmAccess: CrmAccessInfo
  email?: string | null
  requestOrigin?: string | undefined
}): PlatformAccessInfo {
  const crmEnabled = isCrmIntegrationEnabled()
  const hasCrmUserRole = params.activeRoles.some((r) => r.toUpperCase() === CRM_USER_ROLE_CODE)
  const isSuperAdmin = params.isSuperAdmin
  const isCrmOnlyUser = !isSuperAdmin && (hasCrmUserRole || Boolean(params.isCrmUserFlag))
  const nonCrmRoles = params.activeRoles.filter((r) => r.toUpperCase() !== CRM_USER_ROLE_CODE)

  const canAccessActive = !isCrmOnlyUser && (isSuperAdmin || nonCrmRoles.length > 0)
  const canAccessCrm = crmEnabled && (isCrmOnlyUser || (isSuperAdmin && params.crmAccess.hasAccess))
  const isDualAdmin = isSuperAdmin && canAccessCrm

  let targetPlatform: PlatformAccessInfo['targetPlatform'] = 'ACTIVE'
  if (isDualAdmin) targetPlatform = 'SELECT'
  else if (isCrmOnlyUser) targetPlatform = 'CRM'

  // Only set when the integration is on; a CRM user without it gets no session and no redirect.
  const crmRedirectUrl = canAccessCrm && targetPlatform !== 'ACTIVE' ? buildCrmRedirectUrl(params.requestOrigin) : null

  return {
    crmEnabled,
    canAccessActive,
    canAccessCrm,
    isActiveAdmin: isSuperAdmin || nonCrmRoles.some((r) => r.toUpperCase() === 'ADMIN'),
    isDualAdmin,
    canSwitchPlatform: isDualAdmin,
    targetPlatform,
    crmEmail: params.crmAccess.email || params.email || null,
    crmRole: params.crmAccess.role || null,
    crmRedirectUrl,
  }
}
