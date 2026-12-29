import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import type { ConsultantFileEntry } from './consultant.model.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'
import type { User } from './user.model.js'

/**
 * A nurse's handoff note for the next shift. One note per nurse, per person, per shift:
 * saving again during the shift (or up to an hour after it ends) updates the same note.
 */
export interface ResidentHandoffNoteAttributes extends BaseAttributes {
  residentId: string
  /** Family member the note is about; null = the resident themselves. */
  familyMemberId?: string | null
  /** familyMemberId, or 'RESIDENT' — keeps the unique index working when familyMemberId is null. */
  subjectKey: string
  locationId: string
  authorUserId: string
  /** Null for a note written outside a shift (likewise shiftId, shiftStartAt, shiftEndAt). */
  shiftAssignmentId: string | null
  shiftId: string | null
  /** Shift name when the note was written, e.g. "Night". */
  shiftName?: string | null
  /** Day the shift started (YYYY-MM-DD, Indian time). */
  shiftDate: string
  shiftStartAt: Date | null
  shiftEndAt: Date | null
  /** The author can change the note until then (shift end + 1 hour). */
  editableUntil: Date
  note: string
  photos?: ConsultantFileEntry[] | null
  voiceNotes?: ConsultantFileEntry[] | null
  isDeleted?: boolean
}

export type ResidentHandoffNoteCreationAttributes = Optional<
  ResidentHandoffNoteAttributes,
  | 'id'
  | 'familyMemberId'
  | 'shiftName'
  | 'photos'
  | 'voiceNotes'
  | 'isDeleted'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

export class ResidentHandoffNote
  extends BaseModel<ResidentHandoffNoteAttributes, ResidentHandoffNoteCreationAttributes>
  implements ResidentHandoffNoteAttributes
{
  declare residentId: string
  declare familyMemberId: string | null
  declare subjectKey: string
  declare locationId: string
  declare authorUserId: string
  declare shiftAssignmentId: string | null
  declare shiftId: string | null
  declare shiftName: string | null
  declare shiftDate: string
  declare shiftStartAt: Date | null
  declare shiftEndAt: Date | null
  declare editableUntil: Date
  declare note: string
  declare photos: ConsultantFileEntry[] | null
  declare voiceNotes: ConsultantFileEntry[] | null
  declare isDeleted: boolean

  declare author?: User
}

ResidentHandoffNote.init(
  {
    ...baseModelColumns,
    residentId: { type: DataTypes.UUID, allowNull: false, comment: 'FK -> residents.id' },
    familyMemberId: {
      type: DataTypes.UUID,
      allowNull: true,
      comment: 'FK -> resident_family_members.id; null = the resident themselves',
    },
    subjectKey: { type: DataTypes.STRING(36), allowNull: false },
    locationId: { type: DataTypes.UUID, allowNull: false, comment: 'FK -> properties.id' },
    authorUserId: { type: DataTypes.UUID, allowNull: false, comment: 'FK -> users.id' },
    shiftAssignmentId: { type: DataTypes.UUID, allowNull: true },
    shiftId: { type: DataTypes.UUID, allowNull: true },
    shiftName: { type: DataTypes.STRING(100), allowNull: true },
    shiftDate: { type: DataTypes.DATEONLY, allowNull: false },
    shiftStartAt: { type: DataTypes.DATE, allowNull: true },
    shiftEndAt: { type: DataTypes.DATE, allowNull: true },
    editableUntil: { type: DataTypes.DATE, allowNull: false },
    note: { type: DataTypes.TEXT, allowNull: false },
    photos: { type: DataTypes.JSON, allowNull: true },
    voiceNotes: { type: DataTypes.JSON, allowNull: true },
    isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  },
  {
    sequelize,
    tableName: 'resident_handoff_notes',
    timestamps: true,
    indexes: [
      {
        unique: true,
        fields: ['authorUserId', 'residentId', 'subjectKey', 'shiftAssignmentId', 'shiftDate'],
        name: 'resident_handoff_notes_author_shift_unique',
      },
      { fields: ['residentId', 'createdAt'], name: 'resident_handoff_notes_resident_idx' },
    ],
  },
)

export default ResidentHandoffNote
