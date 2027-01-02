import { Router } from 'express'
import { authenticate } from '../../middlewares/authenticate.js'
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate/index.js'
import {
  amenityArrivalLogQuerySchema,
  amenityBookingHistoryParamsSchema,
  amenityBookingHistoryQuerySchema,
  amenitySlotBlockParamsSchema,
  amenitySlotBookingParamsSchema,
  amenitySlotParamsSchema,
  amenityVehicleParamsSchema,
  amenitySlotQuerySchema,
  createAmenitySlotBlockSchema,
  createAmenitySlotBookingSchema,
  createAmenityVehicleSchema,
  updateAmenitySlotConfigSchema,
  updateAmenityVehicleSchema,
} from '../../validations/amenitySlot.validation.js'
import {
  blockAmenitySlot,
  cancelAmenitySlotBooking,
  createAmenitySlotBooking,
  getAmenityBookablePeople,
  getAmenityArrivalLog,
  getAmenityBookingHistory,
  getAmenitySlotConfig,
  getAmenitySlotsForDate,
  unblockAmenitySlot,
  updateAmenitySlotConfig,
} from '../controllers/amenitySlot.controller.js'
import {
  createAmenityVehicleForProperty,
  deleteAmenityVehicleForProperty,
  getAmenityVehicleAssignees,
  getAmenityVehicles,
  updateAmenityVehicleForProperty,
} from '../controllers/amenityVehicle.controller.js'
import { resourceGuard } from '../../middlewares/authorizeResource.js'

const router = Router({ mergeParams: true })

router.use(authenticate)
// Permissions: bookings, or slot settings and blocks. Slot lists are read by both tabs.
router.use(
  resourceGuard(
    [
      { match: '/bookings', keys: 'AMENITIES.BOOKINGS' },
      { match: '/arrivals', keys: 'AMENITIES.ARRIVALS' },
      { match: /^\/[^/]+\/bookings(\/|$)/, keys: 'AMENITIES.BOOKINGS' },
      { match: /^\/[^/]+\/bookable-people$/, keys: 'AMENITIES.BOOKINGS' },
      { match: /^\/[^/]+\/slots$/, keys: ['AMENITIES.BOOKINGS', 'AMENITIES.SLOTS'] },
      { match: /^\/[^/]+\/slot-config$/, keys: 'AMENITIES.SLOTS', readKeys: 'AMENITIES' },
      { match: /^\/[^/]+\/vehicles(\/|$)/, keys: 'AMENITIES.SLOTS', readKeys: 'AMENITIES' },
      { match: /^\/[^/]+\/blocks(\/|$)/, keys: 'AMENITIES.SLOTS' },
    ],
    'AMENITIES',
  ),
)

// Amenities Staff check-ins (and refused attempts) at the property.
router.get(
  '/arrivals',
  validateParams(amenityBookingHistoryParamsSchema),
  validateQuery(amenityArrivalLogQuerySchema),
  getAmenityArrivalLog,
)

// Booking history: all amenities at the property, or one.
router.get(
  '/bookings',
  validateParams(amenityBookingHistoryParamsSchema),
  validateQuery(amenityBookingHistoryQuerySchema),
  getAmenityBookingHistory,
)
router.get(
  '/:amenityId/bookings',
  validateParams(amenitySlotParamsSchema),
  validateQuery(amenityBookingHistoryQuerySchema),
  getAmenityBookingHistory,
)

router.get('/:amenityId/slot-config', validateParams(amenitySlotParamsSchema), getAmenitySlotConfig)
router.put(
  '/:amenityId/slot-config',
  validateParams(amenitySlotParamsSchema),
  validateBody(updateAmenitySlotConfigSchema),
  updateAmenitySlotConfig,
)

router.get('/:amenityId/vehicles', validateParams(amenitySlotParamsSchema), getAmenityVehicles)
router.post(
  '/:amenityId/vehicles',
  validateParams(amenitySlotParamsSchema),
  validateBody(createAmenityVehicleSchema),
  createAmenityVehicleForProperty,
)
router.get('/:amenityId/vehicles/assignees', validateParams(amenitySlotParamsSchema), getAmenityVehicleAssignees)
router.put(
  '/:amenityId/vehicles/:vehicleId',
  validateParams(amenityVehicleParamsSchema),
  validateBody(updateAmenityVehicleSchema),
  updateAmenityVehicleForProperty,
)
router.delete(
  '/:amenityId/vehicles/:vehicleId',
  validateParams(amenityVehicleParamsSchema),
  deleteAmenityVehicleForProperty,
)

router.get(
  '/:amenityId/slots',
  validateParams(amenitySlotParamsSchema),
  validateQuery(amenitySlotQuerySchema),
  getAmenitySlotsForDate,
)

// Residents and residing family members who can be booked for.
router.get('/:amenityId/bookable-people', validateParams(amenitySlotParamsSchema), getAmenityBookablePeople)

router.post(
  '/:amenityId/bookings',
  validateParams(amenitySlotParamsSchema),
  validateBody(createAmenitySlotBookingSchema),
  createAmenitySlotBooking,
)

router.delete(
  '/:amenityId/bookings/:bookingId',
  validateParams(amenitySlotBookingParamsSchema),
  cancelAmenitySlotBooking,
)

router.post(
  '/:amenityId/blocks',
  validateParams(amenitySlotParamsSchema),
  validateBody(createAmenitySlotBlockSchema),
  blockAmenitySlot,
)

router.delete('/:amenityId/blocks/:blockId', validateParams(amenitySlotBlockParamsSchema), unblockAmenitySlot)

export default router
