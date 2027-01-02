import { z } from 'zod'

const YMD_REGEX = /^\d{4}-\d{2}-\d{2}$/

export const amenitySlotParamsSchema = z.object({
  locationId: z.string().uuid('Valid locationId is required'),
  amenityId: z.string().uuid('Valid amenityId is required'),
})

export const amenityVehicleParamsSchema = amenitySlotParamsSchema.extend({
  vehicleId: z.string().uuid('Valid vehicleId is required'),
})

export const amenitySlotQuerySchema = z.object({
  date: z.string().regex(YMD_REGEX, 'date must be in YYYY-MM-DD format'),
})

export const updateAmenitySlotConfigSchema = z
  .object({
    openMinutes: z.coerce.number().int().min(0).max(1439),
    closeMinutes: z.coerce.number().int().min(1).max(1440),
    // Up to a whole day: full-day and overnight setups have one slot a day.
    durationMin: z.coerce.number().int().min(5).max(1440),
    capacity: z.coerce.number().int().min(1).max(20),
    daysOfWeek: z.array(z.coerce.number().int().min(0).max(6)).min(1, 'Pick at least one open day'),
    force: z.coerce.boolean().optional(),
  })
  .superRefine((payload, ctx) => {
    if (payload.closeMinutes <= payload.openMinutes) {
      ctx.addIssue({
        code: 'custom',
        path: ['closeMinutes'],
        message: 'closeMinutes must be greater than openMinutes',
      })
    }
  })

export const createAmenitySlotBookingSchema = z
  .object({
    date: z.string().regex(YMD_REGEX, 'date must be in YYYY-MM-DD format'),
    /** Timed slots only; day and overnight bookings start at the opening / check-in time. */
    startMinutes: z.coerce.number().int().min(0).max(1439).optional(),
    /** Full day: last day booked (inclusive). */
    endDate: z.string().regex(YMD_REGEX, 'endDate must be in YYYY-MM-DD format').optional(),
    /** Overnight stay: the check-out date. */
    checkOutDate: z.string().regex(YMD_REGEX, 'checkOutDate must be in YYYY-MM-DD format').optional(),
    /** Exactly one: the resident, or a residing family member it is booked for. */
    residentId: z.string().uuid('Valid residentId is required').optional(),
    familyMemberId: z.string().uuid('Valid familyMemberId is required').optional(),
    vehicleId: z.string().uuid('Valid vehicleId is required').nullable().optional(),
    driverUserId: z.string().uuid('Valid driverUserId is required').nullable().optional(),
    notes: z.string().trim().max(500).optional(),
  })
  .refine((body) => !!body.residentId !== !!body.familyMemberId, {
    message: 'Choose either a resident or a family member for the booking',
    path: ['residentId'],
  })

const vehicleNameSchema = z
  .string({ message: 'Vehicle name is required' })
  .trim()
  .min(2, 'Vehicle name must be at least 2 characters')
  .max(120, 'Vehicle name must be 120 characters or fewer')

const vehicleNumberSchema = z
  .string({ message: 'Vehicle number is required' })
  .trim()
  .min(2, 'Vehicle number must be at least 2 characters')
  .max(50, 'Vehicle number must be 50 characters or fewer')

const seatCapacitySchema = z.coerce.number().int().min(1, 'Seat capacity must be at least 1').max(100)

export const createAmenityVehicleSchema = z.object({
  name: vehicleNameSchema,
  vehicleNumber: vehicleNumberSchema,
  seatCapacity: seatCapacitySchema,
  driverUserId: z.string().uuid('Valid driverUserId is required').nullable().optional(),
  isActive: z.coerce.boolean().optional(),
})

export const updateAmenityVehicleSchema = z
  .object({
    name: vehicleNameSchema.optional(),
    vehicleNumber: vehicleNumberSchema.optional(),
    seatCapacity: seatCapacitySchema.optional(),
    driverUserId: z.string().uuid('Valid driverUserId is required').nullable().optional(),
    isActive: z.coerce.boolean().optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: 'Provide at least one field to update',
  })

export const createAmenitySlotBlockSchema = z.object({
  date: z.string().regex(YMD_REGEX, 'date must be in YYYY-MM-DD format'),
  startMinutes: z.coerce.number().int().min(0).max(1439),
  reason: z.string().trim().max(500).optional(),
})

export const amenitySlotBookingParamsSchema = amenitySlotParamsSchema.extend({
  bookingId: z.string().uuid('Valid bookingId is required'),
})

export const amenitySlotBlockParamsSchema = amenitySlotParamsSchema.extend({
  blockId: z.string().uuid('Valid blockId is required'),
})

export const amenityBookingHistoryParamsSchema = z.object({
  locationId: z.string().uuid('Valid locationId is required'),
})

/** Arrival checks by Amenities Staff at one property (GET /location/:locationId/amenities/arrivals). */
export const amenityArrivalLogQuerySchema = z
  .object({
    from: z.string().regex(YMD_REGEX, 'from must be in YYYY-MM-DD format'),
    to: z.string().regex(YMD_REGEX, 'to must be in YYYY-MM-DD format'),
    /** ARRIVED = check-ins only; REFUSED = refused attempts only; empty = both (lookups are left out). */
    action: z.enum(['ARRIVED', 'REFUSED']).optional(),
    amenityId: z.string().uuid().optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
  })
  .refine((q) => q.from <= q.to, { message: 'from must be on or before to', path: ['to'] })

export const amenityBookingHistoryQuerySchema = z
  .object({
    from: z.string().regex(YMD_REGEX, 'from must be in YYYY-MM-DD format'),
    to: z.string().regex(YMD_REGEX, 'to must be in YYYY-MM-DD format'),
    status: z.enum(['UPCOMING', 'ARRIVED', 'IN_RIDE', 'COMPLETED', 'CANCELLED']).optional(),
    search: z.string().trim().max(100).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
  })
  .refine((q) => q.from <= q.to, { message: 'from must be on or before to', path: ['to'] })

export type CreateAmenityVehicleInput = z.infer<typeof createAmenityVehicleSchema>
export type UpdateAmenityVehicleInput = z.infer<typeof updateAmenityVehicleSchema>
