import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { TaskItemStatus } from '../enums/taskChecklist.enum.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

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

  declare occurrence?: TaskOccurrence
  declare checklistItem?: TaskChecklistItem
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
  },
  { sequelize, tableName: 'task_occurrence_items', timestamps: true },
)

export default TaskOccurrenceItem
