import { z } from 'zod'
import {
  VendorAcknowledgementChannel,
  VendorFundingSource,
  VendorPaymentStatus,
  VendorType,
} from '../models/vendorPayment.model.js'
import { VendorDocumentType } from '../models/vendorPaymentDocument.model.js'
import { categoryDistributionsSchema, categoryIdsSchema } from './pettyCash.validation.js'
import { ResidentDueStatus } from '../utils/residentCharging.util.js'

// The register's forms post multipart/form-data, so numbers and lists arrive as strings.
const emptyToUndefined = (value: unknown) => (value === '' || value === null ? undefined : value)

const text = (max: number, label: string) => z.string().trim().max(max, `${label} cannot exceed ${max} characters`)

/** '' clears the field (null); a UUID sets it. */
const uuidOrClear = (label: string) =>
  z
    .union([z.literal(''), z.string().trim().uuid(`${label} must be a valid UUID`)])
    .transform((value) => (value === '' ? null : value))

const money = (label: string) =>
  z.preprocess(
    emptyToUndefined,
    z.coerce.number({ error: `${label} must be a number` }).min(0, `${label} must be 0 or more`),
  )

const parseJson = (value: unknown): unknown => {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

const jsonArray = <T extends z.ZodType>(item: T, label: string) =>
  z.preprocess(parseJson, z.array(item, { error: `${label} must be a list` })).optional()

export const lineItemSchema = z.object({
  itemName: text(255, 'Item name').optional(),
  billNumber: text(120, 'Bill number').optional(),
  quantity: z.coerce.number().positive('Quantity must be greater than 0').optional(),
  unitPrice: z.coerce.number().min(0, 'Unit price must be 0 or more').optional(),
  payableAmount: z.coerce.number().min(0, 'Line amount must be 0 or more').optional(),
  notes: text(1000, 'Notes').optional(),
})

const documentMetaSchema = z.object({
  documentType: z.enum(VendorDocumentType).optional(),
  documentName: text(250, 'Document name').optional(),
})

/** WhatsApp / e-mail acknowledgements arrive with the acknowledgement phase. */
const acknowledgementChannelSchema = z.enum(
  [VendorAcknowledgementChannel.NOT_SHARED, VendorAcknowledgementChannel.MANUAL, VendorAcknowledgementChannel.OTHER],
  { error: 'Acknowledgement channel must be NOT_SHARED, MANUAL or OTHER' },
)

const dateString = (label: string) =>
  z
    .string()
    .trim()
    .refine((value) => !Number.isNaN(new Date(value).getTime()), `${label} must be a valid date`)

const bodyFields = {
  expenseDate: dateString('Date of expense'),
  paymentDate: z.union([z.literal(''), dateString('Payment date')]).optional(),
  categoryId: uuidOrClear('Category ID').optional(),
  categoryName: text(255, 'Category').optional(),
  categoryIds: categoryIdsSchema,
  categoryDistributions: categoryDistributionsSchema,
  vendorType: z.enum(VendorType).optional(),
  supplierId: uuidOrClear('Vendor ID').optional(),
  vendorName: text(255, 'Vendor name').optional(),
  vendorPhone: text(50, 'Vendor phone').optional(),
  vendorEmail: text(255, 'Vendor email').optional(),
  vendorAddress: text(500, 'Vendor address').optional(),
  residentId: uuidOrClear('Resident ID').optional(),
  residentCharge: z.union([z.literal(''), z.coerce.number().min(0, 'Resident charge must be 0 or more')]).optional(),
  particulars: text(2000, 'Particulars'),
  transactionDetails: text(2000, 'Transaction details').optional(),
  billNumber: text(120, 'Bill number').optional(),
  payableAmount: money('Payable amount').optional(),
  paidAmount: money('Paid amount').optional(),
  paymentMode: text(40, 'Payment mode').optional(),
  fundingSource: z.enum(VendorFundingSource, { error: 'Invalid funding source' }).optional(),
  paymentStatus: z.enum(VendorPaymentStatus, { error: 'Invalid payment status' }).optional(),
  bankName: text(150, 'Bank name').optional(),
  referenceNumber: text(150, 'Reference number').optional(),
  remarks: text(2000, 'Remarks').optional(),
  /** Describes the payment being recorded now; it becomes a line in the payment history. */
  newPaymentDescription: text(1000, 'Payment description').optional(),
  acknowledgementChannel: acknowledgementChannelSchema.optional(),
  acknowledgementNotes: text(1000, 'Acknowledgement notes').optional(),
  lineItems: jsonArray(lineItemSchema, 'Line items'),
  documentMeta: jsonArray(documentMetaSchema, 'Document details'),
}

export const createVendorPaymentSchema = z.object({
  ...bodyFields,
  particulars: text(2000, 'Particulars').min(1, 'Particulars / narration is required'),
})

export const updateVendorPaymentSchema = z.object({
  ...bodyFields,
  expenseDate: bodyFields.expenseDate.optional(),
  particulars: bodyFields.particulars.optional(),
  /** Documents to remove, by id. */
  removedDocIds: jsonArray(z.string().uuid(), 'Removed document ids'),
})

export const addVendorPaymentDocumentsSchema = z.object({ documentMeta: bodyFields.documentMeta })

export const vendorPaymentLocationParamsSchema = z.object({
  locationId: z.string().uuid('Valid locationId is required'),
})

export const vendorPaymentParamsSchema = vendorPaymentLocationParamsSchema.extend({
  id: z.string().uuid('Valid vendor payment id is required'),
})

export const vendorPaymentDocumentParamsSchema = vendorPaymentParamsSchema.extend({
  docId: z.string().uuid('Valid document id is required'),
})

export const VENDOR_PAYMENT_SORT_FIELDS = [
  'paymentNumber',
  'expenseDate',
  'paymentDate',
  'vendorName',
  'categoryName',
  'payableAmount',
  'paidAmount',
  'residentCharge',
  'paymentStatus',
  'paymentMode',
  'bankName',
  'createdAt',
  'resident',
  'addedBy',
] as const

const queryText = z.preprocess(emptyToUndefined, z.string().trim().optional())

export const vendorPaymentListQuerySchema = z.object({
  page: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).default(1)),
  limit: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(500).default(25)),
  sortBy: z.preprocess(emptyToUndefined, z.enum(VENDOR_PAYMENT_SORT_FIELDS).optional()),
  sortOrder: z.preprocess(
    (value) => (typeof value === 'string' && value ? value.toUpperCase() : undefined),
    z.enum(['ASC', 'DESC']).default('DESC'),
  ),
  search: queryText,
  dateField: z.preprocess(emptyToUndefined, z.enum(['expenseDate', 'paymentDate']).default('expenseDate')),
  startDate: queryText,
  endDate: queryText,
  category: queryText,
  /** A department id, or 'general' for records with no department. */
  departmentId: z.preprocess(emptyToUndefined, z.union([z.string().uuid(), z.literal('general')]).optional()),
  vendorName: queryText,
  supplierId: z.preprocess(emptyToUndefined, z.string().uuid().optional()),
  residentId: z.preprocess(emptyToUndefined, z.string().uuid().optional()),
  paymentMode: queryText,
  paymentStatus: z.preprocess(emptyToUndefined, z.enum(VendorPaymentStatus).optional()),
  bankName: queryText,
  acknowledgementChannel: z.preprocess(emptyToUndefined, z.enum(VendorAcknowledgementChannel).optional()),
  fundingSource: z.preprocess(emptyToUndefined, z.enum(VendorFundingSource).optional()),
  poLinked: z.preprocess(emptyToUndefined, z.enum(['PO', 'NON_PO', 'OUTSOURCED']).optional()),
  addedBy: z.preprocess(emptyToUndefined, z.string().uuid().optional()),
  /** How far the resident's charge has come. */
  residentDue: z.preprocess(emptyToUndefined, z.enum(ResidentDueStatus).optional()),
})

export type CreateVendorPaymentInput = z.infer<typeof createVendorPaymentSchema>
export type UpdateVendorPaymentInput = z.infer<typeof updateVendorPaymentSchema>
export type VendorPaymentListQuery = z.infer<typeof vendorPaymentListQuerySchema>
export type VendorPaymentLineItemInput = z.infer<typeof lineItemSchema>
