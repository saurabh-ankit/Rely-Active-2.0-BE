import { z } from 'zod'
import { IncidentType } from '../enums/incident.enum.js'

const incidentTypeSchema = z.nativeEnum(IncidentType, { message: 'Valid incident type is required' })

const titleSchema = z
  .string({ message: 'Step title is required' })
  .trim()
  .min(2, 'Step title must be between 2 and 150 characters')
  .max(150, 'Step title must be between 2 and 150 characters')

export const MAX_SOP_STEPS_PER_REQUEST = 20

export const incidentSopStepIdParamSchema = z.object({
  id: z.string().uuid('Valid SOP step is required'),
})

export const listIncidentSopStepsQuerySchema = z.object({
  incidentType: incidentTypeSchema.optional(),
})

export const createIncidentSopStepsSchema = z.object({
  incidentType: incidentTypeSchema,
  steps: z
    .array(
      z.object({
        title: titleSchema,
        isMandatory: z.boolean().default(true),
      }),
    )
    .min(1, 'Add at least one step')
    .max(MAX_SOP_STEPS_PER_REQUEST, `Add at most ${MAX_SOP_STEPS_PER_REQUEST} steps at a time`),
})

export const updateIncidentSopStepDefinitionSchema = z
  .object({
    title: titleSchema.optional(),
    isMandatory: z.boolean().optional(),
  })
  .refine((data) => data.title !== undefined || data.isMandatory !== undefined, {
    message: 'Provide title or isMandatory',
  })

export const reorderIncidentSopStepsSchema = z.object({
  incidentType: incidentTypeSchema,
  stepIds: z.array(z.string().uuid('Valid SOP step is required')).min(1, 'Provide the steps in their new order'),
})

export type ListIncidentSopStepsQuery = z.infer<typeof listIncidentSopStepsQuerySchema>
export type CreateIncidentSopStepsInput = z.infer<typeof createIncidentSopStepsSchema>
export type UpdateIncidentSopStepDefinitionInput = z.infer<typeof updateIncidentSopStepDefinitionSchema>
export type ReorderIncidentSopStepsInput = z.infer<typeof reorderIncidentSopStepsSchema>
