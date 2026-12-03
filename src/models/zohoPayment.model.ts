import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'
import { PaymentLinkStatus } from './razorpayPaymentLink.model.js'

/** A Zoho Payments payment link sent to a resident for a bill; paying it records a receipt on the bill. */
export interface ZohoPaymentLinkAttributes extends BaseAttributes {
  invoiceId: string
  propertyId: string
  zohoLinkId: string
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

export type ZohoPaymentLinkCreationAttributes = Optional<
  ZohoPaymentLinkAttributes,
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

export class ZohoPaymentLink
  extends BaseModel<ZohoPaymentLinkAttributes, ZohoPaymentLinkCreationAttributes>
  implements ZohoPaymentLinkAttributes
{
  declare invoiceId: string
  declare propertyId: string
  declare zohoLinkId: string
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

ZohoPaymentLink.init(
  {
    ...baseModelColumns,
    invoiceId: { type: DataTypes.UUID, allowNull: false, comment: 'FK -> invoices.id' },
    propertyId: { type: DataTypes.UUID, allowNull: false },
    zohoLinkId: { type: DataTypes.STRING(64), allowNull: false, unique: true },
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
    tableName: 'zoho_payment_links',
    timestamps: true,
    indexes: [{ fields: ['invoiceId'] }, { fields: ['status'] }],
  },
)

export enum ZohoSessionStatus {
  CREATED = 'CREATED',
  PAID = 'PAID',
}

/**
 * A Zoho Payments session created for paying a bill in the resident app (checkout widget). Kept so the
 * server can find the payment itself when the app never reports back.
 */
export interface ZohoPaymentSessionAttributes extends BaseAttributes {
  invoiceId: string
  unitId: string
  zohoSessionId: string
  amount: number
  status: ZohoSessionStatus
}

export type ZohoPaymentSessionCreationAttributes = Optional<
  ZohoPaymentSessionAttributes,
  'id' | 'status' | 'createdBy' | 'updatedBy' | 'createdAt' | 'updatedAt'
>

export class ZohoPaymentSession
  extends BaseModel<ZohoPaymentSessionAttributes, ZohoPaymentSessionCreationAttributes>
  implements ZohoPaymentSessionAttributes
{
  declare invoiceId: string
  declare unitId: string
  declare zohoSessionId: string
  declare amount: number
  declare status: ZohoSessionStatus
}

ZohoPaymentSession.init(
  {
    ...baseModelColumns,
    invoiceId: { type: DataTypes.UUID, allowNull: false, comment: 'FK -> invoices.id' },
    unitId: { type: DataTypes.UUID, allowNull: false },
    zohoSessionId: { type: DataTypes.STRING(64), allowNull: false, unique: true },
    amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    status: {
      type: DataTypes.ENUM(...Object.values(ZohoSessionStatus)),
      allowNull: false,
      defaultValue: ZohoSessionStatus.CREATED,
    },
  },
  {
    sequelize,
    tableName: 'zoho_payment_sessions',
    timestamps: true,
    indexes: [{ fields: ['invoiceId'] }, { fields: ['unitId', 'status'] }],
  },
)
