import { z } from 'zod'
import { MedicalEmergencyType, MedicalTicketRating } from '../enums/medicalTicket.enum.js'

/**
 * Medical emergency tickets. Every message here is shown to the user as is (validateBody returns the
 * first one as `message`), so they say what to fix in plain words.
 */

const optionalText = (max: number, label: string) =>
  z
    .string({ error: `${label} must be text.` })
    .trim()
    .max(max, { error: `${label} must be ${max} characters or fewer.` })
    .optional()
    .nullable()
    .transform((v) => (v ? v : null))

export const raiseMedicalTicketSchema = z.object({
  /** Optional: the resident may send only text, a voice note or a photo (then OTHER). */
  emergencyType: z
    .enum(MedicalEmergencyType, { error: 'The kind of emergency sent is not valid. Please try again.' })
    .optional()
    .default(MedicalEmergencyType.OTHER),
  description: optionalText(1000, 'Description'),
  /** A resident raising it for a family member in the flat. */
  familyMemberId: z
    .string()
    .uuid({ error: 'The family member selected is not valid. Please choose again.' })
    .optional()
    .nullable()
    .or(z.literal('').transform(() => null)),
})

export const cancelMedicalTicketResidentSchema = z.object({
  reason: optionalText(500, 'Reason'),
})

export const cancelMedicalTicketAdminSchema = z.object({
  reason: z
    .string({ error: 'Give a reason for cancelling the ticket.' })
    .trim()
    .min(3, { error: 'Give a reason for cancelling the ticket (at least 3 characters).' })
    .max(500, { error: 'The reason must be 500 characters or fewer.' }),
})

export const medicalTicketFeedbackSchema = z.object({
  rating: z.enum(MedicalTicketRating, { error: 'Choose a rating: Good, Average or Poor.' }),
  comment: optionalText(1000, 'Comment'),
})

export const assignMedicalTicketSchema = z.object({
  assigneeUserId: z
    .string({ error: 'Choose a doctor or nurse to assign.' })
    .uuid({ error: 'Choose a doctor or nurse to assign.' }),
  /** The assignee is off shift and the admin confirmed. */
  confirmOffShift: z.boolean({ error: 'confirmOffShift must be true or false.' }).optional().default(false),
  instruction: optionalText(1000, 'Instruction'),
})

/**
 * Closing (JSON or multipart): notes are optional when a voice note or photo is attached; the
 * controller requires notes of 5+ characters, a voice note or a photo.
 */
export const closeMedicalTicketSchema = z.object({
  notes: z
    .string({ error: 'Notes must be text.' })
    .trim()
    .max(5000, { error: 'Notes must be 5000 characters or fewer.' })
    .optional()
    .nullable()
    .transform((value) => value || null),
})

export const MEDICAL_TICKET_STATUS_FILTERS = ['ACTIVE', 'UNASSIGNED', 'CLOSED', 'CANCELLED', 'ALL'] as const

export const medicalTicketListQuerySchema = z.object({
  status: z
    .enum(MEDICAL_TICKET_STATUS_FILTERS, { error: 'status must be ACTIVE, UNASSIGNED, CLOSED, CANCELLED or ALL.' })
    .optional(),
  search: z.string().trim().max(80, { error: 'Search must be 80 characters or fewer.' }).optional(),
  page: z.coerce
    .number({ error: 'page must be a number.' })
    .int()
    .min(1, { error: 'page must be 1 or more.' })
    .default(1),
  limit: z.coerce
    .number({ error: 'limit must be a number.' })
    .int()
    .min(1, { error: 'limit must be between 1 and 100.' })
    .max(100, { error: 'limit must be between 1 and 100.' })
    .default(20),
})

/** Keeps the other route params (e.g. the web's `:locationId`); validateParams replaces req.params with this. */
export const medicalTicketIdParamsSchema = z
  .object({
    id: z.string().uuid({ error: 'This medical ticket was not found. Check the link and try again.' }),
  })
  .passthrough()
