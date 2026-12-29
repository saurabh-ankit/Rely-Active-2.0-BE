import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'
import {
  MedicalEmergencyType,
  MedicalTicketAssigneeRole,
  MedicalTicketRating,
  MedicalTicketStatus,
} from '../enums/medicalTicket.enum.js'
import type { MedicalTicketLog } from './medicalTicketLog.model.js'
import type { PropertyUnit } from './propertyUnit.model.js'
import type { Resident } from './resident.model.js'
import type { ResidentFamilyMember } from './residentFamilyMember.model.js'
import type { User } from './user.model.js'

/** Photos and voice note the resident attached (S3 URLs). */
export interface MedicalTicketAttachments {
  /** What the resident sent */
  photos?: string[]
  audio?: string | null
  /** What the doctor or nurse added when closing, next to resolutionNotes */
  resolution?: { photos?: string[]; audio?: string | null } | null
}

export interface MedicalTicketAttributes extends BaseAttributes {
  ticketNumber: string
  locId: string
  unitId: string | null
  residentId: string
  familyMemberId: string | null
  /** Who pressed the button: the resident, a family member or a guardian (display name). */
  raisedByName: string | null
  emergencyType: MedicalEmergencyType
  description: string | null
  attachments: MedicalTicketAttachments | null
  status: MedicalTicketStatus
  assignedToUserId: string | null
  assignedRole: MedicalTicketAssigneeRole | null
  assignedAt: Date | null
  assignedByUserId: string | null
  assignmentInstruction: string | null
  acknowledgedAt: Date | null
  workStartedAt: Date | null
  closedAt: Date | null
  closedByUserId: string | null
  resolutionNotes: string | null
  cancelledAt: Date | null
  cancelledByUserId: string | null
  cancelledByName: string | null
  cancelReason: string | null
  /** Last "still waiting" reminder (unassigned, or assigned but not seen). */
  lastReminderAt: Date | null
  feedbackRating: MedicalTicketRating | null
  feedbackComment: string | null
  feedbackAt: Date | null
}

export type MedicalTicketCreationAttributes = Optional<
  MedicalTicketAttributes,
  | 'id'
  | 'unitId'
  | 'familyMemberId'
  | 'raisedByName'
  | 'description'
  | 'attachments'
  | 'status'
  | 'assignedToUserId'
  | 'assignedRole'
  | 'assignedAt'
  | 'assignedByUserId'
  | 'assignmentInstruction'
  | 'acknowledgedAt'
  | 'workStartedAt'
  | 'closedAt'
  | 'closedByUserId'
  | 'resolutionNotes'
  | 'cancelledAt'
  | 'cancelledByUserId'
  | 'cancelledByName'
  | 'cancelReason'
  | 'lastReminderAt'
  | 'feedbackRating'
  | 'feedbackComment'
  | 'feedbackAt'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

export class MedicalTicket
  extends BaseModel<MedicalTicketAttributes, MedicalTicketCreationAttributes>
  implements MedicalTicketAttributes
{
  declare ticketNumber: string
  declare locId: string
  declare unitId: string | null
  declare residentId: string
  declare familyMemberId: string | null
  declare raisedByName: string | null
  declare emergencyType: MedicalEmergencyType
  declare description: string | null
  declare attachments: MedicalTicketAttachments | null
  declare status: MedicalTicketStatus
  declare assignedToUserId: string | null
  declare assignedRole: MedicalTicketAssigneeRole | null
  declare assignedAt: Date | null
  declare assignedByUserId: string | null
  declare assignmentInstruction: string | null
  declare acknowledgedAt: Date | null
  declare workStartedAt: Date | null
  declare closedAt: Date | null
  declare closedByUserId: string | null
  declare resolutionNotes: string | null
  declare cancelledAt: Date | null
  declare cancelledByUserId: string | null
  declare cancelledByName: string | null
  declare cancelReason: string | null
  declare lastReminderAt: Date | null
  declare feedbackRating: MedicalTicketRating | null
  declare feedbackComment: string | null
  declare feedbackAt: Date | null

  declare resident?: Resident | null
  declare familyMember?: ResidentFamilyMember | null
  declare unit?: PropertyUnit | null
  declare assignee?: User | null
  declare logs?: MedicalTicketLog[]
}

MedicalTicket.init(
  {
    ...baseModelColumns,
    ticketNumber: { type: DataTypes.STRING(20), allowNull: false, unique: 'medical_tickets_number_unique' },
    locId: { type: DataTypes.UUID, allowNull: false },
    unitId: { type: DataTypes.UUID, allowNull: true },
    residentId: { type: DataTypes.UUID, allowNull: false },
    familyMemberId: { type: DataTypes.UUID, allowNull: true },
    raisedByName: { type: DataTypes.STRING(160), allowNull: true },
    emergencyType: { type: DataTypes.ENUM(...Object.values(MedicalEmergencyType)), allowNull: false },
    description: { type: DataTypes.TEXT, allowNull: true },
    attachments: { type: DataTypes.JSON, allowNull: true },
    status: {
      type: DataTypes.ENUM(...Object.values(MedicalTicketStatus)),
      allowNull: false,
      defaultValue: MedicalTicketStatus.OPEN,
    },
    assignedToUserId: { type: DataTypes.UUID, allowNull: true },
    assignedRole: { type: DataTypes.ENUM(...Object.values(MedicalTicketAssigneeRole)), allowNull: true },
    assignedAt: { type: DataTypes.DATE, allowNull: true },
    assignedByUserId: { type: DataTypes.UUID, allowNull: true },
    assignmentInstruction: { type: DataTypes.TEXT, allowNull: true },
    acknowledgedAt: { type: DataTypes.DATE, allowNull: true },
    workStartedAt: { type: DataTypes.DATE, allowNull: true },
    closedAt: { type: DataTypes.DATE, allowNull: true },
    closedByUserId: { type: DataTypes.UUID, allowNull: true },
    resolutionNotes: { type: DataTypes.TEXT, allowNull: true },
    cancelledAt: { type: DataTypes.DATE, allowNull: true },
    cancelledByUserId: { type: DataTypes.UUID, allowNull: true },
    cancelledByName: { type: DataTypes.STRING(160), allowNull: true },
    cancelReason: { type: DataTypes.STRING(500), allowNull: true },
    lastReminderAt: { type: DataTypes.DATE, allowNull: true },
    feedbackRating: { type: DataTypes.ENUM(...Object.values(MedicalTicketRating)), allowNull: true },
    feedbackComment: { type: DataTypes.TEXT, allowNull: true },
    feedbackAt: { type: DataTypes.DATE, allowNull: true },
  },
  {
    sequelize,
    tableName: 'medical_tickets',
    timestamps: true,
    indexes: [
      { fields: ['locId', 'status', 'createdAt'], name: 'medical_tickets_location_status_idx' },
      { fields: ['residentId', 'createdAt'], name: 'medical_tickets_resident_idx' },
      { fields: ['assignedToUserId', 'status'], name: 'medical_tickets_assignee_idx' },
    ],
  },
)

export default MedicalTicket
