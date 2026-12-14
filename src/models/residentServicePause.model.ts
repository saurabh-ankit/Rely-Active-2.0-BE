import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { PausableServiceType, ServicePauseStatus } from '../enums/residentServicePause.enum.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'
import type { Resident } from './resident.model.js'
import type { User } from './user.model.js'

export interface ResidentServicePauseAttributes extends BaseAttributes {
  residentId: string
  familyMemberId?: string | null
  locationId: string
  serviceType: PausableServiceType
  sourceId: string
  sourceLabel: string
  /** Medication / insulin only: the one time of day that is paused. Null = the whole item. */
  timeOfDay?: string | null
  status: ServicePauseStatus
  reason?: string | null
  expectedResumeDate?: string | null
  pausedAt: Date
  pausedBy?: string | null
  resumedAt?: Date | null
  resumedBy?: string | null
  /** The resident exit that paused this service, if it was paused by marking them out. */
  inOutId?: string | null
}

export type ResidentServicePauseCreationAttributes = Optional<
  ResidentServicePauseAttributes,
  | 'id'
  | 'familyMemberId'
  | 'timeOfDay'
  | 'status'
  | 'reason'
  | 'expectedResumeDate'
  | 'pausedAt'
  | 'pausedBy'
  | 'resumedAt'
  | 'resumedBy'
  | 'inOutId'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

/** A paused resident service (one row per item). Closed by resuming; the row stays as history. */
export class ResidentServicePause
  extends BaseModel<ResidentServicePauseAttributes, ResidentServicePauseCreationAttributes>
  implements ResidentServicePauseAttributes
{
  declare residentId: string
  declare familyMemberId: string | null
  declare locationId: string
  declare serviceType: PausableServiceType
  declare sourceId: string
  declare sourceLabel: string
  declare timeOfDay: string | null
  declare status: ServicePauseStatus
  declare reason: string | null
  declare expectedResumeDate: string | null
  declare pausedAt: Date
  declare pausedBy: string | null
  declare resumedAt: Date | null
  declare resumedBy: string | null
  declare inOutId: string | null

  declare resident?: Resident
  declare pausedByUser?: User
  declare resumedByUser?: User
}

ResidentServicePause.init(
  {
    ...baseModelColumns,
    residentId: { type: DataTypes.UUID, allowNull: false, comment: 'FK -> residents.id' },
    familyMemberId: { type: DataTypes.UUID, allowNull: true },
    locationId: { type: DataTypes.UUID, allowNull: false, comment: 'FK -> properties.id' },
    serviceType: { type: DataTypes.ENUM(...Object.values(PausableServiceType)), allowNull: false },
    sourceId: { type: DataTypes.UUID, allowNull: false, comment: 'Id of the paused row in its own table' },
    sourceLabel: { type: DataTypes.STRING(255), allowNull: false },
    timeOfDay: {
      type: DataTypes.STRING(16),
      allowNull: true,
      comment: 'Paused time of a medication; null = whole item',
    },
    status: {
      type: DataTypes.ENUM(...Object.values(ServicePauseStatus)),
      allowNull: false,
      defaultValue: ServicePauseStatus.PAUSED,
    },
    reason: { type: DataTypes.TEXT, allowNull: true },
    expectedResumeDate: { type: DataTypes.DATEONLY, allowNull: true },
    pausedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    pausedBy: { type: DataTypes.UUID, allowNull: true },
    resumedAt: { type: DataTypes.DATE, allowNull: true },
    resumedBy: { type: DataTypes.UUID, allowNull: true },
    inOutId: { type: DataTypes.UUID, allowNull: true, comment: 'FK -> resident_in_out_logs.id' },
  },
  { sequelize, tableName: 'resident_service_pauses', timestamps: true },
)
