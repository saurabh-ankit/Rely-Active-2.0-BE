import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

/** Where an expense came from (also the source of an approval request). */
export enum ExpenseSourceType {
  PETTY_CASH = 'PETTY_CASH',
  VENDOR_PAYMENT = 'VENDOR_PAYMENT',
  PO_PAYMENT = 'PO_PAYMENT',
  SERVICE_PAYMENT = 'SERVICE_PAYMENT',
  /** Paying an outsourced person for their tickets. */
  TICKET_PAYMENT = 'TICKET_PAYMENT',
}

export enum ExpenseApprovalStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
}

export enum ExpenseApprovalReason {
  /** The expense is more than the department's per-expense limit. */
  LIMIT_EXCEEDED = 'LIMIT_EXCEEDED',
  /** The expense is more than the department's available budget. */
  BUDGET_EXCEEDED = 'BUDGET_EXCEEDED',
}

export interface ExpenseApprovalRequestAttributes extends BaseAttributes {
  locationId: string
  departmentId: string
  sourceType: ExpenseSourceType
  amount: number | string
  reasons: ExpenseApprovalReason[]
  limitSnapshot: number | string | null
  availableSnapshot: number | string
  /** The validated input (and uploaded file URLs), replayed when the request is approved. */
  payload: Record<string, unknown>
  summary: string
  requestedBy: string
  /** The requester's Reports to; null = the property's Admins and Super Admins decide. */
  approverId: string | null
  status: ExpenseApprovalStatus
  decidedBy: string | null
  decidedAt: Date | null
  decisionNote: string | null
  resultEntityType: string | null
  resultEntityId: string | null
}

export type ExpenseApprovalRequestCreationAttributes = Optional<
  ExpenseApprovalRequestAttributes,
  | 'id'
  | 'limitSnapshot'
  | 'approverId'
  | 'status'
  | 'decidedBy'
  | 'decidedAt'
  | 'decisionNote'
  | 'resultEntityType'
  | 'resultEntityId'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

/** An expense held until the requester's Reports to approves or rejects it. */
export class ExpenseApprovalRequest
  extends BaseModel<ExpenseApprovalRequestAttributes, ExpenseApprovalRequestCreationAttributes>
  implements ExpenseApprovalRequestAttributes
{
  declare locationId: string
  declare departmentId: string
  declare sourceType: ExpenseSourceType
  declare amount: number | string
  declare reasons: ExpenseApprovalReason[]
  declare limitSnapshot: number | string | null
  declare availableSnapshot: number | string
  declare payload: Record<string, unknown>
  declare summary: string
  declare requestedBy: string
  declare approverId: string | null
  declare status: ExpenseApprovalStatus
  declare decidedBy: string | null
  declare decidedAt: Date | null
  declare decisionNote: string | null
  declare resultEntityType: string | null
  declare resultEntityId: string | null
}

ExpenseApprovalRequest.init(
  {
    ...baseModelColumns,
    locationId: { type: DataTypes.UUID, allowNull: false },
    departmentId: { type: DataTypes.UUID, allowNull: false },
    sourceType: { type: DataTypes.ENUM(...Object.values(ExpenseSourceType)), allowNull: false },
    amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
    reasons: { type: DataTypes.JSON, allowNull: false },
    limitSnapshot: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
    availableSnapshot: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
    payload: { type: DataTypes.JSON, allowNull: false },
    summary: { type: DataTypes.STRING(500), allowNull: false },
    requestedBy: { type: DataTypes.UUID, allowNull: false },
    approverId: { type: DataTypes.UUID, allowNull: true },
    status: {
      type: DataTypes.ENUM(...Object.values(ExpenseApprovalStatus)),
      allowNull: false,
      defaultValue: ExpenseApprovalStatus.PENDING,
    },
    decidedBy: { type: DataTypes.UUID, allowNull: true },
    decidedAt: { type: DataTypes.DATE, allowNull: true },
    decisionNote: { type: DataTypes.TEXT, allowNull: true },
    resultEntityType: { type: DataTypes.STRING(30), allowNull: true },
    resultEntityId: { type: DataTypes.CHAR(36), allowNull: true },
  },
  { sequelize, tableName: 'expense_approval_requests', timestamps: true },
)

export default ExpenseApprovalRequest
