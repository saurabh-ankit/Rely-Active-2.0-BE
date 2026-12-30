import { DataTypes } from 'sequelize'
import sequelize from '../config/db/index.js'
import { SettlementEntryType } from '../enums/serviceBilling.enum.js'
import { type BaseAttributes, BaseModel, baseModelColumns, type Creation, decimal } from './base.model.js'
import { PettyCashPaymentMode } from './pettyCash.model.js'

/** One movement of a ticket's vendor settlement; each has its own petty cash entry. */
export interface TicketSettlementEntryAttributes extends BaseAttributes {
  settlementId: string
  locationId: string
  type: SettlementEntryType
  /** Before GST. Negative on a RECOVERY when a correction on the resident's bill took money back off. */
  amount: number
  entryDate: Date
  paymentMode: PettyCashPaymentMode | null
  referenceNumber: string | null
  notes: string | null
  pettyCashId: string
  /** RECOVERY: the resident's payment it came from. A receipt is added back once per settlement. */
  receiptId: string | null
  /** A payment that was taken back. */
  isDeleted: boolean
  deletionReason: string | null
}

export class TicketSettlementEntry
  extends BaseModel<
    TicketSettlementEntryAttributes,
    Creation<
      TicketSettlementEntryAttributes,
      'settlementId' | 'locationId' | 'type' | 'amount' | 'entryDate' | 'pettyCashId'
    >
  >
  implements TicketSettlementEntryAttributes
{
  declare settlementId: string
  declare locationId: string
  declare type: SettlementEntryType
  declare amount: number
  declare entryDate: Date
  declare paymentMode: PettyCashPaymentMode | null
  declare referenceNumber: string | null
  declare notes: string | null
  declare pettyCashId: string
  declare receiptId: string | null
  declare isDeleted: boolean
  declare deletionReason: string | null
}

TicketSettlementEntry.init(
  {
    ...baseModelColumns,
    settlementId: { type: DataTypes.UUID, allowNull: false },
    locationId: { type: DataTypes.UUID, allowNull: false },
    type: { type: DataTypes.ENUM(...Object.values(SettlementEntryType)), allowNull: false },
    amount: decimal('amount', false, 12),
    entryDate: { type: DataTypes.DATE, allowNull: false },
    paymentMode: { type: DataTypes.ENUM(...Object.values(PettyCashPaymentMode)), allowNull: true },
    referenceNumber: { type: DataTypes.STRING(150), allowNull: true },
    notes: { type: DataTypes.STRING(1000), allowNull: true },
    pettyCashId: { type: DataTypes.UUID, allowNull: false },
    receiptId: { type: DataTypes.UUID, allowNull: true },
    isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    deletionReason: { type: DataTypes.STRING(500), allowNull: true },
  },
  { sequelize, tableName: 'ticket_settlement_entries', timestamps: true },
)
