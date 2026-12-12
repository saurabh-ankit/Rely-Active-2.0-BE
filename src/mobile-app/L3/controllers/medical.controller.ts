import { HttpError } from '../../../middlewares/error/http-error.js'
import { familyMemberOf } from '../../../utils/clinicalSubject.util.js'
import type { Request, Response } from 'express'
import { Op, Sequelize, type WhereOptions } from 'sequelize'
import sequelize from '../../../config/db/index.js'
import type { AuthenticatedRequest } from '../../../middlewares/authenticate.js'
import { ShiftEmployeeDateStatus } from '../../../enums/roster.enum.js'
import { resolveResidentCareRole, type ResidentCareRole } from '../../../utils/residentCareRole.util.js'
import {
  CareTask,
  CareTaskAssignment,
  Package,
  PackageSubscription,
  PackageSubscriptionFeature,
  Property,
  PropertyBlock,
  PropertyFloor,
  PropertyUnit,
  Resident,
  ResidentCareTaskCompletion,
  ResidentCareTeam,
  ResidentFamilyMember,
  Shift,
  ShiftAssignment,
  ShiftDate,
  SubscriptionStatus,
  User,
  UserDetail,
} from '../../../models/index.js'
import { AuthorizationService } from '../../../services/authorization.service.js'
import { completeCareTask } from '../../../web-app/controllers/careTaskAssignment.controller.js'
import {
  assertNurseCanAct,
  careTaskAvailability,
  loadAvailability,
  residentAvailability,
} from '../../../services/residentAvailability.service.js'
import { activePropertyOf } from '../../../utils/staffLocation.util.js'

export interface EmployeeShiftScope {
  shiftAssignmentId: string
  shiftId: string
  shiftName: string
  locationId: string
  slotTimeRange: string | null
  startTime: string
  endTime: string
  startMinutes: number
  endMinutes: number
  blockId: string | null
  floorId: string | null
  unitId: string | null
  areaId: string | null
}

/**
 * Returns today's date in YYYY-MM-DD format using local time.
 */
export function getTodayDateStr(): string {
  const now = new Date()
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * Checks if the caller has Admin or SuperAdmin privileges.
 */
export async function isAdminOrSuperAdmin(authReq: AuthenticatedRequest): Promise<boolean> {
  if (!authReq.user?.id) return false

  // Roles decide access, never the email: super admins can now be created with any email, and an
  // email such as admin@... or superadmin2@... must not grant admin rights by itself.

  // 2. Check roles array from JWT token
  const tokenRoles = (authReq.user.roles || []).map((r) => String(r).toUpperCase().trim())
  const adminRoleNames = ['SUPER_ADMIN', 'SUPERADMIN', 'ADMIN', 'PROPERTY_ADMIN', 'COMPANY_ADMIN']
  if (tokenRoles.some((r) => adminRoleNames.includes(r))) {
    return true
  }

  // 3. Fallback to DB check via AuthorizationService
  try {
    const authCtx = await AuthorizationService.getUserAuthorizationContext(authReq.user.id)
    if (authCtx.isSuperAdmin) return true
    const ctxRoles = (authCtx.roles || []).map((r) => String(r).toUpperCase().trim())
    if (ctxRoles.some((r) => adminRoleNames.includes(r))) {
      return true
    }
  } catch {
    // ignore error
  }

  return false
}

/**
 * Exact people on a Doctor's or Nurse's care team: the resident (`familyMemberId` null) or one
 * family member of their household. Only people who live in the flat are returned.
 */
export async function getStaffCareTeamSubjects(
  userId: string,
  role?: ResidentCareRole,
  /** Only people at this property (the staff app's active property). */
  locId?: string | null,
): Promise<Array<{ residentId: string; familyMemberId: string | null }>> {
  const rows = await ResidentCareTeam.findAll({
    where: { userId, isActive: true, isDeleted: false, ...(role ? { role } : {}) },
    attributes: ['residentId', 'familyMemberId'],
    include: [
      {
        model: Resident,
        as: 'resident',
        attributes: ['id', 'isResiding'],
        where: { isDeleted: false, ...(locId ? { locId } : {}) },
        required: true,
      },
      {
        model: ResidentFamilyMember,
        as: 'familyMember',
        attributes: ['id', 'isResiding', 'isDeleted'],
        required: false,
      },
    ],
  })
  return rows
    .filter((r) =>
      r.familyMemberId
        ? !!r.familyMember && !r.familyMember.isDeleted && r.familyMember.isResiding !== false
        : !!r.resident?.isResiding,
    )
    .map((r) => ({ residentId: r.residentId, familyMemberId: r.familyMemberId ?? null }))
}

/**
 * Resolves active resident IDs assigned to a Doctor or Nurse via ResidentCareTeam.
 * These are households; use getStaffCareTeamSubjects for the exact people.
 */
export async function getStaffCareTeamResidentIds(
  userId: string,
  role?: ResidentCareRole,
  /** Only people at this property (the staff app's active property). */
  locId?: string | null,
): Promise<string[]> {
  const where: WhereOptions = {
    userId,
    isActive: true,
    isDeleted: false,
    ...(role ? { role } : {}),
  }

  const rows = await ResidentCareTeam.findAll({
    where,
    attributes: ['residentId'],
    include: [
      {
        model: Resident,
        as: 'resident',
        attributes: ['id'],
        where: { isResiding: true, isDeleted: false, ...(locId ? { locId } : {}) },
        required: true,
      },
    ],
  })

  return [...new Set(rows.map((r) => r.residentId).filter(Boolean))]
}

/**
 * Resolves active shifts for an employee on a given date (YYYY-MM-DD).
 * Checks both direct ShiftAssignment and covered ShiftDate records.
 */
export async function getEmployeeActiveShifts(
  employeeId: string,
  dateStr: string,
  locationId?: string | null,
): Promise<EmployeeShiftScope[]> {
  const directWhere: WhereOptions = {
    employeeId,
    isActive: true,
    isDeleted: false,
    startDate: { [Op.lte]: dateStr },
    endDate: { [Op.gte]: dateStr },
  }
  if (locationId) {
    directWhere.locationId = locationId
  }

  const directAssignments = await ShiftAssignment.findAll({
    where: directWhere,
    include: [
      {
        model: Shift,
        as: 'shift',
        where: { isDeleted: false, isActive: true },
        required: true,
      },
      {
        model: ShiftDate,
        as: 'dates',
        where: { date: dateStr, isDeleted: false },
        required: false,
      },
    ],
  })

  const coveredShiftDates = await ShiftDate.findAll({
    where: {
      coveredByEmployeeId: employeeId,
      date: dateStr,
      isDeleted: false,
      isActive: true,
      ...(locationId ? { locationId } : {}),
    },
    include: [
      {
        model: ShiftAssignment,
        as: 'shiftAssignment',
        where: { isDeleted: false, isActive: true },
        include: [
          {
            model: Shift,
            as: 'shift',
            where: { isDeleted: false, isActive: true },
            required: true,
          },
        ],
      },
    ],
  })

  const activeScopes: EmployeeShiftScope[] = []

  for (const a of directAssignments) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const json = typeof a.toJSON === 'function' ? a.toJSON() : (a as any)
    const shiftDates = (json.dates || []) as Array<{ status?: string; isDeleted?: boolean }>
    const targetShiftDate = shiftDates[0]

    // If day_off or absent, skip
    if (targetShiftDate) {
      if (
        targetShiftDate.status === ShiftEmployeeDateStatus.DAY_OFF ||
        targetShiftDate.status === ShiftEmployeeDateStatus.ABSENT ||
        targetShiftDate.isDeleted
      ) {
        continue
      }
    } else {
      // Check working days if no ShiftDate row exists
      if (!a.isWorkingOn(dateStr)) {
        continue
      }
    }

    const shiftObj = json.shift
    if (!shiftObj) continue

    const startTime = shiftObj.startTime || '00:00'
    const endTime = shiftObj.endTime || '23:59'
    const startMinutes = timeToMinutes(startTime)
    const endMinutes = timeToMinutes(endTime)

    activeScopes.push({
      shiftAssignmentId: json.id,
      shiftId: shiftObj.id,
      shiftName: shiftObj.name || '',
      locationId: json.locationId,
      slotTimeRange: json.slotTimeRange || null,
      startTime,
      endTime,
      startMinutes,
      endMinutes,
      blockId: json.blockId || null,
      floorId: json.floorId || null,
      unitId: json.unitId || null,
      areaId: json.areaId || null,
    })
  }

  for (const csd of coveredShiftDates) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const json = typeof csd.toJSON === 'function' ? csd.toJSON() : (csd as any)
    const assignment = json.shiftAssignment
    if (!assignment) continue
    const shiftObj = assignment.shift
    if (!shiftObj) continue

    const startTime = shiftObj.startTime || '00:00'
    const endTime = shiftObj.endTime || '23:59'
    const startMinutes = timeToMinutes(startTime)
    const endMinutes = timeToMinutes(endTime)

    activeScopes.push({
      shiftAssignmentId: assignment.id,
      shiftId: shiftObj.id,
      shiftName: shiftObj.name || '',
      locationId: assignment.locationId,
      slotTimeRange: assignment.slotTimeRange || null,
      startTime,
      endTime,
      startMinutes,
      endMinutes,
      blockId: assignment.blockId || null,
      floorId: assignment.floorId || null,
      unitId: assignment.unitId || null,
      areaId: json.areaId || assignment.areaId || null,
    })
  }

  return activeScopes
}

export const NOT_ROSTERED_MESSAGE = "You're not rostered today"

/** Care team role whose care tasks a staff member works on in the L3 app: CAREGIVER or NURSE. */
export type CareTaskStaffRole = 'NURSE' | 'CAREGIVER'

export async function careTaskStaffRole(
  staffId: string,
  locationId: string | null | undefined,
): Promise<CareTaskStaffRole> {
  if (!locationId || locationId === 'all' || locationId === 'global') return 'NURSE'
  return (await resolveResidentCareRole(staffId, locationId)) === 'CAREGIVER' ? 'CAREGIVER' : 'NURSE'
}

/** True when the staff member works as a Caregiver (not a Nurse or Doctor) at this property. */
export async function isCaregiverAt(staffId: string, locationId: string | null | undefined): Promise<boolean> {
  return (await careTaskStaffRole(staffId, locationId)) === 'CAREGIVER'
}

/** Message shown when a Nurse or Caregiver has no residents on their care team. */
export const emptyCareTeamMessage = (role: CareTaskStaffRole) =>
  role === 'CAREGIVER' ? 'No residents assigned to caregiver care team' : 'No residents assigned to nurse care team'

/**
 * Nurses and in-house doctors see their care team only on days they are rostered (not on a day off
 * or absent); callers then narrow to the roster's tower / floor / flat with shiftScopeWhere /
 * doesResidentMatchShiftScope. Returns null when access is fine, or the message to show.
 * Visiting doctors (and other staff) have no roster requirement.
 */
export async function rosterGateMessage(
  staffId: string,
  locationId: string | null | undefined,
  dateStr: string,
): Promise<string | null> {
  if (!locationId || locationId === 'all' || locationId === 'global') return null
  const careRole = await resolveResidentCareRole(staffId, locationId)
  if (!careRole) return null
  const shifts = await getEmployeeActiveShifts(staffId, dateStr, locationId)
  return shifts.length > 0 ? null : NOT_ROSTERED_MESSAGE
}

/**
 * Resident `where` for the towers / floors / flats of the given shifts (OR of them), or null when
 * none of the shifts is limited to a place.
 */
export function shiftScopeWhere(shifts: EmployeeShiftScope[]): WhereOptions | null {
  const ors: WhereOptions[] = []
  for (const shift of shifts) {
    if (shift.unitId) {
      ors.push({ unitId: shift.unitId })
    } else if (shift.floorId) {
      ors.push(
        Sequelize.literal(
          `EXISTS (SELECT 1 FROM property_units pu WHERE pu.id = Resident.unitId AND pu.floorId = ${sequelize.escape(shift.floorId)})`,
        ),
      )
    } else if (shift.blockId) {
      ors.push(
        Sequelize.literal(
          `EXISTS (SELECT 1 FROM property_units pu JOIN property_floors pf ON pf.id = pu.floorId WHERE pu.id = Resident.unitId AND pf.blockId = ${sequelize.escape(shift.blockId)})`,
        ),
      )
    } else {
      // A shift without a place covers the whole property.
      return null
    }
  }
  return ors.length ? { [Op.or]: ors } : null
}

/**
 * Checks if a scheduled task time falls within the shift start and end window.
 */
export function isTimeInShiftWindow(taskTimeStr: string | null | undefined, startMin: number, endMin: number): boolean {
  if (!taskTimeStr) return true
  const taskMin = timeToMinutes(taskTimeStr)
  if (endMin >= startMin) {
    return taskMin >= startMin && taskMin <= endMin
  } else {
    // Overnight shift crossing midnight (e.g. 22:00 to 06:00)
    return taskMin >= startMin || taskMin <= endMin
  }
}

/**
 * Checks if a resident's unit, floor, or block matches the geographic scope of a shift.
 */
export function doesResidentMatchShiftScope(
  resident:
    | {
        unitId?: string | null
        unit?: {
          id?: string | null
          floorId?: string | null
          floor?: {
            id?: string | null
            blockId?: string | null
            block?: {
              id?: string | null
            } | null
          } | null
        } | null
      }
    | null
    | undefined,
  shift: EmployeeShiftScope,
): boolean {
  if (!resident) return false

  // If shift specifies a unit
  if (shift.unitId) {
    return resident.unitId === shift.unitId || resident.unit?.id === shift.unitId
  }

  // If shift specifies a floor
  if (shift.floorId) {
    return resident.unit?.floorId === shift.floorId || resident.unit?.floor?.id === shift.floorId
  }

  // If shift specifies a block
  if (shift.blockId) {
    return resident.unit?.floor?.blockId === shift.blockId || resident.unit?.floor?.block?.id === shift.blockId
  }

  // If no unit/floor/block restriction (e.g. area-wide or entire location)
  return true
}

/**
 * The property this staff-app request works on: the app's active property, sent as the
 * x-location-id header and checked in `authenticate` (see utils/staffLocation).
 */
export async function resolveUserLocationId(req: AuthenticatedRequest): Promise<string | null> {
  return activePropertyOf(req)
}

/**
 * Helper to convert time strings (e.g. "08:00 AM", "12:30 PM") to minutes from midnight
 */
export function timeToMinutes(t?: string | null): number {
  if (!t) return 0
  const m = t.match(/(\d{1,2}):(\d{2})\s*(AM|PM)?/i)
  if (!m || !m[1] || !m[2]) return 0
  let hrs = parseInt(m[1], 10)
  const mins = parseInt(m[2], 10)
  const mer = m[3]?.toUpperCase()
  if (mer === 'PM' && hrs < 12) hrs += 12
  if (mer === 'AM' && hrs === 12) hrs = 0
  return hrs * 60 + mins
}

/**
 * Format a time string safely to standard AM/PM format
 */
function formatTime12h(timeStr?: string | null): string {
  if (!timeStr) return '10:00 AM'
  const trimmed = timeStr.trim()
  if (/^(0?[1-9]|1[0-2]):[0-5][0-9]\s*(AM|PM)$/i.test(trimmed)) {
    return trimmed.toUpperCase()
  }
  const match = trimmed.match(/^(\d{1,2}):(\d{2})$/)
  if (!match || !match[1] || !match[2]) return trimmed
  let hours = parseInt(match[1], 10)
  const minutes = match[2]
  const meridiem = hours >= 12 ? 'PM' : 'AM'
  hours = hours % 12 || 12
  return `${String(hours).padStart(2, '0')}:${minutes} ${meridiem}`
}

// ══════════════════════════════════════════════════════════════════════════════
// NURSE CARE TASK HANDLERS
// ══════════════════════════════════════════════════════════════════════════════

/**
 * A Caregiver may complete a care task only for someone on their care team, and only on a day they
 * are rostered. Nurses keep their existing rules; admins are not limited.
 */
async function assertCaregiverCanComplete(
  req: AuthenticatedRequest,
  assignment: { residentId: string; familyMemberId?: string | null },
): Promise<void> {
  const staffId = req.user!.id
  const locationId = await resolveUserLocationId(req)
  if (!(await isCaregiverAt(staffId, locationId))) return
  if (await isAdminOrSuperAdmin(req)) return
  const subjects = await getStaffCareTeamSubjects(staffId, 'CAREGIVER', locationId)
  const familyMemberId = assignment.familyMemberId ?? null
  if (!subjects.some((s) => s.residentId === assignment.residentId && s.familyMemberId === familyMemberId)) {
    throw new HttpError(403, 'This resident is not on your care team')
  }
  const shifts = await getEmployeeActiveShifts(staffId, getTodayDateStr(), locationId)
  if (shifts.length === 0) throw new HttpError(403, NOT_ROSTERED_MESSAGE)
}

/**
 * POST /api/v1/mobile/l3/medical/care-tasks/:id/complete
 * Complete a care task assignment for the nurse or caregiver.
 */
export async function completeNurseCareTask(req: Request, res: Response): Promise<void> {
  try {
    const assignmentId = req.params.id || req.body?.id || req.body?.assignmentId
    if (!assignmentId) {
      res.status(400).json({
        success: false,
        message: 'Care task assignment ID is required.',
      })
      return
    }

    req.params.id = String(assignmentId)
    if (!req.body) req.body = {}
    req.body.assignmentId = assignmentId

    const authReq = req as AuthenticatedRequest
    if (authReq.user?.id) {
      req.body.nurseId = authReq.user.id
    }

    const assignment = await CareTaskAssignment.findByPk(String(assignmentId), {
      attributes: ['id', 'residentId', 'familyMemberId'],
    })
    if (assignment?.residentId && authReq.user?.id) await assertCaregiverCanComplete(authReq, assignment)
    if (assignment?.residentId) await assertNurseCanAct(assignment)

    // Delegate to completeCareTask handler from careTaskAssignment.controller
    await completeCareTask(req, res)
  } catch (error) {
    if (error instanceof HttpError) {
      res.status(error.status).json({ success: false, message: error.message })
      return
    }
    console.error('Error completing nurse care task:', error)
    res.status(500).json({
      success: false,
      message: 'Failed to complete care task',
      error: error instanceof Error ? error.message : 'Unknown error',
    })
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// DOCTOR CARE TASK & RESIDENT HANDLERS
// ══════════════════════════════════════════════════════════════════════════════

/**
 * Lists residents on the given staff member's care team (role DOCTOR or NURSE),
 * narrowed to the staff member's shift scope for the target date when a shift exists.
 * Admins see all residing residents of the location.
 */
async function listCareTeamResidents(req: Request, res: Response, role: ResidentCareRole): Promise<void> {
  try {
    const authReq = req as AuthenticatedRequest
    const locId = await resolveUserLocationId(authReq)
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : ''
    const isAdmin = await isAdminOrSuperAdmin(authReq)

    const andConditions: WhereOptions[] = [{ isDeleted: false }, { isResiding: true }]

    if (locId && locId !== 'all' && locId !== 'global') {
      andConditions.push({ locId })
    }

    // Exact people on the staff member's care team (null = admin: everyone who lives here).
    let careTeamSubjectKeys: Set<string> | null = null

    if (!isAdmin) {
      // Caregivers always see their own care team.
      const staffIdParam = role === 'NURSE' ? req.query.nurseId : role === 'DOCTOR' ? req.query.doctorId : undefined
      const targetStaffId = (staffIdParam as string) || authReq.user?.id || null
      if (targetStaffId) {
        careTeamSubjectKeys = new Set(
          (await getStaffCareTeamSubjects(targetStaffId, role, locId)).map(
            (s) => `${s.residentId}:${s.familyMemberId ?? ''}`,
          ),
        )
        // 1. Resident Care Team Filter
        const careTeamResidentIds = await getStaffCareTeamResidentIds(targetStaffId, role, locId)
        if (careTeamResidentIds.length === 0) {
          res.status(200).json({
            success: true,
            message: 'Location residents fetched successfully',
            data: [],
            pagination: {
              page: 1,
              limit: 10,
              total: 0,
              totalPages: 1,
              hasNextPage: false,
              hasPrevPage: false,
            },
            total: 0,
            locationId: locId,
          })
          return
        }

        andConditions.push({ id: { [Op.in]: careTeamResidentIds } })

        // 2. Roster: nurses and in-house doctors see their care team only on rostered days, and only
        //    the people living in the roster's tower / floor / flat.
        const targetDateStr =
          typeof req.query.targetDate === 'string' && req.query.targetDate ? req.query.targetDate : getTodayDateStr()
        const notRostered = await rosterGateMessage(targetStaffId, locId, targetDateStr)
        if (notRostered) {
          res.status(200).json({
            success: true,
            message: notRostered,
            notRostered: true,
            data: [],
            pagination: { page: 1, limit: 10, total: 0, totalPages: 1, hasNextPage: false, hasPrevPage: false },
            total: 0,
            locationId: locId,
          })
          return
        }
        const scope = shiftScopeWhere(await getEmployeeActiveShifts(targetStaffId, targetDateStr, locId))
        if (scope) andConditions.push(scope)
      }
    }

    if (search) {
      const escaped = sequelize.escape(`%${search}%`)
      andConditions.push({
        [Op.or]: [
          { firstName: { [Op.like]: `%${search}%` } },
          { lastName: { [Op.like]: `%${search}%` } },
          { phone: { [Op.like]: `%${search}%` } },
          { email: { [Op.like]: `%${search}%` } },
          Sequelize.literal(
            `EXISTS (SELECT 1 FROM property_units pu WHERE pu.id = Resident.unitId AND pu.unit_number LIKE ${escaped})`,
          ),
        ],
      })
    }

    const where = { [Op.and]: andConditions }
    const total = await Resident.count({ where })

    const isAll = req.query.limit === 'all' || req.query.all === 'true'
    const page = Math.max(1, parseInt(String(req.query.page || '1'), 10))
    const limit = isAll ? total || 10 : Math.max(1, Math.min(100, parseInt(String(req.query.limit || '10'), 10)))
    const totalPages = isAll ? 1 : Math.max(1, Math.ceil(total / limit))
    const safePage = isAll ? 1 : Math.min(page, totalPages)
    const offset = isAll ? 0 : (safePage - 1) * limit

    const residents = await Resident.findAll({
      where,
      include: [
        {
          model: Property,
          as: 'property',
          attributes: ['id', 'property_name', 'city', 'state'],
          required: false,
        },
        {
          model: PropertyUnit,
          as: 'unit',
          attributes: ['id', 'unit_number', 'unit_type', 'floorId'],
          include: [
            {
              model: PropertyFloor,
              as: 'floor',
              attributes: ['id', 'floor_number', 'floor_name', 'blockId', 'is_virtual'],
              include: [
                {
                  model: PropertyBlock,
                  as: 'block',
                  attributes: ['id', 'block_name'],
                  required: false,
                },
              ],
              required: false,
            },
          ],
          required: false,
        },
        {
          model: Package,
          as: 'carePackage',
          attributes: ['id', 'packageName', 'duration'],
          required: false,
        },
        {
          model: CareTaskAssignment,
          as: 'careTaskAssignments',
          where: { isDeleted: false, status: 'ACTIVE', isStopped: false },
          attributes: ['id', 'familyMemberId'],
          required: false,
        },
        {
          model: ResidentFamilyMember,
          as: 'familyMembers',
          where: { isDeleted: false },
          attributes: [
            'id',
            'firstName',
            'lastName',
            'relation',
            'gender',
            'dob',
            'phone',
            'bloodGroup',
            'photoUrl',
            'isResiding',
          ],
          required: false,
        },
      ],
      order: [
        ['firstName', 'ASC'],
        ['lastName', 'ASC'],
      ],
      ...(isAll ? {} : { limit, offset }),
      // Two hasMany includes with limit: keep the LIMIT on residents, not the joined rows.
      subQuery: !isAll,
    })

    const householdRows = residents.map((r) => {
      const unit = r.unit as
        | (PropertyUnit & {
            floor?: (PropertyFloor & { block?: PropertyBlock | null }) | null
          })
        | null
        | undefined

      const activeAssignments = (r.careTaskAssignments || []) as unknown as Array<{ id: string }>

      return {
        id: r.id,
        firstName: r.firstName,
        lastName: r.lastName || '',
        fullName: `${r.firstName} ${r.lastName || ''}`.trim(),
        gender: r.gender || null,
        dob: r.dob || null,
        phone: r.phone || null,
        email: r.email || null,
        emergencyContact: r.emergencyContact || null,
        bloodGroup: r.bloodGroup || null,
        photoUrl: r.photoUrl || null,
        moveInDate: r.moveInDate || null,
        locId: r.locId,
        property: r.property
          ? {
              id: r.property.id,
              name: r.property.property_name,
              city: r.property.city,
            }
          : null,
        unit: unit
          ? {
              id: unit.id,
              unitNumber: unit.unit_number,
              unitType: unit.unit_type,
              floorNumber: unit.floor?.floor_number ?? null,
              floorName: unit.floor?.floor_name ?? null,
              blockName: unit.floor?.block?.block_name ?? null,
            }
          : null,
        carePackage: r.carePackage
          ? {
              id: r.carePackage.id,
              name: r.carePackage.packageName,
              duration: r.carePackage.duration,
            }
          : null,
        activeTasksCount: activeAssignments.length,
      }
    })

    const availability = await loadAvailability(residents.map((r) => r.id))

    // One row per person: the resident, then each family member living in the flat. Care is per person,
    // so staff only see the people on their own care team. `id` stays the household's resident id;
    // `familyMemberId` says which family member a row is (null = the resident).
    const formattedResidents = householdRows.flatMap((row, index) => {
      const r = residents[index]!
      const tasks = (r.careTaskAssignments || []) as unknown as Array<{ id: string; familyMemberId: string | null }>
      const visible = (familyMemberId: string | null) =>
        !careTeamSubjectKeys || careTeamSubjectKeys.has(`${r.id}:${familyMemberId ?? ''}`)
      const people = []
      if (visible(null)) {
        people.push({
          ...row,
          availability: residentAvailability(availability, {
            residentId: r.id,
          }),
          familyMemberId: null,
          relation: null,
          activeTasksCount: tasks.filter((t) => !t.familyMemberId).length,
        })
      }
      for (const fm of r.familyMembers || []) {
        if (fm.isResiding === false || !visible(fm.id)) continue
        people.push({
          ...row,
          availability: residentAvailability(availability, {
            residentId: r.id,
            familyMemberId: fm.id,
          }),
          familyMemberId: fm.id,
          relation: fm.relation || null,
          householdName: row.fullName,
          firstName: fm.firstName,
          lastName: fm.lastName || '',
          fullName: `${fm.firstName} ${fm.lastName || ''}`.trim(),
          gender: fm.gender || null,
          dob: fm.dob || null,
          phone: fm.phone || null,
          email: null,
          bloodGroup: fm.bloodGroup || null,
          photoUrl: fm.photoUrl || null,
          carePackage: null,
          activeTasksCount: tasks.filter((t) => t.familyMemberId === fm.id).length,
        })
      }
      return people
    })

    // Pages are whole households, but each family member is their own row: with `limit=all` the
    // total is the number of people listed, so "3 residents" matches the 3 cards shown.
    const peopleTotal = isAll ? formattedResidents.length : total

    const paginationData = {
      page: safePage,
      limit: isAll ? formattedResidents.length : limit,
      total: peopleTotal,
      householdTotal: total,
      totalPages,
      hasNextPage: safePage < totalPages,
      hasPrevPage: safePage > 1,
    }

    res.status(200).json({
      success: true,
      message: 'Location residents fetched successfully',
      data: formattedResidents,
      pagination: paginationData,
      total: peopleTotal,
      locationId: locId,
    })
  } catch (error) {
    console.error(`Error fetching ${role.toLowerCase()} residents:`, error)
    const message = error instanceof Error ? error.message : 'Failed to fetch location residents'
    res.status(500).json({ success: false, message })
  }
}

/**
 * GET /api/v1/mobile/l3/medical/doctor/residents
 * Also alias: GET /api/v1/mobile/l3/medical/residents
 * Fetches residents assigned to the Doctor's property/location with basic details,
 * unit information, care package status, and count of active care tasks.
 */
export async function getDoctorResidents(req: Request, res: Response): Promise<void> {
  await listCareTeamResidents(req, res, 'DOCTOR')
}

/**
 * GET /api/v1/mobile/l3/medical/nurse/residents
 * Fetches residents on the logged-in Nurse's care team, narrowed to today's shift scope
 * when the nurse has a shift. Supports `search`, `page`, `limit` (or `limit=all`) and `targetDate`.
 */
export async function getNurseResidents(req: Request, res: Response): Promise<void> {
  await listCareTeamResidents(req, res, 'NURSE')
}

/**
 * GET /api/v1/mobile/l3/medical/caregiver/residents
 * Residents on the logged-in Caregiver's care team, on rostered days and inside today's shift scope
 * (same rules and response as /nurse/residents). Supports `search`, `page`, `limit` and `targetDate`.
 */
export async function getCaregiverResidents(req: Request, res: Response): Promise<void> {
  await listCareTeamResidents(req, res, 'CAREGIVER')
}

/**
 * GET /api/v1/mobile/l3/medical/doctor/residents/:id
 * Also alias: GET /api/v1/mobile/l3/medical/residents/:id
 * Returns complete resident profile, medical details, emergency contact,
 * unit and room data, family members, active package subscription,
 * and count of active care tasks.
 */
export async function getDoctorResidentDetails(req: Request, res: Response): Promise<void> {
  try {
    const { id } = req.params
    if (!id) {
      res.status(400).json({ success: false, message: 'Resident ID is required' })
      return
    }

    const resident = await Resident.findOne({
      where: { id, isDeleted: false, isResiding: true },
      include: [
        {
          model: Property,
          as: 'property',
          attributes: ['id', 'property_name', 'city', 'state'],
          required: false,
        },
        {
          model: PropertyUnit,
          as: 'unit',
          attributes: [
            'id',
            'unit_number',
            'unit_type',
            'carpet_area',
            'built_up_area',
            'super_built_up_area',
            'direction',
            'view_facing',
            'occupancyStatus',
            'floorId',
          ],
          include: [
            {
              model: PropertyFloor,
              as: 'floor',
              attributes: ['id', 'floor_number', 'floor_name', 'blockId', 'is_virtual'],
              include: [
                {
                  model: PropertyBlock,
                  as: 'block',
                  attributes: ['id', 'block_name'],
                  required: false,
                },
              ],
              required: false,
            },
          ],
          required: false,
        },
        {
          model: ResidentFamilyMember,
          as: 'familyMembers',
          where: { isDeleted: false },
          required: false,
        },
        {
          model: Package,
          as: 'carePackage',
          required: false,
        },
        {
          model: PackageSubscription,
          as: 'packageSubscriptions',
          where: { isDeleted: false, status: SubscriptionStatus.ACTIVE },
          required: false,
          include: [
            {
              model: PackageSubscriptionFeature,
              as: 'packageSubscriptionFeatures',
              required: false,
            },
          ],
        },
      ],
    })

    if (!resident) {
      res.status(404).json({ success: false, message: 'Resident not found' })
      return
    }

    const authReq = req as AuthenticatedRequest
    const isAdmin = await isAdminOrSuperAdmin(authReq)

    // `?familyMemberId=`: the profile of that family member of the household.
    const familyMemberId = familyMemberOf(res)
    const member = familyMemberId ? (resident.familyMembers || []).find((fm) => fm.id === familyMemberId) : null
    if (familyMemberId && !member) {
      res.status(404).json({ success: false, message: 'Family member not found in this household' })
      return
    }

    if (!isAdmin) {
      const targetStaffId = (req.query.doctorId as string) || (req.query.nurseId as string) || authReq.user?.id || null
      if (targetStaffId) {
        const subjects = await getStaffCareTeamSubjects(targetStaffId, undefined, activePropertyOf(authReq))
        const residentIdStr = String(id)
        if (!subjects.some((s) => s.residentId === residentIdStr && s.familyMemberId === familyMemberId)) {
          res.status(403).json({
            success: false,
            message: 'Resident is not assigned to your care team',
          })
          return
        }

        const targetDateStr =
          typeof req.query.targetDate === 'string' && req.query.targetDate ? req.query.targetDate : getTodayDateStr()
        const notRostered = await rosterGateMessage(targetStaffId, resident.locId, targetDateStr)
        if (notRostered) {
          res.status(403).json({ success: false, message: notRostered })
          return
        }
        const staffShifts = await getEmployeeActiveShifts(targetStaffId, targetDateStr, resident.locId)
        if (staffShifts.length > 0 && !staffShifts.some((s) => doesResidentMatchShiftScope(resident, s))) {
          res.status(403).json({ success: false, message: 'Resident is outside your assigned shift area for today' })
          return
        }
      }
    }

    const unit = resident.unit as
      | (PropertyUnit & {
          floor?: (PropertyFloor & { block?: PropertyBlock | null }) | null
        })
      | null
      | undefined

    const activeTasksCount = await CareTaskAssignment.count({
      where: {
        residentId: id,
        familyMemberId,
        isDeleted: false,
        status: 'ACTIVE',
        isStopped: false,
      },
    })

    const firstSub = resident.packageSubscriptions?.[0]

    const formattedResident = {
      id: resident.id,
      firstName: resident.firstName,
      lastName: resident.lastName || '',
      fullName: `${resident.firstName} ${resident.lastName || ''}`.trim(),
      gender: resident.gender || 'Not specified',
      dob: resident.dob || null,
      phone: resident.phone || null,
      email: resident.email || null,
      emergencyContact: resident.emergencyContact || null,
      bloodGroup: resident.bloodGroup || 'Not specified',
      photoUrl: resident.photoUrl || null,
      moveInDate: resident.moveInDate || null,
      residentType: resident.residentType,
      ownershipType: resident.ownershipType,
      isResiding: resident.isResiding,
      locId: resident.locId,
      property: resident.property
        ? {
            id: resident.property.id,
            name: resident.property.property_name,
            city: resident.property.city,
            state: resident.property.state,
          }
        : null,
      unit: unit
        ? {
            id: unit.id,
            unitNumber: unit.unit_number,
            unitType: unit.unit_type,
            direction: unit.direction,
            viewFacing: unit.view_facing,
            occupancyStatus: unit.occupancyStatus,
            floorNumber: unit.floor?.floor_number ?? null,
            floorName: unit.floor?.floor_name ?? null,
            blockName: unit.floor?.block?.block_name ?? null,
          }
        : null,
      familyMembers: (resident.familyMembers || []).map((fm) => ({
        id: fm.id,
        name: `${fm.firstName} ${fm.lastName || ''}`.trim(),
        relation: fm.relation,
        phone: fm.phone,
        email: fm.email,
      })),
      carePackage: resident.carePackage
        ? {
            id: resident.carePackage.id,
            name: resident.carePackage.packageName,
            duration: resident.carePackage.duration,
            packageCost: resident.carePackage.packageCost,
            description: resident.carePackage.description,
          }
        : null,
      activeSubscription: firstSub
        ? {
            id: firstSub.id,
            status: firstSub.status,
            startDate: firstSub.startDate,
            endDate: firstSub.endDate,
          }
        : null,
      activeTasksCount,
      careTaskAssignments: {
        activeCount: activeTasksCount,
        stoppedCount: 0,
        active: [],
        all: [],
      },
    }

    // A family member's profile: their own identity, sharing the household's flat and property.
    const data = member
      ? {
          ...formattedResident,
          familyMemberId: member.id,
          relation: member.relation || null,
          householdName: formattedResident.fullName,
          firstName: member.firstName,
          lastName: member.lastName || '',
          fullName: `${member.firstName} ${member.lastName || ''}`.trim(),
          gender: member.gender || 'Not specified',
          dob: member.dob || null,
          phone: member.phone || null,
          email: member.email || null,
          bloodGroup: member.bloodGroup || 'Not specified',
          photoUrl: member.photoUrl || null,
          isResiding: member.isResiding !== false,
          carePackage: null,
          activeSubscription: null,
        }
      : { ...formattedResident, familyMemberId: null, relation: null }

    res.status(200).json({
      success: true,
      message: 'Resident details fetched successfully',
      data: {
        ...data,
        availability: residentAvailability(await loadAvailability([resident.id]), {
          residentId: resident.id,
          familyMemberId,
        }),
      },
    })
  } catch (error) {
    console.error('Error fetching resident details:', error)
    const message = error instanceof Error ? error.message : 'Failed to fetch resident details'
    res.status(500).json({ success: false, message })
  }
}

/**
 * GET /api/v1/mobile/l3/medical/care-task/assignments
 * GET /api/v1/mobile/l3/medical/care-task/assignments/:residentId
 * Also aliases:
 * GET /api/v1/mobile/l3/medical/care-tasks/assignments
 * GET /api/v1/mobile/l3/medical/care-tasks/assignments/:residentId
 *
 * Dedicated and optimized endpoint for care task assignments of a resident.
 * Supports status filtering ('PENDING' | 'COMPLETED' | 'ALL') and pagination.
 */
export async function getDoctorResidentCareTasks(req: Request, res: Response): Promise<void> {
  try {
    const authReq = req as AuthenticatedRequest
    const residentId = (req.params.residentId ||
      req.params.id ||
      req.query.residentId ||
      req.query.resident_id) as string
    if (!residentId) {
      res.status(400).json({ success: false, message: 'Resident ID is required' })
      return
    }

    const isAdmin = await isAdminOrSuperAdmin(authReq)

    if (!isAdmin) {
      const targetStaffId = (req.query.doctorId as string) || (req.query.nurseId as string) || authReq.user?.id || null
      if (targetStaffId) {
        const familyMemberId = familyMemberOf(res)
        const subjects = await getStaffCareTeamSubjects(targetStaffId, undefined, activePropertyOf(authReq))
        if (!subjects.some((s) => s.residentId === residentId && s.familyMemberId === familyMemberId)) {
          res.status(403).json({
            success: false,
            message: 'Resident is not assigned to your care team',
          })
          return
        }
        const notRostered = await rosterGateMessage(
          targetStaffId,
          await resolveUserLocationId(authReq),
          typeof req.query.targetDate === 'string' && req.query.targetDate ? req.query.targetDate : getTodayDateStr(),
        )
        if (notRostered) {
          res.status(403).json({ success: false, message: notRostered })
          return
        }
      }
    }

    const rawStatus = String(req.query.status || req.query.tab || 'ALL').toUpperCase()
    const page = Math.max(1, parseInt(String(req.query.page || '1'), 10))
    const limit = Math.max(1, Math.min(100, parseInt(String(req.query.limit || '5'), 10)))

    // Fetch active assignments for this resident (ensuring resident is physically residing)
    const targetResident = await Resident.findOne({
      where: { id: residentId, isDeleted: false, isResiding: true },
    })
    if (!targetResident) {
      res.status(404).json({ success: false, message: 'Resident not found or is non-residing' })
      return
    }

    const assignments = await CareTaskAssignment.findAll({
      where: {
        residentId,
        // Care tasks are per person: the resident (no ?familyMemberId) or that family member.
        familyMemberId: familyMemberOf(res),
        isDeleted: false,
        status: 'ACTIVE',
        isStopped: false,
      },
      include: [
        {
          model: CareTask,
          as: 'task',
          attributes: ['id', 'careTaskName', 'careTaskDescription', 'billingType', 'price', 'careTaskImage'],
          required: false,
        },
        {
          model: User,
          as: 'nurse',
          attributes: ['id', 'username', 'email', 'phone'],
          include: [
            {
              model: UserDetail,
              as: 'profile',
              attributes: ['firstName', 'lastName'],
              required: false,
            },
          ],
          required: false,
        },
        {
          model: ResidentCareTaskCompletion,
          as: 'completions',
          where: { isDeleted: false },
          order: [['completedAt', 'DESC']],
          required: false,
          include: [
            {
              model: User,
              as: 'completedByUser',
              attributes: ['id', 'username', 'email'],
              include: [
                {
                  model: UserDetail,
                  as: 'profile',
                  attributes: ['firstName', 'lastName'],
                  required: false,
                },
              ],
              required: false,
            },
          ],
        },
      ],
      order: [['createdAt', 'DESC']],
    })

    const availability = await loadAvailability([residentId])

    const mappedAssignments = assignments.map((a) => {
      const nurseProfile = a.nurse?.profile
      const nurseName = nurseProfile
        ? `${nurseProfile.firstName} ${nurseProfile.lastName || ''}`.trim()
        : a.nurse?.username || null

      const completionsList = (a.completions || []) as unknown as Array<
        ResidentCareTaskCompletion & {
          completedByUser?: User & { profile?: UserDetail }
        }
      >

      const validCompletions = completionsList.filter((c) => c.status === 'COMPLETED')
      const latestCompletion = validCompletions[0] || null
      const isCompleted = !!latestCompletion
      const taskStatus: 'COMPLETED' | 'PENDING' = isCompleted ? 'COMPLETED' : 'PENDING'

      const compUser = latestCompletion?.completedByUser
      const compProfile = compUser?.profile
      const completedByName = compProfile
        ? `${compProfile.firstName || ''} ${compProfile.lastName || ''}`.trim()
        : compUser?.username || (isCompleted ? 'Staff Nurse' : null)

      return {
        id: a.id,
        taskId: a.taskId,
        taskName: a.task?.careTaskName || 'Care Task',
        description: a.task?.careTaskDescription || null,
        billingType: a.billingType,
        price: Number(a.price) || 0,
        frequency: a.frequency || 1,
        time: formatTime12h(a.time),
        startDate: a.startDate,
        endDate: a.endDate,
        source: a.source,
        status: a.status,
        taskStatus,
        isCompleted,
        availability: careTaskAvailability(availability, a),
        completedByName,
        completedAt: latestCompletion?.completedAt || null,
        completionRemarks: latestCompletion?.remarks || latestCompletion?.description || null,
        customInstructions: a.customInstructions || null,
        nurseId: a.nurseId || null,
        nurseName,
        completionCount: a.completionCount || (validCompletions.length > 0 ? validCompletions.length : 0),
        recentCompletions: completionsList.map((c) => {
          const u = c.completedByUser
          const p = u?.profile
          const byName = p ? `${p.firstName || ''} ${p.lastName || ''}`.trim() : u?.username || null
          return {
            id: c.id,
            completedAt: c.completedAt,
            status: c.status,
            remarks: c.remarks || c.description || null,
            completedBy: c.completedBy,
            completedByName: byName,
          }
        }),
      }
    })

    const pendingCount = mappedAssignments.filter((t) => t.taskStatus === 'PENDING').length
    const completedCount = mappedAssignments.filter((t) => t.taskStatus === 'COMPLETED').length
    const totalCount = mappedAssignments.length

    let filtered = mappedAssignments
    if (rawStatus === 'PENDING') {
      filtered = mappedAssignments.filter((t) => t.taskStatus === 'PENDING')
    } else if (rawStatus === 'COMPLETED') {
      filtered = mappedAssignments.filter((t) => t.taskStatus === 'COMPLETED')
    }

    const total = filtered.length
    const totalPages = Math.max(1, Math.ceil(total / limit))
    const safePage = Math.min(page, totalPages)
    const startIndex = (safePage - 1) * limit
    const paginated = filtered.slice(startIndex, startIndex + limit)

    res.status(200).json({
      success: true,
      message: 'Resident care task assignments fetched successfully',
      data: paginated,
      counts: {
        pending: pendingCount,
        completed: completedCount,
        total: totalCount,
      },
      pagination: {
        page: safePage,
        limit,
        total,
        totalPages,
        hasNextPage: safePage < totalPages,
        hasPrevPage: safePage > 1,
      },
      residentId,
      status: rawStatus,
    })
  } catch (error) {
    console.error('Error fetching resident care tasks:', error)
    const message = error instanceof Error ? error.message : 'Failed to fetch resident care tasks'
    res.status(500).json({ success: false, message })
  }
}

/**
 * GET /api/v1/mobile/l3/medical/care-tasks/templates
 * Also aliases: /care-tasks/definitions, /care-tasks/available
 * Returns available care task master items so the Doctor can easily assign a task.
 */
export async function getAvailableCareTasks(req: Request, res: Response): Promise<void> {
  try {
    const authReq = req as AuthenticatedRequest
    // The active property's care tasks plus the global ones.
    const locId = await resolveUserLocationId(authReq)

    const search = typeof req.query.search === 'string' ? req.query.search.trim() : ''

    const andConditions: WhereOptions[] = [{ isDeleted: false }, { isActive: true }]

    if (locId && locId !== 'all' && locId !== 'global') {
      andConditions.push({
        [Op.or]: [{ propertyId: locId }, { propertyId: null }],
      })
    }

    if (search) {
      const q = `%${search}%`
      andConditions.push({
        [Op.or]: [
          { careTaskName: { [Op.like]: q } },
          { careTaskDescription: { [Op.like]: q } },
          { billingType: { [Op.like]: q } },
        ],
      })
    }

    const where = { [Op.and]: andConditions }
    const total = await CareTask.count({ where })

    const isAll = req.query.limit === 'all' || req.query.all === 'true' || !req.query.limit
    const page = Math.max(1, parseInt(String(req.query.page || '1'), 10))
    const limit = isAll ? total || 50 : Math.max(1, Math.min(100, parseInt(String(req.query.limit || '50'), 10)))
    const totalPages = isAll ? 1 : Math.max(1, Math.ceil(total / limit))
    const safePage = isAll ? 1 : Math.min(page, totalPages)
    const offset = isAll ? 0 : (safePage - 1) * limit

    // 1. Fetch Care Task Master items
    const careTasks = await CareTask.findAll({
      where,
      attributes: ['id', 'careTaskName', 'careTaskDescription', 'billingType', 'price', 'careTaskImage', 'propertyId'],
      order: [['careTaskName', 'ASC']],
      ...(isAll ? {} : { limit, offset }),
    })

    const formattedTasks = careTasks.map((t) => ({
      id: t.id,
      careTaskName: t.careTaskName,
      careTaskDescription: t.careTaskDescription,
      billingType: t.billingType,
      price: Number(t.price) || 0,
      careTaskImage: t.careTaskImage,
      propertyId: t.propertyId,
    }))

    const paginationData = {
      page: safePage,
      limit: isAll ? total : limit,
      total,
      totalPages,
      hasNextPage: safePage < totalPages,
      hasPrevPage: safePage > 1,
    }

    res.status(200).json({
      success: true,
      message: 'Available care tasks fetched successfully',
      data: {
        careTasks: formattedTasks,
        locationId: locId,
        pagination: paginationData,
      },
      pagination: paginationData,
      total,
    })
  } catch (error) {
    console.error('Error fetching available care tasks:', error)
    const message = error instanceof Error ? error.message : 'Failed to fetch care tasks'
    res.status(500).json({ success: false, message })
  }
}

/**
 * POST /api/v1/mobile/l3/medical/care-tasks/assign
 * Also alias: POST /api/v1/mobile/l3/medical/care-tasks
 * Doctor assigns a care task to a resident with schedule time slots, frequency,
 * start/end date, custom instructions, and optional assigned nurse.
 */
export async function assignDoctorCareTask(req: Request, res: Response): Promise<void> {
  try {
    const authReq = req as AuthenticatedRequest
    const operatingUserId = authReq.user?.id || null
    const {
      residentId,
      familyMemberId: bodyFamilyMemberId,
      taskId,
      startDate,
      endDate,
      frequency,
      time,
      times,
      customInstructions,
      nurseId,
      billingType,
      price,
      source,
    } = req.body

    if (!residentId) {
      res.status(400).json({ success: false, message: 'Resident ID is required' })
      return
    }

    if (!taskId) {
      res.status(400).json({ success: false, message: 'Care Task ID is required' })
      return
    }

    // 1. Verify resident exists and is physically residing
    const resident = await Resident.findByPk(residentId)
    if (!resident || resident.isDeleted || !resident.isResiding) {
      res.status(400).json({ success: false, message: 'Resident not found or is non-residing' })
      return
    }

    // 1b. Optional family member: must belong to resident and be residing
    const familyMemberId: string | null = bodyFamilyMemberId || null
    if (familyMemberId) {
      const familyMember = await ResidentFamilyMember.findByPk(familyMemberId)
      if (!familyMember || familyMember.isDeleted) {
        res.status(404).json({ success: false, message: 'Specified family member not found' })
        return
      }
      if (familyMember.residentId !== residentId) {
        res.status(400).json({
          success: false,
          message: 'Family member does not belong to the specified resident',
        })
        return
      }
      if (!familyMember.isResiding) {
        res.status(400).json({
          success: false,
          message: 'Cannot assign care task to a non-residing family member',
        })
        return
      }
    }

    // 2. Verify care task exists
    const task = await CareTask.findByPk(taskId)
    if (!task || task.isDeleted) {
      res.status(404).json({ success: false, message: 'Care task not found' })
      return
    }

    // 3. Resolve schedule time slots
    const scheduledTimes: string[] = []
    if (Array.isArray(times) && times.length > 0) {
      for (const t of times) {
        if (typeof t === 'string' && t.trim()) {
          scheduledTimes.push(formatTime12h(t.trim()))
        }
      }
    } else if (typeof time === 'string' && time.trim()) {
      scheduledTimes.push(formatTime12h(time.trim()))
    } else {
      scheduledTimes.push('10:00 AM')
    }

    // 4. Resolve frequency
    let resolvedFreq = scheduledTimes.length
    if (frequency !== undefined && frequency !== null && frequency !== '') {
      const numFreq = Number(frequency)
      if (!isNaN(numFreq) && numFreq > 0) {
        resolvedFreq = Math.floor(numFreq)
      }
    }

    // 5. Resolve billing category & price
    const effectiveBillingType = billingType || task.billingType || 'MONTHLY'
    const normalizedBillingType = String(effectiveBillingType).toUpperCase().startsWith('SESS') ? 'SESSION' : 'MONTHLY'

    let finalPrice = Number(price)
    if (isNaN(finalPrice) || finalPrice < 0) {
      finalPrice = Number(task.price) || 0
    }

    // 6. Check active package subscription for assignee (resident or family member) to auto-link
    let packageSubscriptionId: string | null = null
    let carePackageId: string | null = null
    let normalizedSource: 'PACKAGE' | 'ADDON' = 'ADDON'

    const activeSubscription = await PackageSubscription.findOne({
      where: {
        residentId,
        familyMemberId: familyMemberId,
        status: SubscriptionStatus.ACTIVE,
        isDeleted: false,
      },
    })

    if (activeSubscription) {
      if (source && String(source).toUpperCase() === 'PACKAGE') {
        normalizedSource = 'PACKAGE'
        packageSubscriptionId = activeSubscription.id
        carePackageId = activeSubscription.carePackageId || resident.carePackageId || null
      } else if (!source) {
        // Auto-check if task is covered in package subscription features
        const featureMatch = await PackageSubscriptionFeature.findOne({
          where: {
            packageSubscriptionId: activeSubscription.id,
            featureId: taskId,
            isDeleted: false,
          },
        })
        if (featureMatch) {
          normalizedSource = 'PACKAGE'
          packageSubscriptionId = activeSubscription.id
          carePackageId = activeSubscription.carePackageId || resident.carePackageId || null
        }
      }
    }

    const propertyId = resident.locId || null
    const fallbackToday = new Date().toISOString().split('T')[0] as string
    const startDateFormatted = (startDate ? String(startDate).split('T')[0] : fallbackToday) || fallbackToday
    const endDateFormatted = endDate ? String(endDate).split('T')[0] : null

    const createdAssignments = []

    for (const slotTime of scheduledTimes) {
      const assignment = await CareTaskAssignment.create({
        residentId,
        familyMemberId,
        taskId,
        propertyId,
        packageSubscriptionId,
        carePackageId,
        source: normalizedSource,
        billingType: normalizedBillingType,
        price: finalPrice,
        frequency: resolvedFreq,
        startDate: startDateFormatted,
        endDate: endDateFormatted,
        time: slotTime,
        status: 'ACTIVE',
        customInstructions: customInstructions ? String(customInstructions).trim() : null,
        nurseId: nurseId || null,
        isStopped: false,
        completionCount: 0,
        isActive: true,
        isDeleted: false,
        createdBy: operatingUserId,
        updatedBy: operatingUserId,
      })

      createdAssignments.push(assignment)
    }

    res.status(201).json({
      success: true,
      message: `Successfully assigned care task "${task.careTaskName}" with ${createdAssignments.length} scheduled time slot(s).`,
      data: createdAssignments,
    })
  } catch (error) {
    console.error('Error assigning doctor care task:', error)
    const message = error instanceof Error ? error.message : 'Failed to assign care task'
    res.status(500).json({ success: false, message })
  }
}

/**
 * DELETE /api/v1/mobile/l3/medical/care-tasks/:id
 * DELETE /api/v1/mobile/l3/medical/care-task/assignments/:id
 * Delete a care task assignment for a resident.
 */
export async function deleteDoctorCareTask(req: Request, res: Response): Promise<void> {
  try {
    const { id } = req.params
    const authReq = req as AuthenticatedRequest
    const operatingUserId = authReq.user?.id || null

    if (!id) {
      res.status(400).json({ success: false, message: 'Care task assignment ID is required' })
      return
    }

    const assignment = await CareTaskAssignment.findOne({
      where: { id, isDeleted: false },
    })

    if (!assignment) {
      res.status(404).json({ success: false, message: 'Care task assignment not found' })
      return
    }

    await assignment.update({
      isDeleted: true,
      isActive: false,
      updatedBy: operatingUserId,
    })

    res.status(200).json({
      success: true,
      message: 'Care task assignment deleted successfully',
    })
  } catch (error) {
    console.error('Error deleting care task assignment:', error)
    const message = error instanceof Error ? error.message : 'Failed to delete care task assignment'
    res.status(500).json({ success: false, message })
  }
}
