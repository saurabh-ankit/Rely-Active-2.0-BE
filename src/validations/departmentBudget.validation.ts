import { z } from 'zod'

const MAX_AMOUNT = 9_999_999_999

const uuid = (label: string) => z.string().trim().uuid(`${label} must be a valid UUID`)

/** A money amount that arrives as a number or a numeric string. */
const money = (label: string) =>
  z.coerce
    .number({ error: `${label} must be a number` })
    .refine((value) => Number.isFinite(value), `${label} must be a number`)
    .refine((value) => Math.abs(value) <= MAX_AMOUNT, `${label} is too large`)

const note = z
  .union([z.string(), z.null()])
  .optional()
  .transform((value) => (typeof value === 'string' ? value.trim() || null : null))
  .refine((value) => value == null || value.length <= 500, 'Note cannot exceed 500 characters')

export const departmentBudgetParamsSchema = z.object({ id: uuid('Department') })

export const departmentBudgetQuerySchema = z.object({ locationId: uuid('Property') })

export const departmentBudgetLocationQuerySchema = z.object({ locationId: uuid('Property') })

export const departmentBudgetTransactionsQuerySchema = z.object({
  locationId: uuid('Property'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
})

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

/** Money added (TOP_UP, more than zero) or a correction (ADJUSTMENT, a note is required). */
export const changeDepartmentFundsSchema = z
  .object({
    locationId: uuid('Property'),
    kind: z.enum(['TOP_UP', 'ADJUSTMENT']),
    amount: money('Amount'),
    note,
  })
  .superRefine((value, ctx) => {
    if (value.amount === 0) ctx.addIssue({ code: 'custom', path: ['amount'], message: 'Amount cannot be zero' })
    if (value.kind === 'TOP_UP' && value.amount < 0) {
      ctx.addIssue({ code: 'custom', path: ['amount'], message: 'Money to add must be more than zero' })
    }
    if (value.kind === 'ADJUSTMENT' && !value.note) {
      ctx.addIssue({ code: 'custom', path: ['note'], message: 'A note is required for an adjustment' })
    }
  })
export type ChangeDepartmentFundsInput = z.infer<typeof changeDepartmentFundsSchema>
