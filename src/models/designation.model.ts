import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

/**
 * A designation (job title, e.g. "Driver" or "Accounts Manager") in a department. Company-wide like
 * departments. Every Operational Staff and Admin role holds one (user_locations.designationId).
 * Only Super Admins manage them, in Global Settings → Departments.
 */
export interface DesignationAttributes extends BaseAttributes {
  departmentId: string
  name: string
  sortOrder?: number
  isActive?: boolean
}

export type DesignationCreationAttributes = Optional<
  DesignationAttributes,
  'id' | 'sortOrder' | 'isActive' | 'createdBy' | 'updatedBy' | 'createdAt' | 'updatedAt'
>

export class Designation
  extends BaseModel<DesignationAttributes, DesignationCreationAttributes>
  implements DesignationAttributes
{
  declare departmentId: string
  declare name: string
  declare sortOrder: number
  declare isActive: boolean
}

Designation.init(
  {
    ...baseModelColumns,
    departmentId: {
      type: DataTypes.UUID,
      allowNull: false,
    },
    name: {
      type: DataTypes.STRING(100),
      allowNull: false,
    },
    sortOrder: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
    isActive: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    },
  },
  {
    sequelize,
    tableName: 'designations',
    timestamps: true,
  },
)

export default Designation
