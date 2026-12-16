import type { NextFunction, Request, Response } from 'express'
import { Op, type Transaction } from 'sequelize'
import sequelize from '../../../config/db/index.js'
import type { AuthenticatedRequest } from '../../../middlewares/authenticate.js'
import {
  Amenity,
  AmenityArrivalLog,
  AmenitySlotBooking,
  AmenitySlotConfig,
  PropertyAmenity,
  User,
  UserDetail,
} from '../../../models/index.js'
import { AmenityArrivalAction, type AmenityArrivalActionType } from '../../../models/amenityArrivalLog.model.js'
import {
  AmenityArrivalMethod,
  AmenityBookingStatus,
  type AmenityArrivalMethodType,
} from '../../../models/amenitySlotBooking.model.js'
import { AmenityBookingUnit } from '../../../models/amenitySlotConfig.model.js'
import { PausableServiceType } from '../../../enums/residentServicePause.enum.js'
import { AuthorizationService } from '../../../services/authorization.service.js'
import {
  bookingLastDate,
  formatTimeLabel,
  occupyingWhere,
  slotEndMinutes,
  unitOf,
} from '../../../services/amenityBooking.service.js'
import { getPausedSourceIds } from '../../../services/residentServicePause.service.js'
import { assignedPropertyAmenityIds, holdsAmenitiesRole } from '../../../services/staffAmenity.service.js'
import { bookingResidentInclude, formatBooking } from '../../../web-app/controllers/amenitySlot.controller.js'
import { normalizeBookingRef, qrTokenFromScan } from '../../../utils/amenityBookingCode.util.js'
import { activePropertyOf } from '../../../utils/staffLocation.util.js'
import { businessClock } from '../../../utils/roster.util.js'

/**
 * Amenities Staff (Amenities department flow) in the L3 app: the amenities they look after at the
 * property the app is showing, today's bookings there, and checking residents in by the booking's
 * QR code or number. Every check is logged in amenity_arrival_logs.
 *
 * Arrival rules: the booking must be BOOKED, for an amenity the staff member looks after at the active
 * property, not paused, not already checked in, and checked in from 30 minutes before it starts until
 * it ends (slot bookings: the slot's end; day and night bookings: the end of their last day). A
 * booking is checked in once, also when it covers several days.
 */

/** How long before the start a resident can be checked in. */
export const EARLY_ARRIVAL_MINUTES = 30

const userIdOf = (req: Request) => (req as AuthenticatedRequest).user?.id ?? null
const propertyOf = (req: Request) => String(activePropertyOf(req as AuthenticatedRequest) || '').trim()

const send = (res: Response, status: number, message: string, data?: unknown) =>
  res.status(status).json({ success: status < 400, message, ...(data !== undefined ? { data } : {}) })

/** Only Amenities staff (and super admins) may use these routes. */
export async function requireAmenityStaff(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = userIdOf(req)
    if (!id) {
      send(res, 401, 'Not authenticated')
      return
    }
    const ctx = await AuthorizationService.getUserAuthorizationContext(id)
    if (ctx.isSuperAdmin || (await holdsAmenitiesRole(id))) {
      ;(req as Request & { isSuperAdmin?: boolean }).isSuperAdmin = ctx.isSuperAdmin
      next()
      return
    }
    send(res, 403, 'Only Amenities staff can check residents in.')
  } catch (error) {
    send(res, 500, error instanceof Error ? error.message : 'Access check failed')
  }
}

/** The property amenities this person may work with at the active property. */
async function myAmenityIds(req: Request): Promise<string[]> {
  const propertyId = propertyOf(req)
  if (!propertyId) return []
  if ((req as Request & { isSuperAdmin?: boolean }).isSuperAdmin) {
    const all = await PropertyAmenity.findAll({
      where: { propertyId, slotBookable: true, isActive: true, isDeleted: false },
      attributes: ['id'],
    })
    return all.map((a) => a.id)
  }
  return assignedPropertyAmenityIds(userIdOf(req)!, propertyId)
}

const amenityInclude = [
  { model: Amenity, as: 'amenity', attributes: ['id', 'name', 'description'] },
  { model: AmenitySlotConfig, as: 'slotConfig', where: { isDeleted: false }, required: false },
]

type AmenityWithConfig = PropertyAmenity & { amenity?: Amenity | null; slotConfig?: AmenitySlotConfig | null }
type BookingWithRefs = AmenitySlotBooking & {
  slotConfig?: (AmenitySlotConfig & { propertyAmenity?: AmenityWithConfig | null }) | null
  arrivedByUser?: (User & { profile?: UserDetail | null }) | null
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const dateLabel = (ymd: string) => {
  const d = new Date(`${ymd}T00:00:00Z`)
  return Number.isNaN(d.getTime()) ? ymd : `${DAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`
}

const bookingTimeLabel = (booking: AmenitySlotBooking, config: AmenitySlotConfig | null | undefined) => {
  const unit = config ? unitOf(config) : AmenityBookingUnit.SLOT
  if (unit === AmenityBookingUnit.FULL_DAY) return 'All day'
  const start = formatTimeLabel(booking.startMinutes)
  if (unit === AmenityBookingUnit.NIGHT) return `Check-in ${start}`
  const end = booking.endMinutes ?? (config ? slotEndMinutes(config, booking.startMinutes) : null)
  return end != null ? `${start} – ${formatTimeLabel(end)}` : start
}

const staffName = (u: (User & { profile?: UserDetail | null }) | null | undefined) =>
  u ? [u.profile?.firstName, u.profile?.lastName].filter(Boolean).join(' ').trim() || u.username || 'Staff' : null

/** A booking as the staff app shows it. QR tokens are never sent to staff. */
function bookingView(booking: BookingWithRefs) {
  const config = booking.slotConfig ?? null
  const pa = config?.propertyAmenity ?? null
  const base = formatBooking(booking, config)
  return {
    id: booking.id,
    bookingRef: booking.bookingRef,
    propertyAmenityId: pa?.id ?? null,
    amenityName: pa?.amenity?.name || 'Amenity',
    date: booking.date,
    lastDate: bookingLastDate(booking),
    dateLabel: dateLabel(booking.date),
    timeLabel: bookingTimeLabel(booking, config),
    startMinutes: booking.startMinutes,
    bookingUnit: base.bookingUnit,
    unitCount: base.unitCount,
    personName: base.residentName,
    relation: base.relation,
    householdResidentName: base.householdResidentName,
    unitNumber: base.unitNumber,
    floorNumber: base.floorNumber,
    status: booking.status,
    notes: booking.notes,
    arrived: !!booking.arrivedAt,
    arrivedAt: booking.arrivedAt,
    arrivedAtLabel: booking.arrivedAt ? formatTimeLabel(businessClock(new Date(booking.arrivedAt)).minutes) : null,
    arrivedBy: booking.arrivedAt ? staffName(booking.arrivedByUser) : null,
    arrivalMethod: booking.arrivalMethod,
  }
}

const bookingIncludes = () => [
  {
    model: AmenitySlotConfig,
    as: 'slotConfig',
    required: true,
    include: [{ model: PropertyAmenity, as: 'propertyAmenity', required: true, include: [amenityInclude[0]!] }],
  },
  ...bookingResidentInclude(),
  {
    model: User,
    as: 'arrivedByUser',
    attributes: ['id', 'username'],
    required: false,
    include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'], required: false }],
  },
]

type RefusalReason =
  | 'NOT_FOUND'
  | 'INVALID_CODE'
  | 'CANCELLED'
  | 'NOT_ASSIGNED'
  | 'WRONG_AMENITY'
  | 'ALREADY_ARRIVED'
  | 'PAUSED'
  | 'TOO_EARLY'
  | 'ENDED'

interface Refusal {
  reason: RefusalReason
  message: string
  status: number
}

/** Why this booking cannot be checked in now by this person (null = it can). */
async function arrivalRefusal(
  booking: BookingWithRefs,
  opts: { allowedIds: string[]; propertyId: string; requestedAmenityId: string | null },
): Promise<Refusal | null> {
  const config = booking.slotConfig
  const pa = config?.propertyAmenity
  if (!config || !pa || pa.propertyId !== opts.propertyId || !opts.allowedIds.includes(pa.id)) {
    return {
      reason: 'NOT_ASSIGNED',
      status: 403,
      message: 'This booking is not for an amenity you look after at this property.',
    }
  }
  if (booking.status === AmenityBookingStatus.CANCELLED || booking.isDeleted) {
    return { reason: 'CANCELLED', status: 409, message: 'This booking was cancelled.' }
  }
  if (opts.requestedAmenityId && opts.requestedAmenityId !== pa.id) {
    return {
      reason: 'WRONG_AMENITY',
      status: 409,
      message: `This booking is for ${pa.amenity?.name || 'another amenity'}. Open that amenity to check the resident in.`,
    }
  }
  if (booking.arrivedAt) {
    const at = formatTimeLabel(businessClock(new Date(booking.arrivedAt)).minutes)
    const by = staffName(booking.arrivedByUser)
    return {
      reason: 'ALREADY_ARRIVED',
      status: 409,
      message: `Already checked in at ${at}${by ? ` by ${by}` : ''} (${dateLabel(businessClock(new Date(booking.arrivedAt)).ymd)}).`,
    }
  }
  if ((await getPausedSourceIds(PausableServiceType.AMENITY_BOOKING, [booking.id])).size) {
    return { reason: 'PAUSED', status: 409, message: "This booking is paused (the resident's services are on hold)." }
  }

  const now = businessClock()
  const first = booking.date
  const last = bookingLastDate(booking)
  const opensAt = Math.max(0, booking.startMinutes - EARLY_ARRIVAL_MINUTES)
  if (now.ymd < first || (now.ymd === first && now.minutes < opensAt)) {
    return {
      reason: 'TOO_EARLY',
      status: 409,
      message: `Check-in opens at ${formatTimeLabel(opensAt)} on ${dateLabel(first)}.`,
    }
  }
  const ended =
    unitOf(config) === AmenityBookingUnit.SLOT
      ? now.ymd > last ||
        (now.ymd === last && now.minutes > (booking.endMinutes ?? slotEndMinutes(config, booking.startMinutes)))
      : now.ymd > last
  if (ended) return { reason: 'ENDED', status: 409, message: 'This booking has already ended.' }
  return null
}

/** Records a check; failures to log never block the check itself (except inside the arrival transaction). */
async function logArrival(
  entry: {
    req: Request
    action: AmenityArrivalActionType
    method: AmenityArrivalMethodType
    bookingId?: string | null
    propertyAmenityId?: string | null
    code?: string | null
    reason?: string | null
  },
  transaction?: Transaction,
): Promise<void> {
  const staffUserId = userIdOf(entry.req)!
  const write = () =>
    AmenityArrivalLog.create(
      {
        bookingId: entry.bookingId ?? null,
        propertyAmenityId: entry.propertyAmenityId ?? null,
        locationId: propertyOf(entry.req) || null,
        staffUserId,
        action: entry.action,
        method: entry.method,
        codeEntered: entry.code ? entry.code.slice(0, 80) : null,
        reason: entry.reason ?? null,
        createdBy: staffUserId,
        updatedBy: staffUserId,
      },
      transaction ? { transaction } : {},
    )
  if (transaction) {
    await write()
    return
  }
  await write().catch((err) => console.error('Amenity arrival log failed:', err))
}

const methodOf = (raw: unknown): AmenityArrivalMethodType =>
  String(raw || '').toUpperCase() === AmenityArrivalMethod.QR ? AmenityArrivalMethod.QR : AmenityArrivalMethod.MANUAL

/** A QR token is logged shortened: enough to trace, not enough to reuse. */
const loggedCode = (method: AmenityArrivalMethodType, raw: string) =>
  method === AmenityArrivalMethod.QR ? `${raw.replace(/^RELY-AMN:/i, '').slice(0, 8)}…` : raw.trim()

/**
 * GET /mobile/l3/amenities
 * The amenities this person looks after at the active property, with today's bookings and check-ins.
 */
export async function listMyAmenities(req: Request, res: Response) {
  try {
    const propertyId = propertyOf(req)
    if (!propertyId) return send(res, 400, 'No property selected')
    const ids = await myAmenityIds(req)
    if (ids.length === 0) return send(res, 200, 'No amenities assigned', { amenities: [], date: businessClock().ymd })

    const amenities = (await PropertyAmenity.findAll({
      where: { id: { [Op.in]: ids }, propertyId, isActive: true, isDeleted: false },
      include: amenityInclude,
    })) as AmenityWithConfig[]

    const today = businessClock().ymd
    const configIds = amenities.map((a) => a.slotConfig?.id).filter((id): id is string => !!id)
    const bookings = configIds.length
      ? await AmenitySlotBooking.findAll({
          where: {
            slotConfigId: { [Op.in]: configIds },
            status: AmenityBookingStatus.BOOKED,
            isDeleted: false,
            ...occupyingWhere(today, today),
          },
          attributes: ['id', 'slotConfigId', 'arrivedAt'],
        })
      : []

    const data = amenities
      .map((a) => {
        const own = bookings.filter((b) => b.slotConfigId === a.slotConfig?.id)
        const config = a.slotConfig
        return {
          propertyAmenityId: a.id,
          amenityId: a.amenityId,
          name: a.amenity?.name || 'Amenity',
          description: a.amenity?.description ?? null,
          bookable: !!config && !config.isDeleted && a.slotBookable,
          bookingUnit: config ? unitOf(config) : null,
          hoursLabel: config
            ? `${formatTimeLabel(config.openMinutes)} – ${formatTimeLabel(config.closeMinutes)}`
            : null,
          today: { booked: own.length, arrived: own.filter((b) => !!b.arrivedAt).length },
        }
      })
      .sort((x, y) => x.name.localeCompare(y.name))

    return send(res, 200, 'Amenities fetched', { amenities: data, date: today })
  } catch (error) {
    console.error('List staff amenities error:', error)
    return send(res, 500, 'Failed to load amenities')
  }
}

/**
 * GET /mobile/l3/amenities/:propertyAmenityId/bookings?date=YYYY-MM-DD (default today)
 * The amenity's bookings that day, earliest first, with who has arrived.
 */
export async function listAmenityBookings(req: Request, res: Response) {
  try {
    const propertyAmenityId = String(req.params.propertyAmenityId || '')
    const ids = await myAmenityIds(req)
    if (!ids.includes(propertyAmenityId)) return send(res, 403, 'You do not look after this amenity here.')

    const date = String(req.query.date || '').trim() || businessClock().ymd
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return send(res, 400, 'date must be YYYY-MM-DD')

    const bookings = (await AmenitySlotBooking.findAll({
      where: { status: AmenityBookingStatus.BOOKED, isDeleted: false, ...occupyingWhere(date, date) },
      include: bookingIncludes().map((inc) =>
        inc.as === 'slotConfig' ? { ...inc, where: { propertyAmenityId } } : inc,
      ),
      order: [
        ['startMinutes', 'ASC'],
        ['createdAt', 'ASC'],
      ],
    })) as BookingWithRefs[]

    const rows = bookings.map(bookingView)
    return send(res, 200, 'Bookings fetched', {
      date,
      dateLabel: dateLabel(date),
      bookings: rows,
      counts: { booked: rows.length, arrived: rows.filter((r) => r.arrived).length },
    })
  } catch (error) {
    console.error('List amenity bookings error:', error)
    return send(res, 500, 'Failed to load bookings')
  }
}

/** The booking a scanned QR code or typed number points to. */
async function findByCode(
  method: AmenityArrivalMethodType,
  raw: string,
  transaction?: Transaction,
): Promise<{ booking: BookingWithRefs | null; invalid: boolean }> {
  const where =
    method === AmenityArrivalMethod.QR
      ? (() => {
          const token = qrTokenFromScan(raw)
          return token ? { qrToken: token } : null
        })()
      : (() => {
          const ref = normalizeBookingRef(raw)
          return ref ? { bookingRef: ref } : null
        })()
  if (!where) return { booking: null, invalid: true }
  const booking = (await AmenitySlotBooking.findOne({
    where,
    include: bookingIncludes(),
    ...(transaction ? { transaction } : {}),
  })) as BookingWithRefs | null
  return { booking, invalid: false }
}

/**
 * POST /mobile/l3/amenities/verify  { code, method: 'QR' | 'MANUAL', propertyAmenityId? }
 * Looks a booking up by its QR code or number and says whether it can be checked in now.
 * Nothing is marked: the app then calls /bookings/:id/arrive.
 */
export async function verifyAmenityBooking(req: Request, res: Response) {
  const method = methodOf(req.body?.method)
  const raw = String(req.body?.code ?? '').trim()
  const requestedAmenityId = req.body?.propertyAmenityId ? String(req.body.propertyAmenityId) : null
  try {
    if (!raw) return send(res, 400, method === AmenityArrivalMethod.QR ? 'Scan a QR code' : 'Enter the booking number')

    const { booking, invalid } = await findByCode(method, raw)
    if (!booking) {
      const reason: RefusalReason = invalid ? 'INVALID_CODE' : 'NOT_FOUND'
      await logArrival({ req, action: AmenityArrivalAction.REFUSED, method, code: loggedCode(method, raw), reason })
      const message = invalid
        ? method === AmenityArrivalMethod.QR
          ? 'This is not an amenity booking QR code.'
          : 'Booking numbers look like AMN-261216-4K7Q.'
        : method === AmenityArrivalMethod.QR
          ? 'No booking matches this QR code.'
          : 'No booking matches this number.'
      return send(res, 404, message, { reason })
    }

    const refusal = await arrivalRefusal(booking, {
      allowedIds: await myAmenityIds(req),
      propertyId: propertyOf(req),
      requestedAmenityId,
    })
    await logArrival({
      req,
      action: refusal ? AmenityArrivalAction.REFUSED : AmenityArrivalAction.VERIFIED,
      method,
      bookingId: booking.id,
      propertyAmenityId: booking.slotConfig?.propertyAmenity?.id ?? null,
      code: loggedCode(method, raw),
      reason: refusal?.reason ?? null,
    })

    // Someone else's amenity: say so without showing the resident's details.
    if (refusal?.reason === 'NOT_ASSIGNED') return send(res, 403, refusal.message, { reason: refusal.reason })

    return send(res, 200, refusal ? refusal.message : 'Booking found', {
      booking: bookingView(booking),
      canArrive: !refusal,
      reason: refusal?.reason ?? null,
      message: refusal?.message ?? null,
    })
  } catch (error) {
    console.error('Verify amenity booking error:', error)
    return send(res, 500, 'Failed to check the booking')
  }
}

/**
 * POST /mobile/l3/amenities/bookings/:bookingId/arrive  { method: 'QR' | 'MANUAL', propertyAmenityId? }
 * Marks the resident arrived. The booking row is locked, so two staff cannot check the same booking in.
 */
export async function markAmenityArrival(req: Request, res: Response) {
  const method = methodOf(req.body?.method)
  const requestedAmenityId = req.body?.propertyAmenityId ? String(req.body.propertyAmenityId) : null
  const bookingId = String(req.params.bookingId || '')
  const staffUserId = userIdOf(req)!
  const transaction = await sequelize.transaction()
  try {
    const locked = await AmenitySlotBooking.findByPk(bookingId, { transaction, lock: transaction.LOCK.UPDATE })
    if (!locked) {
      await transaction.rollback()
      return send(res, 404, 'Booking not found', { reason: 'NOT_FOUND' })
    }
    const booking = (await AmenitySlotBooking.findByPk(bookingId, {
      include: bookingIncludes(),
      transaction,
    })) as BookingWithRefs

    const refusal = await arrivalRefusal(booking, {
      allowedIds: await myAmenityIds(req),
      propertyId: propertyOf(req),
      requestedAmenityId,
    })
    if (refusal) {
      await transaction.rollback()
      await logArrival({
        req,
        action: AmenityArrivalAction.REFUSED,
        method,
        bookingId,
        propertyAmenityId: booking.slotConfig?.propertyAmenity?.id ?? null,
        code: booking.bookingRef,
        reason: refusal.reason,
      })
      return send(res, refusal.status, refusal.message, { reason: refusal.reason })
    }

    await locked.update({ arrivedAt: new Date(), arrivedBy: staffUserId, arrivalMethod: method }, { transaction })
    await logArrival(
      {
        req,
        action: AmenityArrivalAction.ARRIVED,
        method,
        bookingId,
        propertyAmenityId: booking.slotConfig?.propertyAmenity?.id ?? null,
        code: booking.bookingRef,
      },
      transaction,
    )
    await transaction.commit()

    const fresh = (await AmenitySlotBooking.findByPk(bookingId, { include: bookingIncludes() })) as BookingWithRefs
    return send(res, 200, `${bookingView(fresh).personName} checked in`, { booking: bookingView(fresh) })
  } catch (error) {
    await transaction.rollback().catch(() => {})
    console.error('Mark amenity arrival error:', error)
    return send(res, 500, 'Failed to check the resident in')
  }
}
