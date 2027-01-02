import { Router } from 'express'
import { authenticate } from '../../../middlewares/authenticate.js'
import {
  cancelResidentAmenityBooking,
  createResidentAmenityBooking,
  getResidentAmenityVehicles,
  getResidentAmenitySlotsByDate,
  listResidentAmenityBookings,
  listResidentAmenities,
} from '../controllers/amenityMobile.controller.js'

const amenityMobileRouter = Router()

amenityMobileRouter.use(authenticate)

amenityMobileRouter.get('/my-bookings', listResidentAmenityBookings)
amenityMobileRouter.get('/', listResidentAmenities)
amenityMobileRouter.get('/:amenityId/slots', getResidentAmenitySlotsByDate)
amenityMobileRouter.get('/:amenityId/vehicles', getResidentAmenityVehicles)
amenityMobileRouter.post('/:amenityId/bookings', createResidentAmenityBooking)
amenityMobileRouter.delete('/:amenityId/bookings/:bookingId', cancelResidentAmenityBooking)

export default amenityMobileRouter
