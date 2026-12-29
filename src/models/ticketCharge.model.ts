import { DataTypes } from 'sequelize'
import sequelize from '../config/db/index.js'
import { ServicePayer, TicketChargeStatus, TicketChargeType } from '../enums/serviceBilling.enum.js'
import { type BaseAttributes, BaseModel, baseModelColumns, type Creation, money, oneOf } from './base.model.js'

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
