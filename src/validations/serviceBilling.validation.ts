import { z } from 'zod'
import {
  CommissionType,
  ServiceBillingCycle,
  ServiceExecutionType,
  ServicePayer,
  TicketChargeType,
} from '../enums/serviceBilling.enum.js'
import { PettyCashPaymentMode } from '../models/pettyCash.model.js'
import { GST_REGEX, IFSC_REGEX } from './company.validation.js'

const uuid = (label: string) => z.string().trim().uuid(`${label} must be a valid UUID`)

const ruleAmount = (label: string) =>
  z
    .number({ error: `${label} must be a number` })
    .min(0, `${label} must be 0 or more`)
    .max(9_999_999.99, `${label} is too large`)
    .refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6, `${label} can have at most 2 decimals`)

const optionalReason = z.string().trim().max(500, 'Reason cannot exceed 500 characters')

export const serviceBillingLocationParamsSchema = z.object({ locationId: uuid('Property') })

export const serviceBillingRuleParamsSchema = z.object({ locationId: uuid('Property'), ruleId: uuid('Rule') })

export const saveServiceBillingRuleSchema = z
  .object({
    /** null = the property default. Required, so a missing value never overwrites the default. */
    jobCategoryId: uuid('Job category').nullable(),
    executionType: z.enum(ServiceExecutionType),
    defaultServiceAmount: ruleAmount('Default service charge').nullable(),
    billingCycle: z.enum(ServiceBillingCycle),
    commissionEnabled: z.boolean(),
    commissionType: z.enum(CommissionType).nullable(),
    commissionValue: ruleAmount('Commission').nullable(),
    reason: optionalReason.optional(),
  })
  .superRefine((rule, ctx) => {
    if (!rule.commissionEnabled || rule.executionType === ServiceExecutionType.IN_HOUSE) return
    if (!rule.commissionType) {
      ctx.addIssue({ code: 'custom', path: ['commissionType'], message: 'Choose a percentage or a fixed commission' })
    }
    if (!rule.commissionValue) {
      ctx.addIssue({ code: 'custom', path: ['commissionValue'], message: 'Enter a commission greater than 0' })
    } else if (rule.commissionType === CommissionType.PERCENTAGE && rule.commissionValue > 100) {
      ctx.addIssue({ code: 'custom', path: ['commissionValue'], message: 'Commission cannot be more than 100%' })
    }
  })

export const removeServiceBillingRuleSchema = z.object({
  reason: z.string({ error: 'Enter a reason' }).trim().min(1, 'Enter a reason').max(500, 'Reason is too long'),
})

export const serviceBillingAuditQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(10),
})

export type SaveServiceBillingRuleInput = z.infer<typeof saveServiceBillingRuleSchema>
export type ServiceBillingAuditQuery = z.infer<typeof serviceBillingAuditQuerySchema>

const twoDecimals = (value: number) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6

/** A blank field is a missing number, not zero. */
export const number = (label: string) =>
  z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.coerce
      .number({ message: `Enter the ${label}` })
      .refine(twoDecimals, { message: `The ${label} can have at most 2 decimal places` }),
  )

const quantity = number('quantity').pipe(
  z.number().positive('The quantity must be more than 0').max(9999, 'The quantity is too large'),
)
const unitPrice = number('price').pipe(
  z.number().positive('The price must be more than 0').max(9999999, 'The price is too large'),
)

export const reason = (message: string) =>
  z.string({ message }).trim().min(3, message).max(500, 'The reason must be 500 characters or fewer')

const lineFields = {
  chargeType: z.enum(TicketChargeType, { message: 'Choose a charge type' }),
  description: z
    .string({ message: 'Describe the charge' })
    .trim()
    .min(1, 'Describe the charge')
    .max(255, 'The description must be 255 characters or fewer'),
  quantity: quantity.default(1),
  unitPrice,
  suppliedByVendor: z.boolean().default(false),
}

const chargeLineSchema = z.object({ id: z.string().uuid('Invalid charge').optional(), ...lineFields })

/**
 * The service and material lines entered while doing the work: always the whole list, so a line left
 * out is removed. Multipart forms send it as JSON text. Who pays comes from the billing rule.
 */
export const ticketChargesSchema = z.preprocess(
  (value) => {
    if (typeof value !== 'string') return value
    if (value.trim() === '') return undefined
    try {
      return JSON.parse(value) as unknown
    } catch {
      return value
    }
  },
  z
    .array(chargeLineSchema, { message: 'charges must be a list' })
    .max(30, 'A ticket can have up to 30 charges')
    .optional(),
)

export const ticketChargeParamsSchema = z.object({
  id: z.string().uuid('Valid ticket ID is required'),
  chargeId: z.string().uuid('Valid charge ID is required').optional(),
  locationId: z.string().uuid('Valid property ID is required').optional(),
})

/** An admin adding or editing one line; they may also choose who pays. */
export const saveTicketChargeSchema = z.object({ ...lineFields, payer: z.enum(ServicePayer).optional() })

export const waiveTicketChargeSchema = z.object({ reason: reason('Enter a reason for waiving the charge') })

/** Correcting an invoiced line: what it should have been in total. */
export const adjustTicketChargeSchema = z.object({
  amount: number('correct amount').pipe(
    z.number().min(0, 'The amount cannot be negative').max(99999999, 'The amount is too large'),
  ),
  reason: reason('Enter a reason for the correction'),
})

export const verifyTicketSchema = z.preprocess(
  (value) => value ?? {},
  z.object({
    verificationNotes: z.string().trim().max(2000, 'Notes must be 2000 characters or fewer').nullish(),
    confirmCharges: z.boolean().optional(),
    /** A pay-per-job ticket goes on the next monthly bill instead of a bill of its own. */
    addToMonthlyBill: z.boolean().optional(),
  }),
)

export type TicketChargeLineInput = z.infer<typeof chargeLineSchema>
export type SaveTicketChargeInput = z.infer<typeof saveTicketChargeSchema>
export type AdjustTicketChargeInput = z.infer<typeof adjustTicketChargeSchema>
export type VerifyTicketInput = z.infer<typeof verifyTicketSchema>

const optionalText = (max: number, label: string) =>
  z.string().trim().max(max, `${label} must be ${max} characters or fewer`).optional()

export const isDay = (value: string) => {
  const date = new Date(`${value}T00:00:00Z`)
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value)
}

/** Sent as multipart, with the person's bill as `bill`. */
export const payTicketVendorSchema = z.object({
  amount: number('amount').pipe(
    z.number().positive('The amount must be more than 0').max(99999999, 'The amount is too large'),
  ),
  // Other modes are recorded in petty cash without lowering its balance.
  paymentMode: z.enum([PettyCashPaymentMode.CASH, PettyCashPaymentMode.UPI], { message: 'Choose cash or UPI' }),
  paymentDate: z
    .string()
    .trim()
    .refine((v) => v === '' || isDay(v), 'Enter a valid payment date')
    .optional(),
  /** Defaults to the category of the ticket's billing rule. */
  categoryId: z.string().uuid('Choose a petty cash category').optional(),
  referenceNumber: optionalText(100, 'The reference'),
  vendorBillNumber: optionalText(120, 'The bill number'),
  notes: optionalText(1000, 'Notes'),
})

export const voidTicketPaymentSchema = z.object({ reason: reason('Enter a reason for voiding the payment') })

export type PayTicketVendorInput = z.infer<typeof payTicketVendorSchema>

/** Tickets one payment can cover; a longer list is paid in parts. */
export const MAX_TICKETS_PER_PAYMENT = 100

const day = (label: string) =>
  z.string({ message: `Choose a ${label} date` }).refine(isDay, `Choose a valid ${label} date`)

const range = { from: day('From'), to: day('To') }
const inOrder = (q: { from: string; to: string }) => q.from <= q.to
const ORDER = { message: 'The From date must be on or before the To date', path: ['to'] }

export const vendorLedgerListQuerySchema = z
  .object({
    ...range,
    departmentId: z.union([z.string().uuid('Choose a valid department'), z.literal('general')]).optional(),
  })
  .refine(inOrder, ORDER)

export const vendorStatementQuerySchema = z.object(range).refine(inOrder, ORDER)

export const vendorLedgerParamsSchema = z.object({
  locationId: z.string().uuid('Valid locationId is required'),
  vendorUserId: z.string().uuid('Valid person is required'),
})

export const vendorLedgerPaymentParamsSchema = vendorLedgerParamsSchema.extend({
  paymentId: z.string().uuid('Valid payment is required'),
})

/** Sent as multipart, with the person's bill as `bill` and the tickets as a JSON list. */
export const settleVendorSchema = payTicketVendorSchema.omit({ amount: true, categoryId: true }).extend({
  settlementIds: z.preprocess(
    (value) => {
      if (typeof value !== 'string') return value
      try {
        return JSON.parse(value)
      } catch {
        return value
      }
    },
    z
      .array(z.string().uuid('Choose valid tickets'), { message: 'Choose the tickets to pay' })
      .min(1, 'Choose at least one ticket')
      .max(MAX_TICKETS_PER_PAYMENT, `Pay at most ${MAX_TICKETS_PER_PAYMENT} tickets at a time`)
      .transform((ids) => [...new Set(ids)]),
  ),
  /** What the person paying saw: the payment is refused when the tickets no longer come to this. */
  total: number('total').pipe(z.number().positive('The total must be more than 0')),
  categoryId: z.string({ message: 'Choose a petty cash category' }).uuid('Choose a petty cash category'),
})

export type VendorLedgerListQuery = z.infer<typeof vendorLedgerListQuerySchema>
export type VendorStatementQuery = z.infer<typeof vendorStatementQuerySchema>
export type SettleVendorInput = z.infer<typeof settleVendorSchema>

/** Optional text: '' and null clear the value, a field that is not sent keeps it. */
const text = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `${label} cannot exceed ${max} characters`)
    .transform((v) => v || null)
    .nullable()
    .optional()

const formatted = (pattern: RegExp, message: string, clean: (v: string) => string) =>
  z
    .string()
    .transform((v) => clean(v) || null)
    .refine((v) => v === null || pattern.test(v), message)
    .nullable()
    .optional()

const compact = (v: string) => v.replace(/\s/g, '')
const upper = (v: string) => compact(v).toUpperCase()

/** Details of an outsourced role (R&M or Concierge). */
export const outsourcedInputSchema = z.object({
  agencyName: text(150, 'Agency name'),
  gstNumber: formatted(GST_REGEX, 'Enter a valid 15-character GST number', upper),
  upiId: formatted(/^[A-Za-z0-9._-]{2,64}@[A-Za-z][A-Za-z0-9]{1,30}$/, 'Enter a valid UPI ID, e.g. name@bank', compact),
  bankAccountName: text(150, 'Account holder name'),
  bankAccountNumber: formatted(/^\d{9,18}$/, 'Account number must be 9 to 18 digits', compact),
  bankIfsc: formatted(IFSC_REGEX, 'Enter a valid 11-character IFSC code', upper),
  commissionType: z.enum(CommissionType).nullable().optional(),
  commissionValue: z
    .number({ error: 'Commission must be a number' })
    .min(0, 'Commission must be 0 or more')
    .max(9_999_999.99, 'Commission is too large')
    .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'Commission can have at most 2 decimals')
    .nullable()
    .optional(),
  /** Needed when the commission of someone already outsourced changes. */
  commissionReason: z.string().trim().max(500, 'Reason cannot exceed 500 characters').nullable().optional(),
})

export type OutsourcedInput = z.infer<typeof outsourcedInputSchema>
