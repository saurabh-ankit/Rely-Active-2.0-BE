import { z } from 'zod'
import { PettyCashAllocationMode, PettyCashPaymentMode, PettyCashType } from '../models/pettyCash.model.js'
import { ResidentDueStatus } from '../utils/residentCharging.util.js'

const todayYmdLocal = (): string => {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

/** A calendar date (YYYY-MM-DD or a full ISO timestamp) that is not in the future. */
const pastOrTodayDate = z
  .string()
  .trim()
  .min(1, 'Date is required')
  .refine((value) => !Number.isNaN(new Date(value).getTime()), 'Date must be a valid date')
  .refine((value) => value.slice(0, 10) <= todayYmdLocal(), 'Date cannot be in the future')

const optionalText = (max: number, label: string) =>
  z
    .union([z.string(), z.null()])
    .optional()
    .transform((value) => (typeof value === 'string' ? value.trim() : value))
    .refine((value) => value == null || value.length <= max, `${label} cannot exceed ${max} characters`)

const optionalUuid = (label: string) =>
  z
    .union([z.string().trim(), z.null()])
    .optional()
    .transform((value) => (value === '' ? null : value))
    .refine((value) => value == null || z.string().uuid().safeParse(value).success, `${label} must be a valid UUID`)

const paymentModeSchema = z
  .string()
  .trim()
  .transform((value) => value.toUpperCase())
  .refine(
    (value) => (Object.values(PettyCashPaymentMode) as string[]).includes(value),
    `Payment mode must be one of: ${Object.values(PettyCashPaymentMode).join(', ')}`,
  )

/**
 * The entry form posts multipart/form-data (it carries the receipt), so lists and numbers
 * arrive as strings: categoryIds as `a,b` / `["a","b"]`, categoryDistributions as JSON.
 */
const looseArray = (value: unknown): unknown[] => {
  if (value == null || value === '') return []
  if (Array.isArray(value)) return value
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(trimmed)
        return Array.isArray(parsed) ? parsed : [parsed]
      } catch {
        return [trimmed]
      }
    }
    return trimmed.split(',').map((part) => part.trim())
  }
  return [value]
}

export const categoryIdsSchema = z
  .unknown()
  .optional()
  .transform((value) =>
    looseArray(value)
      .map((item) => String(item).trim().replace(/^"|"$/g, ''))
      .filter(Boolean),
  )
  .refine(
    (ids) => ids.every((id) => z.string().uuid().safeParse(id).success),
    'Each category ID in categoryIds must be a valid UUID',
  )

export const categoryDistributionsSchema = z
  .unknown()
  .optional()
  .transform((value) =>
    looseArray(value).map((item) => {
      const row = (item ?? {}) as { categoryId?: unknown; percentage?: unknown }
      return { categoryId: String(row.categoryId ?? '').trim(), percentage: Number(row.percentage) }
    }),
  )
  .superRefine((rows, ctx) => {
    for (const row of rows) {
      if (!z.string().uuid().safeParse(row.categoryId).success) {
        ctx.addIssue({ code: 'custom', message: 'Each distribution needs a valid categoryId' })
        return
      }
      if (!Number.isFinite(row.percentage) || row.percentage <= 0 || row.percentage > 100) {
        ctx.addIssue({ code: 'custom', message: 'Each distribution percentage must be between 0 and 100' })
        return
      }
    }
  })

export const pettyCashLocationParamsSchema = z.object({
  locationId: z.string().uuid('Valid locationId is required'),
})

export const pettyCashEntryParamsSchema = pettyCashLocationParamsSchema.extend({
  id: z.string().uuid('Valid entry id is required'),
})

export const pettyCashCategoryParamsSchema = pettyCashLocationParamsSchema.extend({
  categoryId: z.string().uuid('Valid categoryId is required'),
})

export const createPettyCashSchema = z.object({
  date: pastOrTodayDate,
  amount: z.coerce.number({ error: 'Amount is required' }).min(0.01, 'Amount must be greater than 0'),
  type: z.enum(PettyCashType, { error: `Type must be one of: ${Object.values(PettyCashType).join(', ')}` }),
  category: z.string().trim().min(1, 'Category is required').max(100, 'Category must be 1-100 characters').optional(),
  categoryId: optionalUuid('Category ID'),
  categoryIds: categoryIdsSchema,
  categoryDistributions: categoryDistributionsSchema,
  allocationMode: z.enum(PettyCashAllocationMode).optional(),
  description: z
    .string()
    .trim()
    .min(1, 'Description is required')
    .max(1000, 'Description cannot exceed 1000 characters'),
  paymentMode: paymentModeSchema.optional(),
  referenceNumber: optionalText(100, 'Reference number'),
  otherThanPOVendor: optionalText(255, 'Vendor'),
  residentId: optionalUuid('Resident ID'),
  priceToResident: z
    .union([z.coerce.number().min(0, 'Price to resident must be 0 or more'), z.literal('').transform(() => null)])
    .nullable()
    .optional(),
})

export const updatePettyCashSchema = z.object({
  date: pastOrTodayDate.optional(),
  amount: z.coerce.number().min(0.01, 'Amount must be greater than 0').optional(),
  type: z.enum(PettyCashType).optional(),
  category: z.string().trim().min(1, 'Category is required').max(100, 'Category must be 1-100 characters').optional(),
  categoryId: optionalUuid('Category ID'),
  allocationMode: z.enum(PettyCashAllocationMode).optional(),
  description: z
    .string()
    .trim()
    .min(1, 'Description is required')
    .max(1000, 'Description cannot exceed 1000 characters')
    .optional(),
  paymentMode: paymentModeSchema.optional(),
  referenceNumber: optionalText(100, 'Reference number'),
  otherThanPOVendor: optionalText(255, 'Vendor'),
  residentId: optionalUuid('Resident ID'),
  priceToResident: z
    .union([z.coerce.number().min(0, 'Price to resident must be 0 or more'), z.literal('').transform(() => null)])
    .nullable()
    .optional(),
})

/** A page of the "Balance by department" list. */
export const departmentBalancesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(10),
})

/** The date range and department the Analytics tab is narrowed to; all optional. */
const analyticsDate = z
  .string()
  .trim()
  .refine((value) => !Number.isNaN(new Date(value).getTime()), 'Date must be a valid date')
  .optional()

export const analyticsQuerySchema = z
  .object({
    startDate: analyticsDate,
    endDate: analyticsDate,
    /** A department id, or 'general' for what no department owns. */
    departmentId: z.string().trim().min(1).max(36).optional(),
  })
  .refine((q) => !q.startDate || !q.endDate || q.startDate.slice(0, 10) <= q.endDate.slice(0, 10), {
    message: 'Start date cannot be after the end date',
    path: ['startDate'],
  })

export const pettyCashListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  type: z.enum(PettyCashType).optional(),
  startDate: z.string().trim().optional(),
  endDate: z.string().trim().optional(),
  category: z.string().trim().optional(),
  categoryId: z.string().uuid().optional(),
  /** A department id, or 'general' for entries with no department. */
  departmentId: z.union([z.string().uuid(), z.literal('general')]).optional(),
  paymentMode: z.string().trim().optional(),
  search: z.string().trim().optional(),
  isDeleted: z.enum(['true', 'false']).optional(),
  /** How far the charge of the resident the spend was for has come. */
  residentDue: z.enum(ResidentDueStatus).optional(),
})

/** A department id, or null / empty for a general category. */
const categoryDepartmentId = z
  .union([z.string().uuid('Valid department ID is required'), z.literal(''), z.null()])
  .optional()
  .transform((value) => (value ? value : null))

export const createPettyCashCategorySchema = z.object({
  name: z.string().trim().min(1, 'Category name is required').max(100, 'Category name must be 1-100 characters'),
  departmentId: categoryDepartmentId,
  isActive: z.boolean().optional(),
})

export const updatePettyCashCategorySchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Category name is required')
    .max(100, 'Category name must be 1-100 characters')
    .optional(),
  // Absent = unchanged; null / empty = move to general.
  departmentId: z
    .union([z.string().uuid('Valid department ID is required'), z.literal(''), z.null()])
    .optional()
    .transform((value) => (value === undefined ? undefined : value ? value : null)),
  isActive: z.boolean().optional(),
})

export type CreatePettyCashInput = z.infer<typeof createPettyCashSchema>
export type UpdatePettyCashInput = z.infer<typeof updatePettyCashSchema>
export type PettyCashListQuery = z.infer<typeof pettyCashListQuerySchema>
export type DepartmentBalancesQuery = z.infer<typeof departmentBalancesQuerySchema>
export type AnalyticsQueryInput = z.infer<typeof analyticsQuerySchema>
