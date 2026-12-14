import { z } from 'zod'

const dateOnlySchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format')
  .refine((value) => !Number.isNaN(new Date(`${value}T00:00:00.000Z`).getTime()), 'Invalid date')

export const listMyMedicationDosesQuerySchema = z.object({
  tab: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.enum(['current', 'overdue']))
    .default('current'),
  date: dateOnlySchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(10),
})

export type ListMyMedicationDosesQuery = z.infer<typeof listMyMedicationDosesQuerySchema>
