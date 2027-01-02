import { Router } from 'express'
import { authenticate } from '../../../middlewares/authenticate.js'
import {
  cancelAmenityRide,
  completeAmenityRide,
  listAmenityBookings,
  listMyAmenities,
  markAmenityArrival,
  requireAmenityStaff,
  verifyAmenityBooking,
} from '../controllers/amenityStaff.controller.js'

/** Amenities Staff: the amenities they look after at the active property, and checking residents in. */
const router = Router()

router.use(authenticate, requireAmenityStaff)

router.get('/', listMyAmenities)
router.get('/:propertyAmenityId/bookings', listAmenityBookings)
// Look a booking up by QR code or booking number (marks nothing)
router.post('/verify', verifyAmenityBooking)
// Mark the resident arrived
router.post('/bookings/:bookingId/arrive', markAmenityArrival)
// Driver completes a started ride
router.post('/bookings/:bookingId/complete', completeAmenityRide)
// Driver cancels a ride before it starts
router.post('/bookings/:bookingId/cancel', cancelAmenityRide)

export default router
