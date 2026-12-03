import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

export enum RazorpayOrderStatus {
  CREATED = 'CREATED',
  PAID = 'PAID',
}

/**
 * A Razorpay order created for paying a bill in the resident app. Kept so the server can find payments
 * itself (scheduled sync / webhook) when the app never reports back after Checkout.
 */
export interface RazorpayOrderRecordAttributes extends BaseAttributes {
  invoiceId: string
  unitId: string
  razorpayOrderId: string
  amount: number
  status: RazorpayOrderStatus
}

export type RazorpayOrderRecordCreationAttributes = Optional<
  RazorpayOrderRecordAttributes,
  'id' | 'status' | 'createdBy' | 'updatedBy' | 'createdAt' | 'updatedAt'
>

export class RazorpayOrderRecord
  extends BaseModel<RazorpayOrderRecordAttributes, RazorpayOrderRecordCreationAttributes>
  implements RazorpayOrderRecordAttributes
{
  declare invoiceId: string
  declare unitId: string
  declare razorpayOrderId: string
  declare amount: number
  declare status: RazorpayOrderStatus
}

RazorpayOrderRecord.init(
  {
    ...baseModelColumns,
    invoiceId: { type: DataTypes.UUID, allowNull: false, comment: 'FK -> invoices.id' },
    unitId: { type: DataTypes.UUID, allowNull: false },
    razorpayOrderId: { type: DataTypes.STRING(64), allowNull: false, unique: true },
    amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    status: {
      type: DataTypes.ENUM(...Object.values(RazorpayOrderStatus)),
      allowNull: false,
      defaultValue: RazorpayOrderStatus.CREATED,
    },
  },
  {
    sequelize,
    tableName: 'razorpay_orders',
    timestamps: true,
    indexes: [{ fields: ['invoiceId'] }, { fields: ['unitId', 'status'] }],
  },
)

export default RazorpayOrderRecord
