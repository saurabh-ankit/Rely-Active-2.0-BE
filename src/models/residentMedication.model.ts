import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'
import type { Resident } from './resident.model.js'
import type { InventoryItem } from './inventoryItem.model.js'
import type { DoctorAppointment } from './doctorAppointment.model.js'
import type { User } from './user.model.js'
import type { MedicationMealTiming, MedicationRoute } from '../enums/medication.enum.js'

export type MedicationTimeOfDay = 'morning' | 'afternoon' | 'evening' | 'night'

export interface MedicationTiming {
  timeOfDay: MedicationTimeOfDay
  selected: boolean
  time: string
  dose: number
  route: MedicationRoute
  mealTiming: MedicationMealTiming
}

export interface ResidentMedicationAttributes extends BaseAttributes {
  residentId: string
  /** Family member the record is about; null = the resident themselves. */
  familyMemberId?: string | null
  locationId: string
  appointmentId?: string | null
  inventoryItemId: string
  medicineName: string
  startDate: string
  endDate?: string | null
  isUntilDischarge: boolean
  timings: MedicationTiming[]
  note?: string | null
  isActive?: boolean
  isDeleted?: boolean
}

export type ResidentMedicationCreationAttributes = Optional<
  ResidentMedicationAttributes,
  | 'id'
  | 'appointmentId'
  | 'endDate'
  | 'note'
  | 'isActive'
  | 'isDeleted'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

export class ResidentMedication
  extends BaseModel<ResidentMedicationAttributes, ResidentMedicationCreationAttributes>
  implements ResidentMedicationAttributes
{
  declare residentId: string
  declare familyMemberId: string | null
  declare locationId: string
  declare appointmentId: string | null
  declare inventoryItemId: string
  declare medicineName: string
  declare startDate: string
  declare endDate: string | null
  declare isUntilDischarge: boolean
  declare timings: MedicationTiming[]
  declare note: string | null
  declare isActive: boolean
  declare isDeleted: boolean

  declare resident?: Resident
  declare inventoryItem?: InventoryItem
  declare appointment?: DoctorAppointment
  declare creator?: User
}

ResidentMedication.init(
  {
    ...baseModelColumns,
    residentId: {
      type: DataTypes.UUID,
      allowNull: false,
      comment: 'FK -> residents.id',
    },
    familyMemberId: {
      type: DataTypes.UUID,
      allowNull: true,
      comment: 'FK -> resident_family_members.id; null = the resident themselves',
    },
    locationId: {
      type: DataTypes.UUID,
      allowNull: false,
      comment: 'FK -> properties.id',
    },
    appointmentId: {
      type: DataTypes.UUID,
      allowNull: true,
      comment: 'FK -> doctor_appointments.id (optional visit context)',
    },
    inventoryItemId: {
      type: DataTypes.UUID,
      allowNull: false,
      comment: 'FK -> inventory_items.id',
    },
    medicineName: {
      type: DataTypes.STRING(255),
      allowNull: false,
    },
    startDate: {
      type: DataTypes.DATEONLY,
      allowNull: false,
    },
    endDate: {
      type: DataTypes.DATEONLY,
      allowNull: true,
    },
    isUntilDischarge: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    timings: {
      type: DataTypes.JSON,
      allowNull: false,
      defaultValue: [],
    },
    note: {
      type: DataTypes.TEXT,
      allowNull: true,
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
    tableName: 'resident_medications',
    timestamps: true,
    indexes: [
      { fields: ['residentId'], name: 'idx_resident_medications_resident' },
      { fields: ['locationId'], name: 'idx_resident_medications_location' },
      { fields: ['inventoryItemId'], name: 'idx_resident_medications_item' },
    ],
  },
)

export default ResidentMedication
