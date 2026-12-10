import { z } from 'zod'

/** A date and time as picked on screen, read as Indian time. */
export const lifeRecordMomentSchema = z.object({
  date: z.iso.date('Valid date is required (YYYY-MM-DD)'),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Valid time is required (HH:mm)'),
})

export type LifeRecordMomentInput = z.infer<typeof lifeRecordMomentSchema>

export const confirmResidentMccdSchema = lifeRecordMomentSchema.extend({
  residentId: z.string().uuid('Valid resident ID is required'),
  familyMemberId: z
    .string()
    .uuid('Valid family member ID is required')
    .nullish()
    .transform((value) => value ?? null),
})

export type ConfirmResidentMccdInput = z.infer<typeof confirmResidentMccdSchema>

export const lifeRecordIdParamSchema = z.object({
  id: z.string().uuid('Valid life record ID is required'),
})

const optionalText = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `${label} must be ${max} characters or fewer`)
    .optional()
    .transform((value) => value || null)

/**
 * Multipart fields; an empty one clears the value. Name, place, date and time of death and address
 * are not accepted: the server fills them from its own records.
 */
export const saveMccdDocumentSchema = z.object({
  primaryCauseOfDeath: optionalText(500, 'Primary cause of death'),
  secondaryCauseOfDeath: optionalText(500, 'Secondary cause of death'),
  ancillaryCauseOfDeath: optionalText(500, 'Ancillary cause of death'),
  certificateNumber: optionalText(100, 'Death certificate number'),
  certificateIssuedBy: optionalText(255, 'Death certificate issued by'),
})

export type SaveMccdDocumentInput = z.infer<typeof saveMccdDocumentSchema>

/** The MCCD uploaded for a death in hospital: there the admin also gives the date and time of death. */
export const recordHospitalDeathSchema = saveMccdDocumentSchema.extend({
  ...lifeRecordMomentSchema.shape,
  placeOfDeath: optionalText(255, 'Place of death'),
})

export type RecordHospitalDeathInput = z.infer<typeof recordHospitalDeathSchema>
