import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

export interface DepartmentBudgetAttributes extends BaseAttributes {
  departmentId: string
  locationId: string
  /** The largest single expense that needs no approval; null = no limit. */
  expenseLimit: number | string | null
  isActive: boolean
}

export type DepartmentBudgetCreationAttributes = Optional<
  DepartmentBudgetAttributes,
  'id' | 'expenseLimit' | 'isActive' | 'createdBy' | 'updatedBy' | 'createdAt' | 'updatedAt'
>

/**
 * The spending rules of one department at one property: the largest single expense that needs no approval.
 * What it has available is its petty cash balance, worked out when needed. A department without a row is not checked.
 */
export class DepartmentBudget
  extends BaseModel<DepartmentBudgetAttributes, DepartmentBudgetCreationAttributes>
  implements DepartmentBudgetAttributes
{
  declare departmentId: string
  declare locationId: string
  declare expenseLimit: number | string | null
  declare isActive: boolean
}

DepartmentBudget.init(
  {
    ...baseModelColumns,
    departmentId: { type: DataTypes.UUID, allowNull: false },
    locationId: { type: DataTypes.UUID, allowNull: false },
    expenseLimit: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
    isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  },
  { sequelize, tableName: 'department_budgets', timestamps: true },
)

export default DepartmentBudget
