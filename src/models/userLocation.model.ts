import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

export interface UserLocationAttributes extends BaseAttributes {
  userId: string
  locId: string
  roleId?: string | null
  /** Custom name of an Operational Staff or Admin role (e.g. "Driver"); null = the role's own name. */
  roleName?: string | null
  /**
   * Name the role's department goes by: free text for an Admin (no departmentId), or the name of
   * an Operational Staff role's department (its departmentId is the workflow).
   */
  departmentLabel?: string | null
  companyId?: string | null
  departmentId?: string | null
  jobCategoryId?: string | null
  assignedBy?: string | null
  isActive?: boolean
  isDeleted?: boolean
}

export type UserLocationCreationAttributes = Optional<
  UserLocationAttributes,
  | 'id'
  | 'roleId'
  | 'roleName'
  | 'departmentLabel'
  | 'companyId'
  | 'departmentId'
  | 'jobCategoryId'
  | 'assignedBy'
  | 'isActive'
  | 'isDeleted'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

import type { Role } from './role.model.js'
import type { User } from './user.model.js'
import type { Property } from './property.model.js'
import type { Department } from './department.model.js'
import type { JobCategory } from './jobCategory.model.js'

export class UserLocation
  extends BaseModel<UserLocationAttributes, UserLocationCreationAttributes>
  implements UserLocationAttributes
{
  declare userId: string
  declare locId: string
  declare roleId: string | null
  declare roleName: string | null
  declare departmentLabel: string | null
  declare companyId: string | null
  declare departmentId: string | null
  declare jobCategoryId: string | null
  declare assignedBy: string | null
  declare isActive: boolean
  declare isDeleted: boolean

  declare role?: Role | null
  declare user?: User | null
  declare property?: Property | null
  declare department?: Department | null
  declare jobCategory?: JobCategory | null
}

UserLocation.init(
  {
    ...baseModelColumns,
    userId: {
      type: DataTypes.UUID,
      allowNull: false,
    },
    locId: {
      type: DataTypes.UUID,
      allowNull: false,
    },
    roleId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    roleName: {
      type: DataTypes.STRING(100),
      allowNull: true,
    },
    departmentLabel: {
      type: DataTypes.STRING(150),
      allowNull: true,
    },
    companyId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    departmentId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    jobCategoryId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    assignedBy: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    isActive: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    },
    isDeleted: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
  },
  {
    sequelize,
    tableName: 'user_locations',
    timestamps: true,
  },
)

export default UserLocation
