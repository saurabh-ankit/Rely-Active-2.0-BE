import { DataTypes } from 'sequelize'
import sequelize from '../config/db/index.js'
import { CommissionType, VendorSettlementCycle, VendorSettlementStatus } from '../enums/serviceBilling.enum.js'
import {
  type BaseAttributes,
  BaseModel,
  baseModelColumns,
  type Creation,
  money,
  oneOf,
  optionalMoney,
} from './base.model.js'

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
