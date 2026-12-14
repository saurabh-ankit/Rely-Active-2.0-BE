import { Op, type Transaction } from 'sequelize'
import {
  Department,
  JobCategory,
  Property,
  Role,
  Shift,
  ShiftAssignment,
  UserLocation,
  UserLocationPermission,
} from '../models/index.js'
import { HttpError } from '../middlewares/error/http-error.js'
import { RETIRED_ROLE_CODES } from '../utils/reportingAdmin.util.js'
import { businessClock } from '../utils/roster.util.js'

/**
 * A person's roles live in `user_locations`: one row per user × role × property.
 * A role is the set of rows with the same (userId, departmentId): each role is tied to one
 * department (its L3 flow), and a department belongs to at most one of a person's roles.
 * Those rows always share roleId, roleName and jobCategoryId; only this service writes them.
 *
 * Operational Staff (EMPLOYEE) and named "Other" roles (OTHER + roleName, e.g. "Driver") can be
 * combined. A Doctor or Nurse can also be a Property Admin (ADMIN rows have no department).
 * Every other role (admins, medical, vendor) is held on its own.
 */

export const OTHER_ROLE_CODE = 'OTHER'
export const EMPLOYEE_ROLE_CODE = 'EMPLOYEE'
/** Roles a person can hold together. */
export const COMBINABLE_ROLE_CODES = [EMPLOYEE_ROLE_CODE, OTHER_ROLE_CODE]
const ROLE_NAME_MAX = 100

export const ADMIN_ROLE_CODE = 'ADMIN'
/** Roles that can also hold Property Admin (at their own properties, which may overlap). */
export const MEDICAL_ADMIN_ROLE_CODES = ['DOCTOR', 'NURSE']

export const isOtherRoleCode = (code?: string | null) => (code || '').toUpperCase() === OTHER_ROLE_CODE
export const isCombinableRoleCode = (code?: string | null) => COMBINABLE_ROLE_CODES.includes((code || '').toUpperCase())

/** What a role is called on screen: the Other role's own name, else the system role's name. */
export function roleLabelOf(ul: { roleName?: string | null; role?: { name?: string | null } | null }): string {
  return (ul.roleName && ul.roleName.trim()) || ul.role?.name || ''
}

function sanitizeUuid(id: unknown): string | null {
  if (!id || typeof id !== 'string') return null
  const trimmed = id.trim()
  if (!trimmed || trimmed === '00000000-0000-0000-0000-000000000000') return null
  return trimmed
}

/* ------------------------------------------------------------------ validation (one role) */

export interface RoleDeptJobCatValidationResult {
  valid: boolean
  error?: string
  cleanDeptId: string | null
  cleanJobCatId: string | null
}

/** Department and job category rules for one role. */
export async function validateAndSanitizeRoleDeptJobCat(
  roleCode: string | null | undefined,
  deptIdInput: string | null | undefined,
  jobCatIdInput: string | null | undefined,
): Promise<RoleDeptJobCatValidationResult> {
  const roleUpper = (roleCode || '').toUpperCase()
  let cleanDeptId = sanitizeUuid(deptIdInput)
  let cleanJobCatId = sanitizeUuid(jobCatIdInput)

  if (['SUPER_ADMIN', 'ADMIN'].includes(roleUpper)) {
    return { valid: true, cleanDeptId: null, cleanJobCatId: null }
  }

  if (['DOCTOR', 'NURSE', 'CAREGIVER'].includes(roleUpper)) {
    const medDept = await Department.findOne({ where: { code: 'MED' } })
    if (!medDept) {
      return {
        valid: false,
        error: 'Medical department (MED) does not exist in the system.',
        cleanDeptId: null,
        cleanJobCatId: null,
      }
    }

    if (cleanDeptId && cleanDeptId !== medDept.id) {
      return {
        valid: false,
        error: 'For Doctor, Nurse, and Caregiver, operational department must be Medical.',
        cleanDeptId: null,
        cleanJobCatId: null,
      }
    }
    cleanDeptId = medDept.id

    const medJobCats = await JobCategory.findAll({ where: { departmentId: medDept.id } })
    const inhouseCat = medJobCats.find(
      (jc) => (jc.code || '').toUpperCase() === 'MED_INHOUSE' || jc.name.toLowerCase().includes('inhouse'),
    )
    const visitingCat = medJobCats.find(
      (jc) => (jc.code || '').toUpperCase() === 'MED_VISITING' || jc.name.toLowerCase().includes('visiting'),
    )

    if (roleUpper === 'DOCTOR') {
      if (cleanJobCatId) {
        const isValidDocCat = [inhouseCat?.id, visitingCat?.id].filter(Boolean).includes(cleanJobCatId)
        if (!isValidDocCat) {
          return {
            valid: false,
            error: 'For Doctor, job category must be either Inhouse or Visiting.',
            cleanDeptId: null,
            cleanJobCatId: null,
          }
        }
      } else if (inhouseCat) {
        cleanJobCatId = inhouseCat.id
      }
    } else if (inhouseCat) {
      // NURSE or CAREGIVER
      if (cleanJobCatId && cleanJobCatId !== inhouseCat.id) {
        return {
          valid: false,
          error: 'For Nurse and Caregiver, job category must be Inhouse.',
          cleanDeptId: null,
          cleanJobCatId: null,
        }
      }
      cleanJobCatId = inhouseCat.id
    }
  } else if (cleanDeptId) {
    // Non-medical roles (EMPLOYEE, OTHER, VENDOR, …) cannot be in the Medical department.
    const medDept = await Department.findOne({ where: { code: 'MED' } })
    if (medDept && cleanDeptId === medDept.id) {
      return {
        valid: false,
        error: 'The Medical department is reserved exclusively for Doctor, Nurse, and Caregiver roles.',
        cleanDeptId: null,
        cleanJobCatId: null,
      }
    }
    // CRM users hold no Active role rows (users.isCrmUser); the CRM department is for them only.
    const crmDept = await Department.findOne({ where: { code: 'CRM' } })
    if (crmDept && cleanDeptId === crmDept.id) {
      return {
        valid: false,
        error: 'The CRM department is reserved exclusively for CRM Users.',
        cleanDeptId: null,
        cleanJobCatId: null,
      }
    }
  }

  return { valid: true, cleanDeptId, cleanJobCatId }
}

/* ------------------------------------------------------------------ input */

/** One role as the client sends it. */
export interface RoleInput {
  roleCode: string
  /** Name of an OTHER role. */
  roleName?: string | null
  departmentId?: string | null
  /**
   * The department this role had before the edit, when editing an existing role. Lets a role
   * move to another department while keeping its rows (and the shifts that point at them).
   */
  originalDepartmentId?: string | null
  jobCategoryId?: string | null
  locIds: string[]
}

/** A validated role, ready to write. */
export interface ResolvedRole {
  roleId: string
  roleCode: string
  roleName: string | null
  departmentId: string | null
  /** Rows of this department (null = no department) are this role's existing rows. */
  sourceDepartmentId: string | null
  jobCategoryId: string | null
  locIds: string[]
}

const toLocIds = (raw: unknown): string[] =>
  Array.isArray(raw)
    ? Array.from(new Set(raw.filter((l): l is string => typeof l === 'string' && l.trim() !== '').map((l) => l.trim())))
    : []

/** `roles` from a request body, or undefined when the body does not send them. */
export function readRolesInput(body: Record<string, unknown>): RoleInput[] | undefined {
  const raw = body.roles
  if (!Array.isArray(raw)) return undefined
  return raw.map((r) => {
    const o = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>
    const has = (k: string) => Object.prototype.hasOwnProperty.call(o, k)
    return {
      roleCode: String(o.roleCode ?? o.role_code ?? '').trim(),
      roleName: typeof (o.roleName ?? o.role_name) === 'string' ? String(o.roleName ?? o.role_name) : null,
      departmentId: sanitizeUuid(o.departmentId ?? o.department_id),
      ...(has('originalDepartmentId') || has('original_department_id')
        ? { originalDepartmentId: sanitizeUuid(o.originalDepartmentId ?? o.original_department_id) }
        : {}),
      jobCategoryId: sanitizeUuid(o.jobCategoryId ?? o.job_category_id),
      locIds: toLocIds(o.locIds ?? o.loc_ids ?? o.propertyIds ?? o.property_ids),
    }
  })
}

/* ------------------------------------------------------------------ validation (all roles) */

const bad = (message: string) => new HttpError(400, message)

/**
 * Checks a person's full set of roles and resolves role ids, departments and job categories.
 * Throws HttpError(400) on the first problem.
 */
export async function resolveRoles(inputs: RoleInput[]): Promise<ResolvedRole[]> {
  if (inputs.length === 0) throw bad('Add at least one role.')

  const codes = Array.from(new Set(inputs.map((r) => r.roleCode.toUpperCase())))
  const roles = await Role.findAll({ where: { code: { [Op.in]: codes } } })
  const roleByCode = new Map(roles.map((r) => [r.code.toUpperCase(), r]))

  if (inputs.length > 1 && inputs.some((r) => !isCombinableRoleCode(r.roleCode))) {
    const upper = inputs.map((r) => r.roleCode.toUpperCase())
    const admins = upper.filter((c) => c === ADMIN_ROLE_CODE).length
    const medical = upper.filter((c) => MEDICAL_ADMIN_ROLE_CODES.includes(c)).length
    if (admins > 0 && medical === 1 && admins === 1 && upper.length === 2) {
      // Doctor or Nurse + Property Admin: allowed.
    } else if (admins > 0 && medical === 1) {
      throw bad('A Doctor or Nurse can have only one Property Admin role besides their own.')
    } else if (admins > 0) {
      throw bad('Only a Doctor or Nurse can also be a Property Admin.')
    } else {
      throw bad(
        'Only Operational Staff and Other roles can be combined, and a Doctor or Nurse can also be a Property Admin.',
      )
    }
  }
  if (inputs.filter((r) => r.roleCode.toUpperCase() === EMPLOYEE_ROLE_CODE).length > 1) {
    throw bad('An employee can have only one Operational Staff role.')
  }

  const resolved: ResolvedRole[] = []
  const seenNames = new Set<string>()
  for (const input of inputs) {
    const code = input.roleCode.toUpperCase()
    if (!code) throw bad('Choose a role.')
    if (RETIRED_ROLE_CODES.includes(code)) throw bad('The Manager role is retired. Use Admin or an employee role.')
    const role = roleByCode.get(code)
    if (!role) throw bad(`Unknown role: ${input.roleCode}`)

    let roleName: string | null = null
    if (isOtherRoleCode(code)) {
      roleName = (input.roleName || '').trim().replace(/\s+/g, ' ')
      if (!roleName) throw bad('Enter a name for each Other role.')
      if (roleName.length > ROLE_NAME_MAX) throw bad(`Role names can be at most ${ROLE_NAME_MAX} characters.`)
      const key = roleName.toLowerCase()
      if (seenNames.has(key)) throw bad(`The role name "${roleName}" is used twice.`)
      seenNames.add(key)
    }

    const check = await validateAndSanitizeRoleDeptJobCat(code, input.departmentId, input.jobCategoryId)
    if (!check.valid) throw bad(check.error || 'Invalid department or job category.')
    if (isCombinableRoleCode(code) && !check.cleanDeptId && (inputs.length > 1 || isOtherRoleCode(code))) {
      throw bad(
        isOtherRoleCode(code)
          ? `Choose a department for the role "${roleName}".`
          : 'Choose a department for the Operational Staff role.',
      )
    }
    if (input.locIds.length === 0) {
      throw bad(`Choose at least one property for the role "${roleName || role.name}".`)
    }

    resolved.push({
      roleId: role.id,
      roleCode: code,
      roleName,
      departmentId: check.cleanDeptId,
      sourceDepartmentId:
        input.originalDepartmentId !== undefined ? (input.originalDepartmentId ?? null) : check.cleanDeptId,
      jobCategoryId: check.cleanJobCatId,
      locIds: input.locIds,
    })
  }

  const depts = resolved.map((r) => r.departmentId).filter((d): d is string => !!d)
  if (new Set(depts).size !== depts.length) {
    const names = await departmentNames(depts)
    const dup = depts.find((d, i) => depts.indexOf(d) !== i)!
    throw bad(`The ${names.get(dup) || 'same'} department is used by two roles. Each role needs its own department.`)
  }
  const sources = resolved.map((r) => r.sourceDepartmentId ?? '')
  if (new Set(sources).size !== sources.length) throw bad('Two roles were sent for the same existing role.')

  const allLocIds = Array.from(new Set(resolved.flatMap((r) => r.locIds)))
  const found = await Property.count({ where: { id: { [Op.in]: allLocIds }, isDeleted: false } })
  if (found !== allLocIds.length) throw bad('One of the chosen properties does not exist.')

  return resolved
}

async function departmentNames(ids: string[]): Promise<Map<string, string>> {
  const rows = await Department.findAll({ where: { id: { [Op.in]: ids } }, attributes: ['id', 'name'] })
  return new Map(rows.map((d) => [d.id, d.name]))
}

/* ------------------------------------------------------------------ reading */

/** A role with the properties it covers, built from a person's user_locations rows. */
export interface UserRoleSummary {
  roleId: string | null
  roleCode: string | null
  roleName: string | null
  label: string
  departmentId: string | null
  department: { id: string; code: string; name: string } | null
  jobCategoryId: string | null
  jobCategory: { id: string; code: string | null; name: string } | null
  locIds: string[]
  /** locId → the user_locations row id of this role there. */
  userLocationIds: Record<string, string>
  locations: Array<{ locId: string; userLocationId: string; name: string | null }>
}

type RowLike = {
  id: string
  locId: string
  roleId?: string | null
  roleName?: string | null
  departmentId?: string | null
  jobCategoryId?: string | null
  createdAt?: Date | string | null
  role?: { code?: string | null; name?: string | null } | null
  department?: { id: string; code: string; name: string } | null
  jobCategory?: { id: string; code?: string | null; name: string } | null
  property?: { property_name?: string | null } | null
}

/**
 * Groups rows into roles: Operational Staff first, then the rest in the order they were added.
 * Pass active, non-deleted rows.
 */
export function groupUserRoles(rows: RowLike[]): UserRoleSummary[] {
  const groups = new Map<string, RowLike[]>()
  for (const row of rows) {
    const key = row.departmentId || `none:${row.roleId || ''}`
    groups.set(key, [...(groups.get(key) || []), row])
  }
  const firstSeen = (list: RowLike[]) =>
    Math.min(...list.map((r) => (r.createdAt ? new Date(r.createdAt).getTime() : 0)))
  return [...groups.values()]
    .sort((a, b) => {
      const ae = (a[0]!.role?.code || '').toUpperCase() === EMPLOYEE_ROLE_CODE ? 0 : 1
      const be = (b[0]!.role?.code || '').toUpperCase() === EMPLOYEE_ROLE_CODE ? 0 : 1
      return ae - be || firstSeen(a) - firstSeen(b) || roleLabelOf(a[0]!).localeCompare(roleLabelOf(b[0]!))
    })
    .map((list) => {
      const head = list[0]!
      const sorted = [...list].sort((a, b) =>
        (a.property?.property_name || a.locId).localeCompare(b.property?.property_name || b.locId),
      )
      return {
        roleId: head.roleId ?? null,
        roleCode: head.role?.code ?? null,
        roleName: head.roleName ?? null,
        label: roleLabelOf(head),
        departmentId: head.departmentId ?? null,
        department: head.department
          ? { id: head.department.id, code: head.department.code, name: head.department.name }
          : null,
        jobCategoryId: head.jobCategoryId ?? null,
        jobCategory: head.jobCategory
          ? { id: head.jobCategory.id, code: head.jobCategory.code ?? null, name: head.jobCategory.name }
          : null,
        locIds: sorted.map((r) => r.locId),
        userLocationIds: Object.fromEntries(sorted.map((r) => [r.locId, r.id])),
        locations: sorted.map((r) => ({
          locId: r.locId,
          userLocationId: r.id,
          name: r.property?.property_name ?? null,
        })),
      }
    })
}

/** The roles a person holds now, in the shape `roles` is sent in (for edits that keep the rest). */
export async function currentRoleInputs(userId: string, transaction?: Transaction): Promise<RoleInput[]> {
  const rows = await UserLocation.findAll({
    where: { userId, isDeleted: false },
    include: [{ model: Role, as: 'role', attributes: ['code', 'name'] }],
    ...(transaction ? { transaction } : {}),
  })
  return groupUserRoles(rows as unknown as RowLike[]).map((r) => ({
    roleCode: r.roleCode || '',
    roleName: r.roleName,
    departmentId: r.departmentId,
    originalDepartmentId: r.departmentId,
    jobCategoryId: r.jobCategoryId,
    locIds: r.locIds,
  }))
}

/* ------------------------------------------------------------------ writing */

export interface BlockingShift {
  assignmentId: string
  userLocationId: string
  locationId: string
  locationName: string
  roleLabel: string
  shiftName: string
  startDate: string
  endDate: string
}

/** Current and future shifts limited to one of these rows (they would lose their role). */
export async function findRoleLimitedShifts(
  userLocationIds: string[],
  transaction?: Transaction,
): Promise<BlockingShift[]> {
  if (userLocationIds.length === 0) return []
  const { ymd: today } = businessClock()
  const rows = (await ShiftAssignment.findAll({
    where: {
      userLocationId: { [Op.in]: userLocationIds },
      isDeleted: false,
      isActive: true,
      endDate: { [Op.gte]: today },
    },
    include: [
      { model: Shift, as: 'shift', attributes: ['name'], required: false },
      { model: Property, as: 'location', attributes: ['property_name'], required: false },
      {
        model: UserLocation,
        as: 'userLocation',
        attributes: ['roleName'],
        required: false,
        include: [{ model: Role, as: 'role', attributes: ['name'] }],
      },
    ],
    order: [['startDate', 'ASC']],
    ...(transaction ? { transaction } : {}),
  })) as Array<
    ShiftAssignment & {
      shift?: { name?: string } | null
      location?: { property_name?: string } | null
      userLocation?: (UserLocation & { role?: Role | null }) | null
    }
  >
  return rows.map((r) => ({
    assignmentId: r.id,
    userLocationId: r.userLocationId!,
    locationId: r.locationId,
    locationName: r.location?.property_name || 'Property',
    roleLabel: r.userLocation ? roleLabelOf(r.userLocation) : '',
    shiftName: r.shift?.name || 'Shift',
    startDate: String(r.startDate).slice(0, 10),
    endDate: String(r.endDate).slice(0, 10),
  }))
}

export interface SyncResult {
  created: number
  updated: number
  deleted: number
}

const keyOf = (locId: string, departmentId: string | null | undefined) => `${locId}|${departmentId ?? ''}`

/**
 * Writes a person's roles: one row per role × property. Rows that stay keep their id (shifts
 * point at them); a role moved to another department keeps its rows. Removed rows are deleted,
 * unless a current or future shift is limited to them (409 with the shifts).
 * Run inside a transaction.
 */
export async function syncUserRoles(params: {
  userId: string
  roles: ResolvedRole[]
  companyId: string | null
  operatingUserId: string | null
  transaction: Transaction
}): Promise<SyncResult> {
  const { userId, roles, companyId, operatingUserId, transaction } = params
  const existing = await UserLocation.findAll({ where: { userId }, transaction, lock: transaction.LOCK.UPDATE })
  const byKey = new Map(existing.map((r) => [keyOf(r.locId, r.departmentId), r]))

  interface Planned {
    row: UserLocation | undefined
    role: ResolvedRole
    locId: string
  }
  const planned: Planned[] = []
  const claimed = new Set<string>()
  for (const role of roles) {
    for (const locId of role.locIds) {
      const row = byKey.get(keyOf(locId, role.sourceDepartmentId))
      if (row) claimed.add(row.id)
      planned.push({ row, role, locId })
    }
  }

  const toDelete = existing.filter((r) => !claimed.has(r.id))
  const blocking = await findRoleLimitedShifts(
    toDelete.map((r) => r.id),
    transaction,
  )
  if (blocking.length > 0) {
    throw new HttpError(
      409,
      'Some shifts are scheduled for a role or property being removed. End or reassign them first.',
      { blockingShifts: blocking },
    )
  }

  if (toDelete.length > 0) {
    await UserLocation.destroy({ where: { id: { [Op.in]: toDelete.map((r) => r.id) } }, force: true, transaction })
  }

  // Rows changing department step through NULL first, so two roles can swap departments
  // without tripping the (userId, locId, departmentId) unique key.
  const moving = planned.filter((p) => p.row && (p.row.departmentId ?? null) !== p.role.departmentId)
  if (moving.length > 0) {
    await UserLocation.update(
      { departmentId: null },
      { where: { id: { [Op.in]: moving.map((p) => p.row!.id) } }, transaction },
    )
  }

  let created = 0
  let updated = 0
  for (const { row, role, locId } of planned) {
    const values = {
      roleId: role.roleId,
      roleName: role.roleName,
      departmentId: role.departmentId,
      jobCategoryId: role.jobCategoryId,
      isActive: true,
      isDeleted: false,
    }
    if (row) {
      const changed =
        row.roleId !== values.roleId ||
        (row.roleName ?? null) !== values.roleName ||
        (row.departmentId ?? null) !== values.departmentId ||
        moving.some((m) => m.row === row) ||
        (row.jobCategoryId ?? null) !== values.jobCategoryId ||
        !row.isActive ||
        row.isDeleted ||
        (companyId !== null && row.companyId !== companyId)
      if (changed) {
        await row.update(
          { ...values, ...(companyId !== null ? { companyId } : {}), updatedBy: operatingUserId },
          { transaction },
        )
        updated++
      }
    } else {
      await UserLocation.create(
        { userId, locId, companyId, ...values, createdBy: operatingUserId, updatedBy: operatingUserId },
        { transaction },
      )
      created++
    }
  }

  // Property Admin permissions belong to the admin role: drop them where it was removed.
  const adminRole = await Role.findOne({ where: { code: ADMIN_ROLE_CODE }, attributes: ['id'], transaction })
  if (adminRole) {
    const adminBefore = new Set(existing.filter((r) => r.roleId === adminRole.id).map((r) => r.locId))
    const adminAfter = new Set(roles.filter((r) => r.roleId === adminRole.id).flatMap((r) => r.locIds))
    const lost = [...adminBefore].filter((locId) => !adminAfter.has(locId))
    if (lost.length > 0) {
      await UserLocationPermission.destroy({ where: { userId, locationId: { [Op.in]: lost } }, transaction })
    }
  }

  await assertRoleRowsConsistent(userId, transaction)
  return { created, updated, deleted: toDelete.length }
}

/**
 * Invariants of a person's rows: one set of role values per department, and at most one
 * Operational Staff role. Throws (rolling the transaction back) when broken.
 */
export async function assertRoleRowsConsistent(userId: string, transaction?: Transaction): Promise<void> {
  const rows = await UserLocation.findAll({
    where: { userId, isDeleted: false },
    include: [{ model: Role, as: 'role', attributes: ['code'] }],
    ...(transaction ? { transaction } : {}),
  })
  const byDept = new Map<string, string>()
  const employeeDepts = new Set<string>()
  for (const r of rows as Array<UserLocation & { role?: Role | null }>) {
    if (!r.departmentId) continue
    const sig = `${r.roleId}|${r.roleName ?? ''}|${r.jobCategoryId ?? ''}`
    const prev = byDept.get(r.departmentId)
    if (prev !== undefined && prev !== sig) {
      throw new Error(`Inconsistent role rows for user ${userId} in department ${r.departmentId}`)
    }
    byDept.set(r.departmentId, sig)
    if ((r.role?.code || '').toUpperCase() === EMPLOYEE_ROLE_CODE) employeeDepts.add(r.departmentId)
  }
  if (employeeDepts.size > 1) throw new Error(`User ${userId} has more than one Operational Staff role`)
}
