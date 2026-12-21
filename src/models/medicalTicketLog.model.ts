import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'
import { MedicalTicketAction } from '../enums/medicalTicket.enum.js'

/** One step in a medical ticket's timeline (who did what, and the status it moved between). */
export interface MedicalTicketLogAttributes extends BaseAttributes {
  ticketId: string
  action: MedicalTicketAction
  fromStatus: string | null
  toStatus: string | null
  performedByUserId: string | null
  performedByName: string | null
  comment: string | null
}

export type MedicalTicketLogCreationAttributes = Optional<
  MedicalTicketLogAttributes,
  | 'id'
  | 'fromStatus'
  | 'toStatus'
  | 'performedByUserId'
  | 'performedByName'
  | 'comment'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

export class MedicalTicketLog
  extends BaseModel<MedicalTicketLogAttributes, MedicalTicketLogCreationAttributes>
  implements MedicalTicketLogAttributes
{
  declare ticketId: string
  declare action: MedicalTicketAction
  declare fromStatus: string | null
  declare toStatus: string | null
  declare performedByUserId: string | null
  declare performedByName: string | null
  declare comment: string | null
}

MedicalTicketLog.init(
  {
    ...baseModelColumns,
    ticketId: { type: DataTypes.UUID, allowNull: false },
    action: { type: DataTypes.ENUM(...Object.values(MedicalTicketAction)), allowNull: false },
    fromStatus: { type: DataTypes.STRING(20), allowNull: true },
    toStatus: { type: DataTypes.STRING(20), allowNull: true },
    performedByUserId: { type: DataTypes.UUID, allowNull: true },
    performedByName: { type: DataTypes.STRING(160), allowNull: true },
    comment: { type: DataTypes.TEXT, allowNull: true },
  },
  {
    sequelize,
    tableName: 'medical_ticket_logs',
    timestamps: true,
    indexes: [{ fields: ['ticketId', 'createdAt'], name: 'medical_ticket_logs_ticket_idx' }],
  },
)

export default MedicalTicketLog
