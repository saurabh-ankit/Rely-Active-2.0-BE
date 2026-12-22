import crypto from 'node:crypto'
import axios from 'axios'
import { Op, type Transaction } from 'sequelize'
import sequelize from '../config/db/index.js'
import { logger } from '../config/logger.js'
import { HttpError } from '../middlewares/error/http-error.js'
import { Department, PlatformSwitchToken, Role, User, UserDetail, UserLocation } from '../models/index.js'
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

/** Shortest CRM_BRIDGE_API_KEY accepted; anything shorter counts as not configured. */
export const MIN_SYNC_KEY_LENGTH = 32
const SWITCH_CODE_TTL_MS = 60_000

function normalizeHttpUrl(raw?: string): string | null {
  const trimmed = (raw || '').trim().replace(/\/+$/, '')
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (process.env.NODE_ENV === 'production' && parsed.protocol !== 'https:') return null
    return parsed.toString().replace(/\/+$/, '')
  } catch {
    return null
  }
}

function hashSwitchCode(code: string): string {
  return crypto.createHash('sha256').update(code).digest('hex')
}

/** The Active <-> CRM bridge key, read from .env only (CRM_BRIDGE_API_KEY). Null when missing or too short. */
export function getInternalSyncApiKey(): string | null {
  const key = (process.env.CRM_BRIDGE_API_KEY || '').trim()
  return key.length >= MIN_SYNC_KEY_LENGTH ? key : null
}

export function getCrmApiBaseUrl(): string | null {
  return normalizeHttpUrl(process.env.CRM_BE_URL)
}

export function getCrmFrontendUrl(): string | null {
  return normalizeHttpUrl(process.env.CRM_FE_URL)
}

/** CRM integration is on only when switched on in .env with valid URLs and bridge key. */
export function isCrmIntegrationEnabled(): boolean {
  return (
    process.env.ACTIVE_CRM_ENABLED === 'true' &&
    getInternalSyncApiKey() !== null &&
    getCrmApiBaseUrl() !== null &&
    getCrmFrontendUrl() !== null
  )
}

/** Logs, once at startup, why the integration is off when ACTIVE_CRM_ENABLED=true. */
export function warnIfSyncKeyMisconfigured(): void {
  if (process.env.ACTIVE_CRM_ENABLED !== 'true') return
  const issues: string[] = []
  if (!getInternalSyncApiKey()) {
    issues.push(`CRM_BRIDGE_API_KEY is missing or shorter than ${MIN_SYNC_KEY_LENGTH} characters`)
  }
  if (!getCrmApiBaseUrl()) {
    issues.push('CRM_BE_URL is missing or not a valid http(s) URL')
  }
  if (!getCrmFrontendUrl()) {
    issues.push('CRM_FE_URL is missing or not a valid http(s) URL')
  }
  if (issues.length > 0) {
    logger.error(`CRM integration is OFF: ${issues.join('; ')}`)
  }
}

export function buildCrmRedirectUrl(switchCode?: string | null): string | null {
  const base = getCrmFrontendUrl()
  if (!base) return null
  if (switchCode) {
    return `${base}/login?switchCode=${encodeURIComponent(switchCode)}`
  }
  return `${base}/login`
}

// ── HTTP to the CRM ────────────────────────────────────────────────────────────

const CRM_UNREACHABLE = 'Rely CRM is not reachable right now. Please try again in a moment.'

function toCrmResponseError(status: number, path: string, payload: unknown): CrmIntegrationError {
  const message =
    payload && typeof payload === 'object' && typeof (payload as { message?: unknown }).message === 'string'
      ? (payload as { message: string }).message
      : undefined
  logger.warn({ status, path, message }, 'CRM returned an error')
  if (status === 401 || status === 503) {
    return new CrmIntegrationError(503, 'Rely CRM refused the request: check the bridge key on both servers.')
  }
  if (status >= 400 && status < 500) {
    return new CrmIntegrationError(400, `Rely CRM: ${message || 'request rejected'}`)
  }
  return new CrmIntegrationError(502, `Rely CRM could not complete the request${message ? `: ${message}` : ''}`)
}

/**
 * Calls the CRM and throws CrmIntegrationError on any failure:
 * 503 when not configured or unreachable, the CRM's own message (as 400) when it rejects the request.
 * Network failures are retried once; the CRM endpoints used here are safe to repeat.
 */
async function requestCrm<T>(method: 'GET' | 'POST', path: string, body?: unknown, timeoutMs = 6000): Promise<T> {
  const key = getInternalSyncApiKey()
  const baseUrl = getCrmApiBaseUrl()
  if (!isCrmIntegrationEnabled() || !key || !baseUrl) {
    throw new CrmIntegrationError(503, 'Rely CRM integration is not configured.')
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await axios.request<{ data?: T; message?: string } & T>({
        method,
        url: `${baseUrl}${path}`,
        headers: { 'Content-Type': 'application/json', 'x-sync-key': key },
        ...(body !== undefined ? { data: body } : {}),
        timeout: timeoutMs,
      })
      const json = res.data
      if (!json || typeof json !== 'object') {
        return json as T
      }
      return (json.data ?? json) as T
    } catch (err) {
      if (axios.isAxiosError(err) && err.response) {
        throw toCrmResponseError(err.response.status, path, err.response.data)
      }
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 400))
        continue
      }
      logger.warn(
        {
          err: axios.isAxiosError(err) ? `${err.code ? `${err.code}: ` : ''}${err.message}` : err,
          path,
        },
        'CRM request failed',
      )
      throw new CrmIntegrationError(503, CRM_UNREACHABLE)
    }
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
  const data = await requestCrm<Partial<CrmCatalog>>('GET', '/active/internal/job-categories-and-reporting-managers')
  return {
    jobCategories: Array.isArray(data?.jobCategories) ? data.jobCategories : [],
    reportingManagers: Array.isArray(data?.reportingManagers) ? data.reportingManagers : [],
  }
}

/** Active's CRM department (created by migration 20261222100000-active-crm-integration; recreated here if someone removed it). */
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
    // Super Admin (Sales Admin) is assigned via the top-level SUPER_ADMIN role, not CRM_USER.
    jobCategories: catalog.jobCategories
      .filter((jc) => !jc.isSuperAdminRole)
      .map((jc) => ({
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
  if (jc.isSuperAdminRole) {
    throw new HttpError(400, 'Select the Super Admin role to create a Sales Admin with access to both platforms.')
  }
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
    '/active/internal/sync-from-active',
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
  return (await postToCrmOrNull<CrmAccessInfo>('/active/internal/user-access', params)) || { hasAccess: false }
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
  return (await postToCrmOrNull<CrmCredentialCheck>('/active/internal/verify-credentials', params)) || { valid: false }
}

export async function requestCrmSwitchCode(params: {
  crmUserId?: string | null
  email?: string | null
  activeUserId?: string | null
  username?: string | null
}): Promise<string | null> {
  if (!isCrmIntegrationEnabled()) return null
  const data = await postToCrmOrNull<{ code?: string }>('/active/internal/switch-token', params)
  return data?.code || null
}

/** Issues a single-use, 60-second opaque switch code for CRM -> Active handoff. */
export async function createActiveSwitchCode(userId: string): Promise<{ code: string; expiresInSeconds: number }> {
  const now = new Date()
  await PlatformSwitchToken.destroy({ where: { expiresAt: { [Op.lt]: now } } })
  const code = crypto.randomBytes(32).toString('hex')
  await PlatformSwitchToken.create({
    tokenHash: hashSwitchCode(code),
    userId,
    expiresAt: new Date(now.getTime() + SWITCH_CODE_TTL_MS),
  })
  return { code, expiresInSeconds: Math.round(SWITCH_CODE_TTL_MS / 1000) }
}

/** Atomically consumes a single-use Active switch code and returns the userId if valid. */
export async function consumeActiveSwitchCode(code: string): Promise<string | null> {
  const trimmed = (code || '').trim()
  if (!/^[a-f0-9]{64}$/i.test(trimmed)) return null
  const tokenHash = hashSwitchCode(trimmed)
  return sequelize.transaction(async (transaction) => {
    const record = await PlatformSwitchToken.findOne({
      where: { tokenHash },
      lock: transaction.LOCK.UPDATE,
      transaction,
    })
    if (!record) return null
    const { userId, expiresAt } = record
    await record.destroy({ transaction })
    if (expiresAt.getTime() <= Date.now()) return null
    return userId
  })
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
  const crmRedirectUrl = canAccessCrm && targetPlatform !== 'ACTIVE' ? buildCrmRedirectUrl() : null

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
