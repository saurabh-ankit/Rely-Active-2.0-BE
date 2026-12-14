import { Op, type Transaction, type WhereOptions } from 'sequelize'
import sequelize from '../config/db/index.js'
import { AppointmentStatus } from '../enums/appointment.enum.js'
import { RegistrationStatus } from '../enums/event.enum.js'
import { FnbOrderStatus, FnbSubscriptionStatus } from '../enums/fnb.enum.js'
import { PausableServiceType, ServicePauseStatus } from '../enums/residentServicePause.enum.js'
import { SubscriptionStatus } from '../enums/packageSubscription.enum.js'
import { HttpError } from '../middlewares/error/http-error.js'
import {
  Amenity,
  AmenitySlotBooking,
  AmenitySlotConfig,
  CareTask,
  CareTaskAssignment,
  DoctorAppointment,
  Event,
  EventRegistration,
  FnbGlobalPackage,
  FnbPropertyPackage,
  FnbResidentOrder,
  FnbResidentPackage,
  JobCategory,
  Package,
  PackageSubscription,
  PropertyAmenity,
  Resident,
  ResidentFamilyMember,
  ResidentInsulin,
  ResidentMedication,
  ResidentServicePause,
  User,
  UserLocation,
} from '../models/index.js'
import { businessClock, parseTimeToMinutes, todayYmdLocal } from '../utils/roster.util.js'
import { subjectWhere } from '../utils/clinicalSubject.util.js'
import { userInclude, userName } from './residentCondition.service.js'
import type { PauseServicesInput } from '../validations/residentServicePause.validation.js'

export interface PausableServiceItem {
  serviceType: PausableServiceType
  sourceId: string
  label: string
  detail: string | null
  /** The family member this item belongs to, when it is not the resident's own. */
  familyMemberName: string | null
  familyMemberId: string | null
  /**
   * Medication / insulin: the times of day that can still be paused ("10:00" in `time`).
   * A pause is made per time, so a medicine taken at 10 AM and 8 PM can have just one of them held.
   */
  timings?: PausableTiming[]
  /** What was chosen to pause (set by `pickPausableServices`): the times of day of `timings`. */
  pauseTimes?: string[]
}

export interface PausableTiming {
  timeOfDay: string
  time: string
}

const TIME_OF_DAY_ORDER = ['morning', 'afternoon', 'evening', 'night']
const TIME_OF_DAY_LABEL: Record<string, string> = {
  morning: 'Morning',
  afternoon: 'Afternoon',
  evening: 'Evening',
  night: 'Night',
}

/** "10:00" -> "10:00 AM" */
const clock12 = (time: string): string => {
  const minutes = clockToMinutes(time)
  if (minutes === null) return time
  const h = Math.floor(minutes / 60) % 24
  return `${String(h % 12 || 12).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

/** "Dolo 50 · Morning (10:00 AM)" */
const timedLabel = (label: string, timing: PausableTiming): string =>
  `${label} · ${TIME_OF_DAY_LABEL[timing.timeOfDay] ?? timing.timeOfDay} (${clock12(timing.time)})`

interface PauseContext {
  residentId: string
  /** Set when the pause is about one family member rather than the resident. */
  familyMember: { id: string; name: string } | null
  locationId: string
  today: string
  /** Minutes since midnight now (Indian time), to drop today's items that have already passed. */
  nowMinutes: number
}

/**
 * Only this person's own rows: the resident's, or one family member's. A family member's rows are found by
 * their id alone, as some tables leave `residentId` empty on them.
 */
const ownedBy = (ctx: PauseContext): WhereOptions =>
  ctx.familyMember ? { familyMemberId: ctx.familyMember.id } : { residentId: ctx.residentId, familyMemberId: null }

const owner = (ctx: PauseContext) => ({
  familyMemberId: ctx.familyMember?.id ?? null,
  familyMemberName: ctx.familyMember?.name ?? null,
})

/** The YYYY-MM-DD day of a date-only string, or of a timestamp in Indian time. */
const fmtDate = (value: string | Date | null | undefined) => {
  if (!value) return null
  return value instanceof Date ? todayYmdLocal(value) : String(value).slice(0, 10)
}

/** "03 Dec 2026" from a YYYY-MM-DD day (or a date), for labels staff read. */
const fmtDay = (value: string | Date | null | undefined): string | null => {
  const ymd = fmtDate(value)
  if (!ymd) return null
  const date = new Date(`${ymd}T00:00:00`)
  return Number.isNaN(date.getTime())
    ? ymd
    : date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
}

/** Minutes since midnight from "15:17" or "03:17 PM"; null when unreadable. */
const clockToMinutes = (value: string | null | undefined): number | null => {
  const match = /^\s*(\d{1,2}):(\d{2})\s*(AM|PM)?\s*$/i.exec(value ?? '')
  if (!match) return null
  let hours = Number(match[1])
  const meridiem = match[3]?.toUpperCase()
  if (meridiem === 'PM' && hours < 12) hours += 12
  if (meridiem === 'AM' && hours === 12) hours = 0
  return hours * 60 + Number(match[2])
}

/** True when `day` is before today, or is today and `endMinutes` has already passed. */
const hasPassed = (ctx: PauseContext, day: string | Date | null | undefined, endMinutes: number | null): boolean => {
  const ymd = fmtDate(day)
  if (!ymd) return false
  if (ymd < ctx.today) return true
  return ymd === ctx.today && endMinutes !== null && endMinutes <= ctx.nowMinutes
}

/** "03:17 PM" from minutes since midnight. */
const minutesLabel = (minutes: number | null | undefined): string | null => {
  if (minutes === null || minutes === undefined) return null
  const h = Math.floor(minutes / 60) % 24
  const m = minutes % 60
  return `At ${String(h % 12 || 12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

const joinDetail = (...parts: Array<string | null | undefined>) => parts.filter(Boolean).join(' · ') || null

type AmenityBookingRow = AmenitySlotBooking & {
  slotConfig?: { propertyAmenity?: { amenity?: { name?: string } | null } | null } | null
}
type EventRegistrationRow = EventRegistration & { event?: { title?: string } | null }

type Adapter = (ctx: PauseContext) => Promise<PausableServiceItem[]>

/** Recurring services: pausing stops them being generated or scheduled. */
const foodPackages: Adapter = async (ctx) => {
  const rows = await FnbResidentPackage.findAll({
    where: { ...ownedBy(ctx), status: FnbSubscriptionStatus.ACTIVE },
    include: [
      { model: FnbPropertyPackage, as: 'propertyPackage', include: [{ model: FnbGlobalPackage, as: 'globalPackage' }] },
    ],
  })
  return rows.map((row) => ({
    serviceType: PausableServiceType.FOOD_PACKAGE,
    sourceId: row.id,
    label: row.propertyPackage?.globalPackage?.name || 'Food package',
    detail: `Since ${fmtDay(row.startDate)}`,
    ...owner(ctx),
  }))
}

const medicationAdapter =
  (type: PausableServiceType.MEDICATION | PausableServiceType.INSULIN): Adapter =>
  async (ctx) => {
    const model = (
      type === PausableServiceType.INSULIN ? ResidentInsulin : ResidentMedication
    ) as typeof ResidentMedication
    const rows = await model.findAll({
      where: {
        ...ownedBy(ctx),
        isDeleted: false,
        isActive: true,
        [Op.or]: [{ isUntilDischarge: true }, { endDate: null }, { endDate: { [Op.gte]: ctx.today } }],
      },
      order: [['startDate', 'ASC']],
    })
    return rows.map((row) => ({
      serviceType: type,
      sourceId: row.id,
      label: row.medicineName,
      detail: `${fmtDay(row.startDate)} – ${row.isUntilDischarge ? 'until discharge' : row.endDate ? fmtDay(row.endDate) : 'ongoing'}`,
      timings: (Array.isArray(row.timings) ? row.timings : [])
        .filter((t) => t?.selected)
        .sort((a, b) => TIME_OF_DAY_ORDER.indexOf(a.timeOfDay) - TIME_OF_DAY_ORDER.indexOf(b.timeOfDay))
        .map((t) => ({ timeOfDay: t.timeOfDay as string, time: t.time })),
      ...owner(ctx),
    }))
  }

const carePackages: Adapter = async (ctx) => {
  const rows = await PackageSubscription.findAll({
    where: { ...ownedBy(ctx), status: SubscriptionStatus.ACTIVE, isDeleted: false },
    include: [{ model: Package, as: 'carePackage', attributes: ['id', 'packageName'] }],
  })
  return rows.map((row) => ({
    serviceType: PausableServiceType.CARE_PACKAGE,
    sourceId: row.id,
    label: row.carePackage?.packageName || 'Care package',
    detail: `Since ${fmtDay(row.startDate)}`,
    ...owner(ctx),
  }))
}

/** Standalone care tasks only: tasks that come from a package follow that package's pause. */
/** "Daily at 10:00 AM · from 24 Nov 2026", or the date range when the task has an end date. */
const careTaskDetail = (
  startDate: string | Date,
  endDate: string | Date | null | undefined,
  time: string | null | undefined,
): string | null => {
  const start = fmtDay(startDate)
  const end = endDate ? fmtDay(endDate) : null
  if (end && end === start) return joinDetail(start, time ? `At ${time}` : null)
  const when = time ? `Daily at ${time}` : 'Daily'
  return joinDetail(when, end ? `${start} – ${end}` : `from ${start}`)
}

const careTasks: Adapter = async (ctx) => {
  const rows = await CareTaskAssignment.findAll({
    where: {
      ...ownedBy(ctx),
      status: 'ACTIVE',
      isStopped: false,
      isDeleted: false,
      source: { [Op.ne]: 'PACKAGE' },
      [Op.or]: [{ endDate: null }, { endDate: { [Op.gte]: ctx.today } }],
    },
    include: [{ model: CareTask, as: 'task', attributes: ['id', 'careTaskName'] }],
  })
  // A task that ends today and whose time has passed has nothing left to pause.
  const upcoming = rows.filter((row) => !row.endDate || !hasPassed(ctx, row.endDate, clockToMinutes(row.time)))
  upcoming.sort(
    (a, b) =>
      String(fmtDate(a.startDate)).localeCompare(String(fmtDate(b.startDate))) ||
      (clockToMinutes(a.time) ?? 0) - (clockToMinutes(b.time) ?? 0),
  )
  return upcoming.map((row) => ({
    serviceType: PausableServiceType.CARE_TASK,
    sourceId: row.id,
    label: row.task?.careTaskName || 'Care task',
    detail: careTaskDetail(row.startDate, row.endDate, row.time),
    ...owner(ctx),
  }))
}

/** "Visiting" or "In-house" for each doctor, from their job category at this property. */
async function doctorTypes(locationId: string, doctorIds: string[]): Promise<Map<string, string>> {
  const types = new Map<string, string>()
  if (!doctorIds.length) return types
  const rows = (await UserLocation.findAll({
    where: { locId: locationId, userId: { [Op.in]: doctorIds }, isDeleted: false },
    attributes: ['userId'],
    include: [{ model: JobCategory, as: 'jobCategory', attributes: ['code', 'name'], required: true }],
  })) as Array<UserLocation & { jobCategory?: JobCategory }>
  for (const row of rows) {
    const category = `${row.jobCategory?.code || ''} ${row.jobCategory?.name || ''}`.toLowerCase()
    if (category.includes('visiting')) types.set(row.userId, 'Visiting')
    else if (/in[-_ ]?house/.test(category)) types.set(row.userId, 'In-house')
  }
  return types
}

/** "Dr. Asha Rao · Visiting" */
function appointmentLabel(doctorName: string | null, type: string | undefined): string {
  if (!doctorName) return 'Doctor appointment'
  const name = /^dr\b/i.test(doctorName) ? doctorName : `Dr. ${doctorName}`
  return joinDetail(name, type) as string
}

/** One-off bookings from today on: held while paused, never cancelled. */
const doctorAppointments: Adapter = async (ctx) => {
  const rows = await DoctorAppointment.findAll({
    where: {
      ...ownedBy(ctx),
      isDeleted: false,
      status: { [Op.in]: [AppointmentStatus.PENDING, AppointmentStatus.CONFIRMED] },
      appointmentDate: { [Op.gte]: ctx.today },
    },
    include: [userInclude('doctor')],
    order: [
      ['appointmentDate', 'ASC'],
      ['slotTimeRange', 'ASC'],
    ],
  })
  const upcoming = rows.filter(
    (row) => !hasPassed(ctx, row.appointmentDate, parseTimeToMinutes(row.slotTimeRange.split('-')[1]?.trim())),
  )
  const types = await doctorTypes(ctx.locationId, [...new Set(upcoming.map((row) => row.doctorId))])
  return upcoming.map((row) => ({
    serviceType: PausableServiceType.DOCTOR_APPOINTMENT,
    sourceId: row.id,
    label: appointmentLabel(userName((row as DoctorAppointment & { doctor?: User }).doctor), types.get(row.doctorId)),
    detail: `${fmtDay(row.appointmentDate)} · ${row.slotTimeRange}`,
    ...owner(ctx),
  }))
}

const amenityBookings: Adapter = async (ctx) => {
  const rows = await AmenitySlotBooking.findAll({
    where: { ...ownedBy(ctx), isDeleted: false, status: 'BOOKED', date: { [Op.gte]: ctx.today } },
    include: [
      {
        model: AmenitySlotConfig,
        as: 'slotConfig',
        required: false,
        include: [
          {
            model: PropertyAmenity,
            as: 'propertyAmenity',
            required: false,
            include: [{ model: Amenity, as: 'amenity', attributes: ['id', 'name'] }],
          },
        ],
      },
    ],
    order: [
      ['date', 'ASC'],
      ['startMinutes', 'ASC'],
    ],
  })
  const upcoming = (rows as AmenityBookingRow[]).filter(
    (row) => !hasPassed(ctx, row.endDate ?? row.date, row.endMinutes ?? row.startMinutes),
  )
  return upcoming.map((row) => ({
    serviceType: PausableServiceType.AMENITY_BOOKING,
    sourceId: row.id,
    label: row.slotConfig?.propertyAmenity?.amenity?.name || 'Amenity booking',
    detail: joinDetail(fmtDay(row.date), minutesLabel(row.startMinutes)),
    ...owner(ctx),
  }))
}

const eventRegistrations: Adapter = async (ctx) => {
  const rows = await EventRegistration.findAll({
    where: {
      ...ownedBy(ctx),
      isDeleted: false,
      status: { [Op.in]: [RegistrationStatus.PENDING, RegistrationStatus.CONFIRMED] },
      registrationDate: { [Op.gte]: ctx.today },
    },
    include: [{ model: Event, as: 'event', attributes: ['id', 'title'], required: false }],
    order: [['registrationDate', 'ASC']],
  })
  return (rows as EventRegistrationRow[]).map((row) => ({
    serviceType: PausableServiceType.EVENT_REGISTRATION,
    sourceId: row.id,
    label: row.event?.title || 'Event registration',
    detail: fmtDay(row.registrationDate),
    ...owner(ctx),
  }))
}

const foodOrders: Adapter = async (ctx) => {
  const rows = await FnbResidentOrder.findAll({
    where: {
      ...ownedBy(ctx),
      orderStatus: { [Op.in]: [FnbOrderStatus.PLACED, FnbOrderStatus.ACCEPTED] },
      date: { [Op.gte]: ctx.today },
    },
    order: [['date', 'ASC']],
  })
  return rows.map((row) => ({
    serviceType: PausableServiceType.FOOD_ORDER,
    sourceId: row.id,
    label: 'Food order',
    detail: fmtDay(row.date),
    ...owner(ctx),
  }))
}

const ADAPTERS: Adapter[] = [
  foodPackages,
  medicationAdapter(PausableServiceType.MEDICATION),
  medicationAdapter(PausableServiceType.INSULIN),
  carePackages,
  careTasks,
  doctorAppointments,
  amenityBookings,
  eventRegistrations,
  foodOrders,
]

async function loadContext(residentId: string, familyMemberId?: string | null): Promise<PauseContext> {
  const resident = await Resident.findOne({ where: { id: residentId }, attributes: ['id', 'locId'] })
  if (!resident) throw new HttpError(404, 'Resident not found')
  let familyMember: PauseContext['familyMember'] = null
  if (familyMemberId) {
    const member = await ResidentFamilyMember.findOne({
      where: { id: familyMemberId, residentId, isDeleted: false },
      attributes: ['id', 'firstName', 'lastName'],
    })
    if (!member) throw new HttpError(404, 'Family member not found in this household')
    familyMember = { id: member.id, name: `${member.firstName} ${member.lastName ?? ''}`.trim() }
  }
  const clock = businessClock()
  return {
    residentId,
    familyMember,
    locationId: resident.locId,
    today: clock.ymd,
    nowMinutes: clock.minutes,
  }
}

const itemKey = (type: string, id: string) => `${type}:${id}`

/** Source ids that currently have an open pause, optionally limited to some of them. */
export async function getPausedSourceIds(serviceType: PausableServiceType, sourceIds?: string[]): Promise<Set<string>> {
  if (sourceIds && sourceIds.length === 0) return new Set()
  const rows = await ResidentServicePause.findAll({
    where: {
      serviceType,
      status: ServicePauseStatus.PAUSED,
      ...(sourceIds ? { sourceId: { [Op.in]: sourceIds } } : {}),
    },
    attributes: ['sourceId'],
  })
  return new Set(rows.map((r) => r.sourceId))
}

/** SQL fragment for raw queries: excludes rows whose id has an open pause of `serviceType`. */
export const notPausedSql = (serviceType: PausableServiceType, idColumn: string): string =>
  `NOT EXISTS (SELECT 1 FROM resident_service_pauses rsp WHERE rsp.serviceType = '${serviceType}' ` +
  `AND rsp.sourceId = ${idColumn} AND rsp.status = '${ServicePauseStatus.PAUSED}')`

/** Active services of the resident (or of one family member) that are not already paused. */
export async function listPausableServices(
  residentId: string,
  familyMemberId?: string | null,
): Promise<PausableServiceItem[]> {
  const ctx = await loadContext(residentId, familyMemberId)
  const all = (await Promise.all(ADAPTERS.map((adapter) => adapter(ctx)))).flat()
  const paused = await ResidentServicePause.findAll({
    where: { residentId, status: ServicePauseStatus.PAUSED },
    attributes: ['serviceType', 'sourceId', 'timeOfDay'],
  })
  // A pause without a time holds the whole item; one with a time holds only that dose.
  const pausedKeys = new Set(paused.filter((p) => !p.timeOfDay).map((p) => itemKey(p.serviceType, p.sourceId)))
  const pausedTimes = new Map<string, Set<string>>()
  for (const p of paused) {
    if (!p.timeOfDay) continue
    const key = itemKey(p.serviceType, p.sourceId)
    pausedTimes.set(key, (pausedTimes.get(key) ?? new Set()).add(p.timeOfDay))
  }
  const result: PausableServiceItem[] = []
  for (const item of all) {
    const key = itemKey(item.serviceType, item.sourceId)
    if (pausedKeys.has(key)) continue
    if (!item.timings) {
      result.push(item)
      continue
    }
    // Only the times that are not paused yet; nothing left means the whole medicine is paused.
    const heldTimes = pausedTimes.get(key)
    const timings = heldTimes ? item.timings.filter((t) => !heldTimes.has(t.timeOfDay)) : item.timings
    if (timings.length === 0 && (heldTimes || item.timings.length > 0)) continue
    result.push({ ...item, timings })
  }
  return result
}

export function formatServicePause(row: ResidentServicePause) {
  return {
    id: row.id,
    residentId: row.residentId,
    familyMemberId: row.familyMemberId,
    serviceType: row.serviceType,
    sourceId: row.sourceId,
    sourceLabel: row.sourceLabel,
    timeOfDay: row.timeOfDay,
    status: row.status,
    reason: row.reason,
    expectedResumeDate: row.expectedResumeDate,
    pausedAt: row.pausedAt.toISOString(),
    pausedBy: row.pausedBy,
    pausedByName: userName(row.pausedByUser),
    resumedAt: row.resumedAt ? row.resumedAt.toISOString() : null,
    resumedBy: row.resumedBy,
    resumedByName: userName(row.resumedByUser),
  }
}

/** One person's current pauses, newest first; with `includeResumed` the full history. */
export async function listServicePauses(residentId: string, includeResumed = false, familyMemberId?: string | null) {
  await loadContext(residentId, familyMemberId)
  const rows = await ResidentServicePause.findAll({
    where: {
      ...subjectWhere(residentId, familyMemberId),
      ...(includeResumed ? {} : { status: ServicePauseStatus.PAUSED }),
    },
    include: [userInclude('pausedByUser'), userInclude('resumedByUser')],
    order: [['pausedAt', 'DESC']],
    limit: 300,
  })
  return rows.map(formatServicePause)
}

/** Food packages also carry their own paused status, which the F&B screens already honour. */
async function setFoodPackageStatus(
  sourceId: string,
  from: FnbSubscriptionStatus,
  to: FnbSubscriptionStatus,
  userId: string | null,
  transaction: Transaction,
) {
  await FnbResidentPackage.update(
    { status: to, updatedBy: userId },
    { where: { id: sourceId, status: from }, transaction },
  )
}

/** The chosen items, each checked to be still active and not already paused. */
export async function pickPausableServices(
  residentId: string,
  items: PauseServicesInput['items'],
  familyMemberId?: string | null,
): Promise<PausableServiceItem[]> {
  if (!items.length) return []
  const available = new Map(
    (await listPausableServices(residentId, familyMemberId)).map((item) => [
      itemKey(item.serviceType, item.sourceId),
      item,
    ]),
  )
  return items.map((item) => {
    const found = available.get(itemKey(item.serviceType, item.sourceId))
    if (!found) throw new HttpError(409, 'One of the selected services is no longer active or is already paused')
    if (!found.timings?.length) return found
    // Medication / insulin: the chosen times (all that are still running when none is named).
    const open = found.timings.map((t) => t.timeOfDay)
    const chosen = item.timeOfDays ?? open
    if (chosen.some((t) => !open.includes(t))) {
      throw new HttpError(409, 'One of the selected times is not scheduled or is already paused')
    }
    return { ...found, pauseTimes: open.filter((t) => chosen.includes(t)) }
  })
}

export async function createPauses(
  params: {
    residentId: string
    locationId: string
    items: PausableServiceItem[]
    reason: string | null
    expectedResumeDate: string | null
    userId: string | null
    at: Date
    inOutId?: string
  },
  transaction: Transaction,
): Promise<ResidentServicePause[]> {
  const { residentId, userId } = params
  const created: ResidentServicePause[] = []
  for (const item of params.items) {
    // One row per paused time for medication / insulin; one row for everything else (or a medicine with no times).
    const timings = item.timings?.length
      ? item.timings.filter((t) => !item.pauseTimes || item.pauseTimes.includes(t.timeOfDay))
      : []
    const targets: Array<{ timeOfDay: string | null; label: string }> = timings.length
      ? timings.map((t) => ({ timeOfDay: t.timeOfDay, label: timedLabel(item.label, t) }))
      : [{ timeOfDay: null, label: item.label }]
    for (const target of targets) {
      created.push(
        await ResidentServicePause.create(
          {
            residentId,
            familyMemberId: item.familyMemberId,
            locationId: params.locationId,
            serviceType: item.serviceType,
            sourceId: item.sourceId,
            sourceLabel: target.label.slice(0, 255),
            timeOfDay: target.timeOfDay,
            status: ServicePauseStatus.PAUSED,
            reason: params.reason,
            expectedResumeDate: params.expectedResumeDate,
            pausedAt: params.at,
            pausedBy: userId,
            inOutId: params.inOutId ?? null,
            createdBy: userId,
            updatedBy: userId,
          },
          { transaction },
        ),
      )
    }
    if (item.serviceType === PausableServiceType.FOOD_PACKAGE) {
      await setFoodPackageStatus(
        item.sourceId,
        FnbSubscriptionStatus.ACTIVE,
        FnbSubscriptionStatus.PAUSED,
        userId,
        transaction,
      )
    }
  }
  return created
}

export async function closePauses(
  rows: ResidentServicePause[],
  userId: string | null,
  at: Date,
  transaction: Transaction,
): Promise<void> {
  for (const row of rows) {
    await row.update(
      { status: ServicePauseStatus.RESUMED, resumedAt: at, resumedBy: userId, updatedBy: userId },
      { transaction },
    )
    if (row.serviceType === PausableServiceType.FOOD_PACKAGE) {
      await setFoodPackageStatus(
        row.sourceId,
        FnbSubscriptionStatus.PAUSED,
        FnbSubscriptionStatus.ACTIVE,
        userId,
        transaction,
      )
    }
  }
}

export async function pauseServices(params: {
  residentId: string
  familyMemberId?: string | null
  input: PauseServicesInput
  userId: string | null
}) {
  const { residentId, familyMemberId, input, userId } = params
  const ctx = await loadContext(residentId, familyMemberId)
  const items = await pickPausableServices(residentId, input.items, familyMemberId)
  const rows = await sequelize.transaction((transaction) =>
    createPauses(
      {
        residentId,
        locationId: ctx.locationId,
        items,
        reason: input.reason ?? null,
        expectedResumeDate: input.expectedResumeDate ?? null,
        userId,
        at: new Date(),
      },
      transaction,
    ),
  )
  return rows.map(formatServicePause)
}

export async function resumeServices(params: {
  residentId: string
  familyMemberId?: string | null
  pauseIds: string[]
  userId: string | null
}) {
  const { residentId, familyMemberId, pauseIds, userId } = params
  await loadContext(residentId, familyMemberId)
  const rows = await ResidentServicePause.findAll({
    where: {
      id: { [Op.in]: pauseIds },
      ...subjectWhere(residentId, familyMemberId),
      status: ServicePauseStatus.PAUSED,
    },
  })
  if (rows.length !== new Set(pauseIds).size) {
    throw new HttpError(409, 'One of the selected services is no longer paused')
  }
  await sequelize.transaction((transaction) => closePauses(rows, userId, new Date(), transaction))
  return rows.map(formatServicePause)
}

/**
 * The F&B screen's pause / resume toggle for a food package. It records the pause like the resident
 * screen does (family members' packages included), so paused days are refunded on the next bill.
 */
export async function toggleFoodPackagePause(subscription: FnbResidentPackage, userId: string | null) {
  const pausing = subscription.status === FnbSubscriptionStatus.ACTIVE
  const status = pausing ? FnbSubscriptionStatus.PAUSED : FnbSubscriptionStatus.ACTIVE
  const familyMember = subscription.familyMemberId
    ? await ResidentFamilyMember.findByPk(subscription.familyMemberId, { attributes: ['id', 'residentId'] })
    : null
  const residentId = familyMember?.residentId ?? subscription.residentId
  const resident = residentId ? await Resident.findByPk(residentId, { attributes: ['id', 'locId'] }) : null
  const propertyPackage = await FnbPropertyPackage.findByPk(subscription.propertyPackageId, {
    include: [{ model: FnbGlobalPackage, as: 'globalPackage' }],
  })

  await sequelize.transaction(async (transaction) => {
    const where = {
      serviceType: PausableServiceType.FOOD_PACKAGE,
      sourceId: subscription.id,
      status: ServicePauseStatus.PAUSED,
    }
    const open = await ResidentServicePause.findOne({ where, transaction })
    if (pausing && !open && resident) {
      await ResidentServicePause.create(
        {
          residentId: resident.id,
          familyMemberId: subscription.familyMemberId ?? null,
          locationId: resident.locId,
          serviceType: PausableServiceType.FOOD_PACKAGE,
          sourceId: subscription.id,
          sourceLabel: (propertyPackage?.globalPackage?.name || 'Food package').slice(0, 255),
          status: ServicePauseStatus.PAUSED,
          pausedAt: new Date(),
          pausedBy: userId,
          createdBy: userId,
          updatedBy: userId,
        },
        { transaction },
      )
    }
    if (!pausing) {
      await ResidentServicePause.update(
        { status: ServicePauseStatus.RESUMED, resumedAt: new Date(), resumedBy: userId, updatedBy: userId },
        { where, transaction },
      )
    }
    await subscription.update({ status, updatedBy: userId }, { transaction })
  })
  return status
}
