import { z } from 'zod'
import { PausableServiceType } from '../enums/residentServicePause.enum.js'

export const pauseServicesSchema = z.object({
  items: z
    .array(
      z.object({
        serviceType: z.nativeEnum(PausableServiceType),
        sourceId: z.string().uuid('Valid service ID is required'),
      }),
    )
    .min(1, 'Select at least one service')
    .max(200),
  reason: z
    .string()
    .trim()
    .max(1000, 'Reason must be 1000 characters or fewer')
    .optional()
    .nullable()
    .transform((v) => v || null),
  expectedResumeDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected resume date must be YYYY-MM-DD')
    .optional()
    .nullable()
    .transform((v) => v || null),
})

export const resumeServicesSchema = z.object({
  pauseIds: z.array(z.string().uuid()).min(1, 'Select at least one service').max(200),
})

export const listServicePausesQuerySchema = z.object({
  includeResumed: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((v) => v === 'true'),
})

export type PauseServicesInput = z.infer<typeof pauseServicesSchema>
export type ResumeServicesInput = z.infer<typeof resumeServicesSchema>
