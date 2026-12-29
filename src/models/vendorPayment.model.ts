import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

export enum VendorPaymentStatus {
  UNPAID = 'UNPAID',
  PARTIALLY_PAID = 'PARTIALLY_PAID',
  UNDER_VERIFICATION = 'UNDER_VERIFICATION',
  PAID = 'PAID',
}

export enum VendorPaymentMode {
  CASH = 'CASH',
  UPI = 'UPI',
  NET_BANKING = 'NET_BANKING',
  DD = 'DD',
  CHEQUE = 'CHEQUE',
  CARD = 'CARD',
  ONLINE = 'ONLINE',
  OFFLINE = 'OFFLINE',
  WITHDRAWAL = 'WITHDRAWAL',
  PETTY_CASH = 'PETTY_CASH',
  OTHER = 'OTHER',
}

export enum VendorFundingSource {
  PETTY_CASH = 'PETTY_CASH',
  BANK_EXTERNAL = 'BANK_EXTERNAL',
}

export enum VendorAcknowledgementChannel {
  WHATSAPP = 'WHATSAPP',
  EMAIL = 'EMAIL',
  MANUAL = 'MANUAL',
  OTHER = 'OTHER',
  NOT_SHARED = 'NOT_SHARED',
}

export enum VendorPaymentSourceType {
  MANUAL = 'MANUAL',
  PO = 'PO',
  PETTY_CASH = 'PETTY_CASH',
  ASSET = 'ASSET',
  /** An outsourced person's ticket. The record has the id of its ticket_vendor_settlements row. */
  TICKET = 'TICKET',
}

export enum VendorType {
  REGISTERED = 'REGISTERED',
  DIRECT = 'DIRECT',
}

/** The vendor name of an expense recorded without one (a paid small spend, say an auto fare). */
export const NO_VENDOR_NAME = 'Direct expense'
/** The same, on records mirrored from petty cash entries made before expenses had one form. */
export const NO_VENDOR_NAME_PETTY_CASH = 'Direct / Petty Cash Expense'
export const isNoVendorName = (name: string) => name === NO_VENDOR_NAME || name === NO_VENDOR_NAME_PETTY_CASH

export interface VendorPaymentHistoryEntry {
  id: string
  /** Display timestamp, e.g. "17 Dec 2026, 14:05". */
  at: string
  status: string
  amountPaid?: number
  mode?: string | null
  bankName?: string | null
  referenceNumber?: string | null
  note: string
  updatedBy?: string | null
  updatedByName?: string | null
  source?: string | null
}

export interface VendorPaymentAttributes extends BaseAttributes {
  locationId: string
  paymentNumber: string
  expenseDate: Date
  paymentDate: Date | null
  categoryId: string | null
  categoryName: string | null
  vendorType: VendorType
  supplierId: string | null
  vendorName: string
  vendorPhone: string | null
  vendorEmail: string | null
  vendorAddress: string | null
  residentId: string | null
  residentCharge: number | string | null
  particulars: string
  transactionDetails: string | null
  billNumber: string | null
  poId: string | null
  poNumber: string | null
  payableAmount: number | string
  paidAmount: number | string
  paymentMode: VendorPaymentMode | null
  fundingSource: VendorFundingSource
  paymentStatus: VendorPaymentStatus
  bankName: string | null
  referenceNumber: string | null
  remarks: string | null
  paymentHistory: VendorPaymentHistoryEntry[] | null
  acknowledgementChannel: VendorAcknowledgementChannel
  acknowledgementSentAt: Date | null
  acknowledgementRecipient: string | null
  acknowledgementNotes: string | null
  sourceType: VendorPaymentSourceType
  pettyCashId: string | null
  poPaymentId: string | null
  /** Set on a register row that mirrors a completed asset service. */
  assetVendorId: string | null
  serviceLogId: string | null
  servicePaymentId: string | null
  allocationGroupId: string | null
  isActive: boolean
  isDeleted: boolean
  deletedBy: string | null
  deletionReason: string | null
}

export type VendorPaymentCreationAttributes = Optional<
  VendorPaymentAttributes,
  | 'id'
  | 'paymentDate'
  | 'categoryId'
  | 'categoryName'
  | 'vendorType'
  | 'supplierId'
  | 'vendorPhone'
  | 'vendorEmail'
  | 'vendorAddress'
  | 'residentId'
  | 'residentCharge'
  | 'transactionDetails'
  | 'billNumber'
  | 'poId'
  | 'poNumber'
  | 'payableAmount'
  | 'paidAmount'
  | 'paymentMode'
  | 'fundingSource'
  | 'paymentStatus'
  | 'bankName'
  | 'referenceNumber'
  | 'remarks'
  | 'paymentHistory'
  | 'acknowledgementChannel'
  | 'acknowledgementSentAt'
  | 'acknowledgementRecipient'
  | 'acknowledgementNotes'
  | 'sourceType'
  | 'pettyCashId'
  | 'poPaymentId'
  | 'assetVendorId'
  | 'serviceLogId'
  | 'servicePaymentId'
  | 'allocationGroupId'
  | 'isActive'
  | 'isDeleted'
  | 'deletedBy'
  | 'deletionReason'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

/** A vendor bill / expense of a property and what has been paid against it. */
export class VendorPayment
  extends BaseModel<VendorPaymentAttributes, VendorPaymentCreationAttributes>
  implements VendorPaymentAttributes
{
  declare locationId: string
  declare paymentNumber: string
  declare expenseDate: Date
  declare paymentDate: Date | null
  declare categoryId: string | null
  declare categoryName: string | null
  declare vendorType: VendorType
  declare supplierId: string | null
  declare vendorName: string
  declare vendorPhone: string | null
  declare vendorEmail: string | null
  declare vendorAddress: string | null
  declare residentId: string | null
  declare residentCharge: number | string | null
  declare particulars: string
  declare transactionDetails: string | null
  declare billNumber: string | null
  declare poId: string | null
  declare poNumber: string | null
  declare payableAmount: number | string
  declare paidAmount: number | string
  declare paymentMode: VendorPaymentMode | null
  declare fundingSource: VendorFundingSource
  declare paymentStatus: VendorPaymentStatus
  declare bankName: string | null
  declare referenceNumber: string | null
  declare remarks: string | null
  declare paymentHistory: VendorPaymentHistoryEntry[] | null
  declare acknowledgementChannel: VendorAcknowledgementChannel
  declare acknowledgementSentAt: Date | null
  declare acknowledgementRecipient: string | null
  declare acknowledgementNotes: string | null
  declare sourceType: VendorPaymentSourceType
  declare pettyCashId: string | null
  declare poPaymentId: string | null
  declare assetVendorId: string | null
  declare serviceLogId: string | null
  declare servicePaymentId: string | null
  declare allocationGroupId: string | null
  declare isActive: boolean
  declare isDeleted: boolean
  declare deletedBy: string | null
  declare deletionReason: string | null
}

VendorPayment.init(
  {
    ...baseModelColumns,
    locationId: { type: DataTypes.UUID, allowNull: false },
    paymentNumber: { type: DataTypes.STRING(64), allowNull: false },
    expenseDate: { type: DataTypes.DATE, allowNull: false },
    paymentDate: { type: DataTypes.DATE, allowNull: true },
    categoryId: { type: DataTypes.UUID, allowNull: true },
    categoryName: { type: DataTypes.STRING(255), allowNull: true },
    vendorType: {
      type: DataTypes.ENUM(...Object.values(VendorType)),
      allowNull: false,
      defaultValue: VendorType.DIRECT,
    },
    supplierId: { type: DataTypes.UUID, allowNull: true },
    vendorName: { type: DataTypes.STRING(255), allowNull: false },
    vendorPhone: { type: DataTypes.STRING(50), allowNull: true },
    vendorEmail: { type: DataTypes.STRING(255), allowNull: true },
    vendorAddress: { type: DataTypes.TEXT, allowNull: true },
    residentId: { type: DataTypes.UUID, allowNull: true },
    residentCharge: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
    particulars: { type: DataTypes.TEXT, allowNull: false },
    transactionDetails: { type: DataTypes.TEXT, allowNull: true },
    billNumber: { type: DataTypes.STRING(120), allowNull: true },
    poId: { type: DataTypes.UUID, allowNull: true },
    poNumber: { type: DataTypes.STRING(100), allowNull: true },
    payableAmount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    paidAmount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    paymentMode: { type: DataTypes.ENUM(...Object.values(VendorPaymentMode)), allowNull: true },
    fundingSource: {
      type: DataTypes.ENUM(...Object.values(VendorFundingSource)),
      allowNull: false,
      defaultValue: VendorFundingSource.BANK_EXTERNAL,
    },
    paymentStatus: {
      type: DataTypes.ENUM(...Object.values(VendorPaymentStatus)),
      allowNull: false,
      defaultValue: VendorPaymentStatus.UNPAID,
    },
    bankName: { type: DataTypes.STRING(150), allowNull: true },
    referenceNumber: { type: DataTypes.STRING(150), allowNull: true },
    remarks: { type: DataTypes.TEXT, allowNull: true },
    paymentHistory: { type: DataTypes.JSON, allowNull: true },
    acknowledgementChannel: {
      type: DataTypes.ENUM(...Object.values(VendorAcknowledgementChannel)),
      allowNull: false,
      defaultValue: VendorAcknowledgementChannel.NOT_SHARED,
    },
    acknowledgementSentAt: { type: DataTypes.DATE, allowNull: true },
    acknowledgementRecipient: { type: DataTypes.STRING(255), allowNull: true },
    acknowledgementNotes: { type: DataTypes.TEXT, allowNull: true },
    sourceType: {
      type: DataTypes.ENUM(...Object.values(VendorPaymentSourceType)),
      allowNull: false,
      defaultValue: VendorPaymentSourceType.MANUAL,
    },
    pettyCashId: { type: DataTypes.UUID, allowNull: true },
    poPaymentId: { type: DataTypes.UUID, allowNull: true },
    assetVendorId: { type: DataTypes.UUID, allowNull: true },
    serviceLogId: { type: DataTypes.UUID, allowNull: true },
    servicePaymentId: { type: DataTypes.UUID, allowNull: true },
    allocationGroupId: { type: DataTypes.CHAR(36), allowNull: true },
    isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    deletedBy: { type: DataTypes.CHAR(36), allowNull: true },
    deletionReason: { type: DataTypes.TEXT, allowNull: true },
  },
  { sequelize, tableName: 'vendor_payments', timestamps: true },
)

export default VendorPayment
