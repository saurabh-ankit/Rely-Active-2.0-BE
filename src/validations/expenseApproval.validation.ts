import { z } from 'zod'

const uuid = (label: string) => z.string().trim().uuid(`${label} must be a valid UUID`)

export const expenseApprovalLocationParamsSchema = z.object({ locationId: uuid('Property') })

export const expenseApprovalParamsSchema = z.object({ locationId: uuid('Property'), id: uuid('Request') })

export const expenseApprovalListQuerySchema = z.object({
  scope: z.enum(['mine', 'assigned', 'all']).default('mine'),
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional(),
  search: z.string().trim().max(100).optional(),
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'From date must be YYYY-MM-DD')
    .optional(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'To date must be YYYY-MM-DD')
    .optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
})
export type ExpenseApprovalListQuery = z.infer<typeof expenseApprovalListQuerySchema>

export const rejectExpenseSchema = z.object({
  note: z
    .string({ error: 'A note is required to reject an expense' })
    .trim()
    .min(1, 'A note is required to reject an expense')
    .max(1000, 'The note cannot exceed 1000 characters'),
})
