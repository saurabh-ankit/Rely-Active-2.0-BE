import bcrypt from 'bcryptjs'
import { Op, type Transaction } from 'sequelize'
import {
  Department,
  Designation,
  JobCategory,
  Property,
  Role,
  Shift,
  ShiftAssignment,
  User,
  UserLocation,
  UserLocationPermission,
} from '../models/index.js'
import { HttpError } from '../middlewares/error/http-error.js'
import { RETIRED_ROLE_CODES, retiredRoleMessage } from '../utils/reportingAdmin.util.js'
import { DEPARTMENT_FLOWS, flowOf, isAdminOnlyDepartment } from '../utils/departmentFlow.util.js'
import { businessClock } from '../utils/roster.util.js'
import { syncStaffAmenities } from './staffAmenity.service.js'
import { isOutsourcedOnly, syncOutsourcedVendors } from './serviceBilling.service.js'
import { outsourcedInputSchema, type OutsourcedInput } from '../validations/serviceBilling.validation.js'

/**
 * A person's roles live in `user_locations`: one row per user × role × property.
 * A role is the set of rows with the same (userId, departmentId): each role is tied to one
 * department (its L3 flow), and a department belongs to at most one of a person's roles.
 * Those rows always share roleId, roleName and jobCategoryId; only this service writes them.
 *
 * Operational Staff (EMPLOYEE) can be held several times, once per workflow (flow), each in a
 * department (a standard one, or one made in Global Settings such as "Night Crew" in Housekeeping)
 * and with a designation of that department (designationId; its name is copied to roleName, e.g.
 * "Driver"). An Admin (ADMIN rows have no departmentId, so no workflow) holds a designation of any
 * department; that department's name is copied to departmentLabel. A person can hold several Admin
 * roles, each at its own properties. A Doctor or Nurse can also
 * be an Admin, and an Admin can also hold one Doctor or Nurse role. Every other role (super admin, medical) is held on its own.
 */

export const EMPLOYEE_ROLE_CODE = 'EMPLOYEE'
/** Roles a person can hold together. */
export const COMBINABLE_ROLE_CODES = [EMPLOYEE_ROLE_CODE]
/** Roles that hold a designation (named by it). */
export const DESIGNATION_ROLE_CODES = [EMPLOYEE_ROLE_CODE, 'ADMIN']
/** Roles whose department name is kept in departmentLabel (they have no department row). */
const DEPARTMENT_LABEL_ROLE_CODES = ['ADMIN']
const ROLE_NAME_MAX = 100
const DEPARTMENT_LABEL_MAX = 150

export const ADMIN_ROLE_CODE = 'ADMIN'
/** Roles that can also hold Admin (at their own properties, which may overlap). */
export const MEDICAL_ADMIN_ROLE_CODES = ['DOCTOR', 'NURSE']

export const isCombinableRoleCode = (code?: string | null) => COMBINABLE_ROLE_CODES.includes((code || '').toUpperCase())

/** What a role is called on screen: its own name, else the system role's name. */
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
    const dept = await Department.findByPk(cleanDeptId, { attributes: ['id', 'code', 'flowCode', 'name', 'isActive'] })
    const fail = (error: string): RoleDeptJobCatValidationResult => ({
      valid: false,
      error,
      cleanDeptId: null,
      cleanJobCatId: null,
    })
    if (!dept) return fail('The chosen department does not exist.')
    if (dept.isActive === false) return fail(`The department ${dept.name} is no longer active. Choose another one.`)
    // Non-medical roles cannot be in the Medical department.
    if (flowOf(dept) === 'MED') {
      return fail('The Medical department is reserved exclusively for Doctor, Nurse, and Caregiver roles.')
    }
    // A department without a workflow has no screens to work in: only Admins hold its designations.
    if (isAdminOnlyDepartment(dept)) {
      return fail(`${dept.name} has no workflow, so it is for Admins only. Choose another department.`)
    }
    if (cleanJobCatId) {
      const jc = await JobCategory.findByPk(cleanJobCatId, { attributes: ['id', 'departmentId', 'isActive'] })
      // A custom department uses its workflow's job categories (those of the standard department).
      const flow = flowOf(dept)
      const workflowDept =
        flow && dept.code !== flow ? await Department.findOne({ where: { code: flow }, attributes: ['id'] }) : null
      const allowed = [dept.id, workflowDept?.id].filter(Boolean)
      if (!jc || !allowed.includes(jc.departmentId))
        return fail(`Choose a job category of the ${dept.name} department.`)
      if (jc.isActive === false) return fail('The chosen job category is no longer active. Choose another one.')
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
  /** Own name of an Operational Staff or Admin role; empty = the role's name. */
  roleName?: string | null
  /** Department name of an Admin or Operational Staff role (free text). */
  departmentLabel?: string | null
  departmentId?: string | null
  /**
   * The department this role had before the edit, when editing an existing role. Lets a role
   * move to another department while keeping its rows (and the shifts that point at them).
   */
  originalDepartmentId?: string | null
  jobCategoryId?: string | null
  /** The role's designation: Operational Staff and Admin. */
  designationId?: string | null
  /**
   * A role the form sends back unchanged because it can't be edited there (held at other properties,
   * on a property's screen): it may stay without a designation until edited where it is shown.
   */
  keepDesignation?: boolean
  locIds: string[]
  /**
   * Amenities Staff (Amenities flow): the property amenities (property_amenities ids) the role looks
   * after, at any of its properties. Undefined = keep what the role has.
   */
  amenityIds?: string[]
  /** R&M and Concierge staff: vendor details = outsourced, null = in-house. Undefined = keep what the role has. */
  outsourced?: OutsourcedInput | null
}

/** A validated role, ready to write. */
export interface ResolvedRole {
  roleId: string
  roleCode: string
  roleName: string | null
  departmentLabel: string | null
  departmentId: string | null
  /** Rows of this department (null = no department) are this role's existing rows. */
  sourceDepartmentId: string | null
  jobCategoryId: string | null
  designationId: string | null
  locIds: string[]
  /** See RoleInput.amenityIds. */
  amenityIds?: string[]
  /** See RoleInput.outsourced. */
  outsourced?: OutsourcedInput | null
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
      departmentLabel:
        typeof (o.departmentLabel ?? o.department_label) === 'string'
          ? String(o.departmentLabel ?? o.department_label)
          : null,
      departmentId: sanitizeUuid(o.departmentId ?? o.department_id),
      ...(has('originalDepartmentId') || has('original_department_id')
        ? { originalDepartmentId: sanitizeUuid(o.originalDepartmentId ?? o.original_department_id) }
        : {}),
      jobCategoryId: sanitizeUuid(o.jobCategoryId ?? o.job_category_id),
      designationId: sanitizeUuid(o.designationId ?? o.designation_id),
      ...(o.keepDesignation === true || o.keep_designation === true ? { keepDesignation: true } : {}),
      locIds: toLocIds(o.locIds ?? o.loc_ids ?? o.propertyIds ?? o.property_ids),
      ...(o.outsourced !== undefined ? { outsourced: outsourcedInputSchema.nullable().parse(o.outsourced) } : {}),
      ...(has('amenityIds') || has('amenity_ids') ? { amenityIds: toLocIds(o.amenityIds ?? o.amenity_ids) } : {}),
    }
  })
}

/** First password of an employee added without one. */
export const DEFAULT_PASSWORD = 'Password@123'

/* ------------------------------------------------------------------ validation (all roles) */

const bad = (message: string) => new HttpError(400, message)

export interface ResolveRolesOptions {
  /**
   * Every Operational Staff and Admin role must have a designation. Set when the roles come from the
   * user form; left off when the server re-saves roles it read back (older rows may have none yet).
   */
  requireDesignation?: boolean
  /** Designations the person holds now: these stay allowed after being deactivated. */
  currentDesignationIds?: Iterable<string>
}

/**
 * Checks a person's full set of roles and resolves role ids, departments, job categories and
 * designations. Throws HttpError(400) on the first problem.
 */
export async function resolveRoles(inputs: RoleInput[], options: ResolveRolesOptions = {}): Promise<ResolvedRole[]> {
  const kept = new Set(options.currentDesignationIds || [])
  const designationIds = inputs.map((r) => r.designationId).filter((d): d is string => !!d)
  const designations = designationIds.length
    ? await Designation.findAll({
        where: { id: { [Op.in]: designationIds } },
        include: [{ model: Department, as: 'department', attributes: ['id', 'name', 'isActive'] }],
      })
    : []
  const designationById = new Map(
    designations.map((d) => [d.id, d as Designation & { department?: Department | null }]),
  )

  if (inputs.length === 0) throw bad('Add at least one role.')

  const codes = Array.from(new Set(inputs.map((r) => r.roleCode.toUpperCase())))
  const roles = await Role.findAll({ where: { code: { [Op.in]: codes } } })
  const roleByCode = new Map(roles.map((r) => [r.code.toUpperCase(), r]))

  if (inputs.length > 1 && inputs.some((r) => !isCombinableRoleCode(r.roleCode))) {
    const upper = inputs.map((r) => r.roleCode.toUpperCase())
    const admins = upper.filter((c) => c === ADMIN_ROLE_CODE).length
    const medical = upper.filter((c) => MEDICAL_ADMIN_ROLE_CODES.includes(c)).length
    if (admins > 0 && admins + medical === upper.length && medical <= 1) {
      // Several Admin roles (each with its own department and name), plus at most one Doctor or Nurse.
    } else if (admins > 0 && medical > 1) {
      throw bad('An Admin can also hold only one Doctor or Nurse role.')
    } else if (admins > 0) {
      throw bad('Admin roles can be combined only with each other and one Doctor or Nurse role.')
    } else {
      throw bad('Only Operational Staff roles can be combined, and a Doctor or Nurse can also be an Admin.')
    }
  }

  const resolved: ResolvedRole[] = []
  const seenNames = new Set<string>()
  for (const input of inputs) {
    const code = input.roleCode.toUpperCase()
    if (!code) throw bad('Choose a role.')
    if (RETIRED_ROLE_CODES.includes(code)) throw bad(retiredRoleMessage(code))
    const role = roleByCode.get(code)
    if (!role) throw bad(`Unknown role: ${input.roleCode}`)

    // Role and department names: copied from the designation (and, for an Admin, its department).
    // Without a designation (older rows re-saved by the server) the names already stored stay.
    let roleName: string | null = null
    let departmentLabel: string | null = null
    let designationId: string | null = null
    if (DESIGNATION_ROLE_CODES.includes(code)) {
      roleName = (input.roleName || '').trim().replace(/\s+/g, ' ').slice(0, ROLE_NAME_MAX) || null
      if (DEPARTMENT_LABEL_ROLE_CODES.includes(code)) {
        departmentLabel =
          (input.departmentLabel || '').trim().replace(/\s+/g, ' ').slice(0, DEPARTMENT_LABEL_MAX) || null
      }
    }

    const check = await validateAndSanitizeRoleDeptJobCat(code, input.departmentId, input.jobCategoryId)
    if (!check.valid) throw bad(check.error || 'Invalid department or job category.')

    if (DESIGNATION_ROLE_CODES.includes(code)) {
      const what = code === ADMIN_ROLE_CODE ? 'Admin role' : `role in ${role.name}`
      if (input.designationId) {
        const d = designationById.get(input.designationId)
        if (!d) throw bad('The chosen designation does not exist.')
        // Roles the server re-saves as they are keep their designation even if it was switched off.
        const isKept = kept.has(d.id) || !options.requireDesignation
        if (!isKept && d.isActive === false)
          throw bad(`The designation ${d.name} is no longer used. Choose another one.`)
        if (!isKept && d.department?.isActive === false) {
          throw bad(`The department ${d.department.name} is no longer active. Choose another one.`)
        }
        if (code === ADMIN_ROLE_CODE) {
          departmentLabel = d.department?.name || departmentLabel
        } else if (d.departmentId !== check.cleanDeptId) {
          throw bad(`${d.name} is not a designation of the chosen department. Choose one of its designations.`)
        }
        designationId = d.id
        roleName = d.name
      } else if (options.requireDesignation && !input.keepDesignation) {
        throw bad(
          code === ADMIN_ROLE_CODE
            ? 'Choose a department and designation for each Admin role.'
            : `Choose a designation for each ${what}.`,
        )
      }
      if (code === ADMIN_ROLE_CODE) {
        // Two Admin roles with the same designation would read as one role.
        const key = `${(departmentLabel || '').toLowerCase()}|${(roleName || '').toLowerCase()}`
        if (seenNames.has(key)) {
          throw bad(
            `Two Admin roles have the designation "${roleName || 'Admin'}". Combine their properties into one role.`,
          )
        }
        seenNames.add(key)
      }
    }
    if (isCombinableRoleCode(code) && !check.cleanDeptId && inputs.length > 1) {
      throw bad(`Choose a department for the role "${roleName || role.name}".`)
    }
    if (input.locIds.length === 0) {
      throw bad(`Choose at least one property for the role "${roleName || role.name}".`)
    }

    resolved.push({
      roleId: role.id,
      roleCode: code,
      roleName,
      departmentLabel,
      departmentId: check.cleanDeptId,
      sourceDepartmentId:
        input.originalDepartmentId !== undefined ? (input.originalDepartmentId ?? null) : check.cleanDeptId,
      jobCategoryId: check.cleanJobCatId,
      designationId,
      locIds: input.locIds,
      ...(input.amenityIds !== undefined ? { amenityIds: input.amenityIds } : {}),
      ...(input.outsourced !== undefined ? { outsourced: input.outsourced } : {}),
    })
  }

  const depts = resolved.map((r) => r.departmentId).filter((d): d is string => !!d)
  if (new Set(depts).size !== depts.length) {
    const names = await departmentNames(depts)
    const dup = depts.find((d, i) => depts.indexOf(d) !== i)!
    throw bad(`The ${names.get(dup) || 'same'} department is used by two roles. Each role needs its own department.`)
  }
  // One role per workflow: two departments of the same flow would give the same screens twice.
  if (depts.length > 1) {
    const rows = await Department.findAll({
      where: { id: { [Op.in]: depts } },
      attributes: ['id', 'code', 'flowCode', 'name'],
    })
    const seenFlow = new Map<string, string>()
    for (const d of rows) {
      const flow = flowOf(d)
      if (!flow) continue
      const other = seenFlow.get(flow)
      if (other !== undefined) {
        throw bad(
          `${other} and ${d.name} both use the ${DEPARTMENT_FLOWS[flow]} workflow. A person can have one role per workflow.`,
        )
      }
      seenFlow.set(flow, d.name)
    }
  }
  // Admin roles have no department: their rows are matched by property instead.
  const sources = resolved.filter((r) => r.roleCode !== ADMIN_ROLE_CODE).map((r) => r.sourceDepartmentId ?? '')
  if (new Set(sources).size !== sources.length) throw bad('Two roles were sent for the same existing role.')
  // Permissions are per property, so a property belongs to one of a person's Admin roles only.
  const adminLoc = new Map<string, string>()
  for (const r of resolved.filter((x) => x.roleCode === ADMIN_ROLE_CODE)) {
    for (const locId of r.locIds) {
      const other = adminLoc.get(locId)
      if (other !== undefined) {
        const names = await Property.findByPk(locId, { attributes: ['property_name'] })
        throw bad(
          `${names?.property_name || 'A property'} is in two Admin roles ("${other}" and "${r.roleName || 'Admin'}"). Each property can be in one Admin role only.`,
        )
      }
      adminLoc.set(locId, r.roleName || 'Admin')
    }
  }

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
  departmentLabel: string | null
  departmentId: string | null
  department: { id: string; code: string; name: string; flowCode: string | null } | null
  jobCategoryId: string | null
  jobCategory: { id: string; code: string | null; name: string } | null
  designationId: string | null
  /** The designation and its department (an Admin's department is the designation's). */
  designation: { id: string; name: string; departmentId: string; isActive: boolean } | null
  locIds: string[]
  /** locId → the user_locations row id of this role there. */
  userLocationIds: Record<string, string>
  locations: Array<{ locId: string; userLocationId: string; name: string | null }>
  /** Amenities Staff: the property amenities the role looks after (only when the rows include them). */
  amenityIds?: string[]
  amenities?: Array<{ propertyAmenityId: string; locId: string; name: string | null }>
}

type RowLike = {
  id: string
  locId: string
  roleId?: string | null
  roleName?: string | null
  departmentLabel?: string | null
  departmentId?: string | null
  jobCategoryId?: string | null
  designationId?: string | null
  createdAt?: Date | string | null
  role?: { code?: string | null; name?: string | null } | null
  department?: { id: string; code: string; name: string; flowCode?: string | null } | null
  jobCategory?: { id: string; code?: string | null; name: string } | null
  designation?: { id: string; name: string; departmentId: string; isActive?: boolean | null } | null
  property?: { property_name?: string | null } | null
  /** Included by the web staff screens (staff_amenity_assignments of this row). */
  amenityAssignments?: Array<{
    propertyAmenityId: string
    propertyAmenity?: { amenity?: { name?: string | null } | null } | null
  }> | null
}

/**
 * Groups rows into roles: Operational Staff first, then the rest in the order they were added.
 * Pass active, non-deleted rows.
 */
export function groupUserRoles(rows: RowLike[]): UserRoleSummary[] {
  const groups = new Map<string, RowLike[]>()
  for (const row of rows) {
    // Roles without a department (Admin) are told apart by their name and department name.
    const key = row.departmentId || `none:${row.roleId || ''}:${row.roleName || ''}:${row.departmentLabel || ''}`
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
        departmentLabel: head.departmentLabel ?? null,
        departmentId: head.departmentId ?? null,
        department: head.department
          ? {
              id: head.department.id,
              code: head.department.code,
              name: head.department.name,
              flowCode: flowOf(head.department),
            }
          : null,
        jobCategoryId: head.jobCategoryId ?? null,
        jobCategory: head.jobCategory
          ? { id: head.jobCategory.id, code: head.jobCategory.code ?? null, name: head.jobCategory.name }
          : null,
        designationId: head.designationId ?? null,
        designation: head.designation
          ? {
              id: head.designation.id,
              name: head.designation.name,
              departmentId: head.designation.departmentId,
              isActive: head.designation.isActive !== false,
            }
          : null,
        locIds: sorted.map((r) => r.locId),
        userLocationIds: Object.fromEntries(sorted.map((r) => [r.locId, r.id])),
        locations: sorted.map((r) => ({
          locId: r.locId,
          userLocationId: r.id,
          name: r.property?.property_name ?? null,
        })),
        ...(sorted.some((r) => Array.isArray(r.amenityAssignments))
          ? (() => {
              const amenities = sorted.flatMap((r) =>
                (r.amenityAssignments || []).map((a) => ({
                  propertyAmenityId: a.propertyAmenityId,
                  locId: r.locId,
                  name: a.propertyAmenity?.amenity?.name ?? null,
                })),
              )
              return { amenityIds: amenities.map((a) => a.propertyAmenityId), amenities }
            })()
          : {}),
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
    departmentLabel: r.departmentLabel,
    departmentId: r.departmentId,
    originalDepartmentId: r.departmentId,
    jobCategoryId: r.jobCategoryId,
    designationId: r.designationId,
    locIds: r.locIds,
  }))
}

/** Designations a person holds now (kept allowed even after being deactivated). */
export async function currentDesignationIds(userId: string, transaction?: Transaction): Promise<string[]> {
  const rows = await UserLocation.findAll({
    where: { userId, isDeleted: false, designationId: { [Op.ne]: null } },
    attributes: ['designationId'],
    ...(transaction ? { transaction } : {}),
  })
  return [...new Set(rows.map((r) => r.designationId!))]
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
  const hadNoLogin = await isOutsourcedOnly(userId, transaction)
  const existing = await UserLocation.findAll({ where: { userId }, transaction, lock: transaction.LOCK.UPDATE })
  const byKey = new Map(existing.map((r) => [keyOf(r.locId, r.departmentId), r]))
  // Rows are updated in place below.
  const departmentBefore = new Map(existing.map((r) => [r.id, r.departmentId]))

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
      departmentLabel: role.departmentLabel,
      departmentId: role.departmentId,
      jobCategoryId: role.jobCategoryId,
      designationId: role.designationId,
      isActive: true,
      isDeleted: false,
    }
    if (row) {
      const changed =
        row.roleId !== values.roleId ||
        (row.roleName ?? null) !== values.roleName ||
        (row.departmentLabel ?? null) !== values.departmentLabel ||
        (row.departmentId ?? null) !== values.departmentId ||
        moving.some((m) => m.row === row) ||
        (row.jobCategoryId ?? null) !== values.jobCategoryId ||
        (row.designationId ?? null) !== values.designationId ||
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
        {
          userId,
          locId,
          companyId,
          ...values,
          // Reports to is per role: a new role starts "Not reporting" (rows that stay keep theirs).
          reportingToId: null,
          createdBy: operatingUserId,
          updatedBy: operatingUserId,
        },
        { transaction },
      )
      created++
    }
  }

  // Admin permissions belong to the admin role: drop them where it was removed.
  const adminRole = await Role.findOne({ where: { code: ADMIN_ROLE_CODE }, attributes: ['id'], transaction })
  if (adminRole) {
    const adminBefore = new Set(existing.filter((r) => r.roleId === adminRole.id).map((r) => r.locId))
    const adminAfter = new Set(roles.filter((r) => r.roleId === adminRole.id).flatMap((r) => r.locIds))
    const lost = [...adminBefore].filter((locId) => !adminAfter.has(locId))
    if (lost.length > 0) {
      await UserLocationPermission.destroy({ where: { userId, locationId: { [Op.in]: lost } }, transaction })
    }
  }

  // Amenities Staff: the amenities each role looks after (cleared with the role or property).
  await syncStaffAmenities({ userId, roles, operatingUserId, transaction })

  // R&M and Concierge: which roles are outsourced.
  const heldBefore = new Map<string, string[]>()
  for (const row of existing) {
    const departmentId = departmentBefore.get(row.id)
    if (departmentId) heldBefore.set(departmentId, [...(heldBefore.get(departmentId) || []), row.locId])
  }
  await syncOutsourcedVendors({ userId, roles, heldBefore, operatingUserId, transaction })
  // Now also in-house: they log in from here on, with the usual first password when none was set.
  if (hadNoLogin && !(await isOutsourcedOnly(userId, transaction))) {
    await User.update(
      { passwordHash: await bcrypt.hash(DEFAULT_PASSWORD, 10) },
      { where: { id: userId, passwordHash: null }, transaction },
    )
  }

  await assertRoleRowsConsistent(userId, transaction)
  return { created, updated, deleted: toDelete.length }
}

/**
 * Invariants of a person's rows: one set of role values per department.
 * Throws (rolling the transaction back) when broken.
 */
export async function assertRoleRowsConsistent(userId: string, transaction?: Transaction): Promise<void> {
  const rows = await UserLocation.findAll({
    where: { userId, isDeleted: false },
    include: [{ model: Role, as: 'role', attributes: ['code'] }],
    ...(transaction ? { transaction } : {}),
  })
  const byDept = new Map<string, string>()
  for (const r of rows as Array<UserLocation & { role?: Role | null }>) {
    if (!r.departmentId) continue
    const sig = `${r.roleId}|${r.roleName ?? ''}|${r.jobCategoryId ?? ''}|${r.designationId ?? ''}`
    const prev = byDept.get(r.departmentId)
    if (prev !== undefined && prev !== sig) {
      throw new Error(`Inconsistent role rows for user ${userId} in department ${r.departmentId}`)
    }
    byDept.set(r.departmentId, sig)
  }
}
