import { z } from 'zod'
import { todayYmdLocal } from '../utils/roster.util.js'
import { pauseServicesSchema } from './residentServicePause.validation.js'

const optionalText = (label: string) =>
  z
    .string()
    .trim()
    .max(1000, `${label} must be 1000 characters or fewer`)
    .optional()
    .nullable()
    .transform((v) => v || null)

export const markResidentOutSchema = z.object({
  /** Services to pause while the resident is out; may be none. */
  items: pauseServicesSchema.shape.items.element.array().max(200).default([]),
  reason: optionalText('Reason'),
  expectedReturnDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected return date must be YYYY-MM-DD')
    .optional()
    .nullable()
    .transform((v) => v || null)
    .refine((v) => !v || v >= todayYmdLocal(), 'Expected return date cannot be in the past'),
})

export const markResidentInSchema = z.object({
  /** Pauses of the current exit to resume; the rest stay paused. */
  pauseIds: z.array(z.string().uuid()).max(200).default([]),
  note: optionalText('Note'),
})

export type MarkResidentOutInput = z.infer<typeof markResidentOutSchema>
export type MarkResidentInInput = z.infer<typeof markResidentInSchema>
