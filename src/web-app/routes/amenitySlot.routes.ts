import { Router } from 'express'
import { authenticate } from '../../middlewares/authenticate.js'
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate/index.js'
import {
  amenityBookingHistoryParamsSchema,
  amenityBookingHistoryQuerySchema,
  amenitySlotBlockParamsSchema,
  amenitySlotBookingParamsSchema,
  amenitySlotParamsSchema,
  amenitySlotQuerySchema,
  createAmenitySlotBlockSchema,
  createAmenitySlotBookingSchema,
  updateAmenitySlotConfigSchema,
} from '../../validations/amenitySlot.validation.js'
import {
  blockAmenitySlot,
  cancelAmenitySlotBooking,
  createAmenitySlotBooking,
  getAmenityBookablePeople,
  getAmenityBookingHistory,
  getAmenitySlotConfig,
  getAmenitySlotsForDate,
  unblockAmenitySlot,
  updateAmenitySlotConfig,
} from '../controllers/amenitySlot.controller.js'

const router = Router({ mergeParams: true })

router.use(authenticate)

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
