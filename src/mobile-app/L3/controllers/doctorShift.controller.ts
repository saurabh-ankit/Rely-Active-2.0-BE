import type { Response } from 'express'
import { Op } from 'sequelize'
import { AppointmentStatus } from '../../../enums/appointment.enum.js'
import { ShiftEmployeeDateStatus } from '../../../enums/roster.enum.js'
import type { AuthenticatedRequest } from '../../../middlewares/authenticate.js'
import {
  DoctorAppointment,
  PropertyBlock,
  PropertyFloor,
  PropertyUnit,
  Resident,
  ResidentFamilyMember,
  Shift,
  ShiftArea,
  ShiftAssignment,
  ShiftDate,
  User,
  UserDetail,
} from '../../../models/index.js'
import {
  appointmentAvailability,
  dueMoment,
  loadAvailability,
  residentAvailability,
} from '../../../services/residentAvailability.service.js'
import { todayYmdLocal } from '../../../utils/roster.util.js'
import { getStaffCareTeamSubjects, resolveUserLocationId } from './medical.controller.js'
import { doctorConsultationFee } from '../../../services/billing/consultationFee.js'

const ACTIVE_BOOKING_STATUSES = [AppointmentStatus.PENDING, AppointmentStatus.CONFIRMED, AppointmentStatus.ATTENDED]

const WEEK_DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const

type ShiftWithTimes = Shift & {
  name?: string
  startTime?: string
  endTime?: string
}

type AreaRel = { id?: string; areaName?: string }
type BlockRel = { id?: string; block_name?: string }
type FloorRel = { id?: string; floor_name?: string | null; floor_number?: number | null }
type UnitRel = { id?: string; unit_number?: string }

type AssignmentWithRelations = ShiftAssignment & {
  employee?: User & { profile?: UserDetail }
  shift?: ShiftWithTimes
  workingDays?: string[] | null
  slotTimeRange?: string | null
  areaId?: string | null
  blockId?: string | null
  floorId?: string | null
  unitId?: string | null
  startDate?: string
  endDate?: string
  area?: AreaRel | null
  block?: BlockRel | null
  floor?: FloorRel | null
  unit?: UnitRel | null
}

type ShiftDateWithAssignment = ShiftDate & {
  shiftAssignment?: AssignmentWithRelations
}

function formatResident(resident: Resident) {
  const data = resident.toJSON ? (resident.toJSON() as Resident) : resident
  return {
    id: data.id,
    firstName: data.firstName,
    lastName: data.lastName,
    fullName: `${data.firstName || ''} ${data.lastName || ''}`.trim(),
    username: data.username,
    profilePhoto: data.photoUrl,
    contact_email: data.email,
    contact_phone: data.phone,
    dob: data.dob,
    gender: data.gender,
  }
}

function formatFamilyMember(fm: ResidentFamilyMember) {
  const data = fm.toJSON ? (fm.toJSON() as ResidentFamilyMember) : fm
  return {
    id: data.id,
    firstName: data.firstName,
    lastName: data.lastName,
    fullName: `${data.firstName || ''} ${data.lastName || ''}`.trim(),
    relation: data.relation,
    profilePhoto: data.photoUrl,
    contact_email: data.email,
    contact_phone: data.phone,
  }
}

function formatPatientDisplay(resident?: Resident | null, familyMember?: ResidentFamilyMember | null) {
  if (familyMember) {
    const fm = formatFamilyMember(familyMember)
    return {
      ...fm,
      isFamilyMember: true,
      displayLabel: fm.fullName || 'Family Member',
    }
  }
  if (resident) {
    const r = formatResident(resident)
    return {
      ...r,
      isFamilyMember: false,
      displayLabel: r.fullName || 'Resident',
    }
  }
  return null
}

function formatDoctor(employee?: (User & { profile?: UserDetail }) | null) {
  if (!employee) return null
  const data = employee.toJSON ? (employee.toJSON() as User & { profile?: UserDetail }) : employee
  const firstName = data.profile?.firstName || ''
  const lastName = data.profile?.lastName || ''
  return {
    id: data.id,
    firstName,
    lastName,
    fullName: `${firstName} ${lastName}`.trim() || data.username || data.email || 'Doctor',
    email: data.email,
    username: data.username,
  }
}

function ymdFromDate(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function buildLocationLabel(assignment?: AssignmentWithRelations | null): string | null {
  if (!assignment) return null
  if (assignment.area?.areaName) return assignment.area.areaName

  const parts: string[] = []
  if (assignment.block?.block_name) parts.push(assignment.block.block_name)
  if (assignment.floor) {
    parts.push(assignment.floor.floor_name || `Floor ${assignment.floor.floor_number}`)
  }
  if (assignment.unit?.unit_number) {
    parts.push(assignment.unit.unit_number)
  } else if (assignment.floorId && !assignment.unitId) {
    parts.push('Entire floor')
  } else if (assignment.blockId && !assignment.floorId) {
    parts.push('Entire block')
  }
  return parts.length ? parts.join(' · ') : null
}

function formatAssignmentLocation(assignment?: AssignmentWithRelations | null) {
  return {
    locationLabel: buildLocationLabel(assignment),
    blockId: assignment?.blockId || null,
    floorId: assignment?.floorId || null,
    unitId: assignment?.unitId || null,
    areaId: assignment?.areaId || null,
    blockName: assignment?.block?.block_name || null,
    floorName: assignment?.floor?.floor_name || null,
    floorNumber: assignment?.floor?.floor_number ?? null,
    unitNumber: assignment?.unit?.unit_number || null,
    areaName: assignment?.area?.areaName || null,
  }
}

function assignmentIncludeForLocation() {
  return [
    {
      model: Shift,
      as: 'shift',
      attributes: ['id', 'name', 'startTime', 'endTime'],
    },
    {
      model: ShiftArea,
      as: 'area',
      attributes: ['id', 'areaName'],
      required: false,
    },
    {
      model: PropertyBlock,
      as: 'block',
      attributes: ['id', 'block_name'],
      required: false,
    },
    {
      model: PropertyFloor,
      as: 'floor',
      attributes: ['id', 'floor_name', 'floor_number', 'is_virtual'],
      required: false,
    },
    {
      model: PropertyUnit,
      as: 'unit',
      attributes: ['id', 'unit_number'],
      required: false,
    },
  ]
}

async function loadDoctorShiftDate(
  shiftEmployeeDateId: string,
  doctorId: string,
  locationId: string,
): Promise<ShiftDateWithAssignment | null> {
  return (await ShiftDate.findOne({
    where: { id: shiftEmployeeDateId, locationId, isDeleted: false },
    include: [
      {
        model: ShiftAssignment,
        as: 'shiftAssignment',
        where: { isDeleted: false, employeeId: doctorId },
        required: true,
        include: [
          {
            model: User,
            as: 'employee',
            attributes: ['id', 'email', 'username'],
            include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'] }],
          },
          ...assignmentIncludeForLocation(),
        ],
      },
    ],
  })) as ShiftDateWithAssignment | null
}

function resolveShiftTimeRange(assignment?: AssignmentWithRelations | null): string | null {
  const shift = assignment?.shift
  return (
    assignment?.slotTimeRange || (shift?.startTime && shift?.endTime ? `${shift.startTime} - ${shift.endTime}` : null)
  )
}

/**
 * Ensure ShiftDate rows exist for the doctor's assignments in [rangeStart, rangeEnd].
 */
async function ensureDoctorShiftDates(
  doctorId: string,
  locationId: string,
  rangeStart: string,
  rangeEnd: string,
): Promise<void> {
  const assignments = (await ShiftAssignment.findAll({
    where: {
      locationId,
      employeeId: doctorId,
      isDeleted: false,
      endDate: { [Op.gte]: rangeStart },
      startDate: { [Op.lte]: rangeEnd },
    },
  })) as AssignmentWithRelations[]

  for (const assignment of assignments) {
    const start = assignment.startDate > rangeStart ? assignment.startDate : rangeStart
    const end = assignment.endDate < rangeEnd ? assignment.endDate : rangeEnd
    if (start > end) continue

    const cur = new Date(`${start}T00:00:00`)
    const last = new Date(`${end}T00:00:00`)

    for (let d = new Date(cur); d <= last; d.setDate(d.getDate() + 1)) {
      if (assignment.workingDays && assignment.workingDays.length > 0) {
        const dayName = WEEK_DAYS[d.getDay()]
        if (!dayName || !assignment.workingDays.includes(dayName)) continue
      }
      const dateStr = ymdFromDate(d)

      const existing = await ShiftDate.findOne({
        where: {
          employeeShiftAssignmentId: assignment.id,
          date: dateStr,
          locationId,
          isDeleted: false,
        },
      })
      if (!existing) {
        await ShiftDate.create({
          employeeShiftAssignmentId: assignment.id,
          date: dateStr,
          locationId,
          areaId: assignment.areaId || null,
          status: ShiftEmployeeDateStatus.UPCOMING,
        })
      }
    }
  }
}

/**
 * GET /api/v1/mobile/l3/medical/doctor/shifts?filter=today|upcoming
 * Doctor-scoped shift/roster days for the logged-in doctor (visiting or in-house).
 */
export async function getDoctorShifts(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const doctorId = req.user?.id
    if (!doctorId) {
      res.status(401).json({ success: false, message: 'Unauthorized' })
      return
    }

    const locationId = await resolveUserLocationId(req)
    if (!locationId || locationId === 'all' || locationId === 'global') {
      res.status(400).json({ success: false, message: 'Unable to resolve staff location' })
      return
    }

    const filter = String(req.query.filter || 'upcoming').toLowerCase()
    if (filter !== 'today' && filter !== 'upcoming') {
      res.status(400).json({ success: false, message: 'filter must be today or upcoming' })
      return
    }

    const today = todayYmdLocal()
    const horizon = new Date()
    horizon.setDate(horizon.getDate() + 45)
    const horizonStr = todayYmdLocal(horizon)

    const ensureStart = filter === 'today' ? today : today
    const ensureEnd = filter === 'today' ? today : horizonStr
    await ensureDoctorShiftDates(doctorId, locationId, ensureStart, ensureEnd)

    const dateWhere = filter === 'today' ? { date: today } : { date: { [Op.gt]: today, [Op.lte]: horizonStr } }

    const shiftDates = (await ShiftDate.findAll({
      where: {
        locationId,
        isDeleted: false,
        ...dateWhere,
        status: { [Op.notIn]: [ShiftEmployeeDateStatus.DAY_OFF, ShiftEmployeeDateStatus.ABSENT] },
      },
      include: [
        {
          model: ShiftAssignment,
          as: 'shiftAssignment',
          where: {
            isDeleted: false,
            employeeId: doctorId,
          },
          required: true,
          include: assignmentIncludeForLocation(),
        },
      ],
      order: [['date', 'ASC']],
    })) as ShiftDateWithAssignment[]

    const shifts = []
    for (const sd of shiftDates) {
      const assignment = sd.shiftAssignment
      const shift = assignment?.shift
      const timeRange = resolveShiftTimeRange(assignment)
      const location = formatAssignmentLocation(assignment)

      const bookedCount = await DoctorAppointment.count({
        where: {
          shiftEmployeeDateId: sd.id,
          locationId,
          isDeleted: false,
          status: { [Op.in]: ACTIVE_BOOKING_STATUSES },
        },
      })

      shifts.push({
        shiftEmployeeDateId: sd.id,
        date: sd.date,
        status: sd.status,
        shiftName: shift?.name || 'Shift',
        timeRange,
        shift: shift
          ? {
              id: shift.id,
              name: shift.name,
              startTime: shift.startTime,
              endTime: shift.endTime,
            }
          : null,
        bookedCount,
        ...location,
      })
    }

    res.status(200).json({
      success: true,
      message: 'Doctor shifts fetched successfully',
      data: { shifts },
    })
  } catch (err) {
    console.error('Get Doctor Shifts Error:', err)
    res.status(500).json({ success: false, message: 'Failed to fetch doctor shifts' })
  }
}

/**
 * GET /api/v1/mobile/l3/medical/doctor/shifts/:shiftEmployeeDateId/bookings
 * Appointment bookings for a shift day owned by the logged-in doctor.
 */
export async function getDoctorShiftBookings(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const doctorId = req.user?.id
    if (!doctorId) {
      res.status(401).json({ success: false, message: 'Unauthorized' })
      return
    }

    const locationId = await resolveUserLocationId(req)
    if (!locationId || locationId === 'all' || locationId === 'global') {
      res.status(400).json({ success: false, message: 'Unable to resolve staff location' })
      return
    }

    const shiftEmployeeDateId = String(req.params.shiftEmployeeDateId || '').trim()
    if (!shiftEmployeeDateId) {
      res.status(400).json({ success: false, message: 'shiftEmployeeDateId is required' })
      return
    }

    const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1)
    const limit = Math.max(1, Math.min(100, parseInt(String(req.query.limit || '50'), 10) || 50))
    const status = typeof req.query.status === 'string' ? req.query.status.trim() : ''
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : ''

    const shiftDate = await loadDoctorShiftDate(shiftEmployeeDateId, doctorId, locationId)

    if (!shiftDate) {
      res.status(404).json({ success: false, message: 'Doctor shift date not found' })
      return
    }

    const offset = (page - 1) * limit
    const whereClause: Record<string, unknown> = {
      shiftEmployeeDateId,
      locationId,
      isDeleted: false,
    }
    if (status) whereClause.status = status
    const { count, rows } = await DoctorAppointment.findAndCountAll({
      where: whereClause,
      include: [
        {
          model: Resident,
          as: 'resident',
          attributes: ['id', 'firstName', 'lastName', 'username', 'photoUrl', 'email', 'phone', 'dob', 'gender'],
          required: true,
        },
        {
          model: ResidentFamilyMember,
          as: 'familyMember',
          attributes: ['id', 'firstName', 'lastName', 'relation', 'photoUrl', 'email', 'phone'],
          required: false,
        },
      ],
      order: [['bookedAt', 'DESC']],
      limit,
      offset,
    })

    let filteredRows = rows
    if (search) {
      const q = search.toLowerCase()
      filteredRows = rows.filter((row) => {
        const data = row.toJSON() as DoctorAppointment & {
          resident?: Resident
          familyMember?: ResidentFamilyMember
        }
        const haystack = [
          data.resident?.firstName,
          data.resident?.lastName,
          data.resident?.email,
          data.resident?.phone,
          data.resident?.username,
          data.familyMember?.firstName,
          data.familyMember?.lastName,
          data.familyMember?.email,
          data.familyMember?.phone,
          data.familyMember?.relation,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        return haystack.includes(q)
      })
    }

    const doctor = formatDoctor(shiftDate.shiftAssignment?.employee)
    const shift = shiftDate.shiftAssignment?.shift
    const shiftName = shift?.name || 'Shift'
    const timeRange = resolveShiftTimeRange(shiftDate.shiftAssignment)
    const location = formatAssignmentLocation(shiftDate.shiftAssignment)

    const availability = await loadAvailability(filteredRows.map((row) => row.residentId))
    const bookings = filteredRows.map((row) => {
      const data = row.toJSON() as DoctorAppointment & {
        resident?: Resident
        familyMember?: ResidentFamilyMember
      }
      const resident = data.resident ? formatResident(data.resident) : null
      const familyMember = data.familyMember ? formatFamilyMember(data.familyMember) : null
      const patient = formatPatientDisplay(data.resident, data.familyMember)
      return {
        id: data.id,
        shiftEmployeeDateId: data.shiftEmployeeDateId,
        residentId: data.residentId,
        familyMemberId: data.familyMemberId || null,
        doctorId: data.doctorId,
        appointmentDate: data.appointmentDate,
        slotTimeRange: data.slotTimeRange,
        status: data.status,
        bookedAt: data.bookedAt,
        cancelledAt: data.cancelledAt,
        cancellationReason: data.cancellationReason,
        attendedAt: data.attendedAt,
        notes: data.notes,
        resident,
        familyMember,
        patient,
        doctor,
        shiftName,
        availability: appointmentAvailability(
          availability,
          row,
          dueMoment(String(row.appointmentDate), row.slotTimeRange),
        ),
      }
    })

    const totalCount = search ? bookings.length : count

    res.status(200).json({
      success: true,
      message: 'Appointment bookings retrieved successfully',
      data: {
        shift: {
          shiftEmployeeDateId: shiftDate.id,
          date: shiftDate.date,
          status: shiftDate.status,
          shiftName,
          timeRange,
          ...location,
        },
        bookings,
        pagination: {
          currentPage: page,
          totalPages: Math.ceil(totalCount / limit) || 1,
          totalCount,
          limit,
          hasNextPage: offset + limit < totalCount,
          hasPrevPage: page > 1,
          nextPage: offset + limit < totalCount ? page + 1 : null,
          prevPage: page > 1 ? page - 1 : null,
        },
      },
    })
  } catch (err) {
    console.error('Get Doctor Shift Bookings Error:', err)
    res.status(500).json({ success: false, message: 'Failed to fetch appointment bookings' })
  }
}

/**
 * GET /api/v1/mobile/l3/medical/doctor/shifts/:shiftEmployeeDateId/residents
 * Residents living in the shift assignment's tower/floor/flat scope (in-house).
 */
/** Whether the resident's flat is inside the roster's tower / floor / flat (no place = everywhere). */
function inAssignmentScope(
  resident: Resident & { unit?: (PropertyUnit & { floor?: PropertyFloor | null }) | null },
  assignment: AssignmentWithRelations,
): boolean {
  const unit = resident.unit
  if (assignment.unitId) return resident.unitId === assignment.unitId
  if (assignment.floorId) return unit?.floorId === assignment.floorId
  if (assignment.blockId) return unit?.floor?.blockId === assignment.blockId
  return true
}

/** One person on an in-house doctor's shift list (`id` is the household's resident id). */
interface ShiftPerson {
  id: string
  familyMemberId: string | null
  relation: string | null
  householdName: string | null
  firstName: string
  lastName: string
  fullName: string
  phone: string | null
  email: string | null
  photoUrl: string | null
  gender: string | null
  dob: string | Date | null
  unit: {
    id: string
    unitNumber: string
    unitType: string | null | undefined
    floorNumber: number | null
    floorName: string | null
    blockName: string | null
  } | null
  locationLabel: string | null
}

export async function getDoctorShiftResidents(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const doctorId = req.user?.id
    if (!doctorId) {
      res.status(401).json({ success: false, message: 'Unauthorized' })
      return
    }

    const locationId = await resolveUserLocationId(req)
    if (!locationId || locationId === 'all' || locationId === 'global') {
      res.status(400).json({ success: false, message: 'Unable to resolve staff location' })
      return
    }

    const shiftEmployeeDateId = String(req.params.shiftEmployeeDateId || '').trim()
    if (!shiftEmployeeDateId) {
      res.status(400).json({ success: false, message: 'shiftEmployeeDateId is required' })
      return
    }

    const search = typeof req.query.search === 'string' ? req.query.search.trim() : ''
    const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1)
    const limit = Math.max(1, Math.min(100, parseInt(String(req.query.limit || '50'), 10) || 50))

    const shiftDate = await loadDoctorShiftDate(shiftEmployeeDateId, doctorId, locationId)
    if (!shiftDate) {
      res.status(404).json({ success: false, message: 'Doctor shift date not found' })
      return
    }

    const assignment = shiftDate.shiftAssignment
    if (!assignment) {
      res.status(404).json({ success: false, message: 'Shift assignment not found' })
      return
    }

    // In-house doctors see the people on their care team (Shift & Roster → Manage residents) who
    // live in this shift's tower / floor / flat.
    const subjects = await getStaffCareTeamSubjects(doctorId, 'DOCTOR', locationId)
    const residentIds = [...new Set(subjects.map((s) => s.residentId))]
    const households = residentIds.length
      ? await Resident.findAll({
          where: { id: { [Op.in]: residentIds }, isDeleted: false, isResiding: true, locId: locationId },
          include: [
            {
              model: ResidentFamilyMember,
              as: 'familyMembers',
              required: false,
              where: { isDeleted: false },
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
                  include: [{ model: PropertyBlock, as: 'block', attributes: ['id', 'block_name'], required: false }],
                  required: false,
                },
              ],
              required: false,
            },
          ],
        })
      : []
    const byId = new Map(households.map((r) => [r.id, r]))

    const people = subjects.flatMap((subject): ShiftPerson[] => {
      const r = byId.get(subject.residentId) as
        | (Resident & {
            familyMembers?: ResidentFamilyMember[]
            unit?: (PropertyUnit & { floor?: (PropertyFloor & { block?: PropertyBlock | null }) | null }) | null
          })
        | undefined
      if (!r || !inAssignmentScope(r, assignment)) return []
      const unit = r.unit
      const unitParts = [
        unit?.floor?.block?.block_name || null,
        unit?.floor?.floor_name || (unit?.floor?.floor_number != null ? `Floor ${unit.floor.floor_number}` : null),
        unit?.unit_number || null,
      ].filter(Boolean)
      const base = {
        id: r.id,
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
        locationLabel: unitParts.length ? unitParts.join(' · ') : null,
      }
      const householdName = `${r.firstName} ${r.lastName || ''}`.trim()
      if (!subject.familyMemberId) {
        return [
          {
            ...base,
            familyMemberId: null,
            relation: null,
            householdName: null,
            firstName: r.firstName,
            lastName: r.lastName || '',
            fullName: householdName,
            phone: r.phone || null,
            email: r.email || null,
            photoUrl: r.photoUrl || null,
            gender: r.gender || null,
            dob: r.dob || null,
          },
        ]
      }
      const fm = (r.familyMembers || []).find((m) => m.id === subject.familyMemberId)
      if (!fm || fm.isResiding === false) return []
      return [
        {
          ...base,
          familyMemberId: fm.id,
          relation: fm.relation || null,
          householdName,
          firstName: fm.firstName,
          lastName: fm.lastName || '',
          fullName: `${fm.firstName} ${fm.lastName || ''}`.trim(),
          phone: fm.phone || null,
          email: null,
          photoUrl: fm.photoUrl || null,
          gender: fm.gender || null,
          dob: fm.dob || null,
        },
      ]
    })

    const q = search.toLowerCase()
    const matching = (
      q
        ? people.filter(
            (p) =>
              p.fullName.toLowerCase().includes(q) ||
              (p.phone || '').includes(q) ||
              (p.unit?.unitNumber || '').toLowerCase().includes(q),
          )
        : people
    ).sort((x, y) => x.fullName.localeCompare(y.fullName))

    const total = matching.length
    const totalPages = Math.max(1, Math.ceil(total / limit) || 1)
    const safePage = Math.min(page, totalPages)
    const shown = matching.slice((safePage - 1) * limit, safePage * limit)
    const availability = await loadAvailability(shown.map((p) => p.id))
    // Each person's own visit on this shift, which may be paused.
    const visits = await DoctorAppointment.findAll({
      where: {
        shiftEmployeeDateId,
        doctorId,
        locationId,
        isDeleted: false,
        status: { [Op.ne]: AppointmentStatus.CANCELLED },
      },
    })
    const formatted = shown.map((p) => {
      const visit = visits.find((v) => v.residentId === p.id && (v.familyMemberId || null) === p.familyMemberId)
      return {
        ...p,
        availability:
          residentAvailability(availability, { residentId: p.id, familyMemberId: p.familyMemberId }) ??
          (visit
            ? appointmentAvailability(
                availability,
                visit,
                dueMoment(String(visit.appointmentDate), visit.slotTimeRange),
              )
            : null),
      }
    })

    const shift = assignment.shift
    const location = formatAssignmentLocation(assignment)

    res.status(200).json({
      success: true,
      message: 'Shift residents fetched successfully',
      data: {
        shift: {
          shiftEmployeeDateId: shiftDate.id,
          date: shiftDate.date,
          status: shiftDate.status,
          shiftName: shift?.name || 'Shift',
          timeRange: resolveShiftTimeRange(assignment),
          ...location,
        },
        residents: formatted,
        pagination: {
          currentPage: safePage,
          totalPages,
          totalCount: total,
          limit,
          hasNextPage: safePage < totalPages,
          hasPrevPage: safePage > 1,
        },
      },
    })
  } catch (err) {
    console.error('Get Doctor Shift Residents Error:', err)
    res.status(500).json({ success: false, message: 'Failed to fetch shift residents' })
  }
}

/**
 * POST /api/v1/mobile/l3/medical/doctor/shifts/:shiftEmployeeDateId/residents/:residentId/ensure-appointment
 * Find-or-create a DoctorAppointment so in-house doctors can use the visiting clinical flow.
 */
export async function ensureDoctorShiftAppointment(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const doctorId = req.user?.id
    if (!doctorId) {
      res.status(401).json({ success: false, message: 'Unauthorized' })
      return
    }

    const locationId = await resolveUserLocationId(req)
    if (!locationId || locationId === 'all' || locationId === 'global') {
      res.status(400).json({ success: false, message: 'Unable to resolve staff location' })
      return
    }

    const shiftEmployeeDateId = String(req.params.shiftEmployeeDateId || '').trim()
    const residentId = String(req.params.residentId || '').trim()
    if (!shiftEmployeeDateId || !residentId) {
      res.status(400).json({ success: false, message: 'shiftEmployeeDateId and residentId are required' })
      return
    }

    const shiftDate = await loadDoctorShiftDate(shiftEmployeeDateId, doctorId, locationId)
    if (!shiftDate) {
      res.status(404).json({ success: false, message: 'Doctor shift date not found' })
      return
    }

    const assignment = shiftDate.shiftAssignment
    if (!assignment) {
      res.status(404).json({ success: false, message: 'Shift assignment not found' })
      return
    }

    // The visit is for one person: the resident, or a family member (?familyMemberId= / body).
    const rawMember = (req.body?.familyMemberId ?? req.query.familyMemberId) as unknown
    const familyMemberId = typeof rawMember === 'string' && rawMember.trim() ? rawMember.trim() : null

    const resident = await Resident.findOne({
      where: { id: residentId, isDeleted: false, isResiding: true, locId: locationId },
    })
    if (!resident) {
      res.status(404).json({ success: false, message: 'Resident not found' })
      return
    }

    const subjects = await getStaffCareTeamSubjects(doctorId, 'DOCTOR', locationId)
    if (!subjects.some((s) => s.residentId === residentId && s.familyMemberId === familyMemberId)) {
      res.status(403).json({ success: false, message: 'This person is not on your care team' })
      return
    }
    const withUnit = await Resident.findByPk(residentId, {
      include: [
        {
          model: PropertyUnit,
          as: 'unit',
          attributes: ['id', 'floorId'],
          include: [{ model: PropertyFloor, as: 'floor', attributes: ['id', 'blockId'] }],
        },
      ],
    })
    if (!withUnit || !inAssignmentScope(withUnit, assignment)) {
      res.status(403).json({ success: false, message: "This person is outside this shift's tower / floor / flat" })
      return
    }

    const existing = await DoctorAppointment.findOne({
      where: {
        shiftEmployeeDateId,
        residentId,
        familyMemberId,
        doctorId,
        locationId,
        isDeleted: false,
        status: { [Op.ne]: AppointmentStatus.CANCELLED },
      },
      order: [['bookedAt', 'DESC']],
    })

    if (existing) {
      res.status(200).json({
        success: true,
        message: 'Appointment already exists',
        data: {
          appointmentId: existing.id,
          created: false,
          appointment: {
            id: existing.id,
            shiftEmployeeDateId: existing.shiftEmployeeDateId,
            residentId: existing.residentId,
            doctorId: existing.doctorId,
            appointmentDate: existing.appointmentDate,
            slotTimeRange: existing.slotTimeRange,
            status: existing.status,
          },
        },
      })
      return
    }

    const timeRange = resolveShiftTimeRange(assignment) || '00:00 - 23:59'
    const created = await DoctorAppointment.create({
      locationId,
      shiftEmployeeDateId,
      residentId,
      familyMemberId,
      doctorId,
      appointmentDate: shiftDate.date,
      slotTimeRange: timeRange,
      status: AppointmentStatus.CONFIRMED,
      bookedAt: new Date(),
      fee: await doctorConsultationFee(doctorId),
      isActive: true,
      isDeleted: false,
      createdBy: doctorId,
      updatedBy: doctorId,
    })

    res.status(201).json({
      success: true,
      message: 'Appointment created successfully',
      data: {
        appointmentId: created.id,
        created: true,
        appointment: {
          id: created.id,
          shiftEmployeeDateId: created.shiftEmployeeDateId,
          residentId: created.residentId,
          doctorId: created.doctorId,
          appointmentDate: created.appointmentDate,
          slotTimeRange: created.slotTimeRange,
          status: created.status,
        },
      },
    })
  } catch (err) {
    console.error('Ensure Doctor Shift Appointment Error:', err)
    res.status(500).json({ success: false, message: 'Failed to ensure appointment' })
  }
}
