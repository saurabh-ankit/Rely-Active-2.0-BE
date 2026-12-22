import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'
import { PettyCashType } from './pettyCash.model.js'

export interface ResidentPettyCashAttributes extends BaseAttributes {
  residentId: string
  locationId: string
  /** Calendar date (YYYY-MM-DD). */
  date: string
  amount: number | string
  type: PettyCashType
  category: string
  description: string
  proofUrl: string | null
  isActive: boolean
  isDeleted: boolean
  deletedBy: string | null
  deletionReason: string | null
}

export type ResidentPettyCashCreationAttributes = Optional<
  ResidentPettyCashAttributes,
  | 'id'
  | 'proofUrl'
  | 'isActive'
  | 'isDeleted'
  | 'deletedBy'
  | 'deletionReason'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

/** One money-in or money-out entry of a resident's own petty cash. */
export class ResidentPettyCash
  extends BaseModel<ResidentPettyCashAttributes, ResidentPettyCashCreationAttributes>
  implements ResidentPettyCashAttributes
{
  declare residentId: string
  declare locationId: string
  declare date: string
  declare amount: number | string
  declare type: PettyCashType
  declare category: string
  declare description: string
  declare proofUrl: string | null
  declare isActive: boolean
  declare isDeleted: boolean
  declare deletedBy: string | null
  declare deletionReason: string | null
}

ResidentPettyCash.init(
  {
    ...baseModelColumns,
    residentId: { type: DataTypes.UUID, allowNull: false },
    locationId: { type: DataTypes.UUID, allowNull: false },
    date: { type: DataTypes.DATEONLY, allowNull: false },
    amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    type: { type: DataTypes.ENUM(...Object.values(PettyCashType)), allowNull: false },
    category: { type: DataTypes.STRING(100), allowNull: false },
    description: { type: DataTypes.TEXT, allowNull: false },
    proofUrl: { type: DataTypes.STRING(500), allowNull: true },
    isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    deletedBy: { type: DataTypes.CHAR(36), allowNull: true },
    deletionReason: { type: DataTypes.TEXT, allowNull: true },
  },
  { sequelize, tableName: 'resident_petty_cash', timestamps: true },
)

export default ResidentPettyCash
