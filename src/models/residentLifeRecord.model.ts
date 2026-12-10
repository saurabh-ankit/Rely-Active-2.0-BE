import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { LifeRecordStatus } from '../enums/lifeRecord.enum.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'
import type { Resident } from './resident.model.js'
import type { ResidentFamilyMember } from './residentFamilyMember.model.js'
import type { User } from './user.model.js'

export interface StoppedService {
  serviceType: string
  label: string
}

export interface CertificateFile {
  url: string
  key: string
  name: string
}

export interface ResidentLifeRecordAttributes extends BaseAttributes {
  residentId: string
  familyMemberId?: string | null
  locationId: string
  status: LifeRecordStatus
  /** Date and time of the incident, entered when the MCCD was initiated. */
  incidentAt: Date
  initiatedBy?: string | null
  /** Date and time of death as certified by the doctor. */
  confirmedDeathAt?: Date | null
  confirmedBy?: string | null
  confirmedAt?: Date | null
  rejectedBy?: string | null
  rejectedAt?: Date | null
  /** What was running when the death was recorded. */
  stoppedServices?: StoppedService[] | null
  patientName?: string | null
  placeOfDeath?: string | null
  dateOfDeath?: string | null
  timeOfDeath?: string | null
  patientAddress?: string | null
  primaryCauseOfDeath?: string | null
  secondaryCauseOfDeath?: string | null
  ancillaryCauseOfDeath?: string | null
  certificateNumber?: string | null
  certificateIssuedBy?: string | null
  certificateFile?: CertificateFile | null
  documentSavedBy?: string | null
  documentSavedAt?: Date | null
}

export type ResidentLifeRecordCreationAttributes = Optional<
  ResidentLifeRecordAttributes,
  | 'id'
  | 'familyMemberId'
  | 'status'
  | 'initiatedBy'
  | 'confirmedDeathAt'
  | 'confirmedBy'
  | 'confirmedAt'
  | 'rejectedBy'
  | 'rejectedAt'
  | 'stoppedServices'
  | 'patientName'
  | 'placeOfDeath'
  | 'dateOfDeath'
  | 'timeOfDeath'
  | 'patientAddress'
  | 'primaryCauseOfDeath'
  | 'secondaryCauseOfDeath'
  | 'ancillaryCauseOfDeath'
  | 'certificateNumber'
  | 'certificateIssuedBy'
  | 'certificateFile'
  | 'documentSavedBy'
  | 'documentSavedAt'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

export class ResidentLifeRecord
  extends BaseModel<ResidentLifeRecordAttributes, ResidentLifeRecordCreationAttributes>
  implements ResidentLifeRecordAttributes
{
  declare residentId: string
  declare familyMemberId: string | null
  declare locationId: string
  declare status: LifeRecordStatus
  declare incidentAt: Date
  declare initiatedBy: string | null
  declare confirmedDeathAt: Date | null
  declare confirmedBy: string | null
  declare confirmedAt: Date | null
  declare rejectedBy: string | null
  declare rejectedAt: Date | null
  declare stoppedServices: StoppedService[] | null
  declare patientName: string | null
  declare placeOfDeath: string | null
  declare dateOfDeath: string | null
  declare timeOfDeath: string | null
  declare patientAddress: string | null
  declare primaryCauseOfDeath: string | null
  declare secondaryCauseOfDeath: string | null
  declare ancillaryCauseOfDeath: string | null
  declare certificateNumber: string | null
  declare certificateIssuedBy: string | null
  declare certificateFile: CertificateFile | null
  declare documentSavedBy: string | null
  declare documentSavedAt: Date | null

  declare resident?: Resident
  declare familyMember?: ResidentFamilyMember
  declare initiator?: User
  declare confirmer?: User
  declare rejecter?: User
}

ResidentLifeRecord.init(
  {
    ...baseModelColumns,
    residentId: { type: DataTypes.UUID, allowNull: false, comment: 'FK -> residents.id' },
    familyMemberId: { type: DataTypes.UUID, allowNull: true, comment: 'FK -> resident_family_members.id' },
    locationId: { type: DataTypes.UUID, allowNull: false, comment: 'FK -> properties.id' },
    status: {
      type: DataTypes.ENUM(...Object.values(LifeRecordStatus)),
      allowNull: false,
      defaultValue: LifeRecordStatus.DEATH_INITIATED,
    },
    incidentAt: { type: DataTypes.DATE, allowNull: false },
    initiatedBy: { type: DataTypes.UUID, allowNull: true },
    confirmedDeathAt: { type: DataTypes.DATE, allowNull: true },
    confirmedBy: { type: DataTypes.UUID, allowNull: true },
    confirmedAt: { type: DataTypes.DATE, allowNull: true },
    rejectedBy: { type: DataTypes.UUID, allowNull: true },
    rejectedAt: { type: DataTypes.DATE, allowNull: true },
    stoppedServices: { type: DataTypes.JSON, allowNull: true },
    patientName: { type: DataTypes.STRING(255), allowNull: true },
    placeOfDeath: { type: DataTypes.STRING(255), allowNull: true },
    dateOfDeath: { type: DataTypes.DATEONLY, allowNull: true },
    timeOfDeath: { type: DataTypes.STRING(5), allowNull: true },
    patientAddress: { type: DataTypes.TEXT, allowNull: true },
    primaryCauseOfDeath: { type: DataTypes.STRING(500), allowNull: true },
    secondaryCauseOfDeath: { type: DataTypes.STRING(500), allowNull: true },
    ancillaryCauseOfDeath: { type: DataTypes.STRING(500), allowNull: true },
    certificateNumber: { type: DataTypes.STRING(100), allowNull: true },
    certificateIssuedBy: { type: DataTypes.STRING(255), allowNull: true },
    certificateFile: { type: DataTypes.JSON, allowNull: true },
    documentSavedBy: { type: DataTypes.UUID, allowNull: true },
    documentSavedAt: { type: DataTypes.DATE, allowNull: true },
  },
  { sequelize, tableName: 'resident_MCCD', timestamps: true },
)
