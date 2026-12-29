import { z } from 'zod'
import {
  VendorAcknowledgementChannel,
  VendorFundingSource,
  VendorPaymentStatus,
} from '../models/vendorPayment.model.js'
import { categoryDistributionsSchema, categoryIdsSchema } from './pettyCash.validation.js'
import { vendorPaymentLocationParamsSchema } from './vendorPayment.validation.js'

// Posted as multipart/form-data (the vendor's invoice rides along), so lists arrive as JSON strings.
export const parseJson = (value: unknown): unknown => {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

const text = (max: number, label: string) => z.string().trim().max(max, `${label} cannot exceed ${max} characters`)

export const poAllocationSchema = z.object({
  poId: z.string().uuid('Each allocation needs a valid purchase order'),
  amount: z.coerce.number({ error: 'Payment amount must be a number' }).positive('Payment amount must be above 0'),
})

export const recordPoPaymentSchema = z.object({
  poAllocations: z.preprocess(
    parseJson,
    z
      .array(poAllocationSchema, { error: 'Choose the purchase orders to pay' })
      .min(1, 'Choose at least one purchase order')
      .max(25),
  ),
  paymentMode: text(40, 'Payment mode').min(1, 'Payment mode is required'),
  // Fully paid settles each order's whole balance; partly paid and under verification pay the amounts given.
  paymentStatus: z
    .enum([VendorPaymentStatus.PAID, VendorPaymentStatus.PARTIALLY_PAID, VendorPaymentStatus.UNDER_VERIFICATION], {
      error: 'Payment status must be PAID, PARTIALLY_PAID or UNDER_VERIFICATION',
    })
    .optional(),
  fundingSource: z
    .enum(VendorFundingSource, { error: 'Invalid funding source' })
    .default(VendorFundingSource.BANK_EXTERNAL),
  paymentReference: text(150, 'Reference').optional(),
  bankName: text(150, 'Bank name').optional(),
  paymentDate: z
    .string()
    .trim()
    .refine((v) => v === '' || !Number.isNaN(new Date(v).getTime()), 'Payment date must be a valid date')
    .optional(),
  notes: text(2000, 'Notes').optional(),
  categoryId: z.union([z.literal(''), z.string().trim().uuid('Category ID must be a valid UUID')]).optional(),
  categoryName: text(255, 'Category').optional(),
  categoryIds: categoryIdsSchema,
  categoryDistributions: categoryDistributionsSchema,
  acknowledgementChannel: z
    .enum(
      [
        VendorAcknowledgementChannel.NOT_SHARED,
        VendorAcknowledgementChannel.MANUAL,
        VendorAcknowledgementChannel.OTHER,
      ],
      { error: 'Acknowledgement channel must be NOT_SHARED, MANUAL or OTHER' },
    )
    .optional(),
})

export const poPaymentParamsSchema = vendorPaymentLocationParamsSchema.extend({
  paymentId: z.string().uuid('Valid paymentId is required'),
})

export const poPaymentsParamsSchema = vendorPaymentLocationParamsSchema.extend({
  poId: z.string().uuid('Valid poId is required'),
})

export const payablePoQuerySchema = z.object({
  supplierId: z.string().uuid('supplierId must be a valid UUID').optional(),
})

export type RecordPoPaymentInput = z.infer<typeof recordPoPaymentSchema>

/** A payment of bills entered as expenses: the same details as a purchase order's payment. */
export const recordBillPaymentSchema = recordPoPaymentSchema.omit({ poAllocations: true }).extend({
  billAllocations: z.preprocess(
    parseJson,
    z
      .array(
        z.object({
          expenseId: z.string().uuid('Each allocation needs a valid bill'),
          amount: z.coerce
            .number({ error: 'Payment amount must be a number' })
            .positive('Payment amount must be above 0'),
        }),
        { error: 'Choose the bills to pay' },
      )
      .min(1, 'Choose at least one bill')
      .max(25),
  ),
})

export type RecordBillPaymentInput = z.infer<typeof recordBillPaymentSchema>
