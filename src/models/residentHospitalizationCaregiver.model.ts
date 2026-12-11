import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'
import type { ResidentHospitalization } from './residentHospitalization.model.js'
import type { User } from './user.model.js'

export interface ResidentHospitalizationCaregiverAttributes extends BaseAttributes {
  hospitalizationId: string
  userId: string
}

export type ResidentHospitalizationCaregiverCreationAttributes = Optional<
  ResidentHospitalizationCaregiverAttributes,
  'id' | 'createdBy' | 'updatedBy' | 'createdAt' | 'updatedAt'
>

/** An employee assigned to a hospitalization as caregiver / nurse (many per hospitalization). */
export class ResidentHospitalizationCaregiver
  extends BaseModel<ResidentHospitalizationCaregiverAttributes, ResidentHospitalizationCaregiverCreationAttributes>
  implements ResidentHospitalizationCaregiverAttributes
{
  declare hospitalizationId: string
  declare userId: string

  declare hospitalization?: ResidentHospitalization
  declare user?: User
}

ResidentHospitalizationCaregiver.init(
  {
    ...baseModelColumns,
    hospitalizationId: { type: DataTypes.UUID, allowNull: false, comment: 'FK -> resident_hospitalizations.id' },
    userId: { type: DataTypes.UUID, allowNull: false, comment: 'FK -> users.id' },
  },
  { sequelize, tableName: 'resident_hospitalization_caregivers', timestamps: true },
)
