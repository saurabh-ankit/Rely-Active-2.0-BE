import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

export interface DepartmentBudgetAttributes extends BaseAttributes {
  departmentId: string
  locationId: string
  /** The largest single expense that needs no approval; null = no limit. */
  expenseLimit: number | string | null
  /** Money left for the department at this property (can go below 0 once an over-budget expense is approved). */
  availableAmount: number | string
  isActive: boolean
}

export type DepartmentBudgetCreationAttributes = Optional<
  DepartmentBudgetAttributes,
  'id' | 'expenseLimit' | 'availableAmount' | 'isActive' | 'createdBy' | 'updatedBy' | 'createdAt' | 'updatedAt'
>

/** What one department may spend at one property. A department without a row is not checked. */
export class DepartmentBudget
  extends BaseModel<DepartmentBudgetAttributes, DepartmentBudgetCreationAttributes>
  implements DepartmentBudgetAttributes
{
  declare departmentId: string
  declare locationId: string
  declare expenseLimit: number | string | null
  declare availableAmount: number | string
  declare isActive: boolean
}

DepartmentBudget.init(
  {
    ...baseModelColumns,
    departmentId: { type: DataTypes.UUID, allowNull: false },
    locationId: { type: DataTypes.UUID, allowNull: false },
    expenseLimit: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
    availableAmount: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
    isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  },
  { sequelize, tableName: 'department_budgets', timestamps: true },
)

export default DepartmentBudget
