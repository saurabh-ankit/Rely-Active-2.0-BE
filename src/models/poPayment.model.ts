import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

export enum PoPaymentMethod {
  CASH = 'CASH',
  UPI = 'UPI',
  DD = 'DD',
  CHEQUE = 'CHEQUE',
  CARD = 'CARD',
  NET_BANKING = 'NET_BANKING',
  OTHER = 'OTHER',
  PETTY_CASH = 'PETTY_CASH',
}

export interface PoPaymentAttributes extends BaseAttributes {
  locationId: string
  paymentNumber: string
  poId: string
  amountPaid: number | string
  paymentMethod: PoPaymentMethod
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

export type PoPaymentCreationAttributes = Optional<
  PoPaymentAttributes,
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

/** Money paid against an inventory purchase order. */
export class PoPayment
  extends BaseModel<PoPaymentAttributes, PoPaymentCreationAttributes>
  implements PoPaymentAttributes
{
  declare locationId: string
  declare paymentNumber: string
  declare poId: string
  declare amountPaid: number | string
  declare paymentMethod: PoPaymentMethod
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

PoPayment.init(
  {
    ...baseModelColumns,
    locationId: { type: DataTypes.UUID, allowNull: false },
    paymentNumber: { type: DataTypes.STRING(64), allowNull: false },
    poId: { type: DataTypes.UUID, allowNull: false },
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
  { sequelize, tableName: 'po_payments', timestamps: true },
)

export default PoPayment
