import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { TaskOccurrenceLogAction } from '../enums/taskChecklist.enum.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

import type { User } from './user.model.js'

export interface TaskOccurrenceLogAttributes extends BaseAttributes {
  occurrenceId: string
  action: TaskOccurrenceLogAction
  fromStatus?: string | null
  toStatus?: string | null
  /** Null when the system did it (the cron). */
  performedByUserId?: string | null
  note?: string | null
}

export type TaskOccurrenceLogCreationAttributes = Optional<
  TaskOccurrenceLogAttributes,
  | 'id'
  | 'fromStatus'
  | 'toStatus'
  | 'performedByUserId'
  | 'note'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

export class TaskOccurrenceLog
  extends BaseModel<TaskOccurrenceLogAttributes, TaskOccurrenceLogCreationAttributes>
  implements TaskOccurrenceLogAttributes
{
  declare occurrenceId: string
  declare action: TaskOccurrenceLogAction
  declare fromStatus: string | null
  declare toStatus: string | null
  declare performedByUserId: string | null
  declare note: string | null

  declare performedBy?: User | null
}

TaskOccurrenceLog.init(
  {
    ...baseModelColumns,
    // Several entries can be written within a second; milliseconds keep them in order
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    occurrenceId: { type: DataTypes.UUID, allowNull: false },
    action: { type: DataTypes.ENUM(...Object.values(TaskOccurrenceLogAction)), allowNull: false },
    fromStatus: { type: DataTypes.STRING(20), allowNull: true },
    toStatus: { type: DataTypes.STRING(20), allowNull: true },
    performedByUserId: { type: DataTypes.UUID, allowNull: true },
    note: { type: DataTypes.TEXT, allowNull: true },
  },
  { sequelize, tableName: 'task_occurrence_logs', timestamps: true },
)

export default TaskOccurrenceLog
