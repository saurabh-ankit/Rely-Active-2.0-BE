import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'
import { CareLevel, Gender, OwnershipType, ResidentStatus, ResidentType, TenureType } from '../enums/resident.enum.js'

import type { PropertyUnit } from './propertyUnit.model.js'
import type { ResidentFamilyMember } from './residentFamilyMember.model.js'
import type { FnbResidentPackage } from './fnbResidentPackage.model.js'
import type { Property } from './property.model.js'
import type { PackageSubscription } from './packageSubscription.model.js'
import type { AdditionalTaskCharge } from './additionalTaskCharge.model.js'
import type { Package } from './package.model.js'
import type { CareTaskAssignment } from './careTaskAssignment.model.js'

export interface ResidentAttributes extends BaseAttributes {
  unitId: string
  locId: string
  companyId?: string | null
  carePackageId?: string | null
  residentType: ResidentType
  tenureType?: TenureType | null
  ownershipType?: OwnershipType | null
  isResiding: boolean
  firstName: string
  lastName?: string | null
  gender?: Gender | null
  dob?: Date | string | null
  username?: string | null
  passwordHash?: string | null
  email?: string | null
  phone?: string | null
  emergencyContact?: string | null
  bloodGroup?: string | null
  photoUrl?: string | null
  moveInDate?: Date | string | null
  moveOutDate?: Date | string | null
  contractEndDate?: Date | string | null
  rentAmount?: number | null
  payRentToCompany?: boolean
  careLevel?: CareLevel | null
  status: ResidentStatus
  /** True from the moment a hospitalization note is submitted until the resident returns. */
  isHospitalized?: boolean
  /** True once a doctor has confirmed their MCCD. */
  isDeceased?: boolean
  isActive?: boolean
  isDeleted?: boolean
}

export type ResidentCreationAttributes = Optional<
  ResidentAttributes,
  | 'id'
  | 'companyId'
  | 'carePackageId'
  | 'tenureType'
  | 'ownershipType'
  | 'isResiding'
  | 'lastName'
  | 'gender'
  | 'dob'
  | 'username'
  | 'passwordHash'
  | 'email'
  | 'phone'
  | 'emergencyContact'
  | 'bloodGroup'
  | 'photoUrl'
  | 'moveInDate'
  | 'moveOutDate'
  | 'contractEndDate'
  | 'rentAmount'
  | 'payRentToCompany'
  | 'careLevel'
  | 'status'
  | 'isHospitalized'
  | 'isDeceased'
  | 'isActive'
  | 'isDeleted'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

export class Resident extends BaseModel<ResidentAttributes, ResidentCreationAttributes> implements ResidentAttributes {
  declare unitId: string
  declare locId: string
  declare companyId: string | null
  declare carePackageId: string | null
  declare unit?: PropertyUnit
  declare property?: Property
  declare familyMembers?: ResidentFamilyMember[]
  declare fnbPackages?: FnbResidentPackage[]
  declare packageSubscriptions?: PackageSubscription[]
  declare additionalTaskCharges?: AdditionalTaskCharge[]
  declare carePackage?: Package
  declare careTaskAssignments?: CareTaskAssignment[]
  declare residentType: ResidentType
  declare tenureType: TenureType | null
  declare ownershipType: OwnershipType | null
  declare isResiding: boolean
  declare firstName: string
  declare lastName: string | null
  declare gender: Gender | null
  declare dob: Date | string | null
  declare username: string | null
  declare passwordHash: string | null
  declare email: string | null
  declare phone: string | null
  declare emergencyContact: string | null
  declare bloodGroup: string | null
  declare photoUrl: string | null
  declare moveInDate: Date | string | null
  declare moveOutDate: Date | string | null
  declare contractEndDate: Date | string | null
  declare rentAmount: number | null
  declare payRentToCompany: boolean
  declare careLevel: CareLevel | null
  declare status: ResidentStatus
  declare isHospitalized: boolean
  declare isDeceased: boolean
  declare isActive: boolean
  declare isDeleted: boolean
}

Resident.init(
  {
    ...baseModelColumns,
    unitId: {
      type: DataTypes.UUID,
      allowNull: false,
      comment: 'FK -> property_units.id',
    },
    locId: {
      type: DataTypes.UUID,
      allowNull: false,
      comment: 'FK -> properties.id (Property Location)',
    },
    companyId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    carePackageId: {
      type: DataTypes.UUID,
      allowNull: true,
      comment: 'FK -> packages.id',
    },
    residentType: {
      type: DataTypes.ENUM('OWNER', 'TENANT'),
      allowNull: false,
    },
    tenureType: {
      type: DataTypes.ENUM('RTL', 'RENTAL', 'SHORT_STAY'),
      allowNull: true,
    },
    ownershipType: {
      type: DataTypes.ENUM('PRIMARY', 'CO_OWNER', 'DEPENDENT'),
      allowNull: true,
      defaultValue: 'PRIMARY',
    },
    isResiding: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    },
    firstName: {
      type: DataTypes.STRING(100),
      allowNull: false,
    },
    lastName: {
      type: DataTypes.STRING(100),
      allowNull: true,
    },
    gender: {
      type: DataTypes.ENUM('MALE', 'FEMALE', 'OTHER'),
      allowNull: true,
    },
    dob: {
      type: DataTypes.DATEONLY,
      allowNull: true,
    },
    username: {
      type: DataTypes.STRING(100),
      allowNull: true,
      unique: true,
    },
    passwordHash: {
      type: DataTypes.STRING(255),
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
    emergencyContact: {
      type: DataTypes.STRING(30),
      allowNull: true,
    },
    bloodGroup: {
      type: DataTypes.STRING(10),
      allowNull: true,
    },
    photoUrl: {
      type: DataTypes.TEXT('long'),
      allowNull: true,
    },
    moveInDate: {
      type: DataTypes.DATEONLY,
      allowNull: true,
    },
    moveOutDate: {
      type: DataTypes.DATEONLY,
      allowNull: true,
    },
    contractEndDate: {
      type: DataTypes.DATEONLY,
      allowNull: true,
    },
    rentAmount: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
    },
    payRentToCompany: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    careLevel: {
      type: DataTypes.ENUM('STABLE', 'MODERATE', 'CRITICAL'),
      allowNull: true,
      defaultValue: 'STABLE',
    },
    status: {
      type: DataTypes.ENUM('PENDING', 'ACTIVE', 'INACTIVE', 'MOVED_OUT'),
      allowNull: false,
      defaultValue: 'ACTIVE',
    },
    isHospitalized: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    isDeceased: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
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
    tableName: 'residents',
    timestamps: true,
  },
)

export default Resident
