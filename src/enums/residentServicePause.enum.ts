/** A resident service that can be paused from the resident details screen. */
export enum PausableServiceType {
  FOOD_PACKAGE = 'FOOD_PACKAGE',
  MEDICATION = 'MEDICATION',
  INSULIN = 'INSULIN',
  CARE_PACKAGE = 'CARE_PACKAGE',
  CARE_TASK = 'CARE_TASK',
  /** One-off bookings below are held (hidden from worklists), not cancelled. */
  DOCTOR_APPOINTMENT = 'DOCTOR_APPOINTMENT',
  AMENITY_BOOKING = 'AMENITY_BOOKING',
  EVENT_REGISTRATION = 'EVENT_REGISTRATION',
  FOOD_ORDER = 'FOOD_ORDER',
}

export enum ServicePauseStatus {
  PAUSED = 'PAUSED',
  RESUMED = 'RESUMED',
}
