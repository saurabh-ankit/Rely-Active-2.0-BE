import { z } from 'zod'

const MAX_AMOUNT = 9_999_999_999

const uuid = (label: string) => z.string().trim().uuid(`${label} must be a valid UUID`)

/** A money amount that arrives as a number or a numeric string. */
const money = (label: string) =>
  z.coerce
    .number({ error: `${label} must be a number` })
    .refine((value) => Number.isFinite(value), `${label} must be a number`)
    .refine((value) => Math.abs(value) <= MAX_AMOUNT, `${label} is too large`)

export const departmentBudgetParamsSchema = z.object({ id: uuid('Department') })

export const departmentBudgetQuerySchema = z.object({ locationId: uuid('Property') })

export const departmentBudgetLocationQuerySchema = z.object({ locationId: uuid('Property') })

/** `expenseLimit` null (or empty) = no limit. */
export const saveDepartmentBudgetSchema = z.object({
  locationId: uuid('Property'),
  expenseLimit: z
    .union([z.literal(''), z.null(), money('Expense limit')])
    .optional()
    .transform((value) => (value === '' || value === undefined ? null : value))
    .refine((value) => value == null || value > 0, 'Expense limit must be more than zero'),
  isActive: z.boolean().optional(),
})
export type SaveDepartmentBudgetInput = z.infer<typeof saveDepartmentBudgetSchema>
