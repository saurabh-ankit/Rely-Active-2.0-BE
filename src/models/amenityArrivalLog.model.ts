import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'
import { AmenityArrivalMethod, type AmenityArrivalMethodType } from './amenitySlotBooking.model.js'

/** One arrival check by Amenities Staff: a booking looked up, marked arrived, or a refused attempt. */
export const AmenityArrivalAction = {
  VERIFIED: 'VERIFIED',
  ARRIVED: 'ARRIVED',
  REFUSED: 'REFUSED',
} as const

export type AmenityArrivalActionType = (typeof AmenityArrivalAction)[keyof typeof AmenityArrivalAction]

export interface AmenityArrivalLogAttributes extends BaseAttributes {
  bookingId: string | null
  propertyAmenityId: string | null
  locationId: string | null
  staffUserId: string
  action: AmenityArrivalActionType
  method: AmenityArrivalMethodType
  codeEntered: string | null
  reason: string | null
}

export type AmenityArrivalLogCreationAttributes = Optional<
  AmenityArrivalLogAttributes,
  | 'id'
  | 'bookingId'
  | 'propertyAmenityId'
  | 'locationId'
  | 'codeEntered'
  | 'reason'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

export class AmenityArrivalLog
  extends BaseModel<AmenityArrivalLogAttributes, AmenityArrivalLogCreationAttributes>
  implements AmenityArrivalLogAttributes
{
  declare bookingId: string | null
  declare propertyAmenityId: string | null
  declare locationId: string | null
  declare staffUserId: string
  declare action: AmenityArrivalActionType
  declare method: AmenityArrivalMethodType
  declare codeEntered: string | null
  declare reason: string | null
}

AmenityArrivalLog.init(
  {
    ...baseModelColumns,
    bookingId: { type: DataTypes.UUID, allowNull: true },
    propertyAmenityId: { type: DataTypes.UUID, allowNull: true },
    locationId: { type: DataTypes.UUID, allowNull: true },
    staffUserId: { type: DataTypes.UUID, allowNull: false },
    action: { type: DataTypes.ENUM(...Object.values(AmenityArrivalAction)), allowNull: false },
    method: { type: DataTypes.ENUM(...Object.values(AmenityArrivalMethod)), allowNull: false },
    codeEntered: { type: DataTypes.STRING(80), allowNull: true },
    reason: { type: DataTypes.STRING(40), allowNull: true },
  },
  {
    sequelize,
    tableName: 'amenity_arrival_logs',
    timestamps: true,
    indexes: [
      { fields: ['bookingId'], name: 'amenity_arrival_logs_booking_idx' },
      { fields: ['locationId', 'createdAt'], name: 'amenity_arrival_logs_location_idx' },
      { fields: ['staffUserId', 'createdAt'], name: 'amenity_arrival_logs_staff_idx' },
    ],
  },
)

export default AmenityArrivalLog
