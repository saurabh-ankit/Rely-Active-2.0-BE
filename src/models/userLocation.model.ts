import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

export interface UserLocationAttributes extends BaseAttributes {
  userId: string
  locId: string
  roleId?: string | null
  /**
   * Name an Operational Staff or Admin role is shown by: its designation's name (kept in step with
   * designations.name); null = the role's own name.
   */
  roleName?: string | null
  /**
   * An Admin role's department name: the name of its designation's department (Admin rows have no
   * departmentId, so no workflow). Older rows may hold free text.
   */
  departmentLabel?: string | null
  /** The role's designation (job title) in its department. Required for Operational Staff and Admin. */
  designationId?: string | null
  /** Who the person reports to at this property (the same on all their rows here). */
  reportingToId?: string | null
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
  | 'designationId'
  | 'reportingToId'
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
import type { Designation } from './designation.model.js'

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
  declare designationId: string | null
  declare reportingToId: string | null
  declare assignedBy: string | null
  declare isActive: boolean
  declare isDeleted: boolean

  declare role?: Role | null
  declare user?: User | null
  declare property?: Property | null
  declare department?: Department | null
  declare jobCategory?: JobCategory | null
  declare designation?: Designation | null
  declare reportingTo?: User | null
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
    designationId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    reportingToId: {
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
