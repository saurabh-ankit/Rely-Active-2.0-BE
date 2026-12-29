import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { TaskChecklistStatus, TaskScheduleType } from '../enums/taskChecklist.enum.js'
import type { TaskScheduleConfig } from '../utils/taskSchedule.util.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

import type { Department } from './department.model.js'
import type { Property } from './property.model.js'
import type { TaskChecklistAssignment } from './taskChecklistAssignment.model.js'
import type { TaskChecklistItem } from './taskChecklistItem.model.js'

export interface TaskChecklistAttributes extends BaseAttributes {
  locationId: string
  /** The department the checklist belongs to (for reporting). Null = not tied to one. */
  departmentId?: string | null
  /** Every department it belongs to; `departmentId` is the first. */
  departmentIds?: string[] | null
  title: string
  description?: string | null
  scheduleType: TaskScheduleType
  scheduleConfig?: TaskScheduleConfig | null
  startDate: string
  endDate?: string | null
  status: TaskChecklistStatus
  /** Minutes before a deadline to remind the assignee. */
  reminderMinutesBefore: number
  isActive: boolean
  isDeleted: boolean
}

export type TaskChecklistCreationAttributes = Optional<
  TaskChecklistAttributes,
  | 'id'
  | 'departmentId'
  | 'departmentIds'
  | 'description'
  | 'scheduleType'
  | 'scheduleConfig'
  | 'endDate'
  | 'status'
  | 'reminderMinutesBefore'
  | 'isActive'
  | 'isDeleted'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

export class TaskChecklist
  extends BaseModel<TaskChecklistAttributes, TaskChecklistCreationAttributes>
  implements TaskChecklistAttributes
{
  declare locationId: string
  declare departmentId: string | null
  declare departmentIds: string[] | null
  declare title: string
  declare description: string | null
  declare scheduleType: TaskScheduleType
  declare scheduleConfig: TaskScheduleConfig | null
  declare startDate: string
  declare endDate: string | null
  declare status: TaskChecklistStatus
  declare reminderMinutesBefore: number
  declare isActive: boolean
  declare isDeleted: boolean

  declare property?: Property
  declare department?: Department | null
  declare items?: TaskChecklistItem[]
  declare assignments?: TaskChecklistAssignment[]
}

TaskChecklist.init(
  {
    ...baseModelColumns,
    locationId: { type: DataTypes.UUID, allowNull: false },
    departmentId: { type: DataTypes.UUID, allowNull: true },
    departmentIds: { type: DataTypes.JSON, allowNull: true },
    title: { type: DataTypes.STRING(200), allowNull: false },
    description: { type: DataTypes.TEXT, allowNull: true },
    scheduleType: {
      type: DataTypes.ENUM(...Object.values(TaskScheduleType)),
      allowNull: false,
      defaultValue: TaskScheduleType.DAILY,
    },
    scheduleConfig: { type: DataTypes.JSON, allowNull: true },
    startDate: { type: DataTypes.DATEONLY, allowNull: false },
    endDate: { type: DataTypes.DATEONLY, allowNull: true },
    status: {
      type: DataTypes.ENUM(...Object.values(TaskChecklistStatus)),
      allowNull: false,
      defaultValue: TaskChecklistStatus.ACTIVE,
    },
    reminderMinutesBefore: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 60 },
    isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  },
  { sequelize, tableName: 'task_checklists', timestamps: true },
)

export default TaskChecklist
