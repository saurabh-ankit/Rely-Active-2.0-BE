import type { Response } from 'express'
import { Op } from 'sequelize'
import sequelize from '../../config/db/index.js'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import {
  Amenity,
  AmenitySlotBlock,
  AmenitySlotBooking,
  AmenitySlotConfig,
  PropertyAmenity,
  PropertyFloor,
  PropertyUnit,
  Resident,
  ResidentFamilyMember,
} from '../../models/index.js'
import { bookingCancelBlockedReason } from '../../services/amenityBookingCharge.js'
import {
  bookedMessage,
  bookingRangeView,
  bookingCodesView,
  bookingTransportView,
  createAmenityBooking,
  loadBookingTransportLookups,
  occupyingWhere,
  personName,
  resolveBookingTransportSelection,
  resolveBookingHolder,
  slotEndLabel,
  slotEndMinutes,
  type AmenityBookingTransportLookups,
  unitOf,
} from '../../services/amenityBooking.service.js'
import { HttpError } from '../../middlewares/error/http-error.js'
import { getAmenityBookingHistory as loadBookingHistory } from '../../services/amenityBookingHistory.service.js'
import {
  amenityArrivalLogQuerySchema,
  amenityBookingHistoryQuerySchema,
} from '../../validations/amenitySlot.validation.js'
import { getAmenityArrivalLog as loadArrivalLog } from '../../services/amenityArrivalLog.service.js'
import { AmenityBookingUnit } from '../../models/amenitySlotConfig.model.js'
import { resolveNotificationActor } from '../../services/notifications/notificationAudience.service.js'
import { publishAmenitySlotBookedNotificationSafe } from '../../services/notifications/amenitySlotNotification.service.js'
import { AmenityBookingStatus, type AmenitySlotBookingAttributes } from '../../models/amenitySlotBooking.model.js'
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
} from '../../utils/amenitySlot.util.js'
import { parseTimeToMinutes } from '../../utils/roster.util.js'

type PropertyAmenityWithConfig = PropertyAmenity & {
  amenity?: Amenity | null
  slotConfig?: AmenitySlotConfig | null
}

const sendError = (res: Response, message: string, status = 400, details?: unknown) =>
  res.status(status).json({ success: false, message, ...(details ? { data: details } : {}) })

const readSlotSettings = (settings: unknown): { openMinutes: number; closeMinutes: number } | null => {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return null
  const source = settings as Record<string, unknown>
  const from = typeof source.availableFrom === 'string' ? source.availableFrom.trim() : ''
  const to = typeof source.availableTo === 'string' ? source.availableTo.trim() : ''
  const openMinutes = parseTimeToMinutes(from)
  const closeMinutes = parseTimeToMinutes(to)
  if (openMinutes === null || closeMinutes === null || closeMinutes <= openMinutes) return null
  return { openMinutes, closeMinutes }
}

const loadAmenityContext = async (locationId: string, amenityId: string): Promise<PropertyAmenityWithConfig | null> => {
  return (await PropertyAmenity.findOne({
    where: {
      propertyId: locationId,
      amenityId,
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

/** A fresh include each time: Sequelize mutates include objects, so they can't be shared. */
const unitWithFloorInclude = () => ({
  model: PropertyUnit,
  as: 'unit',
  attributes: ['id', 'unit_number'],
  include: [{ model: PropertyFloor, as: 'floor', attributes: ['id', 'floor_number'], required: false }],
  required: false,
})

/** The resident or family member a booking is for, with the household's flat. */
export const bookingResidentInclude = () => [
  {
    model: Resident,
    as: 'resident',
    attributes: ['id', 'firstName', 'lastName', 'phone', 'email'],
    include: [unitWithFloorInclude()],
    required: false,
  },
  {
    model: ResidentFamilyMember,
    as: 'familyMember',
    attributes: ['id', 'firstName', 'lastName', 'relation', 'residentId'],
    include: [
      {
        model: Resident,
        as: 'resident',
        attributes: ['id', 'firstName', 'lastName'],
        include: [unitWithFloorInclude()],
        required: false,
      },
    ],
    required: false,
  },
]

export const formatBooking = (
  booking: AmenitySlotBooking,
  config?: AmenitySlotConfig | null,
  transportLookups?: AmenityBookingTransportLookups | null,
): ReturnType<typeof bookingRangeView> & {
  id: string
  date: string
  startMinutes: number
  /** The household's resident (the booker, or the family member's resident). */
  residentId: string | null
  familyMemberId: string | null
  bookedBy: 'RESIDENT' | 'FAMILY_MEMBER'
  /** Name of the person the booking is for. */
  residentName: string
  relation: string | null
  householdResidentName: string | null
  floorNumber: number | null
  unitNumber: string | null
  vehicleId: string | null
  vehicle: ReturnType<typeof bookingTransportView>['vehicle']
  driverUserId: string | null
  driver: ReturnType<typeof bookingTransportView>['driver']
  status: AmenitySlotBookingAttributes['status']
  createdAt?: Date
} => {
  type ResidentWithUnit = Resident & { unit?: (PropertyUnit & { floor?: PropertyFloor | null }) | null }
  const raw = booking.toJSON() as AmenitySlotBookingAttributes & {
    resident?: ResidentWithUnit | null
    familyMember?: (ResidentFamilyMember & { resident?: ResidentWithUnit | null }) | null
  }
  const familyMember = raw.familyMemberId ? raw.familyMember : null
  const household = familyMember ? familyMember.resident : raw.resident
  const floorNumber = household?.unit?.floor?.floor_number ?? null
  const unitNumber = household?.unit?.unit_number || null
  const formatted = {
    id: raw.id,
    date: raw.date,
    startMinutes: raw.startMinutes,
    residentId: household?.id ?? raw.residentId ?? null,
    familyMemberId: raw.familyMemberId ?? null,
    bookedBy: (raw.familyMemberId ? 'FAMILY_MEMBER' : 'RESIDENT') as 'RESIDENT' | 'FAMILY_MEMBER',
    residentName: familyMember ? personName(familyMember, 'Family member') : personName(raw.resident, 'Resident'),
    relation: familyMember?.relation || null,
    householdResidentName: familyMember ? personName(household, 'Resident') : null,
    floorNumber,
    unitNumber,
    ...bookingTransportView(raw, transportLookups),
    status: raw.status,
    ...bookingRangeView(raw, config),
    ...bookingCodesView(raw),
  }
  if (raw.createdAt) {
    return { ...formatted, createdAt: raw.createdAt }
  }
  return formatted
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

const bookingFitsConfig = (bookingDate: string, startMinutes: number, config: AmenitySlotConfig): boolean => {
  const days = normalizeDaysOfWeek(config.daysOfWeek)
  const day = ymdToDayOfWeekMon0(bookingDate)
  if (day === null || !days.includes(day)) return false
  const starts = generateSlotStartMinutes(config.openMinutes, config.closeMinutes, config.durationMin)
  return starts.includes(startMinutes)
}

export const getAmenitySlotConfig = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const locationId = req.params.locationId as string
    const amenityId = req.params.amenityId as string

    const context = await loadAmenityContext(locationId, amenityId)
    if (!context) return sendError(res, 'Amenity not found for this property', 404)
    if (!context.slotBookable) return sendError(res, 'This amenity is not slot-bookable', 400)

    const config = context.slotConfig
    if (!config) {
      const fallback = readSlotSettings(context.settings)
      return res.status(200).json({
        success: true,
        data: {
          hasSetup: false,
          config: null,
          suggestedWindow: fallback,
        },
      })
    }

    const data = {
      id: config.id,
      propertyAmenityId: config.propertyAmenityId,
      openMinutes: config.openMinutes,
      closeMinutes: config.closeMinutes,
      durationMin: config.durationMin,
      capacity: config.capacity,
      daysOfWeek: normalizeDaysOfWeek(config.daysOfWeek),
      bookingUnit: unitOf(config),
      checkOutMinutes: config.checkOutMinutes ?? null,
    }

    return res.status(200).json({
      success: true,
      data: {
        hasSetup: true,
        config: data,
        summary: getConfigSummary(data),
      },
    })
  } catch (error) {
    console.error('Get Amenity Slot Config Error:', error)
    return sendError(res, 'Failed to load slot config', 500)
  }
}

export const updateAmenitySlotConfig = async (req: AuthenticatedRequest, res: Response) => {
  const transaction = await sequelize.transaction()
  try {
    const locationId = req.params.locationId as string
    const amenityId = req.params.amenityId as string
    const userId = req.user?.id || null
    let { openMinutes, closeMinutes, durationMin }: { openMinutes: number; closeMinutes: number; durationMin: number } =
      req.body
    const {
      capacity,
      daysOfWeek,
      force,
    }: {
      openMinutes: number
      closeMinutes: number
      durationMin: number
      capacity: number
      daysOfWeek: number[]
      force?: boolean
    } = req.body

    const context = await loadAmenityContext(locationId, amenityId)
    if (!context) {
      await transaction.rollback()
      return sendError(res, 'Amenity not found for this property', 404)
    }
    if (!context.slotBookable) {
      await transaction.rollback()
      return sendError(res, 'This amenity is not slot-bookable', 400)
    }

    const normalizedDays = normalizeDaysOfWeek(daysOfWeek)

    let slotConfig = await AmenitySlotConfig.findOne({
      where: { propertyAmenityId: context.id, isDeleted: false },
      transaction,
    })
    // Day and overnight setups take their times from the property's amenity settings.
    if (slotConfig && unitOf(slotConfig) !== AmenityBookingUnit.SLOT) {
      openMinutes = slotConfig.openMinutes
      closeMinutes = slotConfig.closeMinutes
      durationMin = slotConfig.durationMin
    }

    if (!slotConfig) {
      slotConfig = await AmenitySlotConfig.create(
        {
          propertyAmenityId: context.id,
          openMinutes,
          closeMinutes,
          durationMin,
          capacity,
          daysOfWeek: normalizedDays,
          createdBy: userId,
          updatedBy: userId,
          isActive: true,
          isDeleted: false,
        },
        { transaction },
      )

      await transaction.commit()
      return res.status(200).json({
        success: true,
        message: 'Slot setup saved',
        data: {
          hasSetup: true,
          config: {
            id: slotConfig.id,
            propertyAmenityId: slotConfig.propertyAmenityId,
            openMinutes: slotConfig.openMinutes,
            closeMinutes: slotConfig.closeMinutes,
            durationMin: slotConfig.durationMin,
            capacity: slotConfig.capacity,
            daysOfWeek: normalizedDays,
          },
          summary: getConfigSummary({
            openMinutes,
            closeMinutes,
            durationMin,
            capacity,
            daysOfWeek: normalizedDays,
          }),
        },
      })
    }

    const futureBookings = (await AmenitySlotBooking.findAll({
      where: {
        slotConfigId: slotConfig.id,
        isDeleted: false,
        status: AmenityBookingStatus.BOOKED,
        date: { [Op.gte]: toYmdLocal() },
      },
      include: bookingResidentInclude(),
      order: [
        ['date', 'ASC'],
        ['startMinutes', 'ASC'],
      ],
      transaction,
    })) as AmenitySlotBooking[]

    const pseudoConfig = {
      ...slotConfig,
      openMinutes,
      closeMinutes,
      durationMin,
      daysOfWeek: normalizedDays,
    } as AmenitySlotConfig

    const impactedBookings = futureBookings.filter(
      (booking) => !bookingFitsConfig(booking.date, booking.startMinutes, pseudoConfig),
    )

    if (impactedBookings.length > 0 && !force) {
      await transaction.rollback()
      return sendError(res, 'Some future bookings fall outside the new setup', 409, {
        impactedBookings: impactedBookings.map((booking) => ({
          ...formatBooking(booking),
          startLabel: formatMinutesToAmPm(booking.startMinutes),
        })),
      })
    }

    await slotConfig.update(
      {
        openMinutes,
        closeMinutes,
        durationMin,
        capacity,
        daysOfWeek: normalizedDays,
        updatedBy: userId,
        isDeleted: false,
        isActive: true,
      },
      { transaction },
    )

    await transaction.commit()

    return res.status(200).json({
      success: true,
      message: 'Slot setup saved',
      data: {
        hasSetup: true,
        config: {
          id: slotConfig.id,
          propertyAmenityId: slotConfig.propertyAmenityId,
          openMinutes,
          closeMinutes,
          durationMin,
          capacity,
          daysOfWeek: normalizedDays,
        },
        impactedBookingsCount: impactedBookings.length,
        summary: getConfigSummary({
          openMinutes,
          closeMinutes,
          durationMin,
          capacity,
          daysOfWeek: normalizedDays,
        }),
      },
    })
  } catch (error) {
    await transaction.rollback()
    console.error('Update Amenity Slot Config Error:', error)
    return sendError(res, 'Failed to save slot setup', 500)
  }
}

export const getAmenitySlotsForDate = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const locationId = req.params.locationId as string
    const amenityId = req.params.amenityId as string
    const { date } = req.query as { date: string }

    const context = await loadAmenityContext(locationId, amenityId)
    if (!context) return sendError(res, 'Amenity not found for this property', 404)
    if (!context.slotBookable) return sendError(res, 'This amenity is not slot-bookable', 400)

    const config = context.slotConfig
    if (!config) {
      return res.status(200).json({
        success: true,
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
    const bookings = (await AmenitySlotBooking.findAll({
      where: {
        slotConfigId: config.id,
        status: AmenityBookingStatus.BOOKED,
        isDeleted: false,
        ...occupyingWhere(date, date),
      },
      include: bookingResidentInclude(),
      order: [['createdAt', 'ASC']],
    })) as AmenitySlotBooking[]

    const transportLookups = await loadBookingTransportLookups({
      propertyAmenityId: context.id,
      locationId,
      bookings,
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
      const rows = bookingsByStart.get(booking.startMinutes) || []
      rows.push(booking)
      bookingsByStart.set(booking.startMinutes, rows)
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
        blockId: blocked?.id || null,
        bookings: slotBookings.map((booking) => formatBooking(booking, config, transportLookups)),
      }
    })

    const generatedSet = new Set(generatedStarts)
    const legacyBookings = bookings.filter((booking) => !generatedSet.has(booking.startMinutes))
    const legacySlots = legacyBookings.map((booking) => ({
      startMinutes: booking.startMinutes,
      startLabel: formatMinutesToAmPm(booking.startMinutes),
      endMinutes: slotEndMinutes(config, booking.startMinutes),
      endLabel: slotEndLabel(config, booking.startMinutes),
      period: classifySlotPeriod(booking.startMinutes),
      status: SLOT_STATUSES.LEGACY_BOOKED,
      capacity: config.capacity,
      bookedCount: 1,
      remainingCount: 0,
      isPast: isPastSlot(date, booking.startMinutes),
      isBlocked: false,
      blockId: null,
      bookings: [formatBooking(booking, config, transportLookups)],
      isLegacy: true,
    }))

    return res.status(200).json({
      success: true,
      data: {
        date,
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
    console.error('Get Amenity Slots Error:', error)
    return sendError(res, 'Failed to load slots', 500)
  }
}

const BOOKABLE_PEOPLE_LIMIT = 200

/**
 * Residents of the property and their residing family members, for the booking search. Matches
 * name, phone, username or flat number (a family member also matches on their household's flat).
 */
export const getAmenityBookablePeople = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const locationId = req.params.locationId as string
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : ''
    const like = search ? `%${search}%` : null
    const flatMatch = like ? [{ '$unit.unit_number$': { [Op.like]: like } }] : []

    const residents = await Resident.findAll({
      where: {
        locId: locationId,
        isDeleted: false,
        ...(like
          ? {
              [Op.or]: [
                { firstName: { [Op.like]: like } },
                { lastName: { [Op.like]: like } },
                { username: { [Op.like]: like } },
                { phone: { [Op.like]: like } },
                ...flatMatch,
              ],
            }
          : {}),
      },
      attributes: ['id', 'firstName', 'lastName', 'phone'],
      include: [unitWithFloorInclude()],
      order: [
        ['firstName', 'ASC'],
        ['lastName', 'ASC'],
      ],
      limit: BOOKABLE_PEOPLE_LIMIT,
      subQuery: false,
    })

    const familyMembers = await ResidentFamilyMember.findAll({
      where: {
        isDeleted: false,
        isResiding: true,
        ...(like
          ? {
              [Op.or]: [
                { firstName: { [Op.like]: like } },
                { lastName: { [Op.like]: like } },
                { username: { [Op.like]: like } },
                { phone: { [Op.like]: like } },
                { '$resident.unit.unit_number$': { [Op.like]: like } },
              ],
            }
          : {}),
      },
      attributes: ['id', 'firstName', 'lastName', 'relation', 'phone', 'residentId'],
      include: [
        {
          model: Resident,
          as: 'resident',
          attributes: ['id', 'firstName', 'lastName'],
          where: { locId: locationId, isDeleted: false },
          required: true,
          include: [unitWithFloorInclude()],
        },
      ],
      order: [
        ['firstName', 'ASC'],
        ['lastName', 'ASC'],
      ],
      limit: BOOKABLE_PEOPLE_LIMIT,
      subQuery: false,
    })

    type WithUnit = { unit?: (PropertyUnit & { floor?: PropertyFloor | null }) | null }
    const flatOf = (r: WithUnit | null | undefined) => ({
      floorNumber: r?.unit?.floor?.floor_number ?? null,
      unitNumber: r?.unit?.unit_number || null,
    })

    const people = [
      ...residents.map((r) => ({
        type: 'RESIDENT' as const,
        residentId: r.id,
        familyMemberId: null,
        name: personName(r, 'Resident'),
        relation: null,
        householdResidentName: null,
        phone: r.phone || null,
        ...flatOf(r as Resident & WithUnit),
      })),
      ...familyMembers.map((f) => ({
        type: 'FAMILY_MEMBER' as const,
        residentId: f.residentId,
        familyMemberId: f.id,
        name: personName(f, 'Family member'),
        relation: f.relation || null,
        householdResidentName: personName(f.resident, 'Resident'),
        phone: f.phone || null,
        ...flatOf(f.resident as (Resident & WithUnit) | undefined),
      })),
    ].sort((a, b) => a.name.localeCompare(b.name))

    return res.status(200).json({ success: true, data: { people } })
  } catch (error) {
    console.error('Get Amenity Bookable People Error:', error)
    return sendError(res, 'Failed to load residents', 500)
  }
}

export const createAmenitySlotBooking = async (req: AuthenticatedRequest, res: Response) => {
  const transaction = await sequelize.transaction()
  try {
    const locationId = req.params.locationId as string
    const amenityId = req.params.amenityId as string
    const { date, startMinutes, endDate, checkOutDate, residentId, familyMemberId, vehicleId, driverUserId, notes } =
      req.body as {
        date: string
        startMinutes?: number
        endDate?: string
        checkOutDate?: string
        residentId?: string
        familyMemberId?: string
        vehicleId?: string | null
        driverUserId?: string | null
        notes?: string
      }

    const context = await loadAmenityContext(locationId, amenityId)
    if (!context) {
      await transaction.rollback()
      return sendError(res, 'Amenity not found for this property', 404)
    }
    if (!context.slotBookable) {
      await transaction.rollback()
      return sendError(res, 'This amenity is not slot-bookable', 400)
    }
    if (context.amenity?.amenityKind === 'TRANSPORTATION' && !vehicleId) {
      await transaction.rollback()
      return sendError(res, 'Vehicle is required for transportation bookings', 400)
    }

    const config = context.slotConfig
    if (!config) {
      await transaction.rollback()
      return sendError(res, 'Slot setup not found for this amenity', 400)
    }

    // A resident, or a residing family member (then residentId is stored as null).
    const booker = await resolveBookingHolder({ residentId, familyMemberId, locationId, transaction })
    const transport = await resolveBookingTransportSelection({
      propertyAmenityId: context.id,
      locationId,
      amenityKind: context.amenity?.amenityKind,
      vehicleId,
      driverUserId,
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
      userId: req.user?.id || null,
      transaction,
    })

    await transaction.commit()

    const transportLookups = await loadBookingTransportLookups({
      propertyAmenityId: context.id,
      locationId,
      bookings: [booking],
    })

    const amenityName = context.amenity?.name || 'Amenity'
    await publishAmenitySlotBookedNotificationSafe({
      locationId,
      amenityId,
      amenityName,
      date: booking.date,
      startMinutes: booking.startMinutes,
      residentId: booker.resident.id,
      familyMemberId: booker.holder.familyMemberId,
      residentName: booker.name,
      adminUserId: req.user?.id || null,
      actor: resolveNotificationActor(req, req.user?.email || 'Admin'),
    })

    return res.status(201).json({
      success: true,
      message: bookedMessage(booking, config),
      data: {
        booking: {
          id: booking.id,
          date: booking.date,
          startMinutes: booking.startMinutes,
          residentId: booking.residentId,
          familyMemberId: booking.familyMemberId,
          status: booking.status,
          ...bookingRangeView(booking, config),
          ...bookingCodesView(booking),
          ...bookingTransportView(booking, transportLookups),
        },
      },
    })
  } catch (error) {
    await transaction.rollback()
    if (error instanceof HttpError) return sendError(res, error.message, error.status)
    console.error('Create Amenity Slot Booking Error:', error)
    return sendError(res, 'Failed to create booking', 500)
  }
}

export const cancelAmenitySlotBooking = async (req: AuthenticatedRequest, res: Response) => {
  const transaction = await sequelize.transaction()
  try {
    const locationId = req.params.locationId as string
    const amenityId = req.params.amenityId as string
    const bookingId = req.params.bookingId as string

    const context = await loadAmenityContext(locationId, amenityId)
    if (!context) {
      await transaction.rollback()
      return sendError(res, 'Amenity not found for this property', 404)
    }
    if (!context.slotBookable || !context.slotConfig) {
      await transaction.rollback()
      return sendError(res, 'Slot setup not found for this amenity', 400)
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

    const blockedReason = await bookingCancelBlockedReason(booking)
    if (blockedReason) {
      await transaction.rollback()
      return sendError(res, blockedReason, 409)
    }

    await booking.update(
      {
        status: AmenityBookingStatus.CANCELLED,
        updatedBy: req.user?.id || null,
      },
      { transaction },
    )

    await transaction.commit()

    return res.status(200).json({
      success: true,
      message: 'Booking cancelled',
    })
  } catch (error) {
    await transaction.rollback()
    console.error('Cancel Amenity Slot Booking Error:', error)
    return sendError(res, 'Failed to cancel booking', 500)
  }
}

export const blockAmenitySlot = async (req: AuthenticatedRequest, res: Response) => {
  const transaction = await sequelize.transaction()
  try {
    const locationId = req.params.locationId as string
    const amenityId = req.params.amenityId as string
    const { date, startMinutes, reason } = req.body as {
      date: string
      startMinutes: number
      reason?: string
    }

    const context = await loadAmenityContext(locationId, amenityId)
    if (!context) {
      await transaction.rollback()
      return sendError(res, 'Amenity not found for this property', 404)
    }
    if (!context.slotBookable || !context.slotConfig) {
      await transaction.rollback()
      return sendError(res, 'Slot setup not found for this amenity', 400)
    }

    const config = context.slotConfig
    const starts = generateSlotStartMinutes(config.openMinutes, config.closeMinutes, config.durationMin)
    if (!starts.includes(startMinutes)) {
      await transaction.rollback()
      return sendError(res, 'Invalid slot for this setup', 400)
    }
    if (isPastSlot(date, startMinutes)) {
      await transaction.rollback()
      return sendError(res, 'Cannot block a past slot', 400)
    }

    const activeBookings = await AmenitySlotBooking.count({
      where: {
        slotConfigId: config.id,
        startMinutes,
        status: AmenityBookingStatus.BOOKED,
        isDeleted: false,
        ...occupyingWhere(date, date),
      },
      transaction,
    })
    if (activeBookings > 0) {
      await transaction.rollback()
      return sendError(res, 'Cannot block a slot with active bookings', 409)
    }

    const existing = await AmenitySlotBlock.findOne({
      where: {
        slotConfigId: config.id,
        date,
        startMinutes,
        isDeleted: false,
      },
      transaction,
    })
    if (existing) {
      await transaction.rollback()
      return sendError(res, 'Slot is already blocked', 409)
    }

    const block = await AmenitySlotBlock.create(
      {
        slotConfigId: config.id,
        date,
        startMinutes,
        reason: reason?.trim() || null,
        createdBy: req.user?.id || null,
        updatedBy: req.user?.id || null,
      },
      { transaction },
    )

    await transaction.commit()

    return res.status(201).json({
      success: true,
      message: 'Slot blocked',
      data: {
        block: {
          id: block.id,
          date: block.date,
          startMinutes: block.startMinutes,
        },
      },
    })
  } catch (error) {
    await transaction.rollback()
    console.error('Block Amenity Slot Error:', error)
    return sendError(res, 'Failed to block slot', 500)
  }
}

export const unblockAmenitySlot = async (req: AuthenticatedRequest, res: Response) => {
  const transaction = await sequelize.transaction()
  try {
    const locationId = req.params.locationId as string
    const amenityId = req.params.amenityId as string
    const blockId = req.params.blockId as string

    const context = await loadAmenityContext(locationId, amenityId)
    if (!context) {
      await transaction.rollback()
      return sendError(res, 'Amenity not found for this property', 404)
    }
    if (!context.slotBookable || !context.slotConfig) {
      await transaction.rollback()
      return sendError(res, 'Slot setup not found for this amenity', 400)
    }

    const block = await AmenitySlotBlock.findOne({
      where: {
        id: blockId,
        slotConfigId: context.slotConfig.id,
        isDeleted: false,
      },
      transaction,
    })

    if (!block) {
      await transaction.rollback()
      return sendError(res, 'Block not found', 404)
    }

    await block.update(
      {
        isDeleted: true,
        isActive: false,
        updatedBy: req.user?.id || null,
      },
      { transaction },
    )

    await transaction.commit()

    return res.status(200).json({
      success: true,
      message: 'Slot unblocked',
    })
  } catch (error) {
    await transaction.rollback()
    console.error('Unblock Amenity Slot Error:', error)
    return sendError(res, 'Failed to unblock slot', 500)
  }
}

/**
 * GET /location/:locationId/amenities/bookings (all amenities)
 * GET /location/:locationId/amenities/:amenityId/bookings (one amenity)
 * ?from&to (YYYY-MM-DD) [&status=UPCOMING|IN_RIDE|COMPLETED|CANCELLED] [&search] [&page] [&pageSize]
 */
export const getAmenityBookingHistory = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const locationId = req.params.locationId as string
    const amenityId = (req.params.amenityId as string | undefined) ?? null
    const parsed = amenityBookingHistoryQuerySchema.safeParse(req.query)
    if (!parsed.success) return sendError(res, parsed.error.issues[0]?.message || 'Invalid filters', 400)

    if (amenityId) {
      const context = await PropertyAmenity.findOne({
        where: { propertyId: locationId, amenityId, isDeleted: false },
        include: [{ model: Amenity, as: 'amenity', attributes: ['id', 'name'], required: true }],
      })
      if (!context) return sendError(res, 'Amenity not found for this property', 404)
    }

    const q = parsed.data
    const historyStatus = q.status === 'ARRIVED' ? 'IN_RIDE' : (q.status ?? null)
    const data = await loadBookingHistory({
      locationId,
      amenityId,
      from: q.from,
      to: q.to,
      status: historyStatus,
      search: q.search || null,
      page: q.page,
      pageSize: q.pageSize,
    })
    return res.status(200).json({ success: true, data })
  } catch (error) {
    console.error('Get Amenity Booking History Error:', error)
    return sendError(res, 'Failed to load booking history', 500)
  }
}

/** GET /location/:locationId/amenities/arrivals — Amenities Staff check-ins and refused attempts. */
export const getAmenityArrivalLog = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const parsed = amenityArrivalLogQuerySchema.safeParse(req.query)
    if (!parsed.success) return sendError(res, parsed.error.issues[0]?.message || 'Invalid filters', 400)
    const q = parsed.data
    const data = await loadArrivalLog({
      locationId: req.params.locationId as string,
      amenityId: q.amenityId ?? null,
      action: q.action ?? null,
      from: q.from,
      to: q.to,
      page: q.page,
      pageSize: q.pageSize,
    })
    return res.status(200).json({ success: true, data })
  } catch (error) {
    console.error('Get Amenity Arrival Log Error:', error)
    return sendError(res, 'Failed to load the arrival log', 500)
  }
}
