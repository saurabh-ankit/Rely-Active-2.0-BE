import { z } from 'zod'

const optionalText = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `${label} must be ${max} characters or fewer`)
    .optional()
    .nullable()
    .transform((value) => (value === undefined ? undefined : value ? value : null))

const nameText = (label: string) =>
  z
    .string()
    .trim()
    .max(255, `${label} must be 255 characters or fewer`)
    .regex(/^[\p{L} ]*$/u, `${label} can only contain letters`)
    .optional()
    .nullable()
    .transform((value) => (value === undefined ? undefined : value ? value : null))

const phoneText = (label: string) =>
  z
    .string()
    .trim()
    .regex(/^\d{0,10}$/, `${label} must be digits only, up to 10 digits`)
    .optional()
    .nullable()
    .transform((value) => (value === undefined ? undefined : value ? value : null))

const booleanish = z.union([z.boolean(), z.enum(['true', 'false'])]).transform((val) => val === true || val === 'true')

export const hospitalizationRequestParamSchema = z.object({
  residentId: z.string().uuid('Valid resident ID is required'),
  requestId: z.string().uuid('Valid request ID is required'),
})

export const createHospitalizationRequestSchema = z.object({
  isDoctorApprovalNeeded: booleanish.optional().default(true),
  reasonForHospitalization: optionalText(5000, 'Reason'),
  doctorSuggestedHospital: optionalText(500, 'Suggested hospital'),
  internalNotes: optionalText(5000, 'Internal notes'),
})

export type CreateHospitalizationRequestInput = z.infer<typeof createHospitalizationRequestSchema>

/** From the doctor's app: the doctor is the approval, so there is no toggle for it. */
export const createDoctorHospitalizationRequestSchema = createHospitalizationRequestSchema.omit({
  isDoctorApprovalNeeded: true,
})

export type CreateDoctorHospitalizationRequestInput = z.infer<typeof createDoctorHospitalizationRequestSchema>

/** Multipart may send comma-separated UUIDs or a JSON array string. */
const removeDocumentIdsSchema = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .transform((value) => {
    if (value === undefined) return undefined
    const raw = Array.isArray(value) ? value : value.split(',')
    const ids = raw.map((id) => id.trim()).filter(Boolean)
    return ids.length > 0 ? ids : undefined
  })

/** Multipart sends comma-separated UUIDs (an empty string clears the caregivers). */
const caregiverIdsSchema = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .transform((value) => {
    if (value === undefined) return undefined
    const raw = Array.isArray(value) ? value : value.split(',')
    return [...new Set(raw.map((id) => id.trim()).filter(Boolean))]
  })
  .pipe(z.array(z.string().uuid('Each caregiver must be a valid user')).max(50, 'Too many caregivers').optional())

export const HOSPITALIZATION_TIME_RANGES = ['3d', '7d', '15d', '1m'] as const

/** The hospitalization note. Sent as multipart (documents) so booleans arrive as strings. */
export const saveHospitalizationNoteSchema = z.object({
  reasonForHospitalization: optionalText(5000, 'Reason'),
  doctorSuggestedHospital: optionalText(500, 'Suggested hospital'),
  initiatingPhysicianName: nameText('Doctor name'),
  hospitalName: nameText('Hospital name'),
  hospitalContact: phoneText('Phone number'),
  hospitalAddress: optionalText(2000, 'Hospital address'),
  hospitalEmail: z
    .string()
    .trim()
    .email('Hospital email must be a valid email')
    .optional()
    .nullable()
    .or(z.literal('').transform(() => null)),
  hospitalWebsite: optionalText(255, 'Hospital website'),
  emergencyHotline: phoneText('Emergency hotline'),
  ambulanceDirectLine: phoneText('Direct line'),
  ambulanceMobile: phoneText('Mobile number'),
  ambulanceDriverName: nameText('Driver name'),
  ambulanceDriverPhone: phoneText('Driver phone'),
  ambulancePickupAddress: optionalText(500, 'Pickup address'),
  ambulanceNotes: optionalText(2000, 'Ambulance notes'),
  timeRange: z.enum(HOSPITALIZATION_TIME_RANGES).optional(),
  includeVitals: booleanish.optional(),
  includeMedications: booleanish.optional(),
  includeDoctorNotes: booleanish.optional(),
  includeCriticalInfo: booleanish.optional(),
  includeLastHospitalization: booleanish.optional(),
  includeMedicalReports: booleanish.optional(),
  assignedCaregiverUserIds: caregiverIdsSchema,
  additionalNotes: optionalText(2000, 'Additional notes'),
  removeDocumentIds: removeDocumentIdsSchema,
})

export type SaveHospitalizationNoteInput = z.infer<typeof saveHospitalizationNoteSchema>

const dateOnly = (label: string) =>
  z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, `${label} must be a valid date`)
    .refine((value) => !Number.isNaN(new Date(value).getTime()), `${label} must be a valid date`)

const optionalDate = (label: string) =>
  z
    .union([dateOnly(label), z.literal('')])
    .optional()
    .nullable()
    .transform((value) => (value ? value : value === undefined ? undefined : null))

const longText = (label: string) => optionalText(5000, label)

/** The discharge / return details. Sent as multipart (documents). */
const dischargeFields = z.object({
  dischargeDate: optionalDate('Discharge date'),
  dischargeTime: z
    .union([
      z
        .string()
        .trim()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Discharge time must be HH:mm'),
      z.literal(''),
    ])
    .optional()
    .nullable()
    .transform((value) => (value ? value : value === undefined ? undefined : null)),
  dischargeDisposition: optionalText(255, 'Disposition'),
  dischargeCondition: optionalText(255, 'Condition at discharge'),
  dischargeNotes: longText('Internal notes'),
  primaryDiagnosis: longText('Primary diagnosis'),
  secondaryDiagnoses: longText('Secondary diagnoses'),
  proceduresPerformed: longText('Procedures & interventions'),
  dischargeMedications: longText('Discharge medications'),
  medicationChanges: longText('Medication changes'),
  followUpDoctor: nameText('Follow-up doctor'),
  followUpDate: optionalDate('Follow-up date'),
  followUpInstructions: longText('Follow-up instructions'),
  activityRestrictions: longText('Activity restrictions'),
  dietInstructions: longText('Diet instructions'),
  hospitalCourseSummary: longText('Hospital course summary'),
  patientEducationProvided: longText('Patient education provided'),
  warningSignsToWatchFor: longText('Warning signs to watch for'),
  dischargingPhysicianName: nameText('Physician name'),
  dischargingPhysicianSignatureDate: optionalDate('Signature date'),
  removeDocumentIds: removeDocumentIdsSchema,
})

/** Marking the resident returned needs the discharge date. */
export const markHospitalizationReturnedSchema = dischargeFields.extend({
  dischargeDate: dateOnly('Discharge date'),
})

/** A draft can be saved with any part of the form filled in. */
export const saveDischargeDraftSchema = dischargeFields

export type MarkHospitalizationReturnedInput = z.infer<typeof markHospitalizationReturnedSchema>
export type SaveDischargeDraftInput = z.infer<typeof saveDischargeDraftSchema>

export const hospitalizationReviewIdParamSchema = z.object({
  id: z.string().uuid('Valid request ID is required'),
})

export const listHospitalizationReviewsQuerySchema = z.object({
  status: z.enum(['PENDING', 'ACKNOWLEDGED']).optional().default('PENDING'),
})

export const acknowledgeHospitalizationSchema = z.object({
  notes: optionalText(5000, 'Notes'),
  reasonForHospitalization: optionalText(5000, 'Reason for hospitalization'),
  doctorSuggestedHospital: optionalText(500, 'Suggested hospital'),
})

export type AcknowledgeHospitalizationInput = z.infer<typeof acknowledgeHospitalizationSchema>
