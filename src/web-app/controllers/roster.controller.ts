import type { Response } from 'express'
import { Op } from 'sequelize'
import * as XLSX from 'xlsx'
import sequelize from '../../config/db/index.js'
import { logger } from '../../config/logger.js'
import { OccupancyStatus } from '../../enums/propertyUnit.enum.js'
import {
  LEAVE_TYPES,
  RosterAreaStatus,
  ShiftEmployeeDateStatus,
  type LeaveType,
  type WeekDay,
} from '../../enums/roster.enum.js'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import {
  Amenity,
  HousekeepingTaskCompletion,
  Property,
  PropertyAmenity,
  PropertyBlock,
  PropertyFloor,
  PropertyUnit,
  Role,
  Shift,
  ShiftAssignment,
  ShiftArea,
  ShiftDate,
  ShiftResidentPool,
  ShiftRolePolicy,
  ShiftSetting,
  User,
  UserDetail,
  UserLocation,
  JobCategory,
} from '../../models/index.js'
import {
  asParamString,
  eachDay,
  generateShiftCode,
  getDaysUnavailableForAllEmployees,
  getWeekOffConflicts,
  hasWindowStartPassedOnDate,
  isSlotWithinShift,
  parseSlotTimeRange,
  parseTimeToMinutes,
  resolveLifecycleRosterStatus,
  resolveMedicalRosterLocationMode,
  subtractWeekOffDays,
  todayYmdLocal,
  validateMedicalRosterLocationTargets,
  type MedicalRosterLocationMode,
} from '../../utils/roster.util.js'
import { errorResponse, successResponse } from '../../utils/response/index.js'
import {
  clashMessage,
  dutyInterval,
  dutyIntervals,
  findStaffClash,
  rosterWindow,
  type StaffClash,
} from '../../utils/staffAvailability.util.js'
import {
  employeeNameFor,
  holdsDepartmentAt,
  rolesAt,
  limitedRoleOf,
  resolveShiftRole,
  shiftRoleLabel,
  shiftRoleListInclude,
} from '../../utils/shiftRole.util.js'
import { isCombinableRoleCode } from '../../services/userRoles.service.js'

// ── Shift settings / policies / CRUD ──────────────────────────────────────────
export const getSettings = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const locationId = asParamString(req.params.locationId)
    if (!locationId) {
      return res.status(400).json(errorResponse('Location ID is required'))
    }

    const settings = await ShiftSetting.findOne({ where: { locationId } })
    if (!settings) {
      return res.status(200).json(
        successResponse('Roster settings fetched', {
          locationId,
          preShiftBufferMinutes: 60,
          postShiftBufferMinutes: 120,
        }),
      )
    }
    return res.status(200).json(successResponse('Roster settings fetched', settings))
  } catch (error) {
    logger.error({ err: error }, 'getSettings failed')
    return res.status(500).json(errorResponse('Failed to fetch roster settings'))
  }
}

export const updateSettings = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const locationId = asParamString(req.params.locationId)
    if (!locationId) {
      return res.status(400).json(errorResponse('Location ID is required'))
    }

    const { preShiftBufferMinutes, postShiftBufferMinutes } = req.body
    const pre = Number(preShiftBufferMinutes)
    const post = Number(postShiftBufferMinutes)

    if (Number.isNaN(pre) || Number.isNaN(post) || pre < 0 || post < 0) {
      return res.status(400).json(errorResponse('Buffer values must be non-negative numbers'))
    }

    const userId = req.user?.id ?? null
    let settings = await ShiftSetting.findOne({ where: { locationId } })

    if (settings) {
      await settings.update({
        preShiftBufferMinutes: pre,
        postShiftBufferMinutes: post,
        updatedBy: userId,
      })
    } else {
      settings = await ShiftSetting.create({
        locationId,
        preShiftBufferMinutes: pre,
        postShiftBufferMinutes: post,
        createdBy: userId,
      })
    }

    return res.status(200).json(successResponse('Roster settings saved successfully', settings))
  } catch (error) {
    logger.error({ err: error }, 'updateSettings failed')
    return res.status(500).json(errorResponse('Failed to save roster settings'))
  }
}

export const getRolePolicies = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const locationId = asParamString(req.params.locationId)
    if (!locationId) {
      return res.status(400).json(errorResponse('Location ID is required'))
    }

    const policies = await ShiftRolePolicy.findAll({
      where: { locationId },
      raw: true,
    })

    return res.status(200).json(successResponse('Roster role policies fetched', policies))
  } catch (error) {
    logger.error({ err: error }, 'getRolePolicies failed')
    return res.status(500).json(errorResponse('Failed to fetch role policies'))
  }
}

export const updateRolePolicies = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const locationId = asParamString(req.params.locationId)
    if (!locationId) {
      return res.status(400).json(errorResponse('Location ID is required'))
    }

    const { policies } = req.body
    if (!Array.isArray(policies)) {
      return res.status(400).json(errorResponse('Policies must be an array'))
    }

    const userId = req.user?.id ?? null
    const results = []

    for (const policy of policies) {
      const { role, requiresShift, preShiftBufferMinutes, postShiftBufferMinutes, allowCover, allowSwap, allowDayOff } =
        policy

      if (!role) {
        return res.status(400).json(errorResponse('Role is required for each policy item'))
      }

      const preMinutes = preShiftBufferMinutes !== undefined ? Number(preShiftBufferMinutes) : 60
      const postMinutes = postShiftBufferMinutes !== undefined ? Number(postShiftBufferMinutes) : 120

      if (Number.isNaN(preMinutes) || preMinutes < 0 || preMinutes > 10080) {
        return res
          .status(400)
          .json(errorResponse(`Pre-shift buffer for ${role} must be a number between 0 and 10080 minutes (7 days)`))
      }
      if (Number.isNaN(postMinutes) || postMinutes < 0 || postMinutes > 10080) {
        return res
          .status(400)
          .json(errorResponse(`Post-shift buffer for ${role} must be a number between 0 and 10080 minutes (7 days)`))
      }

      const normalizedRole = String(role).toLowerCase()
      let record = await ShiftRolePolicy.findOne({
        where: { locationId, role: normalizedRole },
      })

      const updateData = {
        requiresShift: requiresShift !== undefined ? !!requiresShift : true,
        preShiftBufferMinutes: preMinutes,
        postShiftBufferMinutes: postMinutes,
        allowCover: allowCover !== undefined ? !!allowCover : true,
        allowSwap: allowSwap !== undefined ? !!allowSwap : true,
        allowDayOff: allowDayOff !== undefined ? !!allowDayOff : true,
        updatedBy: userId,
      }

      const beforeData = record
        ? {
            requiresShift: record.requiresShift,
            preShiftBufferMinutes: record.preShiftBufferMinutes,
            postShiftBufferMinutes: record.postShiftBufferMinutes,
            allowCover: record.allowCover,
            allowSwap: record.allowSwap,
            allowDayOff: record.allowDayOff,
          }
        : null

      if (record) {
        await record.update(updateData)
      } else {
        record = await ShiftRolePolicy.create({
          locationId,
          role: normalizedRole,
          ...updateData,
          createdBy: userId,
        })
      }

      logger.info({
        event: 'ROSTER_POLICY_UPDATED',
        locationId,
        role: normalizedRole,
        changedBy: userId,
        before: beforeData,
        after: updateData,
      })

      results.push(record)
    }

    return res.status(200).json(successResponse('Roster role policies saved successfully', results))
  } catch (error) {
    logger.error({ err: error }, 'updateRolePolicies failed')
    return res.status(500).json(errorResponse('Failed to save role policies'))
  }
}

export const listShifts = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const locationId = asParamString(req.params.locationId)
    const shifts = await Shift.findAll({
      where: { isDeleted: false, locationId },
      order: [['createdAt', 'ASC']],
    })

    const shiftsWithAssignments = await Promise.all(
      shifts.map(async (shift) => {
        const count = await ShiftAssignment.count({
          where: { shiftId: shift.id, isDeleted: false },
        })
        return {
          ...shift.toJSON(),
          isAssigned: count > 0,
          assignmentCount: count,
        }
      }),
    )

    return res.status(200).json(successResponse('Shifts fetched', { shifts: shiftsWithAssignments }))
  } catch (error) {
    logger.error({ err: error }, 'listShifts failed')
    return res.status(500).json(errorResponse('Failed to fetch shifts'))
  }
}

export const getShift = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = asParamString(req.params.id)
    const shift = await Shift.findOne({ where: { id, isDeleted: false } })
    if (!shift) return res.status(404).json(errorResponse('Shift not found'))
    return res.status(200).json(successResponse('Shift fetched', shift))
  } catch (error) {
    logger.error({ err: error }, 'getShift failed')
    return res.status(500).json(errorResponse('Failed to fetch shift'))
  }
}

const isShiftCodeTaken = async (locationId: string, shiftCode: string, excludeId?: string): Promise<boolean> => {
  const existing = await Shift.findOne({
    where: {
      locationId,
      shiftCode,
      isDeleted: false,
      ...(excludeId ? { id: { [Op.ne]: excludeId } } : {}),
    },
  })
  return !!existing
}

export const createShift = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const locationId = asParamString(req.params.locationId)
    const { name, shiftCode, description, startTime, endTime, slotGenerationMode, slotDuration, numberOfSlots } =
      req.body

    if (!startTime || !endTime) {
      return res.status(400).json(errorResponse('Start time and end time are required'))
    }
    if (!/^\d{2}:\d{2}$/.test(startTime) || !/^\d{2}:\d{2}$/.test(endTime)) {
      return res.status(400).json(errorResponse('Invalid time format. Use HH:mm'))
    }
    if (parseTimeToMinutes(startTime) === null || parseTimeToMinutes(endTime) === null) {
      return res.status(400).json(errorResponse('Invalid time values'))
    }

    const sameName = await Shift.findOne({
      where: { locationId, name: { [Op.like]: name }, isDeleted: false },
    })
    if (sameName) {
      return res.status(400).json(errorResponse('Shift name already exists for this location'))
    }

    let finalShiftCode = ''
    if (shiftCode) {
      if (await isShiftCodeTaken(locationId, shiftCode)) {
        return res.status(400).json(errorResponse('Shift code already exists for this location'))
      }
      finalShiftCode = shiftCode
    } else {
      for (let attempt = 0; attempt < 5 && !finalShiftCode; attempt++) {
        const candidate = generateShiftCode(name)
        if (!(await isShiftCodeTaken(locationId, candidate))) finalShiftCode = candidate
      }
      if (!finalShiftCode) {
        return res.status(500).json(errorResponse('Failed to generate a unique shift code'))
      }
    }

    const createdBy = req.user?.id ?? null
    const shift = await Shift.create({
      name,
      shiftCode: finalShiftCode,
      description: description ?? '',
      startTime,
      endTime,
      locationId,
      ...(slotGenerationMode !== undefined ? { slotGenerationMode } : {}),
      ...(slotDuration !== undefined ? { slotDuration: slotDuration ? Number(slotDuration) : null } : {}),
      ...(numberOfSlots !== undefined ? { numberOfSlots: numberOfSlots ? Number(numberOfSlots) : null } : {}),
      createdBy,
    })
    return res.status(201).json(successResponse('Shift created', shift))
  } catch (error) {
    logger.error({ err: error }, 'createShift failed')
    return res.status(500).json(errorResponse('Failed to create shift'))
  }
}

export const updateShift = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = asParamString(req.params.id)
    const locationId = asParamString(req.params.locationId)
    const payload = req.body as Partial<Shift> & {
      startTime?: string
      endTime?: string
      description?: string | null
    }

    if (payload.startTime && !/^\d{2}:\d{2}$/.test(payload.startTime)) {
      return res.status(400).json(errorResponse('Invalid time format. Use HH:mm'))
    }
    if (payload.endTime && !/^\d{2}:\d{2}$/.test(payload.endTime)) {
      return res.status(400).json(errorResponse('Invalid time format. Use HH:mm'))
    }
    if (payload.startTime && parseTimeToMinutes(payload.startTime) === null) {
      return res.status(400).json(errorResponse('Invalid start time value'))
    }
    if (payload.endTime && parseTimeToMinutes(payload.endTime) === null) {
      return res.status(400).json(errorResponse('Invalid end time value'))
    }

    const shift = await Shift.findOne({ where: { id, isDeleted: false } })
    if (!shift) return res.status(404).json(errorResponse('Shift not found'))

    const nextStart = payload.startTime ?? shift.startTime
    const nextEnd = payload.endTime ?? shift.endTime
    if (!nextStart || !nextEnd) {
      return res.status(400).json(errorResponse('Start time and end time are required'))
    }

    if (payload.shiftCode && payload.shiftCode !== shift.shiftCode) {
      if (await isShiftCodeTaken(shift.locationId, payload.shiftCode, id)) {
        return res.status(400).json(errorResponse('Shift code already exists for this location'))
      }
    }

    const updatedBy = req.user?.id ?? null
    const { description, ...rest } = payload
    await shift.update({
      ...rest,
      ...(description !== undefined ? { description: description ?? '' } : {}),
      locationId,
      updatedBy,
    })
    return res.status(200).json(successResponse('Shift updated', shift))
  } catch (error) {
    logger.error({ err: error }, 'updateShift failed')
    return res.status(500).json(errorResponse('Failed to update shift'))
  }
}

export const deleteShift = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = asParamString(req.params.id)
    const shift = await Shift.findOne({ where: { id, isDeleted: false } })
    if (!shift) return res.status(404).json(errorResponse('Shift not found'))

    const assignmentCount = await ShiftAssignment.count({
      where: { shiftId: id, isDeleted: false },
    })

    if (assignmentCount > 0) {
      return res
        .status(400)
        .json(errorResponse('Cannot delete shift because it is currently assigned to one or more employees.'))
    }

    await shift.update({ isDeleted: true, updatedBy: req.user?.id ?? null })
    return res.status(200).json(successResponse('Shift deleted'))
  } catch (error) {
    logger.error({ err: error }, 'deleteShift failed')
    return res.status(500).json(errorResponse('Failed to delete shift'))
  }
}

// ── Employee shift assignments ────────────────────────────────────────────────

function resolveEffectiveShiftWindow(
  shiftStart: string | null | undefined,
  shiftEnd: string | null | undefined,
  slotTimeRange?: string | null,
): { start: string | null; end: string | null } {
  if (typeof slotTimeRange === 'string' && slotTimeRange.trim()) {
    const parts = slotTimeRange.split('-').map((p) => p.trim())
    if (parts.length === 2 && parts[0] && parts[1]) {
      return { start: parts[0], end: parts[1] }
    }
  }
  return { start: shiftStart || null, end: shiftEnd || null }
}

/**
 * First clash between a roster being created / edited and the employee's other duty, at any
 * location (see utils/staffAvailability). `excludeAssignmentId`: the row(s) being edited.
 */
async function checkShiftAssignmentOverlap(
  employeeId: string,
  newStartDate: string,
  newEndDate: string,
  newStartTime: string | null,
  newEndTime: string | null,
  newShiftId?: string,
  excludeAssignmentId?: string | string[],
  newWorkingDays?: string[] | null,
): Promise<StaffClash | null> {
  let start = newStartTime
  let end = newEndTime
  if ((!start || !end) && newShiftId) {
    const shift = await Shift.findOne({
      where: { id: newShiftId, isDeleted: false },
      attributes: ['startTime', 'endTime'],
    })
    start = start || shift?.startTime || null
    end = end || shift?.endTime || null
  }
  return findStaffClash({
    employeeId,
    intervals: dutyIntervals(
      String(newStartDate).slice(0, 10),
      String(newEndDate).slice(0, 10),
      start,
      end,
      newWorkingDays,
    ),
    excludeAssignmentIds: Array.isArray(excludeAssignmentId)
      ? excludeAssignmentId
      : excludeAssignmentId
        ? [excludeAssignmentId]
        : [],
  })
}

function normalizeOptionalId(value: unknown): string | null {
  if (value === undefined || value === null || value === 'none' || value === '') return null
  return String(value)
}

function normalizeAreaId(areaId: unknown): string | null {
  return normalizeOptionalId(areaId)
}

function normalizeUnitId(unitId: unknown): string | null {
  return normalizeOptionalId(unitId)
}

export const listEmployeeShifts = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const locationId = asParamString(req.params.locationId)
    const { employeeId } = req.query
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const where: any = { isDeleted: false, locationId }
    if (employeeId) where.employeeId = employeeId

    const assignments = await ShiftAssignment.findAll({
      where,
      include: [
        {
          association: 'employee',
          attributes: ['id', 'email', 'username'],
          include: [
            {
              model: UserDetail,
              as: 'profile',
              attributes: ['firstName', 'lastName', 'weekOffDays'],
            },
          ],
        },
        {
          association: 'shift',
          attributes: ['id', 'name', 'shiftCode', 'startTime', 'endTime'],
        },
        {
          association: 'area',
          attributes: ['id', 'areaName'],
        },
        {
          association: 'block',
          attributes: ['id', 'block_name'],
        },
        {
          association: 'floor',
          attributes: ['id', 'floor_name', 'floor_number', 'is_virtual'],
        },
        {
          association: 'unit',
          attributes: ['id', 'unit_number'],
        },
        {
          association: 'amenity',
          attributes: ['id', 'name'],
        },
        {
          association: 'dates',
          required: false,
          where: { isDeleted: false },
          attributes: ['id', 'date', 'status'],
        },
        shiftRoleListInclude,
      ],
      order: [['startDate', 'ASC']],
    })

    return res.status(200).json(successResponse('Employee shifts fetched', assignments))
  } catch (error) {
    logger.error({ err: error }, 'listEmployeeShifts failed')
    return res.status(500).json(errorResponse('Failed to fetch employee shifts'))
  }
}

export const createEmployeeShift = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const locationId = asParamString(req.params.locationId)
    const {
      employeeId,
      shiftId,
      startDate,
      endDate,
      notes,
      workingDays,
      areaId,
      unitId,
      blockId,
      floorId,
      amenityId,
      slotTimeRange,
    } = req.body

    if (!employeeId || !shiftId || !startDate || !endDate) {
      return res.status(400).json(errorResponse('Missing required fields'))
    }

    const employeeProfile = await UserDetail.findOne({
      where: { userId: employeeId },
      attributes: ['firstName', 'lastName', 'employeeCode', 'weekOffDays'],
    })
    const weekOffConflicts = getWeekOffConflicts(workingDays, employeeProfile?.weekOffDays)
    if (weekOffConflicts.length > 0) {
      const empLabel =
        `${employeeProfile?.firstName || ''} ${employeeProfile?.lastName || ''}`.trim() ||
        employeeProfile?.employeeCode ||
        'Employee'
      return res
        .status(400)
        .json(errorResponse(`Cannot create roster on weekoff day(s) for ${empLabel}: ${weekOffConflicts.join(', ')}`))
    }

    const today = todayYmdLocal()
    if (startDate < today) {
      return res.status(400).json(errorResponse('Start date cannot be in the past'))
    }
    if (endDate < startDate) {
      return res.status(400).json(errorResponse('End date must be on or after start date'))
    }

    const newShift = await Shift.findOne({
      where: { id: shiftId, isDeleted: false },
      attributes: ['name', 'startTime', 'endTime'],
    })
    if (!newShift) {
      return res.status(400).json(errorResponse('Invalid shift ID'))
    }

    const resolvedSlot = typeof slotTimeRange === 'string' && slotTimeRange.trim() ? slotTimeRange.trim() : null

    if (resolvedSlot) {
      if (!parseSlotTimeRange(resolvedSlot)) {
        return res.status(400).json(errorResponse("Invalid slot format. Use 'HH:mm - HH:mm'"))
      }
      if (!isSlotWithinShift(resolvedSlot, newShift.startTime, newShift.endTime)) {
        return res.status(400).json(errorResponse('Selected slot must fall within the shift time window'))
      }
    }

    const effectiveStartTime = resolvedSlot ? resolvedSlot.split('-')[0]!.trim() : newShift.startTime

    if (hasWindowStartPassedOnDate(startDate, effectiveStartTime)) {
      return res
        .status(400)
        .json(
          errorResponse(
            resolvedSlot
              ? 'Selected slot start time has already passed for the start date'
              : 'Selected shift start time has already passed for the start date',
          ),
        )
    }

    const resolvedAreaId = normalizeAreaId(areaId)
    const resolvedBlockId = normalizeOptionalId(blockId)
    const resolvedFloorId = normalizeOptionalId(floorId)
    const resolvedUnitId = normalizeUnitId(unitId)
    const amenityRef = normalizeOptionalId(amenityId)
    const hasUnitHierarchy = !!(resolvedBlockId || resolvedFloorId || resolvedUnitId)

    if (amenityRef && resolvedAreaId) {
      return res.status(400).json(errorResponse('Cannot provide both amenity and area'))
    }
    if (amenityRef && hasUnitHierarchy) {
      return res.status(400).json(errorResponse('Cannot provide both amenity and block/floor/unit'))
    }
    if (resolvedAreaId && hasUnitHierarchy) {
      return res.status(400).json(errorResponse('Cannot provide both area and block/floor/unit'))
    }
    if (resolvedUnitId && !resolvedFloorId) {
      return res.status(400).json(errorResponse('floorId is required when unitId is provided'))
    }
    if ((resolvedFloorId || resolvedUnitId) && !resolvedBlockId) {
      return res.status(400).json(errorResponse('blockId is required when floorId or unitId is provided'))
    }

    const createdBy = req.user?.id ?? null
    let resolvedAmenityId: string | null = null
    if (amenityRef) {
      const { amenityIds, error: amenityError } = await resolveAmenityIdsForProperty({
        locationId,
        refs: [amenityRef],
        operatingUserId: createdBy,
      })
      if (amenityError || !amenityIds[0]) {
        return res.status(400).json(errorResponse(amenityError || 'Selected amenity is invalid for this property'))
      }
      resolvedAmenityId = amenityIds[0]
    }

    const medicalModes = await getMedicalRosterLocationModesForEmployees([employeeId], locationId)
    const medicalLocationError = validateMedicalRosterLocationTargets({
      modes: medicalModes,
      hasArea: !!resolvedAreaId,
      hasUnitHierarchy,
      hasAmenity: !!resolvedAmenityId,
    })
    if (medicalLocationError) {
      return res.status(400).json(errorResponse(medicalLocationError))
    }

    // The one role this shift is for, at this property (and in the roster's department when given).
    const shiftRole = await resolveShiftRole({
      employeeId,
      locationId,
      requested: req.body.userLocationId,
      departmentId: req.body.departmentId,
      hasPlace: !!(resolvedAreaId || resolvedAmenityId || hasUnitHierarchy),
    })
    if (shiftRole.error !== undefined) {
      return res.status(400).json(errorResponse(`${await employeeNameFor(employeeId)} ${shiftRole.error}`))
    }

    // One duty at a time across every property and role (see utils/staffAvailability).
    const conflict = await checkShiftAssignmentOverlap(
      employeeId,
      startDate,
      endDate,
      effectiveStartTime,
      resolvedSlot ? resolvedSlot.split('-')[1]!.trim() : newShift.endTime,
      shiftId,
      undefined,
      workingDays,
    )

    if (conflict) {
      return res.status(400).json(errorResponse(clashMessage(conflict, locationId)))
    }

    const assignment = await ShiftAssignment.create({
      userLocationId: shiftRole.userLocationId,
      employeeId,
      shiftId,
      locationId,
      startDate,
      endDate,
      notes,
      workingDays: workingDays || null,
      areaId: resolvedAmenityId ? null : resolvedAreaId,
      blockId: resolvedAmenityId ? null : resolvedBlockId,
      floorId: resolvedAmenityId ? null : resolvedFloorId,
      unitId: resolvedAmenityId ? null : resolvedUnitId,
      amenityId: resolvedAmenityId,
      slotTimeRange: resolvedSlot,
      createdBy,
    })

    try {
      await autoGenerateShiftEmployeeDates(assignment, startDate, endDate, locationId, createdBy)
    } catch (genErr) {
      logger.error({ err: genErr }, 'Failed to auto-generate shift employee dates during creation')
    }

    return res.status(201).json(successResponse('Assignment created', assignment))
  } catch (error) {
    logger.error({ err: error }, 'createEmployeeShift failed')
    return res.status(500).json(errorResponse('Failed to create employee shift'))
  }
}

export const updateEmployeeShift = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const employeeShiftId = asParamString(req.params.employeeShiftId)
    const locationId = asParamString(req.params.locationId)
    const payload = req.body

    // A roster is edited only from its own property (admins of one property can't change another's).
    const assignment = await ShiftAssignment.findOne({
      where: { id: employeeShiftId, locationId, isDeleted: false },
    })
    if (!assignment) {
      return res.status(404).json(errorResponse('Assignment not found'))
    }

    // A roster can be edited until its first shift starts (start date + the shift's / slot's start
    // time); after that its days are being worked.
    const today = todayYmdLocal()
    const currentStart = String(assignment.startDate).slice(0, 10)
    const currentShift = await Shift.findByPk(assignment.shiftId, { attributes: ['startTime', 'endTime'] })
    const currentWindow = currentShift
      ? resolveEffectiveShiftWindow(currentShift.startTime, currentShift.endTime, assignment.slotTimeRange)
      : null
    const started =
      today > currentStart ||
      (today === currentStart &&
        (!currentWindow?.start || hasWindowStartPassedOnDate(currentStart, currentWindow.start)))
    if (started) {
      return res.status(400).json(errorResponse(`This roster started on ${currentStart} and can no longer be edited.`))
    }

    // Several blocks / floors / flats: a roster created for many places is one row per place (its
    // "group"). With blockIds / floorIds / unitIds the edit applies to the whole group: this row takes
    // one place, the other rows are kept, removed or added to match the list.
    let placeTargets: BulkLocationTarget[] | null = null
    let groupSiblings: ShiftAssignment[] = []
    if (Array.isArray(payload.blockIds) || Array.isArray(payload.floorIds) || Array.isArray(payload.unitIds)) {
      const { targets, error: targetError } = await resolveBulkLocationTargets({
        locationId,
        blockIds: payload.blockIds,
        floorIds: payload.floorIds,
        unitIds: payload.unitIds,
        operatingUserId: req.user?.id ?? null,
      })
      if (targetError) {
        return res.status(400).json(errorResponse(targetError))
      }
      placeTargets = targets.filter((t) => t.blockId || t.floorId || t.unitId)
      if (placeTargets.length === 0) {
        return res.status(400).json(errorResponse('Select at least one block'))
      }
      groupSiblings = await findRosterGroupSiblings(assignment)
      const primary = placeTargets.find((t) => placeKey(t) === placeKey(assignment)) || placeTargets[0]!
      payload.areaId = null
      payload.amenityId = null
      payload.blockId = primary.blockId
      payload.floorId = primary.floorId
      payload.unitId = primary.unitId
      delete payload.blockIds
      delete payload.floorIds
      delete payload.unitIds
    }
    if (payload.startDate && payload.startDate < today) {
      return res.status(400).json(errorResponse('The start date cannot be in the past.'))
    }
    if (payload.startDate && payload.endDate && payload.endDate < payload.startDate) {
      return res.status(400).json(errorResponse('The end date must be on or after the start date.'))
    }

    const assignmentData = assignment.toJSON()
    const nextStart = payload.startDate || assignmentData.startDate
    const nextEnd = payload.endDate || assignmentData.endDate
    const nextShift = payload.shiftId || assignmentData.shiftId
    const nextEmp = payload.employeeId || assignmentData.employeeId
    const nextWorkingDays = payload.workingDays !== undefined ? payload.workingDays : assignment.workingDays

    const employeeProfile = await UserDetail.findOne({
      where: { userId: nextEmp },
      attributes: ['firstName', 'lastName', 'employeeCode', 'weekOffDays'],
    })
    const weekOffConflicts = getWeekOffConflicts(nextWorkingDays, employeeProfile?.weekOffDays)
    if (weekOffConflicts.length > 0) {
      const empLabel =
        `${employeeProfile?.firstName || ''} ${employeeProfile?.lastName || ''}`.trim() ||
        employeeProfile?.employeeCode ||
        'Employee'
      return res
        .status(400)
        .json(errorResponse(`Cannot update roster on weekoff day(s) for ${empLabel}: ${weekOffConflicts.join(', ')}`))
    }

    const newShift = await Shift.findOne({
      where: { id: nextShift, isDeleted: false },
      attributes: ['name', 'startTime', 'endTime'],
    })
    if (!newShift) {
      return res.status(400).json(errorResponse('Invalid shift ID'))
    }

    const nextSlot =
      payload.slotTimeRange !== undefined
        ? typeof payload.slotTimeRange === 'string' && payload.slotTimeRange.trim()
          ? payload.slotTimeRange.trim()
          : null
        : assignmentData.slotTimeRange || null

    if (nextSlot) {
      if (!parseSlotTimeRange(nextSlot)) {
        return res.status(400).json(errorResponse("Invalid slot format. Use 'HH:mm - HH:mm'"))
      }
      if (!isSlotWithinShift(nextSlot, newShift.startTime, newShift.endTime)) {
        return res.status(400).json(errorResponse('Selected slot must fall within the shift time window'))
      }
    }

    const nextWindow = resolveEffectiveShiftWindow(newShift.startTime, newShift.endTime, nextSlot)
    if (nextWindow.start && hasWindowStartPassedOnDate(nextStart, nextWindow.start)) {
      return res
        .status(400)
        .json(
          errorResponse(
            nextSlot
              ? 'Selected slot start time has already passed for the start date'
              : 'Selected shift start time has already passed for the start date',
          ),
        )
    }

    const locationTouched =
      payload.areaId !== undefined ||
      payload.unitId !== undefined ||
      payload.blockId !== undefined ||
      payload.floorId !== undefined ||
      payload.amenityId !== undefined

    let nextAreaId = assignmentData.areaId as string | null
    let nextBlockId = assignmentData.blockId as string | null
    let nextFloorId = assignmentData.floorId as string | null
    let nextUnitId = assignmentData.unitId as string | null
    let nextAmenityId = (assignmentData.amenityId as string | null) || null

    if (locationTouched) {
      const resolvedAreaId =
        payload.areaId !== undefined ? normalizeAreaId(payload.areaId) : (assignmentData.areaId as string | null)
      const resolvedBlockId =
        payload.blockId !== undefined ? normalizeOptionalId(payload.blockId) : (assignmentData.blockId as string | null)
      const resolvedFloorId =
        payload.floorId !== undefined ? normalizeOptionalId(payload.floorId) : (assignmentData.floorId as string | null)
      const resolvedUnitId =
        payload.unitId !== undefined ? normalizeUnitId(payload.unitId) : (assignmentData.unitId as string | null)
      const resolvedAmenityId =
        payload.amenityId !== undefined
          ? normalizeOptionalId(payload.amenityId)
          : (assignmentData.amenityId as string | null) || null

      const hasArea = !!resolvedAreaId
      const hasUnitHierarchy = !!(resolvedBlockId || resolvedFloorId || resolvedUnitId)
      const hasAmenity = !!resolvedAmenityId

      // Prefer the location mode explicitly sent in this request; clear the others.
      if (payload.amenityId !== undefined && normalizeOptionalId(payload.amenityId)) {
        nextAmenityId = resolvedAmenityId
        nextAreaId = null
        nextBlockId = null
        nextFloorId = null
        nextUnitId = null
      } else if (payload.areaId !== undefined && normalizeAreaId(payload.areaId)) {
        nextAmenityId = null
        nextAreaId = resolvedAreaId
        nextBlockId = null
        nextFloorId = null
        nextUnitId = null
      } else if (
        (payload.blockId !== undefined || payload.floorId !== undefined || payload.unitId !== undefined) &&
        hasUnitHierarchy
      ) {
        nextAmenityId = null
        nextAreaId = null
        nextBlockId = resolvedBlockId
        nextFloorId = resolvedFloorId
        nextUnitId = resolvedUnitId
      } else if (hasAmenity) {
        nextAmenityId = resolvedAmenityId
        nextAreaId = null
        nextBlockId = null
        nextFloorId = null
        nextUnitId = null
      } else if (hasArea) {
        nextAmenityId = null
        nextAreaId = resolvedAreaId
        nextBlockId = null
        nextFloorId = null
        nextUnitId = null
      } else if (hasUnitHierarchy) {
        nextAmenityId = null
        nextAreaId = null
        nextBlockId = resolvedBlockId
        nextFloorId = resolvedFloorId
        nextUnitId = resolvedUnitId
      } else {
        nextAmenityId = null
        nextAreaId = null
        nextBlockId = null
        nextFloorId = null
        nextUnitId = null
      }

      if (nextAmenityId && nextAreaId) {
        return res.status(400).json(errorResponse('Cannot provide both amenity and area'))
      }
      if (nextAmenityId && (nextBlockId || nextFloorId || nextUnitId)) {
        return res.status(400).json(errorResponse('Cannot provide both amenity and block/floor/unit'))
      }
      if (nextAreaId && (nextBlockId || nextFloorId || nextUnitId)) {
        return res.status(400).json(errorResponse('Cannot provide both area and block/floor/unit'))
      }
      if (nextUnitId && !nextFloorId) {
        return res.status(400).json(errorResponse('floorId is required when unitId is provided'))
      }
      if ((nextFloorId || nextUnitId) && !nextBlockId) {
        return res.status(400).json(errorResponse('blockId is required when floorId or unitId is provided'))
      }

      const updatedByPreview = req.user?.id ?? null
      if (nextAmenityId) {
        const { amenityIds, error: amenityError } = await resolveAmenityIdsForProperty({
          locationId,
          refs: [nextAmenityId],
          operatingUserId: updatedByPreview,
        })
        if (amenityError || !amenityIds[0]) {
          return res.status(400).json(errorResponse(amenityError || 'Selected amenity is invalid for this property'))
        }
        nextAmenityId = amenityIds[0]
      }

      const medicalModes = await getMedicalRosterLocationModesForEmployees([nextEmp], locationId)
      const medicalLocationError = validateMedicalRosterLocationTargets({
        modes: medicalModes,
        hasArea: !!nextAreaId,
        hasUnitHierarchy: !!(nextBlockId || nextFloorId || nextUnitId),
        hasAmenity: !!nextAmenityId,
      })
      if (medicalLocationError) {
        return res.status(400).json(errorResponse(medicalLocationError))
      }
    }

    // The one role this shift is for: kept unless sent, and re-checked against the (next) employee.
    // A different employee takes the same department's role.
    const currentRole = await limitedRoleOf(assignment)
    const employeeChanged = nextEmp !== assignmentData.employeeId
    const shiftRole = await resolveShiftRole({
      employeeId: nextEmp,
      locationId,
      requested: payload.userLocationId,
      departmentId: employeeChanged ? (currentRole?.departmentId ?? null) : null,
      hasPlace: !!(nextAreaId || nextAmenityId || nextBlockId || nextFloorId || nextUnitId),
      current: employeeChanged ? null : assignment.userLocationId,
    })
    if (shiftRole.error !== undefined) {
      return res.status(400).json(errorResponse(`${await employeeNameFor(nextEmp)} ${shiftRole.error}`))
    }

    const conflict = await checkShiftAssignmentOverlap(
      nextEmp,
      nextStart,
      nextEnd,
      nextWindow.start,
      nextWindow.end,
      nextShift,
      [employeeShiftId, ...groupSiblings.map((g) => g.id)],
      nextWorkingDays,
    )

    if (conflict) {
      return res.status(400).json(errorResponse(clashMessage(conflict, locationId)))
    }

    const updatedBy = req.user?.id ?? null
    const oldAreaId = assignmentData.areaId

    const updatePayload: Record<string, unknown> = { ...payload }
    if (locationTouched) {
      updatePayload.areaId = nextAreaId
      updatePayload.blockId = nextBlockId
      updatePayload.floorId = nextFloorId
      updatePayload.unitId = nextUnitId
      updatePayload.amenityId = nextAmenityId
    } else if (payload.areaId !== undefined) {
      updatePayload.areaId = nextAreaId
    }
    if (payload.slotTimeRange !== undefined) {
      updatePayload.slotTimeRange = nextSlot
    }
    updatePayload.userLocationId = shiftRole.userLocationId

    await assignment.update({ ...updatePayload, locationId, updatedBy })

    try {
      const datesToDelete = await ShiftDate.findAll({
        where: {
          employeeShiftAssignmentId: employeeShiftId,
          [Op.or]: [{ date: { [Op.lt]: nextStart } }, { date: { [Op.gt]: nextEnd } }],
          isDeleted: false,
        },
        attributes: ['id'],
      })

      if (datesToDelete.length > 0) {
        const dateIds = datesToDelete.map((d) => d.id)
        await ShiftResidentPool.update(
          { isDeleted: true },
          { where: { shiftEmployeeDateId: { [Op.in]: dateIds }, isDeleted: false } },
        )
        await ShiftDate.update({ isDeleted: true }, { where: { id: { [Op.in]: dateIds } } })
      }
    } catch (cleanErr) {
      logger.error({ err: cleanErr }, 'Failed to clean up out-of-range shift dates on update')
    }

    try {
      await autoGenerateShiftEmployeeDates(assignment, nextStart, nextEnd, locationId, updatedBy)
    } catch (genErr) {
      logger.error({ err: genErr }, 'Failed to auto-generate shift dates on update')
    }

    try {
      const activeDatesToSync = await ShiftDate.findAll({
        where: {
          employeeShiftAssignmentId: employeeShiftId,
          date: { [Op.between]: [nextStart, nextEnd] },
          isDeleted: false,
          status: {
            [Op.in]: [ShiftEmployeeDateStatus.UPCOMING, ShiftEmployeeDateStatus.DAY_OFF],
          },
        },
      })

      for (const activeDate of activeDatesToSync) {
        const isWorking = assignment.isWorkingOn(activeDate.date)
        const targetStatus = isWorking ? ShiftEmployeeDateStatus.UPCOMING : ShiftEmployeeDateStatus.DAY_OFF
        const targetLeave = isWorking ? null : 'week_off'
        const areaVal = locationTouched || payload.areaId !== undefined ? nextAreaId : activeDate.areaId

        if (activeDate.status !== targetStatus || activeDate.areaId !== areaVal) {
          await activeDate.update({
            status: targetStatus,
            leaveType: targetLeave,
            areaId: isWorking ? (areaVal ?? null) : null,
            updatedBy,
          })

          if (!isWorking) {
            await ShiftResidentPool.update(
              { isDeleted: true },
              { where: { shiftEmployeeDateId: activeDate.id, isDeleted: false } },
            )
          }
        }
      }
    } catch (syncErr) {
      logger.error({ err: syncErr }, 'Failed to synchronize active shift dates on update')
    }

    const areaChanged = (locationTouched || payload.areaId !== undefined) && nextAreaId !== oldAreaId
    if (areaChanged) {
      syncShiftDatesOnAreaChange(employeeShiftId, nextAreaId ?? null, locationId, updatedBy).catch((err) =>
        logger.error({ err }, 'syncShiftDatesOnAreaChange failed'),
      )
    }

    if (placeTargets) {
      try {
        await syncRosterGroup(assignment, groupSiblings, placeTargets, locationId, updatedBy)
      } catch (groupErr) {
        logger.error({ err: groupErr }, 'Failed to sync roster group places on update')
        return res.status(500).json(errorResponse('Roster saved, but updating its other places failed'))
      }
    }

    return res.status(200).json(successResponse('Assignment updated', assignment))
  } catch (error) {
    logger.error({ err: error }, 'updateEmployeeShift failed')
    return res.status(500).json(errorResponse('Failed to update employee shift'))
  }
}

// ── Roster groups (one row per block / floor / flat) ─────────────────────────

const placeKey = (p: { blockId?: string | null; floorId?: string | null; unitId?: string | null }) =>
  `${p.blockId ?? ''}|${p.floorId ?? ''}|${p.unitId ?? ''}`

/** Other rows created with this one for more places: same employee, shift, dates and slot. */
async function findRosterGroupSiblings(assignment: ShiftAssignment): Promise<ShiftAssignment[]> {
  if (!assignment.blockId && !assignment.floorId && !assignment.unitId) return []
  return ShiftAssignment.findAll({
    where: {
      id: { [Op.ne]: assignment.id },
      employeeId: assignment.employeeId,
      shiftId: assignment.shiftId,
      locationId: assignment.locationId,
      startDate: assignment.startDate,
      endDate: assignment.endDate,
      slotTimeRange: assignment.slotTimeRange ?? null,
      isDeleted: false,
      [Op.or]: [{ blockId: { [Op.ne]: null } }, { floorId: { [Op.ne]: null } }, { unitId: { [Op.ne]: null } }],
    },
  })
}

/** Drop dates outside the range, add missing ones, and mark working / week-off days. */
async function refreshAssignmentDates(
  assignment: ShiftAssignment,
  start: string,
  end: string,
  locationId: string,
  updatedBy: string | null,
): Promise<void> {
  const outOfRange = await ShiftDate.findAll({
    where: {
      employeeShiftAssignmentId: assignment.id,
      [Op.or]: [{ date: { [Op.lt]: start } }, { date: { [Op.gt]: end } }],
      isDeleted: false,
    },
    attributes: ['id'],
  })
  if (outOfRange.length) {
    const ids = outOfRange.map((d) => d.id)
    await ShiftResidentPool.update(
      { isDeleted: true },
      { where: { shiftEmployeeDateId: { [Op.in]: ids }, isDeleted: false } },
    )
    await ShiftDate.update({ isDeleted: true }, { where: { id: { [Op.in]: ids } } })
  }
  await autoGenerateShiftEmployeeDates(assignment, start, end, locationId, updatedBy)
  const active = await ShiftDate.findAll({
    where: {
      employeeShiftAssignmentId: assignment.id,
      date: { [Op.between]: [start, end] },
      isDeleted: false,
      status: { [Op.in]: [ShiftEmployeeDateStatus.UPCOMING, ShiftEmployeeDateStatus.DAY_OFF] },
    },
  })
  for (const d of active) {
    const working = assignment.isWorkingOn(d.date)
    const status = working ? ShiftEmployeeDateStatus.UPCOMING : ShiftEmployeeDateStatus.DAY_OFF
    if (d.status !== status) {
      await d.update({ status, leaveType: working ? null : 'week_off', updatedBy })
    }
  }
}

/** Soft-delete a roster row with its dates (same as deleting it from the roster screen). */
async function softDeleteAssignment(assignment: ShiftAssignment, updatedBy: string | null): Promise<void> {
  await assignment.update({ isDeleted: true, updatedBy })
  const dates = await ShiftDate.findAll({
    where: { employeeShiftAssignmentId: assignment.id, isDeleted: false },
    attributes: ['id'],
  })
  if (dates.length) {
    const ids = dates.map((d) => d.id)
    await ShiftResidentPool.update(
      { isDeleted: true, isActive: false, updatedBy },
      { where: { shiftEmployeeDateId: { [Op.in]: ids }, isDeleted: false } },
    )
    await ShiftDate.update({ isDeleted: true, isActive: false, updatedBy }, { where: { id: { [Op.in]: ids } } })
  }
}

/**
 * After the edited row is saved: give the group's other rows the same shift, dates, days, slot and
 * notes, remove rows whose place was unticked, and add rows for newly ticked places.
 */
async function syncRosterGroup(
  primary: ShiftAssignment,
  siblings: ShiftAssignment[],
  targets: BulkLocationTarget[],
  locationId: string,
  updatedBy: string | null,
): Promise<void> {
  const remaining = new Map(targets.map((t) => [placeKey(t), t]))
  remaining.delete(placeKey(primary))
  const start = String(primary.startDate).slice(0, 10)
  const end = String(primary.endDate).slice(0, 10)
  const shared = {
    shiftId: primary.shiftId,
    startDate: primary.startDate,
    endDate: primary.endDate,
    workingDays: primary.workingDays,
    slotTimeRange: primary.slotTimeRange ?? null,
    notes: primary.notes ?? null,
    userLocationId: primary.userLocationId ?? null,
  }

  for (const sibling of siblings) {
    const key = placeKey(sibling)
    if (remaining.has(key)) {
      remaining.delete(key)
      await sibling.update({ ...shared, updatedBy })
      await refreshAssignmentDates(sibling, start, end, locationId, updatedBy)
    } else {
      await softDeleteAssignment(sibling, updatedBy)
    }
  }

  for (const target of remaining.values()) {
    const created = await ShiftAssignment.create({
      ...shared,
      employeeId: primary.employeeId,
      locationId,
      areaId: null,
      amenityId: null,
      blockId: target.blockId,
      floorId: target.floorId,
      unitId: target.unitId,
      createdBy: updatedBy,
      updatedBy,
    })
    await autoGenerateShiftEmployeeDates(created, start, end, locationId, updatedBy)
  }
}

export const deleteEmployeeShift = async (req: AuthenticatedRequest, res: Response) => {
  const transaction = await ShiftAssignment.sequelize!.transaction()
  try {
    const employeeShiftId = asParamString(req.params.employeeShiftId)
    const locationId = asParamString(req.params.locationId)
    // Deleted only from its own property.
    const assignment = await ShiftAssignment.findOne({
      where: { id: employeeShiftId, locationId, isDeleted: false },
      transaction,
    })
    if (!assignment) {
      await transaction.rollback()
      return res.status(404).json(errorResponse('Assignment not found'))
    }

    await assignment.update({ isDeleted: true }, { transaction })

    const datesToDelete = await ShiftDate.findAll({
      where: { employeeShiftAssignmentId: employeeShiftId, isDeleted: false },
      attributes: ['id'],
      transaction,
    })

    if (datesToDelete.length > 0) {
      const dateIds = datesToDelete.map((d) => d.id)
      await ShiftResidentPool.update(
        { isDeleted: true, isActive: false, updatedBy: req.user?.id ?? null },
        {
          where: { shiftEmployeeDateId: { [Op.in]: dateIds }, isDeleted: false },
          transaction,
        },
      )
      await ShiftDate.update(
        { isDeleted: true, isActive: false, updatedBy: req.user?.id ?? null },
        { where: { id: { [Op.in]: dateIds } }, transaction },
      )
    }

    await transaction.commit()
    return res.status(200).json(successResponse('Assignment deleted'))
  } catch (error) {
    await transaction.rollback()
    logger.error({ err: error }, 'deleteEmployeeShift failed')
    return res.status(500).json(errorResponse('Failed to delete employee shift'))
  }
}

const WEEKDAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']

/**
 * After days are removed, shrink the assignment to the days that remain: start/end dates and working days.
 * Soft-deletes the assignment when no active date is left.
 */
async function syncAssignmentToActiveDates(
  assignmentId: string,
  updatedBy: string | null,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  transaction: any,
): Promise<void> {
  const remaining = await ShiftDate.findAll({
    where: { employeeShiftAssignmentId: assignmentId, isDeleted: false },
    attributes: ['date'],
    order: [['date', 'ASC']],
    transaction,
  })

  if (remaining.length === 0) {
    await ShiftAssignment.update(
      { isDeleted: true, updatedBy },
      { where: { id: assignmentId, isDeleted: false }, transaction },
    )
    return
  }

  const assignment = await ShiftAssignment.findOne({ where: { id: assignmentId, isDeleted: false }, transaction })
  if (!assignment) return

  const dates = remaining.map((r) => r.date)
  const patch: { startDate: string; endDate: string; workingDays?: WeekDay[]; updatedBy: string | null } = {
    startDate: dates[0]!,
    endDate: dates[dates.length - 1]!,
    updatedBy,
  }
  if (assignment.workingDays && assignment.workingDays.length > 0) {
    const present = new Set(
      dates.map((d) => {
        const [y, m, day] = d.split('-').map(Number)
        return WEEKDAY_NAMES[new Date(Date.UTC(y!, (m ?? 1) - 1, day ?? 1)).getUTCDay()]!
      }),
    )
    patch.workingDays = assignment.workingDays.filter((w) => present.has(w))
  }
  await assignment.update(patch, { transaction })
}

export const bulkDeleteShiftEmployeeDates = async (req: AuthenticatedRequest, res: Response) => {
  const transaction = await ShiftDate.sequelize!.transaction()
  try {
    const locationId = asParamString(req.params.locationId)
    const { ids } = req.body as { ids: string[] }
    const updatedBy = req.user?.id ?? null

    if (!locationId) {
      await transaction.rollback()
      return res.status(400).json(errorResponse('Location ID is required'))
    }
    if (!Array.isArray(ids) || ids.length === 0) {
      await transaction.rollback()
      return res.status(400).json(errorResponse('Please provide an array of shift date IDs to delete'))
    }

    const dates = await ShiftDate.findAll({
      where: { id: { [Op.in]: ids }, locationId, isDeleted: false },
      attributes: ['id', 'employeeShiftAssignmentId'],
      transaction,
    })

    if (dates.length === 0) {
      await transaction.rollback()
      return res.status(404).json(errorResponse('No matching shift dates found to delete'))
    }

    const foundIds = dates.map((d) => d.id)
    const assignmentIds = Array.from(new Set(dates.map((d) => d.employeeShiftAssignmentId)))

    await ShiftResidentPool.update(
      { isDeleted: true, isActive: false, updatedBy },
      {
        where: { shiftEmployeeDateId: { [Op.in]: foundIds }, isDeleted: false },
        transaction,
      },
    )

    await ShiftDate.update(
      { isDeleted: true, isActive: false, updatedBy },
      { where: { id: { [Op.in]: foundIds }, locationId }, transaction },
    )

    // Shrink each affected roster to its remaining days (soft-deletes it when none are left)
    for (const assignmentId of assignmentIds) {
      await syncAssignmentToActiveDates(assignmentId, updatedBy, transaction)
    }

    await transaction.commit()
    return res.status(200).json(
      successResponse(`Successfully deleted ${foundIds.length} shift date(s)`, {
        deletedCount: foundIds.length,
        deletedIds: foundIds,
      }),
    )
  } catch (error) {
    await transaction.rollback()
    logger.error({ err: error }, 'bulkDeleteShiftEmployeeDates failed')
    return res.status(500).json(errorResponse('Failed to delete shift dates'))
  }
}

type BulkLocationTarget = {
  areaId: string | null
  blockId: string | null
  floorId: string | null
  unitId: string | null
  amenityId: string | null
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function normalizeIdList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map((id) => normalizeOptionalId(id)).filter((id): id is string => !!id)
}

/**
 * Resolve amenity refs (catalog UUID or legacy property amenity name) to amenity UUIDs
 * linked to the property. Creates Amenity + PropertyAmenity rows when the name is listed
 * on the property's legacy amenities JSON but not yet in property_amenities.
 */
async function resolveAmenityIdsForProperty(params: {
  locationId: string
  refs: string[]
  operatingUserId?: string | null
}): Promise<{ amenityIds: string[]; error?: string }> {
  const property = await Property.findOne({
    where: { id: params.locationId, isDeleted: false },
    attributes: ['id', 'amenities'],
  })
  if (!property) return { amenityIds: [], error: 'Property not found' }

  const legacyNames = Array.isArray(property.amenities)
    ? property.amenities.map((n) => String(n || '').trim()).filter(Boolean)
    : []
  const legacyByLower = new Map(legacyNames.map((n) => [n.toLowerCase(), n]))

  const linkedRows = (await PropertyAmenity.findAll({
    where: { propertyId: params.locationId, isDeleted: false },
    include: [{ model: Amenity, as: 'amenity', required: false }],
  })) as Array<PropertyAmenity & { amenity?: Amenity | null }>

  const linkedByAmenityId = new Map(linkedRows.map((row) => [row.amenityId, row]))
  const linkedByName = new Map<string, string>()
  for (const row of linkedRows) {
    const name = row.amenity?.name?.trim()
    if (name) linkedByName.set(name.toLowerCase(), row.amenityId)
  }

  const resolved: string[] = []
  for (const raw of params.refs) {
    const ref = raw.trim()
    if (!ref) continue

    if (UUID_RE.test(ref) && linkedByAmenityId.has(ref)) {
      resolved.push(ref)
      continue
    }

    const linkedId = linkedByName.get(ref.toLowerCase())
    if (linkedId) {
      resolved.push(linkedId)
      continue
    }

    const legacyName = legacyByLower.get(ref.toLowerCase())
    if (!legacyName) {
      return { amenityIds: [], error: 'One or more selected amenities are invalid for this property' }
    }

    const catalog = await Amenity.findAll({
      where: { isDeleted: false },
      attributes: ['id', 'name', 'isActive'],
    })
    let amenity = catalog.find((a) => a.name.trim().toLowerCase() === legacyName.toLowerCase()) || null
    if (!amenity) {
      amenity = await Amenity.create({
        name: legacyName,
        description: null,
        isActive: true,
        isDeleted: false,
        createdBy: params.operatingUserId ?? null,
        updatedBy: params.operatingUserId ?? null,
      })
    }

    let link = await PropertyAmenity.findOne({
      where: { propertyId: params.locationId, amenityId: amenity.id },
    })
    if (link) {
      if (link.isDeleted || !link.isActive) {
        await link.update({
          isDeleted: false,
          isActive: true,
          updatedBy: params.operatingUserId ?? null,
        })
      }
    } else {
      link = await PropertyAmenity.create({
        propertyId: params.locationId,
        amenityId: amenity.id,
        slotBookable: false,
        settings: null,
        isActive: true,
        isDeleted: false,
        createdBy: params.operatingUserId ?? null,
        updatedBy: params.operatingUserId ?? null,
      })
    }

    linkedByAmenityId.set(amenity.id, link)
    linkedByName.set(legacyName.toLowerCase(), amenity.id)
    resolved.push(amenity.id)
  }

  return { amenityIds: resolved }
}

async function resolveBulkLocationTargets(params: {
  locationId: string
  areaId?: unknown
  areaIds?: unknown
  blockId?: unknown
  blockIds?: unknown
  floorId?: unknown
  floorIds?: unknown
  unitId?: unknown
  unitIds?: unknown
  amenityId?: unknown
  amenityIds?: unknown
  operatingUserId?: string | null
}): Promise<{ targets: BulkLocationTarget[]; error?: string }> {
  const areaIdsList = normalizeIdList(params.areaIds)
  if (areaIdsList.length === 0) {
    const singleArea = normalizeAreaId(params.areaId)
    if (singleArea) areaIdsList.push(singleArea)
  }

  const amenityIdsList = normalizeIdList(params.amenityIds)
  if (amenityIdsList.length === 0) {
    const singleAmenity = normalizeOptionalId(params.amenityId)
    if (singleAmenity) amenityIdsList.push(singleAmenity)
  }

  const unitIdsList = normalizeIdList(params.unitIds)
  const singleUnit = normalizeUnitId(params.unitId)
  if (singleUnit && !unitIdsList.includes(singleUnit)) unitIdsList.push(singleUnit)

  const floorIdsList = normalizeIdList(params.floorIds)
  const singleFloor = normalizeOptionalId(params.floorId)
  if (singleFloor && !floorIdsList.includes(singleFloor)) floorIdsList.push(singleFloor)

  const blockIdsList = normalizeIdList(params.blockIds)
  const singleBlock = normalizeOptionalId(params.blockId)
  if (singleBlock && !blockIdsList.includes(singleBlock)) blockIdsList.push(singleBlock)

  const hasArea = areaIdsList.length > 0
  const hasAmenity = amenityIdsList.length > 0
  const hasUnitHierarchy = blockIdsList.length > 0 || floorIdsList.length > 0 || unitIdsList.length > 0

  if (hasAmenity && hasArea) {
    return { targets: [], error: 'Cannot provide both amenity and area' }
  }
  if (hasAmenity && hasUnitHierarchy) {
    return { targets: [], error: 'Cannot provide both amenity and block/floor/unit' }
  }
  if (hasArea && hasUnitHierarchy) {
    return { targets: [], error: 'Cannot provide both area and block/floor/unit' }
  }

  if (hasAmenity) {
    const { amenityIds: resolvedAmenityIds, error: amenityError } = await resolveAmenityIdsForProperty({
      locationId: params.locationId,
      refs: amenityIdsList,
      operatingUserId: params.operatingUserId ?? null,
    })
    if (amenityError) {
      return { targets: [], error: amenityError }
    }

    return {
      targets: resolvedAmenityIds.map((aId) => ({
        amenityId: aId,
        areaId: null,
        blockId: null,
        floorId: null,
        unitId: null,
      })),
    }
  }

  if (hasArea) {
    return {
      targets: areaIdsList.map((aId) => ({
        amenityId: null,
        areaId: aId,
        blockId: null,
        floorId: null,
        unitId: null,
      })),
    }
  }

  if (unitIdsList.length > 0) {
    const units = await PropertyUnit.findAll({
      where: { id: { [Op.in]: unitIdsList }, isDeleted: false },
      attributes: ['id', 'floorId'],
      include: [
        {
          model: PropertyFloor,
          as: 'floor',
          required: true,
          attributes: ['id', 'blockId'],
          where: { isDeleted: false },
        },
      ],
    })

    if (units.length !== unitIdsList.length) {
      return { targets: [], error: 'One or more selected flats are invalid' }
    }

    return {
      targets: units.map((unit) => ({
        amenityId: null,
        areaId: null,
        blockId: unit.floor?.blockId || null,
        floorId: unit.floorId,
        unitId: unit.id,
      })),
    }
  }

  if (floorIdsList.length > 0) {
    const floors = await PropertyFloor.findAll({
      where: { id: { [Op.in]: floorIdsList }, isDeleted: false },
      attributes: ['id', 'blockId'],
    })

    if (floors.length !== floorIdsList.length) {
      return { targets: [], error: 'One or more selected floors are invalid' }
    }

    return {
      targets: floors.map((floor) => ({
        amenityId: null,
        areaId: null,
        blockId: floor.blockId,
        floorId: floor.id,
        unitId: null,
      })),
    }
  }

  if (blockIdsList.length > 0) {
    const blocks = await PropertyBlock.findAll({
      where: { id: { [Op.in]: blockIdsList }, isDeleted: false },
      attributes: ['id'],
    })

    if (blocks.length !== blockIdsList.length) {
      return { targets: [], error: 'One or more selected blocks are invalid' }
    }

    return {
      targets: blocks.map((block) => ({
        amenityId: null,
        areaId: null,
        blockId: block.id,
        floorId: null,
        unitId: null,
      })),
    }
  }

  return {
    targets: [{ amenityId: null, areaId: null, blockId: null, floorId: null, unitId: null }],
  }
}

export const bulkCreateEmployeeShifts = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const locationId = asParamString(req.params.locationId)
    const {
      employeeIds,
      shiftId,
      startDate,
      endDate,
      notes,
      workingDays,
      areaId,
      areaIds,
      unitId,
      unitIds,
      blockId,
      blockIds,
      floorId,
      floorIds,
      amenityId,
      amenityIds,
      slotTimeRange,
    } = req.body

    if (!Array.isArray(employeeIds) || employeeIds.length === 0 || !shiftId || !startDate || !endDate) {
      return res.status(400).json(errorResponse('Missing required fields or invalid employeeIds'))
    }

    const newShift = await Shift.findOne({
      where: { id: shiftId, isDeleted: false },
      attributes: ['name', 'startTime', 'endTime'],
    })
    if (!newShift) {
      return res.status(400).json(errorResponse('Invalid shift ID'))
    }

    const bulkSlot = typeof slotTimeRange === 'string' && slotTimeRange.trim() ? slotTimeRange.trim() : null
    const bulkWindow = resolveEffectiveShiftWindow(newShift.startTime, newShift.endTime, bulkSlot)
    const createdBy = req.user?.id ?? null

    const { targets, error: targetError } = await resolveBulkLocationTargets({
      locationId,
      areaId,
      areaIds,
      blockId,
      blockIds,
      floorId,
      floorIds,
      unitId,
      unitIds,
      amenityId,
      amenityIds,
      operatingUserId: createdBy,
    })
    if (targetError) {
      return res.status(400).json(errorResponse(targetError))
    }

    const hasAreaTarget = targets.some((t) => !!t.areaId)
    const hasAmenityTarget = targets.some((t) => !!t.amenityId)
    const hasUnitHierarchyTarget = targets.some((t) => !!t.blockId || !!t.floorId || !!t.unitId)
    const medicalModes = await getMedicalRosterLocationModesForEmployees(employeeIds, locationId)
    const medicalLocationError = validateMedicalRosterLocationTargets({
      modes: medicalModes,
      hasArea: hasAreaTarget,
      hasUnitHierarchy: hasUnitHierarchyTarget,
      hasAmenity: hasAmenityTarget,
    })
    if (medicalLocationError) {
      return res.status(400).json(errorResponse(medicalLocationError))
    }

    const employees = await User.findAll({
      where: { id: { [Op.in]: employeeIds } },
      attributes: ['id', 'email', 'username'],
      include: [
        {
          model: UserDetail,
          as: 'profile',
          attributes: ['firstName', 'lastName', 'employeeCode', 'weekOffDays'],
        },
      ],
    })

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const employeeMap = employees.reduce((acc: Record<string, string>, emp: any) => {
      const profile = emp.profile || {}
      acc[String(emp.id)] =
        `${profile.firstName || ''} ${profile.lastName || ''}`.trim() || emp.email || emp.username || 'Unknown'
      return acc
    }, {})

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const employeesWeekOffs = employees.map((emp: any) => (emp.profile?.weekOffDays as string[] | null) || null)
    const unavailableForAll = getDaysUnavailableForAllEmployees(workingDays, employeesWeekOffs)
    if (unavailableForAll.length > 0) {
      return res.status(400).json(
        errorResponse(`Cannot create roster: no selected employee is available on ${unavailableForAll.join(', ')}`, {
          conflicts: unavailableForAll,
        }),
      )
    }

    // Per-employee working days = selected days minus that employee's weekoffs

    const effectiveWorkingDaysByEmployee: Record<string, WeekDay[]> = {}
    for (const emp of employees) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const profile = (emp as any).profile || {}
      effectiveWorkingDaysByEmployee[String(emp.id)] = subtractWeekOffDays(workingDays, profile.weekOffDays)
    }

    const conflicts: string[] = []

    // The one role each employee is rostered for: their role in the roster's department, at this property.
    const employeeRoles = (req.body.employeeRoles || {}) as Record<string, string>
    const roleByEmployee: Record<string, string> = {}
    const roleProblems: string[] = []
    const hasPlaceTarget = hasAreaTarget || hasAmenityTarget || hasUnitHierarchyTarget
    for (const employeeId of employeeIds) {
      const shiftRole = await resolveShiftRole({
        employeeId,
        locationId,
        requested: employeeRoles[employeeId],
        departmentId: req.body.departmentId,
        hasPlace: hasPlaceTarget,
      })
      if (shiftRole.error !== undefined) {
        roleProblems.push(`${employeeMap[String(employeeId)] || 'Unknown employee'} ${shiftRole.error}`)
      } else {
        roleByEmployee[String(employeeId)] = shiftRole.userLocationId
      }
    }
    if (roleProblems.length > 0) {
      return res
        .status(400)
        .json(
          errorResponse(
            roleProblems.length === 1 ? roleProblems[0]! : 'Some employees cannot be rostered in this department here',
            { conflicts: roleProblems },
          ),
        )
    }

    for (const employeeId of employeeIds) {
      const effectiveDays = effectiveWorkingDaysByEmployee[String(employeeId)]
      if (!effectiveDays || effectiveDays.length === 0) continue
      // Same time at every place, so one check per employee covers all of them.
      const conflict = await checkShiftAssignmentOverlap(
        employeeId,
        startDate,
        endDate,
        bulkWindow.start,
        bulkWindow.end,
        shiftId,
        undefined,
        effectiveDays,
      )
      if (conflict) {
        const name = employeeMap[String(employeeId)] || 'Unknown Employee'
        conflicts.push(clashMessage(conflict, locationId, name))
      }
    }

    if (conflicts.length > 0) {
      return res.status(400).json(errorResponse('Conflicting assignments found', { conflicts }))
    }

    const assignmentData = []
    for (const employeeId of employeeIds) {
      const effectiveDays = effectiveWorkingDaysByEmployee[String(employeeId)]
      if (!effectiveDays || effectiveDays.length === 0) continue
      for (const target of targets) {
        assignmentData.push({
          userLocationId: roleByEmployee[String(employeeId)]!,
          employeeId,
          shiftId,
          locationId,
          startDate,
          endDate,
          notes: notes || null,
          workingDays: effectiveDays,
          areaId: target.areaId,
          blockId: target.blockId,
          floorId: target.floorId,
          unitId: target.unitId,
          amenityId: target.amenityId,
          slotTimeRange: bulkSlot,
          createdBy,
        })
      }
    }

    if (assignmentData.length === 0) {
      return res
        .status(400)
        .json(errorResponse('No assignments to create: selected employees have no available working days'))
    }

    const assignments = await ShiftAssignment.bulkCreate(assignmentData)

    try {
      for (const assignment of assignments) {
        await autoGenerateShiftEmployeeDates(assignment, startDate, endDate, locationId, createdBy)
      }
    } catch (genErr) {
      logger.error({ err: genErr }, 'Failed to auto-generate shift employee dates during bulk creation')
    }

    return res.status(201).json(successResponse(`${assignments.length} assignments created`, assignments))
  } catch (error) {
    logger.error({ err: error }, 'bulkCreateEmployeeShifts failed')
    return res.status(500).json(errorResponse('Failed to bulk create employee shifts'))
  }
}

export const exportEmployeeShifts = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const locationId = asParamString(req.params.locationId)
    const { employeeId, startDate, endDate } = req.query

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const where: any = { isDeleted: false, locationId }
    if (employeeId) where.employeeId = employeeId

    if (startDate || endDate) {
      where[Op.and] = []
      if (startDate) where[Op.and].push({ endDate: { [Op.gte]: startDate } })
      if (endDate) where[Op.and].push({ startDate: { [Op.lte]: endDate } })
    }

    const assignments = await ShiftAssignment.findAll({
      where,
      include: [
        {
          association: 'employee',
          attributes: ['id', 'email', 'username'],
          include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'] }],
        },
        {
          association: 'shift',
          attributes: ['id', 'name', 'startTime', 'endTime'],
        },
      ],
      order: [['startDate', 'ASC']],
    })

    const rows = assignments.map((assignment) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const data = assignment.toJSON() as any
      const employee = data.employee || {}
      const profile = employee.profile || {}
      const shift = data.shift || {}
      return {
        'Employee Name': `${profile.firstName || ''} ${profile.lastName || ''}`.trim() || employee.email || 'N/A',
        'Employee Email': employee.email || 'N/A',
        'Shift Name': shift.name || 'N/A',
        'Shift Time': shift.startTime && shift.endTime ? `${shift.startTime} - ${shift.endTime}` : 'N/A',
        'Start Date': data.startDate || 'N/A',
        'End Date': data.endDate || 'N/A',
        Notes: data.notes || 'N/A',
        'Created At': data.createdAt ? new Date(data.createdAt).toLocaleString() : 'N/A',
      }
    })

    const worksheet = XLSX.utils.json_to_sheet(rows)
    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Medical Shifts')

    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })
    const filename = `medical_shifts_${Date.now()}.xlsx`

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
    return res.send(buffer)
  } catch (error) {
    logger.error({ err: error }, 'exportEmployeeShifts failed')
    return res.status(500).json(errorResponse('Failed to export employee shifts'))
  }
}

// ── Shift employee dates ──────────────────────────────────────────────────────
export async function autoGenerateShiftEmployeeDates(
  assignment: ShiftAssignment,
  fromDate: string,
  toDate: string,
  locationId: string,
  createdBy?: string | null,
) {
  const actorId = createdBy ?? null
  const employeeShiftAssignmentId = assignment.id
  const assignmentStart = assignment.startDate
  const assignmentEnd = assignment.endDate

  const effectiveFrom = fromDate >= assignmentStart ? fromDate : assignmentStart
  const effectiveTo = toDate <= assignmentEnd ? toDate : assignmentEnd

  if (effectiveFrom > effectiveTo) {
    return { created: [] as string[], skipped: [] as string[], dayOff: [] as string[] }
  }

  const existing = await ShiftDate.findAll({
    where: {
      employeeShiftAssignmentId,
      date: { [Op.between]: [effectiveFrom, effectiveTo] },
    },
    attributes: ['id', 'date', 'isDeleted'],
    raw: true,
  })

  const activeDates = new Set<string>()
  const deletedMap = new Map<string, { id: string; date: string }>()

  for (const r of existing as Array<{ id: string; date: string; isDeleted: boolean }>) {
    if (r.isDeleted) deletedMap.set(r.date, r)
    else activeDates.add(r.date)
  }

  const created: string[] = []
  const skipped: string[] = []
  const dayOff: string[] = []
  const areaId = assignment.areaId

  for (const date of eachDay(effectiveFrom, effectiveTo)) {
    if (activeDates.has(date)) {
      skipped.push(date)
      continue
    }

    const working = assignment.isWorkingOn(date)
    const status = working ? ShiftEmployeeDateStatus.UPCOMING : ShiftEmployeeDateStatus.DAY_OFF
    const leaveType: LeaveType | null = working ? null : 'week_off'

    const deletedRecord = deletedMap.get(date)

    if (deletedRecord) {
      const restored = await ShiftDate.findOne({ where: { id: deletedRecord.id } })
      if (restored) {
        await restored.update({
          isDeleted: false,
          isActive: true,
          status,
          leaveType,
          areaId: working ? areaId : null,
          updatedBy: actorId,
        })
      }
    } else {
      await ShiftDate.create({
        employeeShiftAssignmentId,
        date,
        status,
        leaveType,
        areaId: working ? areaId : null,
        locationId,
        createdBy: actorId,
        updatedBy: actorId,
      })
    }

    if (working) {
      created.push(date)
    } else {
      dayOff.push(date)
    }
  }

  logger.info(
    {
      assignmentId: employeeShiftAssignmentId,
      fromDate,
      toDate,
      created: created.length,
      dayOff: dayOff.length,
      skipped: skipped.length,
      initiatedBy: actorId,
    },
    'Auto-generated shift employee dates',
  )

  return { created, skipped, dayOff }
}

export async function syncShiftDatesOnAreaChange(
  assignmentId: string,
  newAreaId: string | null,
  locationId: string,
  updatedBy?: string | null,
): Promise<void> {
  const actorId = updatedBy ?? null
  const todayStr = new Date().toISOString().split('T')[0]

  const futureDates = await ShiftDate.findAll({
    where: {
      employeeShiftAssignmentId: assignmentId,
      date: { [Op.gte]: todayStr },
      isDeleted: false,
    },
    attributes: ['id', 'status'],
  })

  for (const sd of futureDates) {
    const isWorking = sd.status !== ShiftEmployeeDateStatus.DAY_OFF && sd.status !== ShiftEmployeeDateStatus.ABSENT

    await ShiftDate.update({ areaId: isWorking ? newAreaId : null, updatedBy: actorId }, { where: { id: sd.id } })

    await ShiftResidentPool.update(
      { isDeleted: true, isActive: false, updatedBy: actorId },
      { where: { shiftEmployeeDateId: sd.id, locationId, isDeleted: false } },
    )
  }

  logger.info(
    {
      assignmentId,
      newAreaId,
      affectedDates: futureDates.length,
      initiatedBy: actorId,
    },
    'syncShiftDatesOnAreaChange',
  )
}

const isDoctorRole = (r?: string) => {
  const lower = (r || '').toLowerCase()
  return lower.includes('doctor') || lower.includes('dr')
}
const isNurseRole = (r?: string) => (r || '').toLowerCase().includes('nurse')
const isCaretakerRole = (r?: string) => /caretaker|caregiver/i.test(r || '') // code CARETAKER, shown as Caregiver

const isSameRoleGroup = (roleA?: string, roleB?: string) => {
  if (!roleA || !roleB) return true
  // Operational Staff and named Other roles are one group (their department is checked separately).
  if (isCombinableRoleCode(roleA) && isCombinableRoleCode(roleB)) return true
  if (isDoctorRole(roleA) && isDoctorRole(roleB)) return true
  if (isNurseRole(roleA) && isNurseRole(roleB)) return true
  if (isCaretakerRole(roleA) && isCaretakerRole(roleB)) return true
  return roleA.toLowerCase().trim() === roleB.toLowerCase().trim()
}

async function getUserRoleCode(userId: string, locationId?: string): Promise<string | undefined> {
  const where: Record<string, unknown> = { userId, isDeleted: false, isActive: true }
  if (locationId) where.locId = locationId
  const ul = await UserLocation.findOne({
    where,
    include: [{ model: Role, as: 'role', attributes: ['code', 'name'] }],
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const role = (ul as any)?.role
  return (role?.code || role?.name) as string | undefined
}

/**
 * Resolve Medical roster location modes for employees at a location
 * (Nurse / In-house → unit_only, Visiting Doctor → none).
 */
async function getMedicalRosterLocationModesForEmployees(
  employeeIds: string[],
  locationId?: string,
): Promise<Array<MedicalRosterLocationMode | null>> {
  if (employeeIds.length === 0) return []

  const where: Record<string, unknown> = {
    userId: { [Op.in]: employeeIds },
    isDeleted: false,
    isActive: true,
  }
  if (locationId) where.locId = locationId

  const locations = await UserLocation.findAll({
    where,
    attributes: ['userId', 'jobCategoryId'],
    include: [
      { model: Role, as: 'role', attributes: ['code', 'name'], required: false },
      { model: JobCategory, as: 'jobCategory', attributes: ['code', 'name'], required: false },
    ],
  })

  const modeByUser = new Map<string, MedicalRosterLocationMode | null>()
  for (const ul of locations) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const row = ul as any
    const userId = String(row.userId)
    if (modeByUser.has(userId) && modeByUser.get(userId)) continue
    const mode = resolveMedicalRosterLocationMode({
      roleCode: row.role?.code,
      roleName: row.role?.name,
      jobCategoryCode: row.jobCategory?.code,
      jobCategoryName: row.jobCategory?.name,
    })
    modeByUser.set(userId, mode)
  }

  return employeeIds.map((id) => modeByUser.get(String(id)) ?? null)
}

function resolveDateWindow(assignment: {
  slotTimeRange?: string | null
  shift?: { startTime?: string; endTime?: string } | null
}): { start: string; end: string } | null {
  if (assignment.slotTimeRange && String(assignment.slotTimeRange).trim()) {
    const parts = String(assignment.slotTimeRange)
      .split('-')
      .map((p) => p.trim())
    if (parts.length === 2 && parts[0] && parts[1]) {
      return { start: parts[0], end: parts[1] }
    }
  }
  if (assignment.shift?.startTime && assignment.shift?.endTime) {
    return { start: assignment.shift.startTime, end: assignment.shift.endTime }
  }
  return null
}

/**
 * Persist upcoming/on_duty → on_duty/completed from date + shift/slot end time.
 * Covered, day_off, and absent rows are left unchanged.
 */
async function syncShiftDateLifecycleStatuses(locationId: string, now = new Date()) {
  const rows = await ShiftDate.findAll({
    where: {
      locationId,
      isDeleted: false,
      status: {
        [Op.in]: [
          ShiftEmployeeDateStatus.UPCOMING,
          ShiftEmployeeDateStatus.ON_DUTY,
          // Allow correcting time-completed rows that are actually HK overdue, and vice versa.
          ShiftEmployeeDateStatus.COMPLETED,
          ShiftEmployeeDateStatus.OVERDUE,
        ],
      },
    },
    include: [
      {
        model: ShiftAssignment,
        as: 'shiftAssignment',
        required: true,
        attributes: ['id', 'slotTimeRange'],
        include: [
          {
            model: Shift,
            as: 'shift',
            attributes: ['id', 'startTime', 'endTime'],
          },
        ],
      },
      {
        model: HousekeepingTaskCompletion,
        as: 'housekeepingCompletion',
        required: false,
        attributes: ['id', 'status', 'completedAt', 'extraMinutes', 'isDeleted'],
      },
    ],
  })

  const idsByStatus: Record<string, string[]> = {
    [ShiftEmployeeDateStatus.UPCOMING]: [],
    [ShiftEmployeeDateStatus.ON_DUTY]: [],
    [ShiftEmployeeDateStatus.COMPLETED]: [],
    [ShiftEmployeeDateStatus.OVERDUE]: [],
  }

  for (const row of rows) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const data = row.toJSON() as any
    const hk =
      data.housekeepingCompletion && !data.housekeepingCompletion.isDeleted ? data.housekeepingCompletion : null
    const window = resolveDateWindow({
      slotTimeRange: data.shiftAssignment?.slotTimeRange,
      shift: data.shiftAssignment?.shift,
    })
    const next = resolveLifecycleRosterStatus(
      data.status,
      data.date,
      window?.start,
      window?.end,
      now,
      hk?.status || null,
    )
    if (next !== data.status && idsByStatus[next]) {
      idsByStatus[next].push(data.id)
    }

    // Keep housekeeping completion in sync when roster becomes overdue.
    if (next === ShiftEmployeeDateStatus.OVERDUE && hk && (hk.status === 'PENDING' || hk.status === 'IN_PROGRESS')) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const completion = (row as any).housekeepingCompletion as HousekeepingTaskCompletion | null
        if (completion) {
          completion.status = 'OVERDUE'
          await completion.save()
        }
      } catch (err) {
        logger.error({ err }, 'Failed to mark housekeeping completion overdue during roster sync')
      }
    }
  }

  await Promise.all(
    Object.entries(idsByStatus).map(([status, ids]) => {
      if (ids.length === 0) return Promise.resolve()
      return ShiftDate.update(
        { status: status as ShiftEmployeeDateStatus },
        { where: { id: { [Op.in]: ids }, locationId } },
      )
    }),
  )
}

/**
 * Returns true when employee already has overlapping active duty on the given date/slot.
 */
/** The employee's duty (any location) that clashes with `window` on `date`, or null. */
async function isEmployeeBusyOnDateSlot(params: {
  employeeId: string
  date: string
  locationId: string
  window: { start: string; end: string }
  excludeDateIds?: string[]
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  transaction?: any
}): Promise<StaffClash | null> {
  const { employeeId, date, window, excludeDateIds = [], transaction } = params
  return findStaffClash({
    employeeId,
    intervals: [dutyInterval(String(date).slice(0, 10), window.start, window.end)],
    excludeDateIds,
    transaction,
  })
}

export const createShiftEmployeeDate = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const locationId = asParamString(req.params.locationId)
    const { employeeShiftAssignmentId, date, status } = req.body
    const createdBy = req.user?.id ?? null

    if (!employeeShiftAssignmentId || !date) {
      return res.status(400).json(errorResponse('Missing employeeShiftAssignmentId or date'))
    }

    const assignment = await ShiftAssignment.findOne({
      where: { id: employeeShiftAssignmentId, locationId, isDeleted: false },
    })

    if (!assignment) {
      return res.status(404).json(errorResponse('Employee shift assignment not found at this location'))
    }

    if (!assignment.isWorkingOn(date)) {
      return res
        .status(400)
        .json(
          errorResponse(
            `Employee is not scheduled to work on ${date}` +
              (assignment.workingDays ? ` (working days: ${assignment.workingDays.join(', ')})` : ''),
          ),
        )
    }

    const existing = await ShiftDate.findOne({
      where: { employeeShiftAssignmentId, date, isDeleted: false },
    })
    if (existing) {
      return res.status(400).json(errorResponse('Shift employee date already exists for this assignment and date'))
    }

    const areaId = assignment.areaId
    const shiftDate = await ShiftDate.create({
      employeeShiftAssignmentId,
      date,
      status: status || ShiftEmployeeDateStatus.UPCOMING,
      areaId,
      locationId,
      createdBy,
      updatedBy: createdBy,
    })

    return res.status(201).json(successResponse('Shift employee date created', shiftDate))
  } catch (error) {
    logger.error({ err: error }, 'createShiftEmployeeDate failed')
    return res.status(500).json(errorResponse('Failed to create shift employee date'))
  }
}

export const generateShiftEmployeeDates = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const locationId = asParamString(req.params.locationId)
    const { employeeShiftAssignmentId, fromDate, toDate } = req.body
    const createdBy = req.user?.id ?? null

    if (!employeeShiftAssignmentId || !fromDate || !toDate) {
      return res.status(400).json(errorResponse('Missing employeeShiftAssignmentId, fromDate, or toDate'))
    }

    const assignment = await ShiftAssignment.findOne({
      where: { id: employeeShiftAssignmentId, locationId, isDeleted: false },
    })
    if (!assignment) {
      return res.status(404).json(errorResponse('Employee shift assignment not found'))
    }

    const { created, skipped, dayOff } = await autoGenerateShiftEmployeeDates(
      assignment,
      fromDate,
      toDate,
      locationId,
      createdBy,
    )

    return res.status(201).json(
      successResponse('Shift employee dates generated', {
        created: created.length,
        dayOff: dayOff.length,
        skipped: skipped.length,
        dates: { created, dayOff, skipped },
      }),
    )
  } catch (error) {
    logger.error({ err: error }, 'generateShiftEmployeeDates failed')
    return res.status(500).json(errorResponse('Failed to generate shift employee dates'))
  }
}

export const listShiftEmployeeDates = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const locationId = asParamString(req.params.locationId)
    const { assignmentId, date, status, includeDeleted, employeeId, from, to } = req.query

    // Advance time-based statuses before filtering so completed rows match status queries.
    await syncShiftDateLifecycleStatuses(locationId)

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const where: any = { locationId }
    if (includeDeleted !== 'true') where.isDeleted = false
    if (assignmentId) where.employeeShiftAssignmentId = assignmentId
    if (date) where.date = date
    if (status) where.status = status
    // Optional narrowing for one employee's calendar: their own dates plus dates they cover.
    if (typeof from === 'string' && typeof to === 'string' && from && to) where.date = { [Op.between]: [from, to] }
    if (typeof employeeId === 'string' && employeeId) {
      where[Op.or] = [{ '$shiftAssignment.employeeId$': employeeId }, { coveredByEmployeeId: employeeId }]
    }

    const shiftDates = await ShiftDate.findAll({
      where,
      include: [
        {
          model: ShiftAssignment,
          as: 'shiftAssignment',
          required: true,
          include: [
            {
              model: User,
              as: 'employee',
              where: { isActive: true, isDeleted: false },
              attributes: ['id', 'email', 'username', 'isActive'],
              include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'] }],
            },
            {
              model: Shift,
              as: 'shift',
              attributes: ['id', 'name', 'shiftCode', 'startTime', 'endTime'],
            },
            {
              association: 'area',
              attributes: ['id', 'areaName'],
            },
            {
              association: 'block',
              attributes: ['id', 'block_name'],
            },
            {
              association: 'floor',
              attributes: ['id', 'floor_name', 'floor_number', 'is_virtual'],
            },
            {
              association: 'unit',
              attributes: ['id', 'unit_number'],
            },
            {
              association: 'amenity',
              attributes: ['id', 'name'],
            },
            shiftRoleListInclude,
          ],
        },
        {
          model: User,
          as: 'coveringEmployee',
          attributes: ['id', 'email', 'username'],
          include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'] }],
        },
        {
          model: ShiftArea,
          as: 'area',
          attributes: ['id', 'areaName'],
        },
        {
          model: HousekeepingTaskCompletion,
          as: 'housekeepingCompletion',
          required: false,
          attributes: [
            'id',
            'status',
            'comment',
            'startedAt',
            'completedAt',
            'extraMinutes',
            'attachments',
            'isDeleted',
          ],
          // Keep required:false without a where-clause so missing completions stay LEFT JOINed.
          // Soft-deleted rows are filtered after fetch.
        },
      ],
      order: [['date', 'ASC']],
    })

    const sanitized = shiftDates.map((row) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const json = row.toJSON() as any
      if (json.housekeepingCompletion?.isDeleted) {
        json.housekeepingCompletion = null
      }
      return json
    })

    return res.status(200).json(successResponse('Shift employee dates fetched', sanitized))
  } catch (error) {
    logger.error({ err: error }, 'listShiftEmployeeDates failed')
    return res.status(500).json(errorResponse('Failed to fetch shift employee dates'))
  }
}

export const markDayOff = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const dateId = asParamString(req.params.dateId)
    const locationId = asParamString(req.params.locationId)
    const { leaveType, leaveNote } = req.body
    const updatedBy = req.user?.id ?? null

    if (leaveType && !LEAVE_TYPES.includes(leaveType as LeaveType)) {
      return res.status(400).json(errorResponse(`Invalid leaveType. Must be one of: ${LEAVE_TYPES.join(', ')}`))
    }

    const shiftDate = await ShiftDate.findOne({
      where: { id: dateId, locationId, isDeleted: false },
    })
    if (!shiftDate) {
      return res.status(404).json(errorResponse('Shift employee date not found'))
    }

    await shiftDate.update({
      status: ShiftEmployeeDateStatus.DAY_OFF,
      leaveType: (leaveType as LeaveType) || 'casual',
      leaveNote: leaveNote || null,
      markedBy: updatedBy,
      markedAt: new Date(),
      updatedBy,
    })

    // Leave is the person's, not the property's: their upcoming shifts that day at other
    // properties are marked off too. (A week-off is per roster, so it stays here only.)
    let alsoOffElsewhere = 0
    if ((leaveType || 'casual') !== 'week_off') {
      const ownRow = await ShiftAssignment.findByPk(shiftDate.employeeShiftAssignmentId, { attributes: ['employeeId'] })
      if (ownRow) {
        const elsewhere = await ShiftDate.findAll({
          where: {
            date: shiftDate.date,
            isDeleted: false,
            status: ShiftEmployeeDateStatus.UPCOMING,
            locationId: { [Op.ne]: locationId },
          },
          include: [
            {
              model: ShiftAssignment,
              as: 'shiftAssignment',
              required: true,
              where: { employeeId: ownRow.employeeId, isDeleted: false },
              attributes: ['id'],
            },
          ],
        })
        for (const other of elsewhere) {
          await other.update({
            status: ShiftEmployeeDateStatus.DAY_OFF,
            leaveType: (leaveType as LeaveType) || 'casual',
            leaveNote: 'Leave recorded at another property',
            markedBy: updatedBy,
            markedAt: new Date(),
            updatedBy,
          })
        }
        alsoOffElsewhere = elsewhere.length
      }
    }

    return res
      .status(200)
      .json(
        successResponse(
          alsoOffElsewhere
            ? `Day marked as day off (also off at ${alsoOffElsewhere} shift${alsoOffElsewhere === 1 ? '' : 's'} at other properties)`
            : 'Day marked as day off',
          shiftDate,
        ),
      )
  } catch (error) {
    logger.error({ err: error }, 'markDayOff failed')
    return res.status(500).json(errorResponse('Failed to mark day off'))
  }
}

export const unmarkDayOff = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const dateId = asParamString(req.params.dateId)
    const locationId = asParamString(req.params.locationId)
    const updatedBy = req.user?.id ?? null

    const shiftDate = await ShiftDate.findOne({
      where: { id: dateId, locationId, isDeleted: false },
    })
    if (!shiftDate) {
      return res.status(404).json(errorResponse('Shift employee date not found'))
    }

    if (shiftDate.status !== ShiftEmployeeDateStatus.DAY_OFF) {
      return res.status(400).json(errorResponse('This shift date is not currently marked as day off'))
    }

    // The employee may have taken other duty (at any property) for this time since the day off.
    const ownRow = await ShiftAssignment.findByPk(shiftDate.employeeShiftAssignmentId, {
      include: [{ model: Shift, as: 'shift', attributes: ['startTime', 'endTime'] }],
    })
    if (ownRow) {
      const window = rosterWindow((ownRow as ShiftAssignment & { shift?: Shift }).shift, ownRow.slotTimeRange)
      const clash = await findStaffClash({
        employeeId: ownRow.employeeId,
        intervals: [dutyInterval(String(shiftDate.date).slice(0, 10), window.start, window.end)],
        excludeAssignmentIds: [ownRow.id],
      })
      if (clash) {
        return res.status(400).json(errorResponse(`Cannot restore this day: ${clashMessage(clash, locationId)}`))
      }
    }

    await shiftDate.update({
      status: ShiftEmployeeDateStatus.UPCOMING,
      leaveType: null,
      leaveNote: null,
      markedBy: null,
      markedAt: null,
      updatedBy,
    })

    return res.status(200).json(successResponse('Day off removed; status restored to upcoming', shiftDate))
  } catch (error) {
    logger.error({ err: error }, 'unmarkDayOff failed')
    return res.status(500).json(errorResponse('Failed to unmark day off'))
  }
}

export const coverShiftEmployeeDate = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const dateId = asParamString(req.params.dateId)
    const locationId = asParamString(req.params.locationId)
    const { coveredByEmployeeId, notes } = req.body
    const updatedBy = req.user?.id ?? null

    if (!coveredByEmployeeId) {
      return res.status(400).json(errorResponse('Missing coveredByEmployeeId'))
    }

    const shiftDate = await ShiftDate.findOne({
      where: { id: dateId, locationId, isDeleted: false },
      include: [
        {
          model: ShiftAssignment,
          as: 'shiftAssignment',
          include: [
            { model: User, as: 'employee', attributes: ['id'] },
            {
              model: Shift,
              as: 'shift',
              attributes: ['id', 'name', 'startTime', 'endTime'],
            },
          ],
        },
      ],
    })

    if (!shiftDate) {
      return res.status(404).json(errorResponse('Shift employee date not found'))
    }

    const coveringUser = await User.findOne({
      where: { id: coveredByEmployeeId, isActive: true, isDeleted: false },
    })
    if (!coveringUser) {
      return res.status(404).json(errorResponse('Covering employee not found or inactive'))
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const originalEmployeeId = (shiftDate as any).shiftAssignment?.employeeId as string | undefined
    const originalRole = originalEmployeeId ? await getUserRoleCode(originalEmployeeId, locationId) : undefined
    const coveringRole = await getUserRoleCode(coveredByEmployeeId, locationId)

    if (originalRole && coveringRole && !isSameRoleGroup(coveringRole, originalRole)) {
      return res
        .status(400)
        .json(
          errorResponse(
            `Role mismatch: A shift assigned to a '${originalRole}' can only be covered by an employee with a matching role.`,
          ),
        )
    }

    // A shift for one role (e.g. Driver) is covered by someone in that role's department here.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const coverRole = await limitedRoleOf((shiftDate as any).shiftAssignment)
    if (coverRole && !(await holdsDepartmentAt(coveredByEmployeeId, locationId, coverRole.departmentId))) {
      return res
        .status(400)
        .json(
          errorResponse(
            `This shift is for the ${shiftRoleLabel(coverRole)} role (${coverRole.department?.name || 'its department'}); choose someone in that department at this property.`,
          ),
        )
    }
    if (!coverRole && (await rolesAt(coveredByEmployeeId, locationId)).length === 0) {
      return res.status(400).json(errorResponse('Choose someone who works at this property to cover the shift.'))
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const assignment = (shiftDate as any).shiftAssignment
    const coverWindow = resolveDateWindow({
      slotTimeRange: assignment?.slotTimeRange,
      shift: assignment?.shift,
    })
    if (coverWindow) {
      const busy = await isEmployeeBusyOnDateSlot({
        employeeId: coveredByEmployeeId,
        date: shiftDate.date,
        locationId,
        window: coverWindow,
        excludeDateIds: [dateId],
      })
      if (busy) {
        return res
          .status(400)
          .json(
            errorResponse(
              `Selected employee is not available for this day and time slot (${clashMessage(busy, locationId)}). Choose someone without an overlapping roster.`,
            ),
          )
      }
    }

    await shiftDate.update({
      coveredByEmployeeId,
      status: ShiftEmployeeDateStatus.COVERED,
      notes,
      markedBy: updatedBy,
      markedAt: new Date(),
      updatedBy,
    })

    return res.status(200).json(successResponse('Shift employee date coverage updated', shiftDate))
  } catch (error) {
    logger.error({ err: error }, 'coverShiftEmployeeDate failed')
    return res.status(500).json(errorResponse('Failed to update coverage'))
  }
}

export const swapShiftEmployeeDates = async (req: AuthenticatedRequest, res: Response) => {
  const transaction = await sequelize.transaction()
  try {
    const locationId = asParamString(req.params.locationId)
    const dateId = asParamString(req.params.dateId)
    const { targetDateId, notes } = req.body
    const updatedBy = req.user?.id ?? null

    if (!targetDateId) {
      await transaction.rollback()
      return res.status(400).json(errorResponse('Missing targetDateId'))
    }

    const source = await ShiftDate.findOne({
      where: { id: dateId, locationId, isDeleted: false },
      include: [
        {
          model: ShiftAssignment,
          as: 'shiftAssignment',
          include: [
            {
              model: Shift,
              as: 'shift',
              attributes: ['id', 'name', 'startTime', 'endTime'],
            },
          ],
        },
      ],
      transaction,
    })

    const target = await ShiftDate.findOne({
      where: { id: targetDateId, locationId, isDeleted: false },
      include: [
        {
          model: ShiftAssignment,
          as: 'shiftAssignment',
          include: [
            {
              model: Shift,
              as: 'shift',
              attributes: ['id', 'name', 'startTime', 'endTime'],
            },
          ],
        },
      ],
      transaction,
    })

    if (!source || !target) {
      await transaction.rollback()
      return res.status(404).json(errorResponse('One or both shift employee dates not found'))
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const sourceEmpId = (source as any).shiftAssignment?.employeeId as string | undefined
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const targetEmpId = (target as any).shiftAssignment?.employeeId as string | undefined

    if (!sourceEmpId || !targetEmpId) {
      await transaction.rollback()
      return res.status(400).json(errorResponse('Invalid shift assignments for swapping'))
    }

    if (sourceEmpId === targetEmpId) {
      await transaction.rollback()
      return res.status(400).json(errorResponse('Swap requires selecting another employee’s shift date'))
    }

    const sourceRole = await getUserRoleCode(sourceEmpId, locationId)
    const targetRole = await getUserRoleCode(targetEmpId, locationId)

    if (!isSameRoleGroup(sourceRole, targetRole)) {
      await transaction.rollback()
      return res
        .status(400)
        .json(
          errorResponse(
            'Shift swap is only permitted between employees of the same professional role group (e.g. Doctor with Doctor, Nurse with Nurse).',
          ),
        )
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const sourceAssignment = (source as any).shiftAssignment
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const targetAssignment = (target as any).shiftAssignment

    // Each takes over the other's day: a shift for one role needs someone in that role's department.
    for (const [assignmentForRole, taker] of [
      [sourceAssignment, targetEmpId],
      [targetAssignment, sourceEmpId],
    ] as const) {
      const role = await limitedRoleOf(assignmentForRole, transaction)
      const allowed = role
        ? await holdsDepartmentAt(taker, locationId, role.departmentId, transaction)
        : (await rolesAt(taker, locationId, transaction)).length > 0
      if (!allowed) {
        await transaction.rollback()
        return res
          .status(400)
          .json(
            errorResponse(
              role
                ? `One of these shifts is for the ${shiftRoleLabel(role)} role (${role.department?.name || 'its department'}); both employees need that department at this property to swap.`
                : 'Both employees need a role at this property to swap.',
            ),
          )
      }
    }
    const sourceWindow = resolveDateWindow({
      slotTimeRange: sourceAssignment?.slotTimeRange,
      shift: sourceAssignment?.shift,
    })
    const targetWindow = resolveDateWindow({
      slotTimeRange: targetAssignment?.slotTimeRange,
      shift: targetAssignment?.shift,
    })

    if (sourceWindow) {
      const targetBusyOnSource = await isEmployeeBusyOnDateSlot({
        employeeId: targetEmpId,
        date: source.date,
        locationId,
        window: sourceWindow,
        excludeDateIds: [source.id, target.id],
        transaction,
      })
      if (targetBusyOnSource) {
        await transaction.rollback()
        return res
          .status(400)
          .json(
            errorResponse(
              `Selected employee is not available for this day and time slot (${clashMessage(targetBusyOnSource, locationId)}). Choose a swap target without overlapping duty.`,
            ),
          )
      }
    }

    if (targetWindow) {
      const sourceBusyOnTarget = await isEmployeeBusyOnDateSlot({
        employeeId: sourceEmpId,
        date: target.date,
        locationId,
        window: targetWindow,
        excludeDateIds: [source.id, target.id],
        transaction,
      })
      if (sourceBusyOnTarget) {
        await transaction.rollback()
        return res
          .status(400)
          .json(
            errorResponse(
              `Current employee is not available for the selected swap day and time slot (${clashMessage(sourceBusyOnTarget, locationId)}).`,
            ),
          )
      }
    }

    const swapNote = typeof notes === 'string' && notes.trim() ? notes.trim() : null

    await source.update(
      {
        coveredByEmployeeId: targetEmpId,
        status: ShiftEmployeeDateStatus.COVERED,
        notes: swapNote,
        markedBy: updatedBy,
        markedAt: new Date(),
        updatedBy,
      },
      { transaction },
    )

    await target.update(
      {
        coveredByEmployeeId: sourceEmpId,
        status: ShiftEmployeeDateStatus.COVERED,
        notes: swapNote,
        markedBy: updatedBy,
        markedAt: new Date(),
        updatedBy,
      },
      { transaction },
    )

    await transaction.commit()

    return res.status(200).json(
      successResponse('Shift employee dates swapped successfully', {
        source,
        target,
      }),
    )
  } catch (error) {
    await transaction.rollback()
    logger.error({ err: error }, 'swapShiftEmployeeDates failed')
    return res.status(500).json(errorResponse('Failed to swap shift employee dates'))
  }
}

// ── Shift resident pool ───────────────────────────────────────────────────────
const OCCUPIED_STATUSES = [OccupancyStatus.OWNER_OCCUPIED, OccupancyStatus.TENANT_OCCUPIED]

export const createShiftResidentPool = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const locationId = asParamString(req.params.locationId)
    const { shiftEmployeeDateId, unitId, fromTime, toTime, notes } = req.body
    const createdBy = req.user?.id ?? null

    if (!shiftEmployeeDateId || !unitId) {
      return res.status(400).json(errorResponse('Missing shiftEmployeeDateId or unitId'))
    }

    const shiftDate = await ShiftDate.findOne({
      where: { id: shiftEmployeeDateId, locationId, isDeleted: false },
    })
    if (!shiftDate) {
      return res.status(404).json(errorResponse('Shift employee date not found'))
    }

    const unit = await PropertyUnit.findOne({
      where: {
        id: unitId,
        isDeleted: false,
        occupancyStatus: { [Op.in]: OCCUPIED_STATUSES },
      },
      include: [
        {
          model: PropertyFloor,
          as: 'floor',
          required: true,
          where: { isDeleted: false },
          include: [
            {
              model: PropertyBlock,
              as: 'block',
              required: true,
              where: { propertyId: locationId, isDeleted: false },
            },
          ],
        },
      ],
    })
    if (!unit) {
      return res.status(404).json(errorResponse('Occupied flat not found at this location'))
    }

    const existing = await ShiftResidentPool.findOne({
      where: { shiftEmployeeDateId, unitId, isDeleted: false },
    })
    if (existing) {
      return res.status(400).json(errorResponse('Flat already assigned to this shift date'))
    }

    const poolEntry = await ShiftResidentPool.create({
      shiftEmployeeDateId,
      unitId,
      fromTime,
      toTime,
      notes,
      locationId,
      createdBy,
      updatedBy: createdBy,
    })

    return res.status(201).json(successResponse('Flat added to shift pool', poolEntry))
  } catch (error) {
    logger.error({ err: error }, 'createShiftResidentPool failed')
    return res.status(500).json(errorResponse('Failed to add flat to shift pool'))
  }
}

export const listShiftResidentPool = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const locationId = asParamString(req.params.locationId)
    const { shiftEmployeeDateId, unitId, date } = req.query

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const where: any = { locationId, isDeleted: false }
    if (shiftEmployeeDateId) where.shiftEmployeeDateId = shiftEmployeeDateId
    if (unitId) where.unitId = unitId

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const dateWhere: any = { isDeleted: false }
    if (date) dateWhere.date = date

    const poolEntries = await ShiftResidentPool.findAll({
      where,
      include: [
        {
          model: PropertyUnit,
          as: 'unit',
          attributes: ['id', 'unit_number', 'occupancyStatus'],
          include: [
            {
              model: PropertyFloor,
              as: 'floor',
              attributes: ['id', 'floor_name', 'floor_number', 'is_virtual'],
              include: [
                {
                  model: PropertyBlock,
                  as: 'block',
                  attributes: ['id', 'block_name'],
                },
              ],
            },
          ],
        },
        {
          model: ShiftDate,
          as: 'shiftEmployeeDate',
          where: dateWhere,
          required: true,
          include: [
            {
              model: ShiftAssignment,
              as: 'shiftAssignment',
              include: [
                {
                  model: User,
                  as: 'employee',
                  attributes: ['id', 'email', 'username'],
                  include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'] }],
                },
                {
                  model: Shift,
                  as: 'shift',
                  attributes: ['id', 'name', 'startTime', 'endTime'],
                },
              ],
            },
            {
              model: User,
              as: 'coveringEmployee',
              attributes: ['id', 'email', 'username'],
              include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'] }],
            },
          ],
        },
      ],
      order: [['createdAt', 'DESC']],
    })

    return res.status(200).json(successResponse('Shift resident pool entries fetched', poolEntries))
  } catch (error) {
    logger.error({ err: error }, 'listShiftResidentPool failed')
    return res.status(500).json(errorResponse('Failed to fetch shift resident pool entries'))
  }
}

export const deleteShiftResidentPool = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const poolId = asParamString(req.params.poolId)
    const locationId = asParamString(req.params.locationId)
    const updatedBy = req.user?.id ?? null

    const entry = await ShiftResidentPool.findOne({
      where: { id: poolId, locationId, isDeleted: false },
    })
    if (!entry) {
      return res.status(404).json(errorResponse('Shift resident pool entry not found'))
    }

    await entry.update({
      isDeleted: true,
      isActive: false,
      updatedBy,
    })

    return res.status(200).json(successResponse('Flat removed from shift pool', { id: poolId }))
  } catch (error) {
    logger.error({ err: error }, 'deleteShiftResidentPool failed')
    return res.status(500).json(errorResponse('Failed to remove flat from shift pool'))
  }
}

// ── Areas (legacy /shift-roster mount) ────────────────────────────────────────
const propertyInclude = {
  model: Property,
  as: 'property',
  attributes: ['id', 'property_name', 'isActive'],
}

export const createArea = async (req: AuthenticatedRequest, res: Response) => {
  const transaction = await sequelize.transaction()
  const locationId = asParamString(req.params.locationId)

  try {
    const { areaName, areaType, location, capacity, status = RosterAreaStatus.ACTIVE, description } = req.body
    const createdBy = req.user?.id

    if (locationId === 'all') {
      await transaction.rollback()
      return res.status(400).json(errorResponse("Cannot create area for 'all' locations. Please specify a location."))
    }

    const locationRecord = await Property.findByPk(locationId, { transaction })
    if (!locationRecord) {
      await transaction.rollback()
      return res.status(404).json(errorResponse('Location not found'))
    }

    const area = await ShiftArea.create(
      {
        areaName: String(areaName).trim(),
        areaType,
        location: String(location).trim(),
        capacity: capacity?.trim(),
        status,
        description: description?.trim(),
        locationId,
        createdBy: createdBy || null,
        updatedBy: createdBy || null,
      },
      { transaction },
    )

    await transaction.commit()

    const areaWithDetails = await ShiftArea.findByPk(area.id, {
      include: [propertyInclude],
    })

    return res.status(201).json(successResponse('Area created successfully', { area: areaWithDetails }))
  } catch (error) {
    await transaction.rollback()
    console.error('Error creating area:', error)
    return res.status(500).json(errorResponse('Failed to create area'))
  }
}

export const getAreas = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const locationId = asParamString(req.params.locationId)
    const { page = 1, limit = 10, search = '', sortBy = 'createdAt', sortOrder = 'DESC', areaType, status } = req.query

    const offset = (Number(page) - 1) * Number(limit)
    const whereConditions: Record<string, unknown> = {
      locationId,
      isDeleted: false,
    }

    if (search) {
      whereConditions[Op.or as unknown as string] = [
        { areaName: { [Op.like]: `%${search}%` } },
        { location: { [Op.like]: `%${search}%` } },
        { description: { [Op.like]: `%${search}%` } },
      ]
    }
    if (areaType) whereConditions.areaType = areaType
    if (status) whereConditions.status = status

    const { count, rows: areas } = await ShiftArea.findAndCountAll({
      where: whereConditions,
      include: [propertyInclude],
      order: [[sortBy as string, sortOrder as string]],
      limit: Number(limit),
      offset,
      distinct: true,
    })

    const summary = {
      totalAreas: count,
      activeAreas: areas.filter((a) => a.status === RosterAreaStatus.ACTIVE).length,
      inactiveAreas: areas.filter((a) => a.status === RosterAreaStatus.INACTIVE).length,
    }

    return res.status(200).json(
      successResponse('Areas retrieved successfully', {
        areas,
        summary,
        pagination: {
          currentPage: Number(page),
          totalPages: Math.ceil(count / Number(limit)),
          totalItems: count,
          itemsPerPage: Number(limit),
        },
      }),
    )
  } catch (error) {
    console.error('Error fetching areas:', error)
    return res.status(500).json(errorResponse('Failed to fetch areas'))
  }
}

export const updateArea = async (req: AuthenticatedRequest, res: Response) => {
  const transaction = await sequelize.transaction()
  const areaId = asParamString(req.params.areaId)

  try {
    const { areaName, areaType, location, capacity, status, description } = req.body
    const updatedBy = req.user?.id

    const area = await ShiftArea.findByPk(areaId, { transaction })
    if (!area || area.isDeleted) {
      await transaction.rollback()
      return res.status(404).json(errorResponse('Area not found'))
    }

    await area.update(
      {
        areaName: areaName?.trim(),
        areaType,
        location: location?.trim(),
        capacity: capacity?.trim(),
        status,
        description: description?.trim(),
        updatedBy: updatedBy || null,
      } as never,
      { transaction },
    )

    await transaction.commit()

    const updatedArea = await ShiftArea.findByPk(area.id, { include: [propertyInclude] })
    return res.status(200).json(successResponse('Area updated successfully', { area: updatedArea }))
  } catch (error) {
    await transaction.rollback()
    console.error('Error updating area:', error)
    return res.status(500).json(errorResponse('Failed to update area'))
  }
}

export const deleteArea = async (req: AuthenticatedRequest, res: Response) => {
  const transaction = await sequelize.transaction()
  const areaId = asParamString(req.params.areaId)

  try {
    const updatedBy = req.user?.id
    const area = await ShiftArea.findByPk(areaId, { transaction })
    if (!area || area.isDeleted) {
      await transaction.rollback()
      return res.status(404).json(errorResponse('Area not found'))
    }

    const activeAssignment = await ShiftAssignment.findOne({
      where: {
        areaId,
        isActive: true,
        isDeleted: false,
      },
      transaction,
    })

    if (activeAssignment) {
      await transaction.rollback()
      return res
        .status(400)
        .json(errorResponse('Cannot delete area. This area has active shift assignments. Please remove them first.'))
    }

    await area.update({ isDeleted: true, updatedBy: updatedBy || null } as never, { transaction })
    await transaction.commit()
    return res.status(200).json(successResponse('Area deleted successfully'))
  } catch (error) {
    await transaction.rollback()
    console.error('Error deleting area:', error)
    return res.status(500).json(errorResponse('Failed to delete area'))
  }
}
