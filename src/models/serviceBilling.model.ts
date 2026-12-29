import { DataTypes } from 'sequelize'
import sequelize from '../config/db/index.js'
import {
  CommissionType,
  MaterialChargeType,
  ServiceBillingCycle,
  ServiceChargeType,
  ServiceExecutionType,
  ServicePayer,
  VendorSettlementCycle,
  ServiceBillingAuditAction,
  ServiceBillingAuditEntity,
  TicketChargeStatus,
  TicketChargeType,
  VendorSettlementStatus,
  SettlementEntryType,
} from '../enums/serviceBilling.enum.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'
import { PettyCashPaymentMode } from './pettyCash.model.js'
import { ServiceType } from '../enums/billing.enum.js'

/** What a new row must have; the rest is optional. */
type Creation<A extends BaseAttributes, Required extends keyof A> = Pick<A, Required> & Partial<A>

// DECIMAL columns come back from MySQL as strings.
const decimal = (field: string, allowNull: boolean, digits: number) => ({
  type: DataTypes.DECIMAL(digits, 2),
  allowNull,
  get(this: BaseModel) {
    const value = this.getDataValue(field)
    return value === null || value === undefined ? (allowNull ? null : 0) : Number(value)
  },
})
const money = (field: string, digits = 12) => ({ ...decimal(field, false, digits), defaultValue: 0 })
const optionalMoney = (field: string) => decimal(field, true, 12)

const oneOf = <T extends string>(values: Record<string, T>, defaultValue: T) => ({
  type: DataTypes.ENUM(...Object.values(values)),
  allowNull: false,
  defaultValue,
})

/** How a service is billed: the settings a rule holds and a ticket keeps a copy of. */
export interface ServiceBillingTerms {
  executionType: ServiceExecutionType
  serviceChargeType: ServiceChargeType
  /** Prefilled as the service charge; null = entered per ticket. */
  defaultServiceAmount: number | null
  materialChargeType: MaterialChargeType
  billingCycle: ServiceBillingCycle
  paymentResponsibility: ServicePayer
  commissionEnabled: boolean
  commissionType: CommissionType | null
  /** A percentage or an amount in rupees, by commissionType. */
  commissionValue: number | null
  vendorSettlement: VendorSettlementCycle
  /** Petty cash category that pays the vendor; null = the one of the ticket's own job category. */
  pettyCashCategoryId: string | null
}

const termColumns = {
  executionType: oneOf(ServiceExecutionType, ServiceExecutionType.BOTH),
  serviceChargeType: oneOf(ServiceChargeType, ServiceChargeType.CHARGEABLE),
  defaultServiceAmount: optionalMoney('defaultServiceAmount'),
  materialChargeType: oneOf(MaterialChargeType, MaterialChargeType.CHARGEABLE),
  billingCycle: oneOf(ServiceBillingCycle, ServiceBillingCycle.MONTHLY),
  paymentResponsibility: oneOf(ServicePayer, ServicePayer.RESIDENT),
  commissionEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  commissionType: { type: DataTypes.ENUM(...Object.values(CommissionType)), allowNull: true },
  commissionValue: optionalMoney('commissionValue'),
  vendorSettlement: oneOf(VendorSettlementCycle, VendorSettlementCycle.PER_TRANSACTION),
  pettyCashCategoryId: { type: DataTypes.UUID, allowNull: true },
}

abstract class BilledByTerms<A extends BaseAttributes, C extends object>
  extends BaseModel<A, C>
  implements ServiceBillingTerms
{
  declare executionType: ServiceExecutionType
  declare serviceChargeType: ServiceChargeType
  declare defaultServiceAmount: number | null
  declare materialChargeType: MaterialChargeType
  declare billingCycle: ServiceBillingCycle
  declare paymentResponsibility: ServicePayer
  declare commissionEnabled: boolean
  declare commissionType: CommissionType | null
  declare commissionValue: number | null
  declare vendorSettlement: VendorSettlementCycle
  declare pettyCashCategoryId: string | null
}

/** How a property bills Repair & Maintenance and Concierge services. */
export interface ServiceBillingRuleAttributes extends BaseAttributes, ServiceBillingTerms {
  locationId: string
  /** null = the property default; otherwise the job category this rule overrides it for. */
  jobCategoryId: string | null
  /** DEFAULT or the job category id; unique per property. */
  scopeKey: string
}

export class ServiceBillingRule
  extends BilledByTerms<ServiceBillingRuleAttributes, Creation<ServiceBillingRuleAttributes, 'locationId' | 'scopeKey'>>
  implements ServiceBillingRuleAttributes
{
  declare locationId: string
  declare jobCategoryId: string | null
  declare scopeKey: string
}

ServiceBillingRule.init(
  {
    ...baseModelColumns,
    locationId: { type: DataTypes.UUID, allowNull: false },
    jobCategoryId: { type: DataTypes.UUID, allowNull: true },
    scopeKey: { type: DataTypes.STRING(36), allowNull: false },
    ...termColumns,
  },
  { sequelize, tableName: 'service_billing_rules', timestamps: true },
)

/** The billing rule as it applied to one ticket; later rule edits do not change it. */
export interface TicketBillingAttributes extends BaseAttributes, ServiceBillingTerms {
  ticketId: string
  ruleId: string | null
  /** Set once in-house or vendor is decided; the terms are fixed from then on. */
  finalizedAt: Date | null
}

export class TicketBilling
  extends BilledByTerms<TicketBillingAttributes, Creation<TicketBillingAttributes, 'ticketId'>>
  implements TicketBillingAttributes
{
  declare ticketId: string
  declare ruleId: string | null
  declare finalizedAt: Date | null
}

TicketBilling.init(
  {
    ...baseModelColumns,
    ticketId: { type: DataTypes.UUID, allowNull: false, unique: true },
    ruleId: { type: DataTypes.UUID, allowNull: true },
    finalizedAt: { type: DataTypes.DATE, allowNull: true },
    ...termColumns,
  },
  { sequelize, tableName: 'ticket_billing', timestamps: true },
)

/** What is kept about an outsourced role. Everything is optional. */
export interface OutsourcedDetails {
  /** Only groups people of one agency; each person is paid individually. */
  agencyName: string | null
  gstNumber: string | null
  upiId: string | null
  bankAccountName: string | null
  bankAccountNumber: string | null
  bankIfsc: string | null
  /** This person's own commission; null = the property's billing rule applies. */
  commissionType: CommissionType | null
  commissionValue: number | null
}

/**
 * Marks a person's role in a department as outsourced (a vendor, paid per ticket), at every property
 * of that role. No row = in-house. Written only with the role itself, by userRoles.service.
 */
export interface OutsourcedStaffAttributes extends BaseAttributes, OutsourcedDetails {
  userId: string
  departmentId: string
}

export class OutsourcedStaff
  extends BaseModel<OutsourcedStaffAttributes, Creation<OutsourcedStaffAttributes, 'userId' | 'departmentId'>>
  implements OutsourcedStaffAttributes
{
  declare userId: string
  declare departmentId: string
  declare agencyName: string | null
  declare gstNumber: string | null
  declare upiId: string | null
  declare bankAccountName: string | null
  declare bankAccountNumber: string | null
  declare bankIfsc: string | null
  declare commissionType: CommissionType | null
  declare commissionValue: number | null
}

const optionalText = (length: number) => ({ type: DataTypes.STRING(length), allowNull: true })

OutsourcedStaff.init(
  {
    ...baseModelColumns,
    userId: { type: DataTypes.UUID, allowNull: false },
    departmentId: { type: DataTypes.UUID, allowNull: false },
    agencyName: optionalText(150),
    gstNumber: optionalText(15),
    upiId: optionalText(100),
    bankAccountName: optionalText(150),
    bankAccountNumber: optionalText(18),
    bankIfsc: optionalText(11),
    commissionType: { type: DataTypes.ENUM(...Object.values(CommissionType)), allowNull: true },
    commissionValue: optionalMoney('commissionValue'),
  },
  { sequelize, tableName: 'outsourced_staff', timestamps: true },
)

/** One changed field of a rule, charge or settlement. Rows are only ever added. */
export interface ServiceBillingAuditLogAttributes extends BaseAttributes {
  locationId: string
  /** Shared by every field changed in one save. */
  changeId: string
  entityType: ServiceBillingAuditEntity
  entityId: string
  /** What it was called at the time. */
  entityLabel: string
  ticketId: string | null
  action: ServiceBillingAuditAction
  field: string
  oldValue: string | null
  newValue: string | null
  reason: string | null
  performedByName: string
}

export class ServiceBillingAuditLog
  extends BaseModel<
    ServiceBillingAuditLogAttributes,
    Creation<
      ServiceBillingAuditLogAttributes,
      'locationId' | 'changeId' | 'entityType' | 'entityId' | 'entityLabel' | 'action' | 'field' | 'performedByName'
    >
  >
  implements ServiceBillingAuditLogAttributes
{
  declare locationId: string
  declare changeId: string
  declare entityType: ServiceBillingAuditEntity
  declare entityId: string
  declare entityLabel: string
  declare ticketId: string | null
  declare action: ServiceBillingAuditAction
  declare field: string
  declare oldValue: string | null
  declare newValue: string | null
  declare reason: string | null
  declare performedByName: string
}

ServiceBillingAuditLog.init(
  {
    ...baseModelColumns,
    locationId: { type: DataTypes.UUID, allowNull: false },
    changeId: { type: DataTypes.UUID, allowNull: false },
    entityType: { type: DataTypes.ENUM(...Object.values(ServiceBillingAuditEntity)), allowNull: false },
    entityId: { type: DataTypes.UUID, allowNull: false },
    entityLabel: { type: DataTypes.STRING(255), allowNull: false },
    ticketId: { type: DataTypes.UUID, allowNull: true },
    action: { type: DataTypes.ENUM(...Object.values(ServiceBillingAuditAction)), allowNull: false },
    field: { type: DataTypes.STRING(64), allowNull: false },
    oldValue: { type: DataTypes.STRING(500), allowNull: true },
    newValue: { type: DataTypes.STRING(500), allowNull: true },
    reason: { type: DataTypes.STRING(500), allowNull: true },
    performedByName: { type: DataTypes.STRING(255), allowNull: false },
  },
  { sequelize, tableName: 'service_billing_audit_logs', timestamps: true },
)

/** One thing a ticket costs. Service and materials are always separate lines. */
export interface TicketChargeAttributes extends BaseAttributes {
  ticketId: string
  locationId: string
  chargeType: TicketChargeType
  description: string
  quantity: number
  unitPrice: number
  amount: number
  payer: ServicePayer
  /** Material the outsourced employee supplied: paid to them in full, without commission. */
  suppliedByVendor: boolean
  status: TicketChargeStatus
  confirmedAt: Date | null
  confirmedByUserId: string | null
  waivedAt: Date | null
  waivedByUserId: string | null
  waiverReason: string | null
  /** The invoiced charge this line corrects. */
  adjustsChargeId: string | null
  isDeleted: boolean
}

export class TicketCharge
  extends BaseModel<
    TicketChargeAttributes,
    Creation<TicketChargeAttributes, 'ticketId' | 'locationId' | 'chargeType' | 'description'>
  >
  implements TicketChargeAttributes
{
  declare ticketId: string
  declare locationId: string
  declare chargeType: TicketChargeType
  declare description: string
  declare quantity: number
  declare unitPrice: number
  declare amount: number
  declare payer: ServicePayer
  declare suppliedByVendor: boolean
  declare status: TicketChargeStatus
  declare confirmedAt: Date | null
  declare confirmedByUserId: string | null
  declare waivedAt: Date | null
  declare waivedByUserId: string | null
  declare waiverReason: string | null
  declare adjustsChargeId: string | null
  declare isDeleted: boolean
}

TicketCharge.init(
  {
    ...baseModelColumns,
    ticketId: { type: DataTypes.UUID, allowNull: false },
    locationId: { type: DataTypes.UUID, allowNull: false },
    chargeType: { type: DataTypes.ENUM(...Object.values(TicketChargeType)), allowNull: false },
    description: { type: DataTypes.STRING(255), allowNull: false },
    quantity: { ...money('quantity', 10), defaultValue: 1 },
    unitPrice: money('unitPrice'),
    amount: money('amount'),
    payer: oneOf(ServicePayer, ServicePayer.RESIDENT),
    suppliedByVendor: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    status: oneOf(TicketChargeStatus, TicketChargeStatus.DRAFT),
    confirmedAt: { type: DataTypes.DATE, allowNull: true },
    confirmedByUserId: { type: DataTypes.UUID, allowNull: true },
    waivedAt: { type: DataTypes.DATE, allowNull: true },
    waivedByUserId: { type: DataTypes.UUID, allowNull: true },
    waiverReason: { type: DataTypes.STRING(500), allowNull: true },
    adjustsChargeId: { type: DataTypes.UUID, allowNull: true },
    isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  },
  { sequelize, tableName: 'ticket_charges', timestamps: true },
)

/** What an outsourced employee is owed for a ticket, and what has been paid. Amounts are before GST. */
export interface TicketVendorSettlementAttributes extends BaseAttributes {
  ticketId: string
  locationId: string
  /** The outsourced employee who did the work. */
  vendorUserId: string
  serviceAmount: number
  materialAmount: number
  commissionType: CommissionType | null
  commissionValue: number | null
  /** Kept by the client; taken from the service amount only. */
  commissionAmount: number
  /** serviceAmount − commissionAmount + materialAmount */
  payableAmount: number
  paidAmount: number
  /** Put back into petty cash from what the resident paid. */
  recoveredAmount: number
  settlementCycle: VendorSettlementCycle
  status: VendorSettlementStatus
  vendorBillNumber: string | null
  vendorBillUrl: string | null
}

export class TicketVendorSettlement
  extends BaseModel<
    TicketVendorSettlementAttributes,
    Creation<TicketVendorSettlementAttributes, 'ticketId' | 'locationId' | 'vendorUserId'>
  >
  implements TicketVendorSettlementAttributes
{
  declare ticketId: string
  declare locationId: string
  declare vendorUserId: string
  declare serviceAmount: number
  declare materialAmount: number
  declare commissionType: CommissionType | null
  declare commissionValue: number | null
  declare commissionAmount: number
  declare payableAmount: number
  declare paidAmount: number
  declare recoveredAmount: number
  declare settlementCycle: VendorSettlementCycle
  declare status: VendorSettlementStatus
  declare vendorBillNumber: string | null
  declare vendorBillUrl: string | null
}

TicketVendorSettlement.init(
  {
    ...baseModelColumns,
    ticketId: { type: DataTypes.UUID, allowNull: false, unique: true },
    locationId: { type: DataTypes.UUID, allowNull: false },
    vendorUserId: { type: DataTypes.UUID, allowNull: false },
    serviceAmount: money('serviceAmount'),
    materialAmount: money('materialAmount'),
    commissionType: { type: DataTypes.ENUM(...Object.values(CommissionType)), allowNull: true },
    commissionValue: optionalMoney('commissionValue'),
    commissionAmount: money('commissionAmount'),
    payableAmount: money('payableAmount'),
    paidAmount: money('paidAmount'),
    recoveredAmount: money('recoveredAmount'),
    settlementCycle: oneOf(VendorSettlementCycle, VendorSettlementCycle.PER_TRANSACTION),
    status: oneOf(VendorSettlementStatus, VendorSettlementStatus.UNPAID),
    vendorBillNumber: { type: DataTypes.STRING(120), allowNull: true },
    vendorBillUrl: { type: DataTypes.STRING(1024), allowNull: true },
  },
  { sequelize, tableName: 'ticket_vendor_settlements', timestamps: true },
)

/** One movement of a ticket's vendor settlement; each has its own petty cash entry. */
export interface TicketSettlementEntryAttributes extends BaseAttributes {
  settlementId: string
  locationId: string
  type: SettlementEntryType
  /** Before GST. Negative on a RECOVERY when a correction on the resident's bill took money back off. */
  amount: number
  entryDate: Date
  paymentMode: PettyCashPaymentMode | null
  referenceNumber: string | null
  notes: string | null
  pettyCashId: string
  /** RECOVERY: the resident's payment it came from. A receipt is added back once per settlement. */
  receiptId: string | null
  /** A payment that was taken back. */
  isDeleted: boolean
  deletionReason: string | null
}

export class TicketSettlementEntry
  extends BaseModel<
    TicketSettlementEntryAttributes,
    Creation<
      TicketSettlementEntryAttributes,
      'settlementId' | 'locationId' | 'type' | 'amount' | 'entryDate' | 'pettyCashId'
    >
  >
  implements TicketSettlementEntryAttributes
{
  declare settlementId: string
  declare locationId: string
  declare type: SettlementEntryType
  declare amount: number
  declare entryDate: Date
  declare paymentMode: PettyCashPaymentMode | null
  declare referenceNumber: string | null
  declare notes: string | null
  declare pettyCashId: string
  declare receiptId: string | null
  declare isDeleted: boolean
  declare deletionReason: string | null
}

TicketSettlementEntry.init(
  {
    ...baseModelColumns,
    settlementId: { type: DataTypes.UUID, allowNull: false },
    locationId: { type: DataTypes.UUID, allowNull: false },
    type: { type: DataTypes.ENUM(...Object.values(SettlementEntryType)), allowNull: false },
    amount: decimal('amount', false, 12),
    entryDate: { type: DataTypes.DATE, allowNull: false },
    paymentMode: { type: DataTypes.ENUM(...Object.values(PettyCashPaymentMode)), allowNull: true },
    referenceNumber: { type: DataTypes.STRING(150), allowNull: true },
    notes: { type: DataTypes.STRING(1000), allowNull: true },
    pettyCashId: { type: DataTypes.UUID, allowNull: false },
    receiptId: { type: DataTypes.UUID, allowNull: true },
    isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    deletionReason: { type: DataTypes.STRING(500), allowNull: true },
  },
  { sequelize, tableName: 'ticket_settlement_entries', timestamps: true },
)

export enum ExpenseRecoveryType {
  /** What a resident's payment covered of the charge for the expense, without GST. */
  RESIDENT_PAID = 'RESIDENT_PAID',
  /** What went back into petty cash because of it; has its own petty cash entry. */
  PUT_BACK = 'PUT_BACK',
}

/** Where a resident is billed for an expense from: the expense itself, or an older petty cash entry. */
export type RecoverySourceType = ServiceType.VENDOR_EXPENSE | ServiceType.LOCATION_PETTY_CASH

/** Money residents paid for the property's expenses, and what of it went back into petty cash. */
export interface ExpenseRecoveryEntryAttributes extends BaseAttributes {
  locationId: string
  sourceType: RecoverySourceType
  /** The vendor payment, or the petty cash entry. */
  sourceId: string
  type: ExpenseRecoveryType
  /** Negative when a correction took money back off. */
  amount: number
  /** RESIDENT_PAID: the resident's payment. */
  receiptId: string | null
  /** PUT_BACK: the petty cash entry it was written as. */
  pettyCashId: string | null
}

export class ExpenseRecoveryEntry
  extends BaseModel<
    ExpenseRecoveryEntryAttributes,
    Creation<ExpenseRecoveryEntryAttributes, 'locationId' | 'sourceType' | 'sourceId' | 'type' | 'amount'>
  >
  implements ExpenseRecoveryEntryAttributes
{
  declare locationId: string
  declare sourceType: RecoverySourceType
  declare sourceId: string
  declare type: ExpenseRecoveryType
  declare amount: number
  declare receiptId: string | null
  declare pettyCashId: string | null
}

ExpenseRecoveryEntry.init(
  {
    ...baseModelColumns,
    locationId: { type: DataTypes.UUID, allowNull: false },
    sourceType: {
      type: DataTypes.ENUM(ServiceType.VENDOR_EXPENSE, ServiceType.LOCATION_PETTY_CASH),
      allowNull: false,
    },
    sourceId: { type: DataTypes.UUID, allowNull: false },
    type: { type: DataTypes.ENUM(...Object.values(ExpenseRecoveryType)), allowNull: false },
    amount: decimal('amount', false, 12),
    receiptId: { type: DataTypes.UUID, allowNull: true },
    pettyCashId: { type: DataTypes.UUID, allowNull: true },
  },
  {
    sequelize,
    tableName: 'expense_recovery_entries',
    timestamps: true,
    indexes: [{ name: 'idx_expense_recovery_source', fields: ['sourceId'] }],
  },
)
