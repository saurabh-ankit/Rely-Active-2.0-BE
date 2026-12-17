import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

export interface PlatformSwitchTokenAttributes extends BaseAttributes {
  tokenHash: string
  userId: string
  expiresAt: Date
}

export type PlatformSwitchTokenCreationAttributes = Optional<
  PlatformSwitchTokenAttributes,
  'id' | 'createdBy' | 'updatedBy' | 'createdAt' | 'updatedAt'
>

export class PlatformSwitchToken
  extends BaseModel<PlatformSwitchTokenAttributes, PlatformSwitchTokenCreationAttributes>
  implements PlatformSwitchTokenAttributes
{
  declare tokenHash: string
  declare userId: string
  declare expiresAt: Date
}

PlatformSwitchToken.init(
  {
    ...baseModelColumns,
    tokenHash: {
      type: DataTypes.STRING(64),
      allowNull: false,
      unique: true,
    },
    userId: {
      type: DataTypes.UUID,
      allowNull: false,
    },
    expiresAt: {
      type: DataTypes.DATE,
      allowNull: false,
    },
  },
  {
    sequelize,
    tableName: 'platform_switch_tokens',
    modelName: 'PlatformSwitchToken',
    timestamps: true,
    indexes: [{ fields: ['expiresAt'] }, { fields: ['userId'] }],
  },
)
