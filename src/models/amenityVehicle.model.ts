import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

export interface AmenityVehicleAttributes extends BaseAttributes {
  propertyAmenityId: string
  driverUserId: string | null
  name: string
  vehicleNumber: string
  seatCapacity: number
  isActive: boolean
  isDeleted: boolean
}

export type AmenityVehicleCreationAttributes = Optional<
  AmenityVehicleAttributes,
  'id' | 'driverUserId' | 'isActive' | 'isDeleted' | 'createdBy' | 'updatedBy' | 'createdAt' | 'updatedAt'
>

export class AmenityVehicle
  extends BaseModel<AmenityVehicleAttributes, AmenityVehicleCreationAttributes>
  implements AmenityVehicleAttributes
{
  declare propertyAmenityId: string
  declare driverUserId: string | null
  declare name: string
  declare vehicleNumber: string
  declare seatCapacity: number
  declare isActive: boolean
  declare isDeleted: boolean
}

AmenityVehicle.init(
  {
    ...baseModelColumns,
    propertyAmenityId: {
      type: DataTypes.UUID,
      allowNull: false,
    },
    driverUserId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    name: {
      type: DataTypes.STRING(120),
      allowNull: false,
    },
    vehicleNumber: {
      type: DataTypes.STRING(50),
      allowNull: false,
    },
    seatCapacity: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 1,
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
    tableName: 'amenity_vehicles',
    timestamps: true,
    indexes: [
      {
        fields: ['propertyAmenityId', 'vehicleNumber'],
        unique: true,
        name: 'amenity_vehicles_property_number_unique',
      },
      { fields: ['propertyAmenityId', 'isDeleted'], name: 'amenity_vehicles_property_idx' },
      { fields: ['driverUserId'], name: 'amenity_vehicles_driver_idx' },
    ],
  },
)

export default AmenityVehicle
