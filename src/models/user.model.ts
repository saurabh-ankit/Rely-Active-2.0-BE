import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

export type UserStatus = 'PENDING' | 'ACTIVE' | 'INACTIVE' | 'BLOCKED'

export interface UserAttributes extends BaseAttributes {
  username?: string | null
  companyId?: string | null
  defaultLocationId?: string | null
  email?: string | null
  phone?: string | null
  passwordHash?: string | null
  status: UserStatus
  lastLogin?: Date | null
  isCrmUser?: boolean
  crmRole?: string | null
  crmReportingToId?: string | null
  sourceSystem?: string
  isActive?: boolean
  isDeleted?: boolean
}

export type UserCreationAttributes = Optional<
  UserAttributes,
  | 'id'
  | 'username'
  | 'companyId'
  | 'defaultLocationId'
  | 'email'
  | 'phone'
  | 'passwordHash'
  | 'status'
  | 'lastLogin'
  | 'isCrmUser'
  | 'crmRole'
  | 'crmReportingToId'
  | 'sourceSystem'
  | 'isActive'
  | 'isDeleted'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

import type { UserDetail } from './userDetail.model.js'
import type { UserLocation } from './userLocation.model.js'

export class User extends BaseModel<UserAttributes, UserCreationAttributes> implements UserAttributes {
  declare username: string | null
  declare companyId: string | null
  declare defaultLocationId: string | null
  declare email: string | null
  declare phone: string | null
  declare passwordHash: string | null
  declare status: UserStatus
  declare lastLogin: Date | null
  declare isCrmUser: boolean
  declare crmRole: string | null
  declare crmReportingToId: string | null
  declare sourceSystem: string
  declare isActive: boolean
  declare isDeleted: boolean
  declare profile?: UserDetail | null
  declare userLocations?: UserLocation[]
}

User.init(
  {
    ...baseModelColumns,
    username: {
      type: DataTypes.STRING(100),
      allowNull: true,
      unique: true,
    },
    companyId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    defaultLocationId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    email: {
      type: DataTypes.STRING(150),
      allowNull: true,
    },
    phone: {
      type: DataTypes.STRING(30),
      allowNull: true,
    },
    passwordHash: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
    status: {
      type: DataTypes.ENUM('PENDING', 'ACTIVE', 'INACTIVE', 'BLOCKED'),
      allowNull: false,
      defaultValue: 'ACTIVE',
    },
    lastLogin: {
      type: DataTypes.DATE,
      allowNull: true,
      comment: 'Timestamp of the most recent successful login',
    },
    isCrmUser: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    crmRole: {
      type: DataTypes.STRING(100),
      allowNull: true,
    },
    crmReportingToId: {
      type: DataTypes.STRING(36),
      allowNull: true,
    },
    sourceSystem: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: 'ACTIVE',
    },
    isActive: {
      type: DataTypes.BOOLEAN,
      defaultValue: true,
    },
    isDeleted: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
    },
  },
  {
    sequelize,
    tableName: 'users',
    timestamps: true,
  },
)

export default User
