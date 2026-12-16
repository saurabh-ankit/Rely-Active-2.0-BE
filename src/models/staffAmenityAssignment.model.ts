import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

/**
 * An amenity that one Amenities Staff role looks after: the role at one property (a user_locations
 * row) × an amenity of that property. Several staff can look after the same amenity.
 * Written only by services/staffAmenity.service (with the person's roles).
 */
export interface StaffAmenityAssignmentAttributes extends BaseAttributes {
  userId: string
  userLocationId: string
  /** The role's property (user_locations.locId). */
  locationId: string
  propertyAmenityId: string
}

export type StaffAmenityAssignmentCreationAttributes = Optional<
  StaffAmenityAssignmentAttributes,
  'id' | 'createdBy' | 'updatedBy' | 'createdAt' | 'updatedAt'
>

export class StaffAmenityAssignment
  extends BaseModel<StaffAmenityAssignmentAttributes, StaffAmenityAssignmentCreationAttributes>
  implements StaffAmenityAssignmentAttributes
{
  declare userId: string
  declare userLocationId: string
  declare locationId: string
  declare propertyAmenityId: string
}

StaffAmenityAssignment.init(
  {
    ...baseModelColumns,
    userId: { type: DataTypes.UUID, allowNull: false },
    userLocationId: { type: DataTypes.UUID, allowNull: false },
    locationId: { type: DataTypes.UUID, allowNull: false },
    propertyAmenityId: { type: DataTypes.UUID, allowNull: false },
  },
  {
    sequelize,
    tableName: 'staff_amenity_assignments',
    timestamps: true,
    indexes: [
      {
        fields: ['userLocationId', 'propertyAmenityId'],
        unique: true,
        name: 'staff_amenity_assignments_role_amenity_unique',
      },
      { fields: ['userId', 'locationId'], name: 'staff_amenity_assignments_user_location_idx' },
      { fields: ['propertyAmenityId'], name: 'staff_amenity_assignments_amenity_idx' },
    ],
  },
)

export default StaffAmenityAssignment
