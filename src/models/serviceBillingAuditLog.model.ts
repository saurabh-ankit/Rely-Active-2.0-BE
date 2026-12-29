import { DataTypes } from 'sequelize'
import sequelize from '../config/db/index.js'
import { ServiceBillingAuditAction, ServiceBillingAuditEntity } from '../enums/serviceBilling.enum.js'
import { type BaseAttributes, BaseModel, baseModelColumns, type Creation } from './base.model.js'

/** One changed field of a rule, charge or settlement. Rows are only ever added. */
export interface ServiceBillingAuditLogAttributes extends BaseAttributes {
  locationId: string
  /** Shared by every field changed in one save. */
  changeId: string
  entityType: ServiceBillingAuditEntity
  entityId: string
  /** What it was called at the time. */
  entityLabel: string
  ticketId: string | null
  action: ServiceBillingAuditAction
  field: string
  oldValue: string | null
  newValue: string | null
  reason: string | null
  performedByName: string
}

export class ServiceBillingAuditLog
  extends BaseModel<
    ServiceBillingAuditLogAttributes,
    Creation<
      ServiceBillingAuditLogAttributes,
      'locationId' | 'changeId' | 'entityType' | 'entityId' | 'entityLabel' | 'action' | 'field' | 'performedByName'
    >
  >
  implements ServiceBillingAuditLogAttributes
{
  declare locationId: string
  declare changeId: string
  declare entityType: ServiceBillingAuditEntity
  declare entityId: string
  declare entityLabel: string
  declare ticketId: string | null
  declare action: ServiceBillingAuditAction
  declare field: string
  declare oldValue: string | null
  declare newValue: string | null
  declare reason: string | null
  declare performedByName: string
}

ServiceBillingAuditLog.init(
  {
    ...baseModelColumns,
    locationId: { type: DataTypes.UUID, allowNull: false },
    changeId: { type: DataTypes.UUID, allowNull: false },
    entityType: { type: DataTypes.ENUM(...Object.values(ServiceBillingAuditEntity)), allowNull: false },
    entityId: { type: DataTypes.UUID, allowNull: false },
    entityLabel: { type: DataTypes.STRING(255), allowNull: false },
    ticketId: { type: DataTypes.UUID, allowNull: true },
    action: { type: DataTypes.ENUM(...Object.values(ServiceBillingAuditAction)), allowNull: false },
    field: { type: DataTypes.STRING(64), allowNull: false },
    oldValue: { type: DataTypes.STRING(500), allowNull: true },
    newValue: { type: DataTypes.STRING(500), allowNull: true },
    reason: { type: DataTypes.STRING(500), allowNull: true },
    performedByName: { type: DataTypes.STRING(255), allowNull: false },
  },
  { sequelize, tableName: 'service_billing_audit_logs', timestamps: true },
)
