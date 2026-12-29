import { DataTypes } from 'sequelize'
import sequelize from '../config/db/index.js'
import { type BaseAttributes, baseModelColumns, type Creation } from './base.model.js'
import { BilledByTerms, type ServiceBillingTerms, termColumns } from './serviceBillingRule.model.js'

/** The billing rule as it applied to one ticket; later rule edits do not change it. */
export interface TicketBillingAttributes extends BaseAttributes, ServiceBillingTerms {
  ticketId: string
  ruleId: string | null
  /** Set once in-house or vendor is decided; the terms are fixed from then on. */
  finalizedAt: Date | null
}

export class TicketBilling
  extends BilledByTerms<TicketBillingAttributes, Creation<TicketBillingAttributes, 'ticketId'>>
  implements TicketBillingAttributes
{
  declare ticketId: string
  declare ruleId: string | null
  declare finalizedAt: Date | null
}

TicketBilling.init(
  {
    ...baseModelColumns,
    ticketId: { type: DataTypes.UUID, allowNull: false, unique: true },
    ruleId: { type: DataTypes.UUID, allowNull: true },
    finalizedAt: { type: DataTypes.DATE, allowNull: true },
    ...termColumns,
  },
  { sequelize, tableName: 'ticket_billing', timestamps: true },
)
