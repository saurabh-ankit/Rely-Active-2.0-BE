import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

/** Mirrors Razorpay's payment link statuses. */
export enum PaymentLinkStatus {
  CREATED = 'CREATED',
  PARTIALLY_PAID = 'PARTIALLY_PAID',
  PAID = 'PAID',
  CANCELLED = 'CANCELLED',
  EXPIRED = 'EXPIRED',
}

/** Links the resident can still pay. */
export const ACTIVE_PAYMENT_LINK_STATUSES = [PaymentLinkStatus.CREATED, PaymentLinkStatus.PARTIALLY_PAID] as const

/** A Razorpay payment link sent to a resident for a bill; paying it records a receipt on the bill. */
export interface RazorpayPaymentLinkAttributes extends BaseAttributes {
  invoiceId: string
  propertyId: string
  razorpayLinkId: string
  shortUrl: string
  amount: number
  status: PaymentLinkStatus
  sentToPhone?: string | null
  sentToEmail?: string | null
  /** Carried onto the receipt when the link is paid. */
  notes?: string | null
  handedOverTo?: string | null
  expiresAt?: Date | null
  paidAt?: Date | null
  isDeleted?: boolean
}

export type RazorpayPaymentLinkCreationAttributes = Optional<
  RazorpayPaymentLinkAttributes,
  | 'id'
  | 'status'
  | 'sentToPhone'
  | 'sentToEmail'
  | 'notes'
  | 'handedOverTo'
  | 'expiresAt'
  | 'paidAt'
  | 'isDeleted'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

export class RazorpayPaymentLink
  extends BaseModel<RazorpayPaymentLinkAttributes, RazorpayPaymentLinkCreationAttributes>
  implements RazorpayPaymentLinkAttributes
{
  declare invoiceId: string
  declare propertyId: string
  declare razorpayLinkId: string
  declare shortUrl: string
  declare amount: number
  declare status: PaymentLinkStatus
  declare sentToPhone: string | null
  declare sentToEmail: string | null
  declare notes: string | null
  declare handedOverTo: string | null
  declare expiresAt: Date | null
  declare paidAt: Date | null
  declare isDeleted: boolean
}

RazorpayPaymentLink.init(
  {
    ...baseModelColumns,
    invoiceId: { type: DataTypes.UUID, allowNull: false, comment: 'FK -> invoices.id' },
    propertyId: { type: DataTypes.UUID, allowNull: false },
    razorpayLinkId: { type: DataTypes.STRING(64), allowNull: false, unique: true },
    shortUrl: { type: DataTypes.STRING(512), allowNull: false },
    amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    status: {
      type: DataTypes.ENUM(...Object.values(PaymentLinkStatus)),
      allowNull: false,
      defaultValue: PaymentLinkStatus.CREATED,
    },
    sentToPhone: { type: DataTypes.STRING(32), allowNull: true },
    sentToEmail: { type: DataTypes.STRING(255), allowNull: true },
    notes: { type: DataTypes.TEXT, allowNull: true },
    handedOverTo: { type: DataTypes.UUID, allowNull: true, comment: 'FK -> users.id' },
    expiresAt: { type: DataTypes.DATE, allowNull: true },
    paidAt: { type: DataTypes.DATE, allowNull: true },
    isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  },
  {
    sequelize,
    tableName: 'razorpay_payment_links',
    timestamps: true,
    indexes: [{ fields: ['invoiceId'] }, { fields: ['status'] }],
  },
)

export default RazorpayPaymentLink
