import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { TaskItemStatus } from '../enums/taskChecklist.enum.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

import type { User } from './user.model.js'
import type { TaskChecklistItem } from './taskChecklistItem.model.js'
import type { TaskOccurrence } from './taskOccurrence.model.js'

export interface TaskEvidencePhoto {
  url: string
  key?: string
  contentType?: string
  size?: number
  originalName?: string
  uploadedAt?: string
}

export interface TaskItemAttachments {
  photos: TaskEvidencePhoto[]
}

export interface TaskOccurrenceItemAttributes extends BaseAttributes {
  occurrenceId: string
  checklistItemId: string
  status: TaskItemStatus
  /** How many were covered, for an item with a target count. */
  completedCount?: number | null
  remarks?: string | null
  attachments?: TaskItemAttachments | null
  completedAt?: Date | null
  completedBy?: string | null
  approvalStatus?: 'PENDING' | 'APPROVED' | 'REJECTED' | null
  reviewedBy?: string | null
  reviewedAt?: Date | null
  rejectionReason?: string | null
}

export type TaskOccurrenceItemCreationAttributes = Optional<
  TaskOccurrenceItemAttributes,
  | 'id'
  | 'status'
  | 'completedCount'
  | 'remarks'
  | 'attachments'
  | 'completedAt'
  | 'completedBy'
  | 'approvalStatus'
  | 'reviewedBy'
  | 'reviewedAt'
  | 'rejectionReason'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

export class TaskOccurrenceItem
  extends BaseModel<TaskOccurrenceItemAttributes, TaskOccurrenceItemCreationAttributes>
  implements TaskOccurrenceItemAttributes
{
  declare occurrenceId: string
  declare checklistItemId: string
  declare status: TaskItemStatus
  declare completedCount: number | null
  declare remarks: string | null
  declare attachments: TaskItemAttachments | null
  declare completedAt: Date | null
  declare completedBy: string | null
  declare approvalStatus: 'PENDING' | 'APPROVED' | 'REJECTED' | null
  declare reviewedBy: string | null
  declare reviewedAt: Date | null
  declare rejectionReason: string | null

  declare occurrence?: TaskOccurrence
  declare checklistItem?: TaskChecklistItem
  declare completedByUser?: User | null
  declare reviewedByUser?: User | null
}

TaskOccurrenceItem.init(
  {
    ...baseModelColumns,
    occurrenceId: { type: DataTypes.UUID, allowNull: false },
    checklistItemId: { type: DataTypes.UUID, allowNull: false },
    status: {
      type: DataTypes.ENUM(...Object.values(TaskItemStatus)),
      allowNull: false,
      defaultValue: TaskItemStatus.PENDING,
    },
    completedCount: { type: DataTypes.INTEGER, allowNull: true },
    remarks: { type: DataTypes.TEXT, allowNull: true },
    attachments: { type: DataTypes.JSON, allowNull: true },
    completedAt: { type: DataTypes.DATE, allowNull: true },
    completedBy: { type: DataTypes.UUID, allowNull: true },
    approvalStatus: { type: DataTypes.ENUM('PENDING', 'APPROVED', 'REJECTED'), allowNull: true },
    reviewedBy: { type: DataTypes.UUID, allowNull: true },
    reviewedAt: { type: DataTypes.DATE, allowNull: true },
    rejectionReason: { type: DataTypes.TEXT, allowNull: true },
  },
  { sequelize, tableName: 'task_occurrence_items', timestamps: true },
)

export default TaskOccurrenceItem
