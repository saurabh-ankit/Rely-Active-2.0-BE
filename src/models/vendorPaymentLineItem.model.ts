import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

export interface VendorPaymentLineItemAttributes extends BaseAttributes {
  vendorPaymentId: string
  itemName: string
  billNumber: string | null
  poId: string | null
  poNumber: string | null
  quantity: number | string
  unitPrice: number | string
  payableAmount: number | string
  paidAmount: number | string
  notes: string | null
  sortOrder: number
}

export type VendorPaymentLineItemCreationAttributes = Optional<
  VendorPaymentLineItemAttributes,
  | 'id'
  | 'billNumber'
  | 'poId'
  | 'poNumber'
  | 'quantity'
  | 'unitPrice'
  | 'payableAmount'
  | 'paidAmount'
  | 'notes'
  | 'sortOrder'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

/** One item of a vendor bill. */
export class VendorPaymentLineItem
  extends BaseModel<VendorPaymentLineItemAttributes, VendorPaymentLineItemCreationAttributes>
  implements VendorPaymentLineItemAttributes
{
  declare vendorPaymentId: string
  declare itemName: string
  declare billNumber: string | null
  declare poId: string | null
  declare poNumber: string | null
  declare quantity: number | string
  declare unitPrice: number | string
  declare payableAmount: number | string
  declare paidAmount: number | string
  declare notes: string | null
  declare sortOrder: number
}

VendorPaymentLineItem.init(
  {
    ...baseModelColumns,
    vendorPaymentId: { type: DataTypes.UUID, allowNull: false },
    itemName: { type: DataTypes.STRING(255), allowNull: false },
    billNumber: { type: DataTypes.STRING(120), allowNull: true },
    poId: { type: DataTypes.CHAR(36), allowNull: true },
    poNumber: { type: DataTypes.STRING(100), allowNull: true },
    quantity: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 1 },
    unitPrice: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    payableAmount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    paidAmount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    notes: { type: DataTypes.TEXT, allowNull: true },
    sortOrder: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  },
  { sequelize, tableName: 'vendor_payment_line_items', timestamps: true },
)

export default VendorPaymentLineItem
