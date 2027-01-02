import type { Response } from 'express'
import { PausableServiceType } from '../../../enums/residentServicePause.enum.js'
import { getPausedSourceIds } from '../../../services/residentServicePause.service.js'
import { Op } from 'sequelize'
import sequelize from '../../../config/db/index.js'
import type { AuthenticatedRequest } from '../../../middlewares/authenticate.js'
import {
  Amenity,
  AmenitySlotBlock,
  AmenitySlotBooking,
  AmenitySlotConfig,
  PropertyAmenity,
  Resident,
  ResidentFamilyMember,
} from '../../../models/index.js'
import { AmenityBookingStatus } from '../../../models/amenitySlotBooking.model.js'
import {
  SLOT_STATUSES,
  type SlotStatus,
  classifySlotPeriod,
  formatMinutesToAmPm,
  generateSlotStartMinutes,
  isPastSlot,
  normalizeDaysOfWeek,
  toYmdLocal,
  ymdToDayOfWeekMon0,
} from '../../../utils/amenitySlot.util.js'
import { bookingCancelBlockedReason, bookingChargeFor } from '../../../services/amenityBookingCharge.js'
import {
  bookedMessage,
  type BookingHolder,
  bookingRangeView,
  bookingCodesView,
  bookingTransportView,
  createAmenityBooking,
  familyMemberIdsOf,
  formatTimeLabel,
  householdBookingWhere,
  isSameHolder,
  loadBookingTransportLookups,
  occupyingWhere,
  personName,
  rideStatusOf,
  resolveBookingTransportSelection,
  resolveBookingHolder,
  slotEndLabel,
  slotEndMinutes,
  unitNoun,
  unitOf,
} from '../../../services/amenityBooking.service.js'
import { HttpError } from '../../../middlewares/error/http-error.js'
import { AmenityBookingUnit } from '../../../models/amenitySlotConfig.model.js'
import { listAmenityVehicles } from '../../../services/amenityVehicle.service.js'

interface ResidentContext {
  /** The household's resident (for a family member, the resident they belong to). */
  residentId: string
  /** Set when a family member is signed in; their bookings are theirs, not the resident's. */
  familyMemberId: string | null
  /** Who a booking made by the signed-in person is for. */
  holder: BookingHolder
  locationId: string
}

type PropertyAmenityWithConfig = PropertyAmenity & {
  amenity?: Amenity | null
  slotConfig?: AmenitySlotConfig | null
}

const YMD_REGEX = /^\d{4}-\d{2}-\d{2}$/
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const sendError = (res: Response, message: string, status = 400) => res.status(status).json({ success: false, message })

const normalizeYmd = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return YMD_REGEX.test(trimmed) ? trimmed : null
}

const normalizeUuid = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return UUID_REGEX.test(trimmed) ? trimmed : null
}

const normalizeQueryString = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed || null
}

const readSettings = (
  settings: unknown,
): {
  availableFrom: string | null
  availableTo: string | null
  slotDurationMinutes: number | null
} => {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    return { availableFrom: null, availableTo: null, slotDurationMinutes: null }
  }
  const source = settings as Record<string, unknown>
  const availableFrom = typeof source.availableFrom === 'string' ? source.availableFrom.trim() || null : null
  const availableTo = typeof source.availableTo === 'string' ? source.availableTo.trim() || null : null
  const durationRaw = source.slotDurationMinutes
  const slotDurationMinutes =
    durationRaw === null || durationRaw === undefined || durationRaw === ''
      ? null
      : Number.isFinite(Number(durationRaw))
        ? Number(durationRaw)
        : null

  return {
    availableFrom,
    availableTo,
    slotDurationMinutes,
  }
}

const getConfigSummary = (config: {
  openMinutes: number
  closeMinutes: number
  durationMin: number
  capacity: number
  daysOfWeek: number[]
}) => {
  const slotsPerDay = generateSlotStartMinutes(config.openMinutes, config.closeMinutes, config.durationMin).length
  return {
    slotsPerDay,
    openLabel: formatMinutesToAmPm(config.openMinutes),
    closeLabel: formatMinutesToAmPm(config.closeMinutes),
    durationLabel: `${config.durationMin} min`,
    capacityLabel: `${config.capacity}`,
  }
}

const loadResidentContext = async (req: AuthenticatedRequest): Promise<ResidentContext | null> => {
  const residentId = req.user?.residentId || (req.user?.roles?.includes('RESIDENT') ? req.user?.id : null)
  if (!residentId) return null
  const familyMemberId = req.user?.familyMemberId || null
  const holder: BookingHolder = familyMemberId
    ? { residentId: null, familyMemberId }
    : { residentId, familyMemberId: null }

  const locationId =
    normalizeQueryString(req.query.locationId) ||
    normalizeQueryString(req.query.locId) ||
    req.user?.defaultLocationId ||
    req.locationId ||
    null

  if (locationId) return { residentId, familyMemberId, holder, locationId }

  const resident = await Resident.findOne({
    where: { id: residentId, isDeleted: false },
    attributes: ['id', 'locId'],
  })
  if (!resident?.locId) return null

  return { residentId, familyMemberId, holder, locationId: resident.locId }
}

const loadAmenityContext = async (locationId: string, amenityId: string): Promise<PropertyAmenityWithConfig | null> => {
  return (await PropertyAmenity.findOne({
    where: {
      propertyId: locationId,
      amenityId,
      slotBookable: true,
      isDeleted: false,
      isActive: true,
    },
    include: [
      {
        model: Amenity,
        as: 'amenity',
        where: { isDeleted: false, isActive: true },
        required: true,
      },
      {
        model: AmenitySlotConfig,
        as: 'slotConfig',
        where: { isDeleted: false, isActive: true },
        required: false,
      },
    ],
  })) as PropertyAmenityWithConfig | null
}

const resolveAuditUserId = (req: AuthenticatedRequest): string | null => {
  if (req.user?.residentId || req.user?.familyMemberId) return null
  return req.user?.id || null
}

export const listResidentAmenities = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const ctx = await loadResidentContext(req)
    if (!ctx) return sendError(res, 'Unable to resolve resident context', 401)

    const rows = (await PropertyAmenity.findAll({
      where: {
        propertyId: ctx.locationId,
        isDeleted: false,
        isActive: true,
      },
      include: [
        {
          model: Amenity,
          as: 'amenity',
          where: { isDeleted: false, isActive: true },
          required: true,
        },
        {
          model: AmenitySlotConfig,
          as: 'slotConfig',
          where: { isDeleted: false, isActive: true },
          required: false,
        },
      ],
      order: [[{ model: Amenity, as: 'amenity' }, 'name', 'ASC']],
    })) as PropertyAmenityWithConfig[]

    const amenities = rows.map((row) => {
      const settings = readSettings(row.settings)
      const config = row.slotConfig
      return {
        amenityId: row.amenityId,
        name: row.amenity?.name || 'Amenity',
        amenityKind: row.amenity?.amenityKind || 'STANDARD',
        description: row.amenity?.description || null,
        slotBookable: Boolean(row.slotBookable),
        // Payable amenities add `price` per slot / day / night booked to the flat's monthly bill.
        isPayable: Boolean(row.slotBookable && row.isPayable && bookingChargeFor(row)),
        price: row.slotBookable ? bookingChargeFor(row) : null,
        bookingUnit: config ? unitOf(config) : null,
        priceUnit: config ? unitNoun(unitOf(config)) : null,
        checkInLabel:
          config && unitOf(config) === AmenityBookingUnit.NIGHT ? formatTimeLabel(config.openMinutes) : null,
        checkOutLabel:
          config && unitOf(config) === AmenityBookingUnit.NIGHT && config.checkOutMinutes != null
            ? formatTimeLabel(config.checkOutMinutes)
            : null,
        availableFrom: settings.availableFrom,
        availableTo: settings.availableTo,
        slotDurationMinutes: settings.slotDurationMinutes,
        hasSetup: Boolean(row.slotBookable && config),
        config:
          row.slotBookable && config
            ? {
                id: config.id,
                openMinutes: config.openMinutes,
                closeMinutes: config.closeMinutes,
                durationMin: config.durationMin,
                capacity: config.capacity,
                daysOfWeek: normalizeDaysOfWeek(config.daysOfWeek),
                bookingUnit: unitOf(config),
                checkOutMinutes: config.checkOutMinutes ?? null,
              }
            : null,
        summary:
          row.slotBookable && config
            ? getConfigSummary({
                openMinutes: config.openMinutes,
                closeMinutes: config.closeMinutes,
                durationMin: config.durationMin,
                capacity: config.capacity,
                daysOfWeek: normalizeDaysOfWeek(config.daysOfWeek),
              })
            : null,
      }
    })

    return res.status(200).json({
      success: true,
      message: 'Amenities retrieved successfully',
      data: { amenities },
    })
  } catch (error) {
    console.error('List Resident Amenities Error:', error)
    return sendError(res, 'Failed to load amenities', 500)
  }
}

export const getResidentAmenitySlotsByDate = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const ctx = await loadResidentContext(req)
    if (!ctx) return sendError(res, 'Unable to resolve resident context', 401)

    const amenityId = String(req.params.amenityId || '').trim()
    const date = normalizeYmd(req.query.date)
    if (!amenityId) return sendError(res, 'Amenity id is required', 400)
    if (!date) return sendError(res, 'date must be in YYYY-MM-DD format', 400)

    const context = await loadAmenityContext(ctx.locationId, amenityId)
    if (!context) return sendError(res, 'Amenity not found for this location', 404)

    const config = context.slotConfig
    if (!config) {
      return res.status(200).json({
        success: true,
        message: 'Slots retrieved successfully',
        data: {
          date,
          hasSetup: false,
          dayClosed: false,
          slots: [],
        },
      })
    }

    const days = normalizeDaysOfWeek(config.daysOfWeek)
    const day = ymdToDayOfWeekMon0(date)
    const dayClosed = day === null ? true : !days.includes(day)
    const generatedStarts = dayClosed
      ? []
      : generateSlotStartMinutes(config.openMinutes, config.closeMinutes, config.durationMin)

    // A multi-day or overnight booking occupies each of its dates.
    const bookings = await AmenitySlotBooking.findAll({
      where: {
        slotConfigId: config.id,
        status: AmenityBookingStatus.BOOKED,
        isDeleted: false,
        ...occupyingWhere(date, date),
      },
      order: [['createdAt', 'ASC']],
    })

    const blocks = await AmenitySlotBlock.findAll({
      where: {
        slotConfigId: config.id,
        date,
        isDeleted: false,
      },
    })

    const bookingsByStart = new Map<number, AmenitySlotBooking[]>()
    for (const booking of bookings) {
      const bucket = bookingsByStart.get(booking.startMinutes) || []
      bucket.push(booking)
      bookingsByStart.set(booking.startMinutes, bucket)
    }

    const blockByStart = new Map<number, AmenitySlotBlock>()
    for (const block of blocks) {
      blockByStart.set(block.startMinutes, block)
    }

    const slots = generatedStarts.map((startMinutes) => {
      const slotBookings = bookingsByStart.get(startMinutes) || []
      const blocked = blockByStart.get(startMinutes)
      const bookedCount = slotBookings.length
      const remainingCount = Math.max(config.capacity - bookedCount, 0)
      const past = isPastSlot(date, startMinutes)
      const myBooking = slotBookings.find((booking) => isSameHolder(booking, ctx.holder)) || null

      let status: SlotStatus = SLOT_STATUSES.AVAILABLE
      if (past) status = SLOT_STATUSES.PAST
      else if (blocked) status = SLOT_STATUSES.BLOCKED
      else if (bookedCount >= config.capacity) status = SLOT_STATUSES.BOOKED
      else if (bookedCount > 0) status = SLOT_STATUSES.PARTIALLY_BOOKED

      return {
        startMinutes,
        startLabel: formatMinutesToAmPm(startMinutes),
        endMinutes: slotEndMinutes(config, startMinutes),
        endLabel: slotEndLabel(config, startMinutes),
        period: classifySlotPeriod(startMinutes),
        status,
        capacity: config.capacity,
        bookedCount,
        remainingCount,
        isPast: past,
        isBlocked: Boolean(blocked),
        myBookingId: myBooking?.id || null,
        myBooked: Boolean(myBooking),
      }
    })

    const generatedSet = new Set(generatedStarts)
    const legacyByStart = new Map<number, AmenitySlotBooking[]>()
    for (const booking of bookings) {
      if (generatedSet.has(booking.startMinutes)) continue
      const bucket = legacyByStart.get(booking.startMinutes) || []
      bucket.push(booking)
      legacyByStart.set(booking.startMinutes, bucket)
    }

    const legacySlots = Array.from(legacyByStart.entries()).map(([startMinutes, slotBookings]) => {
      const myBooking = slotBookings.find((booking) => isSameHolder(booking, ctx.holder)) || null
      return {
        startMinutes,
        startLabel: formatMinutesToAmPm(startMinutes),
        endMinutes: slotEndMinutes(config, startMinutes),
        endLabel: slotEndLabel(config, startMinutes),
        period: classifySlotPeriod(startMinutes),
        status: SLOT_STATUSES.LEGACY_BOOKED,
        capacity: config.capacity,
        bookedCount: slotBookings.length,
        remainingCount: 0,
        isPast: isPastSlot(date, startMinutes),
        isBlocked: false,
        myBookingId: myBooking?.id || null,
        myBooked: Boolean(myBooking),
        isLegacy: true,
      }
    })

    return res.status(200).json({
      success: true,
      message: 'Slots retrieved successfully',
      data: {
        date,
        amenityId,
        amenityName: context.amenity?.name || 'Amenity',
        hasSetup: true,
        dayClosed,
        config: {
          id: config.id,
          openMinutes: config.openMinutes,
          closeMinutes: config.closeMinutes,
          durationMin: config.durationMin,
          capacity: config.capacity,
          daysOfWeek: days,
          bookingUnit: unitOf(config),
          checkOutMinutes: config.checkOutMinutes ?? null,
        },
        slots: [...slots, ...legacySlots].sort((a, b) => a.startMinutes - b.startMinutes),
      },
    })
  } catch (error) {
    console.error('Get Resident Amenity Slots Error:', error)
    return sendError(res, 'Failed to load slots', 500)
  }
}

export const getResidentAmenityVehicles = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const ctx = await loadResidentContext(req)
    if (!ctx) return sendError(res, 'Unable to resolve resident context', 401)

    const amenityId = String(req.params.amenityId || '').trim()
    if (!amenityId) return sendError(res, 'Amenity id is required', 400)

    const context = await loadAmenityContext(ctx.locationId, amenityId)
    if (!context) return sendError(res, 'Amenity not found for this location', 404)
    if (!context.slotBookable) return sendError(res, 'This amenity is not slot-bookable', 400)

    if (context.amenity?.amenityKind !== 'TRANSPORTATION') {
      return res.status(200).json({
        success: true,
        message: 'Vehicles retrieved successfully',
        data: { vehicles: [] },
      })
    }

    const vehicles = (await listAmenityVehicles(ctx.locationId, amenityId)).filter((vehicle) => vehicle.isActive)
    return res.status(200).json({
      success: true,
      message: 'Vehicles retrieved successfully',
      data: { vehicles },
    })
  } catch (error) {
    if (error instanceof HttpError) return sendError(res, error.message, error.status)
    console.error('Get Resident Amenity Vehicles Error:', error)
    return sendError(res, 'Failed to load vehicles', 500)
  }
}

export const createResidentAmenityBooking = async (req: AuthenticatedRequest, res: Response) => {
  const transaction = await sequelize.transaction()
  try {
    const ctx = await loadResidentContext(req)
    if (!ctx) {
      await transaction.rollback()
      return sendError(res, 'Unable to resolve resident context', 401)
    }

    const amenityId = String(req.params.amenityId || '').trim()
    const date = normalizeYmd(req.body?.date)
    const rawStart = req.body?.startMinutes
    const startMinutes = rawStart === undefined || rawStart === null || rawStart === '' ? null : Number(rawStart)
    // Full day: last day booked; overnight stay: the check-out date.
    const endDate = normalizeYmd(req.body?.endDate)
    const checkOutDate = normalizeYmd(req.body?.checkOutDate)
    const vehicleId =
      req.body?.vehicleId === undefined || req.body?.vehicleId === null || req.body?.vehicleId === ''
        ? null
        : normalizeUuid(req.body?.vehicleId)
    const driverUserId =
      req.body?.driverUserId === undefined || req.body?.driverUserId === null || req.body?.driverUserId === ''
        ? null
        : normalizeUuid(req.body?.driverUserId)
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim() : ''

    if (!amenityId) {
      await transaction.rollback()
      return sendError(res, 'Amenity id is required', 400)
    }
    if (!date) {
      await transaction.rollback()
      return sendError(res, 'date must be in YYYY-MM-DD format', 400)
    }
    if (startMinutes !== null && (!Number.isInteger(startMinutes) || startMinutes < 0 || startMinutes > 1439)) {
      await transaction.rollback()
      return sendError(res, 'Valid startMinutes is required', 400)
    }
    if (req.body?.vehicleId && !vehicleId) {
      await transaction.rollback()
      return sendError(res, 'Valid vehicleId is required', 400)
    }
    if (req.body?.driverUserId && !driverUserId) {
      await transaction.rollback()
      return sendError(res, 'Valid driverUserId is required', 400)
    }

    const context = await loadAmenityContext(ctx.locationId, amenityId)
    if (!context) {
      await transaction.rollback()
      return sendError(res, 'Amenity not found for this location', 404)
    }
    if (!context.slotConfig) {
      await transaction.rollback()
      return sendError(res, 'Slot setup not found for this amenity', 400)
    }
    if (context.amenity?.amenityKind === 'TRANSPORTATION' && !vehicleId) {
      await transaction.rollback()
      return sendError(res, 'Vehicle is required for transportation bookings', 400)
    }
    const config = context.slotConfig

    const transport = await resolveBookingTransportSelection({
      propertyAmenityId: context.id,
      locationId: ctx.locationId,
      amenityKind: context.amenity?.amenityKind,
      vehicleId,
      driverUserId,
      transaction,
    })

    // A family member books as themselves (residentId stays null); they must be residing.
    const booker = await resolveBookingHolder({
      residentId: ctx.familyMemberId ? null : ctx.residentId,
      familyMemberId: ctx.familyMemberId,
      locationId: ctx.locationId,
      transaction,
    })

    const booking = await createAmenityBooking({
      propertyAmenity: context,
      config,
      holder: booker.holder,
      input: { date, startMinutes, endDate, checkOutDate },
      vehicleId: transport.vehicleId,
      driverUserId: transport.driverUserId,
      notes,
      userId: resolveAuditUserId(req),
      transaction,
    })

    await transaction.commit()

    const transportLookups = await loadBookingTransportLookups({
      propertyAmenityId: context.id,
      locationId: ctx.locationId,
      bookings: [booking],
    })

    return res.status(201).json({
      success: true,
      message: bookedMessage(booking, config),
      data: {
        booking: {
          id: booking.id,
          amenityId,
          amenityName: context.amenity?.name || 'Amenity',
          date: booking.date,
          startMinutes: booking.startMinutes,
          startLabel: formatMinutesToAmPm(booking.startMinutes),
          status: booking.status,
          rideStatus: rideStatusOf({
            amenityKind: context.amenity?.amenityKind ?? null,
            status: booking.status,
            arrivedAt: booking.arrivedAt,
            rideCompletedAt: booking.rideCompletedAt,
          }),
          rideStartedAt: booking.arrivedAt,
          rideCompletedAt: booking.rideCompletedAt,
          residentId: booking.residentId,
          familyMemberId: booking.familyMemberId,
          notes: booking.notes,
          ...bookingRangeView(booking, config),
          ...bookingCodesView(booking),
          ...bookingTransportView(booking, transportLookups),
        },
      },
    })
  } catch (error) {
    await transaction.rollback()
    if (error instanceof HttpError) return sendError(res, error.message, error.status)
    console.error('Create Resident Amenity Booking Error:', error)
    return sendError(res, 'Failed to create booking', 500)
  }
}

export const cancelResidentAmenityBooking = async (req: AuthenticatedRequest, res: Response) => {
  const transaction = await sequelize.transaction()
  try {
    const ctx = await loadResidentContext(req)
    if (!ctx) {
      await transaction.rollback()
      return sendError(res, 'Unable to resolve resident context', 401)
    }

    const amenityId = String(req.params.amenityId || '').trim()
    const bookingId = String(req.params.bookingId || '').trim()
    if (!amenityId) {
      await transaction.rollback()
      return sendError(res, 'Amenity id is required', 400)
    }
    if (!bookingId) {
      await transaction.rollback()
      return sendError(res, 'Booking id is required', 400)
    }
    const noteRaw = typeof req.body?.note === 'string' ? req.body.note.trim() : ''
    const note = noteRaw ? noteRaw.slice(0, 200) : null

    const context = await loadAmenityContext(ctx.locationId, amenityId)
    if (!context || !context.slotConfig) {
      await transaction.rollback()
      return sendError(res, 'Amenity slot setup not found', 404)
    }

    const booking = await AmenitySlotBooking.findOne({
      where: {
        id: bookingId,
        slotConfigId: context.slotConfig.id,
        isDeleted: false,
      },
      transaction,
    })

    if (!booking || booking.status !== AmenityBookingStatus.BOOKED) {
      await transaction.rollback()
      return sendError(res, 'Booking not found', 404)
    }
    // A family member cancels their own bookings; the resident can cancel any booking of the household.
    const canCancel = ctx.familyMemberId
      ? isSameHolder(booking, ctx.holder)
      : booking.residentId === ctx.residentId ||
        (!!booking.familyMemberId &&
          (await familyMemberIdsOf(ctx.residentId, transaction)).includes(booking.familyMemberId))
    if (!canCancel) {
      await transaction.rollback()
      return sendError(res, 'You can only cancel your own booking', 403)
    }

    const paused = await getPausedSourceIds(PausableServiceType.AMENITY_BOOKING, [booking.id])
    if (paused.size) {
      await transaction.rollback()
      return sendError(res, 'This booking is paused, so it cannot be cancelled', 409)
    }

    const blockedReason = await bookingCancelBlockedReason(booking)
    if (blockedReason) {
      await transaction.rollback()
      return sendError(res, blockedReason, 409)
    }

    const auditUserId = resolveAuditUserId(req)

    await booking.update(
      {
        status: AmenityBookingStatus.CANCELLED,
        notes: note
          ? `${booking.notes ? `${booking.notes.trim()}\n` : ''}Resident cancellation note: ${note}`.slice(0, 500)
          : booking.notes,
        updatedBy: auditUserId,
      },
      { transaction },
    )

    await transaction.commit()
    return res.status(200).json({
      success: true,
      message: 'Booking cancelled successfully',
      data: {
        booking: {
          id: booking.id,
          status: booking.status,
          notes: booking.notes,
        },
      },
    })
  } catch (error) {
    await transaction.rollback()
    console.error('Cancel Resident Amenity Booking Error:', error)
    return sendError(res, 'Failed to cancel booking', 500)
  }
}

export const listResidentAmenityBookings = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const ctx = await loadResidentContext(req)
    if (!ctx) return sendError(res, 'Unable to resolve resident context', 401)

    const from = normalizeYmd(req.query.from) || toYmdLocal()
    const to = normalizeYmd(req.query.to)
    const statusInput = normalizeQueryString(req.query.status)?.toUpperCase() || AmenityBookingStatus.BOOKED
    const limitRaw = Number(req.query.limit)
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(100, Math.trunc(limitRaw))) : 50

    if (to && to < from) return sendError(res, 'to cannot be earlier than from', 400)
    if (![AmenityBookingStatus.BOOKED, AmenityBookingStatus.CANCELLED, 'ALL'].includes(statusInput)) {
      return sendError(res, 'status must be BOOKED, CANCELLED, or ALL', 400)
    }

    // The resident sees the whole household's bookings (they're billed to the flat); a family member
    // sees their own.
    const ownerWhere = ctx.familyMemberId
      ? { familyMemberId: ctx.familyMemberId }
      : householdBookingWhere(ctx.residentId, await familyMemberIdsOf(ctx.residentId))
    const where: Record<string | symbol, unknown> = {
      isDeleted: false,
      [Op.and]: [
        ownerWhere,
        // Includes stays that started earlier and are still running on `from`.
        to ? occupyingWhere(from, to) : { [Op.or]: [{ date: { [Op.gte]: from } }, { endDate: { [Op.gte]: from } }] },
      ],
    }
    if (statusInput !== 'ALL') where.status = statusInput

    const rows = (await AmenitySlotBooking.findAll({
      where,
      include: [
        { model: Resident, as: 'resident', attributes: ['id', 'firstName', 'lastName'], required: false },
        {
          model: ResidentFamilyMember,
          as: 'familyMember',
          attributes: ['id', 'firstName', 'lastName', 'relation'],
          required: false,
        },
        {
          model: AmenitySlotConfig,
          as: 'slotConfig',
          required: true,
          where: { isDeleted: false, isActive: true },
          include: [
            {
              model: PropertyAmenity,
              as: 'propertyAmenity',
              required: true,
              where: {
                propertyId: ctx.locationId,
                isDeleted: false,
                isActive: true,
              },
              include: [
                {
                  model: Amenity,
                  as: 'amenity',
                  required: false,
                  where: { isDeleted: false },
                },
              ],
            },
          ],
        },
      ],
      order: [
        ['date', 'ASC'],
        ['startMinutes', 'ASC'],
      ],
      limit,
    })) as Array<
      AmenitySlotBooking & {
        resident?: Resident | null
        familyMember?: ResidentFamilyMember | null
        slotConfig?:
          | (AmenitySlotConfig & {
              propertyAmenity?: PropertyAmenityWithConfig | null
            })
          | null
      }
    >

    const bookings = rows.map((booking) => {
      const config = booking.slotConfig || undefined
      const propertyAmenity = config?.propertyAmenity
      const amenity = propertyAmenity?.amenity
      // Bookings made before end times were stored fall back to the current setup.
      const endMinutes =
        booking.endMinutes ?? (config ? slotEndMinutes(config, booking.startMinutes) : booking.startMinutes)

      return {
        id: booking.id,
        amenityId: propertyAmenity?.amenityId || null,
        amenityName: amenity?.name || 'Amenity',
        date: booking.date,
        startMinutes: booking.startMinutes,
        startLabel: formatMinutesToAmPm(booking.startMinutes),
        status: booking.status,
        rideStatus: rideStatusOf({
          amenityKind: amenity?.amenityKind ?? null,
          status: booking.status,
          arrivedAt: booking.arrivedAt,
          rideCompletedAt: booking.rideCompletedAt,
        }),
        rideStartedAt: booking.arrivedAt ?? null,
        rideCompletedAt: booking.rideCompletedAt ?? null,
        vehicleId: booking.vehicleId ?? null,
        driverUserId: booking.driverUserId ?? null,
        notes: booking.notes,
        ...bookingRangeView(booking, config),
        ...bookingCodesView(booking),
        endMinutes,
        endLabel: formatTimeLabel(endMinutes),
        createdAt: booking.createdAt,
        bookedBy: booking.familyMemberId ? 'FAMILY_MEMBER' : 'RESIDENT',
        familyMemberId: booking.familyMemberId,
        bookedForName: booking.familyMemberId
          ? personName(booking.familyMember, 'Family member')
          : personName(booking.resident, 'Resident'),
        relation: booking.familyMember?.relation || null,
        isMine: isSameHolder(booking, ctx.holder),
      }
    })

    return res.status(200).json({
      success: true,
      message: 'Amenity bookings retrieved successfully',
      data: {
        from,
        to: to || null,
        status: statusInput,
        bookings,
      },
    })
  } catch (error) {
    console.error('List Resident Amenity Bookings Error:', error)
    return sendError(res, 'Failed to load bookings', 500)
  }
}
