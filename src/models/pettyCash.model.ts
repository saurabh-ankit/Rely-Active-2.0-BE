import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

export enum PettyCashType {
  ADD = 'ADD',
  DEDUCT = 'DEDUCT',
}

export enum PettyCashAllocationMode {
  SINGLE_CATEGORY = 'SINGLE_CATEGORY',
  SPLIT_BY_PERCENTAGE = 'SPLIT_BY_PERCENTAGE',
}

export enum PettyCashSourceType {
  MANUAL = 'MANUAL',
  PO_PAYMENT = 'PO_PAYMENT',
  SERVICE_PAYMENT = 'SERVICE_PAYMENT',
  /** An outsourced person paid for a ticket. */
  TICKET_PAYMENT = 'TICKET_PAYMENT',
  /** What a resident paid for that ticket, or for an expense billed to them, put back. */
  TICKET_RECOVERY = 'TICKET_RECOVERY',
}

export enum PettyCashPaymentMode {
  CASH = 'CASH',
  UPI = 'UPI',
  DD = 'DD',
  CHEQUE = 'CHEQUE',
  CARD = 'CARD',
  NET_BANKING = 'NET_BANKING',
  OTHER = 'OTHER',
}

/** Only these payment modes move the physical petty cash balance. */
export const PETTY_CASH_BALANCE_MODES: readonly PettyCashPaymentMode[] = [
  PettyCashPaymentMode.CASH,
  PettyCashPaymentMode.UPI,
]

export interface PettyCashAttributes extends BaseAttributes {
  locationId: string
  date: Date
  amount: number | string
  type: PettyCashType
  category: string
  categoryId: string | null
  /** Department of the category when the entry was booked; null = general. */
  departmentId?: string | null
  allocationMode: PettyCashAllocationMode
  allocationGroupId: string | null
  categoryPercentage: number | string | null
  description: string
  sourceType: PettyCashSourceType
  paymentMode: PettyCashPaymentMode
  supplierId: string | null
  poId: string | null
  referenceNumber: string | null
  otherThanPOVendor: string | null
  residentId: string | null
  priceToResident: number | string | null
  pdfUrl: string | null
  isActive: boolean
  isDeleted: boolean
  deletedBy: string | null
  deletionReason: string | null
}

export type PettyCashCreationAttributes = Optional<
  PettyCashAttributes,
  | 'id'
  | 'categoryId'
  | 'departmentId'
  | 'allocationMode'
  | 'allocationGroupId'
  | 'categoryPercentage'
  | 'sourceType'
  | 'paymentMode'
  | 'supplierId'
  | 'poId'
  | 'referenceNumber'
  | 'otherThanPOVendor'
  | 'residentId'
  | 'priceToResident'
  | 'pdfUrl'
  | 'isActive'
  | 'isDeleted'
  | 'deletedBy'
  | 'deletionReason'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

/** The property's petty cash ledger: ADD = money in, DEDUCT = money spent. */
export class PettyCash
  extends BaseModel<PettyCashAttributes, PettyCashCreationAttributes>
  implements PettyCashAttributes
{
  declare locationId: string
  declare date: Date
  declare amount: number | string
  declare type: PettyCashType
  declare category: string
  declare categoryId: string | null
  declare departmentId: string | null
  declare allocationMode: PettyCashAllocationMode
  declare allocationGroupId: string | null
  declare categoryPercentage: number | string | null
  declare description: string
  declare sourceType: PettyCashSourceType
  declare paymentMode: PettyCashPaymentMode
  declare supplierId: string | null
  declare poId: string | null
  declare referenceNumber: string | null
  declare otherThanPOVendor: string | null
  declare residentId: string | null
  declare priceToResident: number | string | null
  declare pdfUrl: string | null
  declare isActive: boolean
  declare isDeleted: boolean
  declare deletedBy: string | null
  declare deletionReason: string | null
}

PettyCash.init(
  {
    ...baseModelColumns,
    locationId: { type: DataTypes.UUID, allowNull: false },
    date: { type: DataTypes.DATE, allowNull: false },
    amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    type: { type: DataTypes.ENUM(...Object.values(PettyCashType)), allowNull: false },
    category: { type: DataTypes.STRING(100), allowNull: false },
    categoryId: { type: DataTypes.UUID, allowNull: true },
    departmentId: { type: DataTypes.UUID, allowNull: true },
    allocationMode: {
      type: DataTypes.ENUM(...Object.values(PettyCashAllocationMode)),
      allowNull: false,
      defaultValue: PettyCashAllocationMode.SINGLE_CATEGORY,
    },
    allocationGroupId: { type: DataTypes.CHAR(36), allowNull: true },
    categoryPercentage: { type: DataTypes.DECIMAL(5, 2), allowNull: true },
    description: { type: DataTypes.TEXT, allowNull: false },
    sourceType: {
      type: DataTypes.ENUM(...Object.values(PettyCashSourceType)),
      allowNull: false,
      defaultValue: PettyCashSourceType.MANUAL,
    },
    paymentMode: {
      type: DataTypes.ENUM(...Object.values(PettyCashPaymentMode)),
      allowNull: false,
      defaultValue: PettyCashPaymentMode.CASH,
    },
    supplierId: { type: DataTypes.UUID, allowNull: true },
    poId: { type: DataTypes.UUID, allowNull: true },
    referenceNumber: { type: DataTypes.STRING(100), allowNull: true },
    otherThanPOVendor: { type: DataTypes.STRING(255), allowNull: true },
    residentId: { type: DataTypes.UUID, allowNull: true },
    priceToResident: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
    pdfUrl: { type: DataTypes.STRING(500), allowNull: true },
    isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    deletedBy: { type: DataTypes.CHAR(36), allowNull: true },
    deletionReason: { type: DataTypes.TEXT, allowNull: true },
  },
  { sequelize, tableName: 'petty_cash', timestamps: true },
)

export default PettyCash
