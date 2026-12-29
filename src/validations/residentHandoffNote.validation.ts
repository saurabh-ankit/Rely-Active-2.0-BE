import { z } from 'zod'

export const HANDOFF_NOTE_MIN_LENGTH = 5
export const HANDOFF_NOTE_MAX_LENGTH = 2000

const booleanish = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .transform((val) => val === true || val === 'true')
  .optional()

/** Multipart may send comma-separated UUIDs or an array. */
const removePhotoIdsSchema = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .transform((value) => {
    if (value === undefined) return undefined
    const raw = Array.isArray(value) ? value : value.split(',')
    const ids = raw.map((id) => id.trim()).filter(Boolean)
    return ids.length > 0 ? ids : undefined
  })
  .pipe(z.array(z.string().uuid('Each removePhotoId must be a valid UUID')).optional())

/** Save (create or update) the caller's handoff note for their current shift. Sent as multipart. */
export const saveResidentHandoffNoteSchema = z.object({
  note: z
    .string({ message: 'Write the handoff note' })
    .trim()
    .min(HANDOFF_NOTE_MIN_LENGTH, `The handoff note must be at least ${HANDOFF_NOTE_MIN_LENGTH} characters`)
    .max(HANDOFF_NOTE_MAX_LENGTH, `The handoff note must be ${HANDOFF_NOTE_MAX_LENGTH} characters or fewer`),
  removePhotoIds: removePhotoIdsSchema,
  removeVoiceNote: booleanish,
})

export type SaveResidentHandoffNoteInput = z.infer<typeof saveResidentHandoffNoteSchema>

const ymd = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD')
  .optional()
  .or(z.literal('').transform(() => undefined))

export const listResidentHandoffNotesQuerySchema = z.object({
  /** Only notes written that day (Indian time). */
  date: ymd,
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(50).optional().default(10),
})

export type ListResidentHandoffNotesQuery = z.infer<typeof listResidentHandoffNotesQuerySchema>
