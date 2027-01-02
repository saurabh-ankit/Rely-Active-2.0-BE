import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

export const AmenityBookingStatus = {
  BOOKED: 'BOOKED',
  CANCELLED: 'CANCELLED',
} as const

/** How an arrival was confirmed: scanning the booking's QR code, or typing its number. */
export const AmenityArrivalMethod = {
  QR: 'QR',
  MANUAL: 'MANUAL',
} as const

export type AmenityArrivalMethodType = (typeof AmenityArrivalMethod)[keyof typeof AmenityArrivalMethod]

export type AmenityBookingStatusType = (typeof AmenityBookingStatus)[keyof typeof AmenityBookingStatus]

export interface AmenitySlotBookingAttributes extends BaseAttributes {
  slotConfigId: string
  vehicleId?: string | null
  driverUserId?: string | null
  date: string
  /** Last date occupied (inclusive) for a multi-day or overnight booking; null = `date` only. */
  endDate?: string | null
  startMinutes: number
  /** Slot end, or check-out time for a stay. */
  endMinutes?: number | null
  /** Slots, days or nights booked, and the price of each when booked. */
  unitCount?: number | null
  unitPrice?: number | null
  /** The resident it was booked for; null when booked for a family member. */
  residentId: string | null
  /** The family member it was booked for; null when booked for the resident. Exactly one is set. */
  familyMemberId?: string | null
  status: AmenityBookingStatusType
  /** Number the resident reads out at the amenity, e.g. AMN-261216-4K7Q. */
  bookingRef?: string | null
  /** Secret in the booking's QR code. */
  qrToken?: string | null
  /** Set when Amenities Staff confirm the resident arrived (status stays BOOKED). */
  arrivedAt?: Date | null
  arrivedBy?: string | null
  arrivalMethod?: AmenityArrivalMethodType | null
  /** Transportation rides can be completed after they are started. */
  rideCompletedAt?: Date | null
  rideCompletedBy?: string | null
  /** The amenity's price when booked (null or 0 when free); billed on the flat's invoice. */
  chargeAmount?: number | null
  notes?: string | null
  isActive: boolean
  isDeleted: boolean
}

export type AmenitySlotBookingCreationAttributes = Optional<
  AmenitySlotBookingAttributes,
  | 'id'
  | 'endDate'
  | 'endMinutes'
  | 'unitCount'
  | 'unitPrice'
  | 'vehicleId'
  | 'driverUserId'
  | 'familyMemberId'
  | 'status'
  | 'bookingRef'
  | 'qrToken'
  | 'arrivedAt'
  | 'arrivedBy'
  | 'arrivalMethod'
  | 'rideCompletedAt'
  | 'rideCompletedBy'
  | 'chargeAmount'
  | 'notes'
  | 'isActive'
  | 'isDeleted'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

export class AmenitySlotBooking
  extends BaseModel<AmenitySlotBookingAttributes, AmenitySlotBookingCreationAttributes>
  implements AmenitySlotBookingAttributes
{
  declare slotConfigId: string
  declare vehicleId: string | null
  declare driverUserId: string | null
  declare date: string
  declare endDate: string | null
  declare startMinutes: number
  declare endMinutes: number | null
  declare unitCount: number | null
  declare unitPrice: number | null
  declare residentId: string | null
  declare familyMemberId: string | null
  declare status: AmenityBookingStatusType
  declare bookingRef: string | null
  declare qrToken: string | null
  declare arrivedAt: Date | null
  declare arrivedBy: string | null
  declare arrivalMethod: AmenityArrivalMethodType | null
  declare rideCompletedAt: Date | null
  declare rideCompletedBy: string | null
  declare chargeAmount: number | null
  declare notes: string | null
  declare isActive: boolean
  declare isDeleted: boolean
}

AmenitySlotBooking.init(
  {
    ...baseModelColumns,
    slotConfigId: {
      type: DataTypes.UUID,
      allowNull: false,
    },
    vehicleId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    driverUserId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    date: {
      type: DataTypes.DATEONLY,
      allowNull: false,
    },
    endDate: {
      type: DataTypes.DATEONLY,
      allowNull: true,
    },
    startMinutes: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    endMinutes: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    unitCount: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    unitPrice: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
    },
    residentId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    familyMemberId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    status: {
      type: DataTypes.ENUM(...Object.values(AmenityBookingStatus)),
      allowNull: false,
      defaultValue: AmenityBookingStatus.BOOKED,
    },
    bookingRef: {
      type: DataTypes.STRING(20),
      allowNull: true,
      unique: 'amenity_slot_bookings_booking_ref_unique',
    },
    qrToken: {
      type: DataTypes.STRING(64),
      allowNull: true,
      unique: 'amenity_slot_bookings_qr_token_unique',
    },
    arrivedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    arrivedBy: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    arrivalMethod: {
      type: DataTypes.ENUM(...Object.values(AmenityArrivalMethod)),
      allowNull: true,
    },
    rideCompletedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    rideCompletedBy: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    chargeAmount: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
    },
    notes: {
      type: DataTypes.STRING(500),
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
    tableName: 'amenity_slot_bookings',
    timestamps: true,
    indexes: [
      {
        fields: ['slotConfigId', 'date', 'startMinutes', 'status', 'isDeleted'],
        name: 'amenity_slot_bookings_lookup_idx',
      },
      { fields: ['vehicleId'], name: 'amenity_slot_bookings_vehicle_idx' },
      { fields: ['driverUserId'], name: 'amenity_slot_bookings_driver_idx' },
      { fields: ['rideCompletedAt'], name: 'amenity_slot_bookings_ride_completed_at_idx' },
      { fields: ['residentId', 'date', 'isDeleted'], name: 'amenity_slot_bookings_resident_idx' },
      { fields: ['familyMemberId', 'date', 'isDeleted'], name: 'amenity_slot_bookings_family_member_idx' },
    ],
  },
)

export default AmenitySlotBooking
