export enum HospitalizationStatus {
  PENDING_DOCTOR_REVIEW = 'pending_doctor_review',
  HOSPITALIZATION_PENDING = 'hospitalization_pending',
  NOTE_CREATED = 'note_created',
  HOSPITALISED = 'hospitalised',
  RETURNED = 'returned',
}

/** Statuses of a request that is still open (the resident has not been hospitalised or returned yet). */
export const OPEN_HOSPITALIZATION_STATUSES: HospitalizationStatus[] = [
  HospitalizationStatus.PENDING_DOCTOR_REVIEW,
  HospitalizationStatus.HOSPITALIZATION_PENDING,
  HospitalizationStatus.NOTE_CREATED,
]
