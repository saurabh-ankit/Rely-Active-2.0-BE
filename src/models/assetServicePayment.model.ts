import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'
import { PoPaymentMethod } from './poPayment.model.js'

/** Same modes as a purchase order payment. */
export const AssetServicePaymentMethod = PoPaymentMethod
export type AssetServicePaymentMethod = PoPaymentMethod

export interface AssetServicePaymentAttributes extends BaseAttributes {
  locationId: string
  paymentNumber: string
  serviceLogId: string
  amountPaid: number | string
  paymentMethod: AssetServicePaymentMethod
  paymentReference: string | null
  bankName: string | null
  paymentDate: Date | null
  notes: string | null
  invoiceUrl: string | null
  pettyCashId: string | null
  allocationGroupId: string | null
  isActive: boolean
  isDeleted: boolean
  deletedBy: string | null
  deletionReason: string | null
}

export type AssetServicePaymentCreationAttributes = Optional<
  AssetServicePaymentAttributes,
  | 'id'
  | 'paymentMethod'
  | 'paymentReference'
  | 'bankName'
  | 'paymentDate'
  | 'notes'
  | 'invoiceUrl'
  | 'pettyCashId'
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

/** Money paid to an asset vendor against a completed asset service. */
export class AssetServicePayment
  extends BaseModel<AssetServicePaymentAttributes, AssetServicePaymentCreationAttributes>
  implements AssetServicePaymentAttributes
{
  declare locationId: string
  declare paymentNumber: string
  declare serviceLogId: string
  declare amountPaid: number | string
  declare paymentMethod: AssetServicePaymentMethod
  declare paymentReference: string | null
  declare bankName: string | null
  declare paymentDate: Date | null
  declare notes: string | null
  declare invoiceUrl: string | null
  declare pettyCashId: string | null
  declare allocationGroupId: string | null
  declare isActive: boolean
  declare isDeleted: boolean
  declare deletedBy: string | null
  declare deletionReason: string | null
}

AssetServicePayment.init(
  {
    ...baseModelColumns,
    locationId: { type: DataTypes.UUID, allowNull: false },
    paymentNumber: { type: DataTypes.STRING(64), allowNull: false },
    serviceLogId: { type: DataTypes.UUID, allowNull: false },
    amountPaid: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    paymentMethod: {
      type: DataTypes.ENUM(...Object.values(PoPaymentMethod)),
      allowNull: false,
      defaultValue: PoPaymentMethod.CASH,
    },
    paymentReference: { type: DataTypes.STRING(150), allowNull: true },
    bankName: { type: DataTypes.STRING(150), allowNull: true },
    paymentDate: { type: DataTypes.DATE, allowNull: true },
    notes: { type: DataTypes.TEXT, allowNull: true },
    invoiceUrl: { type: DataTypes.STRING(500), allowNull: true },
    pettyCashId: { type: DataTypes.UUID, allowNull: true },
    allocationGroupId: { type: DataTypes.CHAR(36), allowNull: true },
    isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    deletedBy: { type: DataTypes.CHAR(36), allowNull: true },
    deletionReason: { type: DataTypes.TEXT, allowNull: true },
  },
  { sequelize, tableName: 'asset_service_payments', timestamps: true },
)

export default AssetServicePayment
