import { z } from 'zod'
import { PettyCashType } from '../models/pettyCash.model.js'

const todayYmdLocal = (): string => {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

/** A calendar date (YYYY-MM-DD or a full ISO timestamp) that is not in the future. */
const pastOrTodayDate = z
  .string()
  .trim()
  .min(1, 'Date is required')
  .refine((value) => !Number.isNaN(new Date(value).getTime()), 'Date must be a valid date')
  .refine((value) => value.slice(0, 10) <= todayYmdLocal(), 'Date cannot be in the future')

// The entry form posts multipart/form-data (it can carry proof), so numbers arrive as strings.
const amount = z.coerce.number({ error: 'Amount must be a number' }).positive('Amount must be greater than 0')
const category = z.string().trim().min(1, 'Category is required').max(100, 'Category must be 1-100 characters')
const description = z
  .string()
  .trim()
  .min(1, 'Description is required')
  .max(1000, 'Description must be 1-1000 characters')

export const createResidentPettyCashSchema = z.object({
  date: pastOrTodayDate,
  amount,
  type: z.enum(PettyCashType, { error: 'Type must be ADD or DEDUCT' }),
  category,
  description,
})

export const updateResidentPettyCashSchema = z.object({
  date: pastOrTodayDate.optional(),
  amount: amount.optional(),
  type: z.enum(PettyCashType, { error: 'Type must be ADD or DEDUCT' }).optional(),
  category: category.optional(),
  description: description.optional(),
})

export const residentPettyCashListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(10),
  type: z.enum(PettyCashType).optional(),
  category: z.string().trim().optional(),
  search: z.string().trim().optional(),
  startDate: z.string().trim().optional(),
  endDate: z.string().trim().optional(),
  isDeleted: z.enum(['true', 'false']).optional(),
})

export const residentPettyCashParamsSchema = z.object({
  residentId: z.string().uuid('Valid resident ID is required'),
})

export const residentPettyCashEntryParamsSchema = residentPettyCashParamsSchema.extend({
  id: z.string().uuid('Valid entry ID is required'),
})

export type CreateResidentPettyCashInput = z.infer<typeof createResidentPettyCashSchema>
export type UpdateResidentPettyCashInput = z.infer<typeof updateResidentPettyCashSchema>
export type ResidentPettyCashListQuery = z.infer<typeof residentPettyCashListQuerySchema>
