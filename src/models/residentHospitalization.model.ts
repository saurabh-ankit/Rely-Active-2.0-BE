import type { ResidentFamilyMember } from './residentFamilyMember.model.js'
import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { HospitalizationStatus } from '../enums/hospitalization.enum.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'
import type { ConsultantFileEntry } from './consultant.model.js'
import type { Resident } from './resident.model.js'
import type { User } from './user.model.js'
import type { ResidentHospitalizationCaregiver } from './residentHospitalizationCaregiver.model.js'

export interface ResidentHospitalizationAttributes extends BaseAttributes {
  residentId: string
  familyMemberId?: string | null
  locationId: string
  status: HospitalizationStatus
  isDoctorApprovalNeeded: boolean
  reasonForHospitalization?: string | null
  doctorSuggestedHospital?: string | null
  internalNotes?: string | null
  initiatingPhysicianName?: string | null
  hospitalName?: string | null
  hospitalContact?: string | null
  hospitalAddress?: string | null
  hospitalEmail?: string | null
  hospitalWebsite?: string | null
  emergencyHotline?: string | null
  ambulanceDirectLine?: string | null
  ambulanceMobile?: string | null
  ambulanceDriverName?: string | null
  ambulanceDriverPhone?: string | null
  ambulancePickupAddress?: string | null
  ambulanceNotes?: string | null
  timeRange: string
  includeVitals: boolean
  includeMedications: boolean
  includeDoctorNotes: boolean
  includeCriticalInfo: boolean
  includeLastHospitalization: boolean
  includeMedicalReports: boolean
  additionalNotes?: string | null
  documents: ConsultantFileEntry[]
  pdfUrl?: string | null
  dischargeDate?: string | null
  followUpDate?: string | null
  dischargingPhysicianSignatureDate?: string | null
  dischargeTime?: string | null
  dischargeDisposition?: string | null
  dischargeCondition?: string | null
  followUpDoctor?: string | null
  dischargingPhysicianName?: string | null
  dischargeNotes?: string | null
  primaryDiagnosis?: string | null
  secondaryDiagnoses?: string | null
  proceduresPerformed?: string | null
  dischargeMedications?: string | null
  medicationChanges?: string | null
  followUpInstructions?: string | null
  activityRestrictions?: string | null
  dietInstructions?: string | null
  hospitalCourseSummary?: string | null
  patientEducationProvided?: string | null
  warningSignsToWatchFor?: string | null
  dischargeDocuments?: ConsultantFileEntry[] | null
  submittedAt?: Date | null
  submittedBy?: string | null
  returnedAt?: Date | null
  acknowledgedBy?: string | null
  acknowledgedAt?: Date | null
  isDeleted?: boolean
}

export type ResidentHospitalizationCreationAttributes = Optional<
  ResidentHospitalizationAttributes,
  | 'id'
  | 'familyMemberId'
  | 'status'
  | 'isDoctorApprovalNeeded'
  | 'reasonForHospitalization'
  | 'doctorSuggestedHospital'
  | 'internalNotes'
  | 'initiatingPhysicianName'
  | 'hospitalName'
  | 'hospitalContact'
  | 'hospitalAddress'
  | 'hospitalEmail'
  | 'hospitalWebsite'
  | 'emergencyHotline'
  | 'ambulanceDirectLine'
  | 'ambulanceMobile'
  | 'ambulanceDriverName'
  | 'ambulanceDriverPhone'
  | 'ambulancePickupAddress'
  | 'ambulanceNotes'
  | 'timeRange'
  | 'includeVitals'
  | 'includeMedications'
  | 'includeDoctorNotes'
  | 'includeCriticalInfo'
  | 'includeLastHospitalization'
  | 'includeMedicalReports'
  | 'additionalNotes'
  | 'documents'
  | 'pdfUrl'
  | 'dischargeDate'
  | 'followUpDate'
  | 'dischargingPhysicianSignatureDate'
  | 'dischargeTime'
  | 'dischargeDisposition'
  | 'dischargeCondition'
  | 'followUpDoctor'
  | 'dischargingPhysicianName'
  | 'dischargeNotes'
  | 'primaryDiagnosis'
  | 'secondaryDiagnoses'
  | 'proceduresPerformed'
  | 'dischargeMedications'
  | 'medicationChanges'
  | 'followUpInstructions'
  | 'activityRestrictions'
  | 'dietInstructions'
  | 'hospitalCourseSummary'
  | 'patientEducationProvided'
  | 'warningSignsToWatchFor'
  | 'dischargeDocuments'
  | 'submittedAt'
  | 'submittedBy'
  | 'returnedAt'
  | 'acknowledgedBy'
  | 'acknowledgedAt'
  | 'isDeleted'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

export class ResidentHospitalization
  extends BaseModel<ResidentHospitalizationAttributes, ResidentHospitalizationCreationAttributes>
  implements ResidentHospitalizationAttributes
{
  declare residentId: string
  declare familyMemberId: string | null
  declare locationId: string
  declare status: HospitalizationStatus
  declare isDoctorApprovalNeeded: boolean
  declare reasonForHospitalization: string | null
  declare doctorSuggestedHospital: string | null
  declare internalNotes: string | null
  declare initiatingPhysicianName: string | null
  declare hospitalName: string | null
  declare hospitalContact: string | null
  declare hospitalAddress: string | null
  declare hospitalEmail: string | null
  declare hospitalWebsite: string | null
  declare emergencyHotline: string | null
  declare ambulanceDirectLine: string | null
  declare ambulanceMobile: string | null
  declare ambulanceDriverName: string | null
  declare ambulanceDriverPhone: string | null
  declare ambulancePickupAddress: string | null
  declare ambulanceNotes: string | null
  declare timeRange: string
  declare includeVitals: boolean
  declare includeMedications: boolean
  declare includeDoctorNotes: boolean
  declare includeCriticalInfo: boolean
  declare includeLastHospitalization: boolean
  declare includeMedicalReports: boolean
  declare additionalNotes: string | null
  declare documents: ConsultantFileEntry[]
  declare pdfUrl: string | null
  declare dischargeDate: string | null
  declare followUpDate: string | null
  declare dischargingPhysicianSignatureDate: string | null
  declare dischargeTime: string | null
  declare dischargeDisposition: string | null
  declare dischargeCondition: string | null
  declare followUpDoctor: string | null
  declare dischargingPhysicianName: string | null
  declare dischargeNotes: string | null
  declare primaryDiagnosis: string | null
  declare secondaryDiagnoses: string | null
  declare proceduresPerformed: string | null
  declare dischargeMedications: string | null
  declare medicationChanges: string | null
  declare followUpInstructions: string | null
  declare activityRestrictions: string | null
  declare dietInstructions: string | null
  declare hospitalCourseSummary: string | null
  declare patientEducationProvided: string | null
  declare warningSignsToWatchFor: string | null
  declare dischargeDocuments: ConsultantFileEntry[] | null
  declare submittedAt: Date | null
  declare submittedBy: string | null
  declare returnedAt: Date | null
  declare acknowledgedBy: string | null
  declare acknowledgedAt: Date | null
  declare isDeleted: boolean

  declare familyMember?: ResidentFamilyMember
  declare resident?: Resident
  declare creator?: User
  declare acknowledger?: User
  declare caregivers?: ResidentHospitalizationCaregiver[]
}

const str = (length: number) => ({ type: DataTypes.STRING(length), allowNull: true })
const bool = (defaultValue: boolean) => ({ type: DataTypes.BOOLEAN, allowNull: false, defaultValue })

ResidentHospitalization.init(
  {
    ...baseModelColumns,
    residentId: { type: DataTypes.UUID, allowNull: false, comment: 'FK -> residents.id' },
    familyMemberId: { type: DataTypes.UUID, allowNull: true, comment: 'FK -> resident_family_members.id' },
    locationId: { type: DataTypes.UUID, allowNull: false, comment: 'FK -> properties.id' },
    status: {
      type: DataTypes.ENUM(...Object.values(HospitalizationStatus)),
      allowNull: false,
      defaultValue: HospitalizationStatus.PENDING_DOCTOR_REVIEW,
    },
    isDoctorApprovalNeeded: bool(true),
    reasonForHospitalization: { type: DataTypes.TEXT, allowNull: true },
    doctorSuggestedHospital: str(500),
    internalNotes: { type: DataTypes.TEXT, allowNull: true },
    initiatingPhysicianName: str(255),
    hospitalName: str(255),
    hospitalContact: str(50),
    hospitalAddress: { type: DataTypes.TEXT, allowNull: true },
    hospitalEmail: str(255),
    hospitalWebsite: str(255),
    emergencyHotline: str(50),
    ambulanceDirectLine: str(50),
    ambulanceMobile: str(50),
    ambulanceDriverName: str(255),
    ambulanceDriverPhone: str(50),
    ambulancePickupAddress: str(500),
    ambulanceNotes: { type: DataTypes.TEXT, allowNull: true },
    timeRange: { type: DataTypes.STRING(20), allowNull: false, defaultValue: '7d' },
    includeVitals: bool(true),
    includeMedications: bool(true),
    includeDoctorNotes: bool(true),
    includeCriticalInfo: bool(true),
    includeLastHospitalization: bool(false),
    includeMedicalReports: bool(false),
    additionalNotes: { type: DataTypes.TEXT, allowNull: true },
    documents: { type: DataTypes.JSON, allowNull: false, defaultValue: [] },
    pdfUrl: { type: DataTypes.TEXT, allowNull: true },
    dischargeDate: { type: DataTypes.DATEONLY, allowNull: true },
    followUpDate: { type: DataTypes.DATEONLY, allowNull: true },
    dischargingPhysicianSignatureDate: { type: DataTypes.DATEONLY, allowNull: true },
    dischargeTime: { type: DataTypes.STRING(5), allowNull: true },
    dischargeDisposition: { type: DataTypes.STRING(255), allowNull: true },
    dischargeCondition: { type: DataTypes.STRING(255), allowNull: true },
    followUpDoctor: { type: DataTypes.STRING(255), allowNull: true },
    dischargingPhysicianName: { type: DataTypes.STRING(255), allowNull: true },
    dischargeNotes: { type: DataTypes.TEXT, allowNull: true },
    primaryDiagnosis: { type: DataTypes.TEXT, allowNull: true },
    secondaryDiagnoses: { type: DataTypes.TEXT, allowNull: true },
    proceduresPerformed: { type: DataTypes.TEXT, allowNull: true },
    dischargeMedications: { type: DataTypes.TEXT, allowNull: true },
    medicationChanges: { type: DataTypes.TEXT, allowNull: true },
    followUpInstructions: { type: DataTypes.TEXT, allowNull: true },
    activityRestrictions: { type: DataTypes.TEXT, allowNull: true },
    dietInstructions: { type: DataTypes.TEXT, allowNull: true },
    hospitalCourseSummary: { type: DataTypes.TEXT, allowNull: true },
    patientEducationProvided: { type: DataTypes.TEXT, allowNull: true },
    warningSignsToWatchFor: { type: DataTypes.TEXT, allowNull: true },
    dischargeDocuments: { type: DataTypes.JSON, allowNull: true },
    submittedAt: { type: DataTypes.DATE, allowNull: true },
    submittedBy: { type: DataTypes.UUID, allowNull: true },
    returnedAt: { type: DataTypes.DATE, allowNull: true },
    acknowledgedBy: { type: DataTypes.UUID, allowNull: true },
    acknowledgedAt: { type: DataTypes.DATE, allowNull: true },
    isDeleted: bool(false),
  },
  { sequelize, tableName: 'resident_hospitalizations', timestamps: true },
)
