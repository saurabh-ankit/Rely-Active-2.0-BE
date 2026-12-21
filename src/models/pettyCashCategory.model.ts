import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

/** A category a property books petty cash against (Department Budget & Expense → Petty Cash). */
export interface PettyCashCategoryAttributes extends BaseAttributes {
  locationId: string
  /** The department the category belongs to; null = general (any department). */
  departmentId?: string | null
  name: string
  /** Made from the Departments settings; not managed in the Categories popup. */
  isSystem?: boolean
  isActive: boolean
  isDeleted: boolean
}

export type PettyCashCategoryCreationAttributes = Optional<
  PettyCashCategoryAttributes,
  'id' | 'departmentId' | 'isSystem' | 'isActive' | 'isDeleted' | 'createdBy' | 'updatedBy' | 'createdAt' | 'updatedAt'
>

export class PettyCashCategory
  extends BaseModel<PettyCashCategoryAttributes, PettyCashCategoryCreationAttributes>
  implements PettyCashCategoryAttributes
{
  declare locationId: string
  declare departmentId: string | null
  declare name: string
  declare isSystem: boolean
  declare isActive: boolean
  declare isDeleted: boolean
}

PettyCashCategory.init(
  {
    ...baseModelColumns,
    locationId: { type: DataTypes.UUID, allowNull: false },
    departmentId: { type: DataTypes.UUID, allowNull: true },
    name: { type: DataTypes.STRING(100), allowNull: false },
    isSystem: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  },
  { sequelize, tableName: 'petty_cash_categories', timestamps: true },
)

export default PettyCashCategory
