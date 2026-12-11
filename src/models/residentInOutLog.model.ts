import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { ResidentInOutStatus } from '../enums/residentInOut.enum.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'
import type { User } from './user.model.js'

export interface ResidentInOutLogAttributes extends BaseAttributes {
  residentId: string
  familyMemberId?: string | null
  locationId: string
  status: ResidentInOutStatus
  outAt: Date
  outBy?: string | null
  outReason?: string | null
  expectedReturnDate?: string | null
  inAt?: Date | null
  inBy?: string | null
  inNote?: string | null
}

export type ResidentInOutLogCreationAttributes = Optional<
  ResidentInOutLogAttributes,
  | 'id'
  | 'familyMemberId'
  | 'status'
  | 'outAt'
  | 'outBy'
  | 'outReason'
  | 'expectedReturnDate'
  | 'inAt'
  | 'inBy'
  | 'inNote'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

/** One exit of a resident. Open while `status` is OUT; a resident with no open row is in. */
export class ResidentInOutLog
  extends BaseModel<ResidentInOutLogAttributes, ResidentInOutLogCreationAttributes>
  implements ResidentInOutLogAttributes
{
  declare residentId: string
  declare familyMemberId: string | null
  declare locationId: string
  declare status: ResidentInOutStatus
  declare outAt: Date
  declare outBy: string | null
  declare outReason: string | null
  declare expectedReturnDate: string | null
  declare inAt: Date | null
  declare inBy: string | null
  declare inNote: string | null

  declare outByUser?: User
  declare inByUser?: User
}

ResidentInOutLog.init(
  {
    ...baseModelColumns,
    residentId: { type: DataTypes.UUID, allowNull: false, comment: 'FK -> residents.id' },
    familyMemberId: { type: DataTypes.UUID, allowNull: true, comment: 'FK -> resident_family_members.id' },
    locationId: { type: DataTypes.UUID, allowNull: false, comment: 'FK -> properties.id' },
    status: {
      type: DataTypes.ENUM(...Object.values(ResidentInOutStatus)),
      allowNull: false,
      defaultValue: ResidentInOutStatus.OUT,
    },
    outAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    outBy: { type: DataTypes.UUID, allowNull: true },
    outReason: { type: DataTypes.TEXT, allowNull: true },
    expectedReturnDate: { type: DataTypes.DATEONLY, allowNull: true },
    inAt: { type: DataTypes.DATE, allowNull: true },
    inBy: { type: DataTypes.UUID, allowNull: true },
    inNote: { type: DataTypes.TEXT, allowNull: true },
  },
  { sequelize, tableName: 'resident_in_out_logs', timestamps: true },
)
