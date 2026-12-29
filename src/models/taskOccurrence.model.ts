import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { TaskOccurrenceStatus } from '../enums/taskChecklist.enum.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

import type { Department } from './department.model.js'
import type { Property } from './property.model.js'
import type { TaskChecklist } from './taskChecklist.model.js'
import type { TaskChecklistAssignment } from './taskChecklistAssignment.model.js'
import type { TaskOccurrenceItem } from './taskOccurrenceItem.model.js'
import type { TaskOccurrenceLog } from './taskOccurrenceLog.model.js'
import type { User } from './user.model.js'

export interface TaskOccurrenceAttributes extends BaseAttributes {
  checklistId: string
  assignmentId: string
  locationId: string
  /** The department at generation time, so reports survive reorganisation. */
  departmentId?: string | null
  /** Every department it belongs to; `departmentId` is the first. */
  departmentIds?: string[] | null
  /** Null for a SHARED occurrence: any member of the group can complete it. */
  assigneeUserId?: string | null
  /** When the assignee hands the task to a colleague: who does the work now. The assignee stays accountable. */
  handedOffToUserId?: string | null
  /** Everyone it was handed to; `handedOffToUserId` is the first. */
  handedOffToUserIds?: string[] | null
  handedOffByUserId?: string | null
  handedOffAt?: Date | null
  /** The period it covers, e.g. 2026-12-23#06:00. Unique with the assignment and assignee. */
  periodKey: string
  scheduledFor: Date
  dueAt: Date
  /** After this, still undone = missed. */
  missedAt: Date
  status: TaskOccurrenceStatus
  startedAt?: Date | null
  completedAt?: Date | null
  completedBy?: string | null
  /** True when completed by dueAt; null until completed. */
  completedOnTime?: boolean | null
  remarks?: string | null
  dueSoonNotifiedAt?: Date | null
  overdueNotifiedAt?: Date | null
}

export type TaskOccurrenceCreationAttributes = Optional<
  TaskOccurrenceAttributes,
  | 'id'
  | 'departmentId'
  | 'departmentIds'
  | 'assigneeUserId'
  | 'handedOffToUserId'
  | 'handedOffToUserIds'
  | 'handedOffByUserId'
  | 'handedOffAt'
  | 'status'
  | 'startedAt'
  | 'completedAt'
  | 'completedBy'
  | 'completedOnTime'
  | 'remarks'
  | 'dueSoonNotifiedAt'
  | 'overdueNotifiedAt'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

export class TaskOccurrence
  extends BaseModel<TaskOccurrenceAttributes, TaskOccurrenceCreationAttributes>
  implements TaskOccurrenceAttributes
{
  declare checklistId: string
  declare assignmentId: string
  declare locationId: string
  declare departmentId: string | null
  declare departmentIds: string[] | null
  declare assigneeUserId: string | null
  declare handedOffToUserId: string | null
  declare handedOffToUserIds: string[] | null
  declare handedOffByUserId: string | null
  declare handedOffAt: Date | null
  declare periodKey: string
  declare scheduledFor: Date
  declare dueAt: Date
  declare missedAt: Date
  declare status: TaskOccurrenceStatus
  declare startedAt: Date | null
  declare completedAt: Date | null
  declare completedBy: string | null
  declare completedOnTime: boolean | null
  declare remarks: string | null
  declare dueSoonNotifiedAt: Date | null
  declare overdueNotifiedAt: Date | null

  declare checklist?: TaskChecklist
  declare assignment?: TaskChecklistAssignment
  declare property?: Property
  declare department?: Department | null
  declare assignee?: User | null
  declare handedOffTo?: User | null
  declare completedByUser?: User | null
  declare items?: TaskOccurrenceItem[]
  declare logs?: TaskOccurrenceLog[]
}

TaskOccurrence.init(
  {
    ...baseModelColumns,
    checklistId: { type: DataTypes.UUID, allowNull: false },
    assignmentId: { type: DataTypes.UUID, allowNull: false },
    locationId: { type: DataTypes.UUID, allowNull: false },
    departmentId: { type: DataTypes.UUID, allowNull: true },
    departmentIds: { type: DataTypes.JSON, allowNull: true },
    assigneeUserId: { type: DataTypes.UUID, allowNull: true },
    handedOffToUserId: { type: DataTypes.UUID, allowNull: true },
    handedOffToUserIds: { type: DataTypes.JSON, allowNull: true },
    handedOffByUserId: { type: DataTypes.UUID, allowNull: true },
    handedOffAt: { type: DataTypes.DATE, allowNull: true },
    periodKey: { type: DataTypes.STRING(40), allowNull: false },
    scheduledFor: { type: DataTypes.DATE, allowNull: false },
    dueAt: { type: DataTypes.DATE, allowNull: false },
    missedAt: { type: DataTypes.DATE, allowNull: false },
    status: {
      type: DataTypes.ENUM(...Object.values(TaskOccurrenceStatus)),
      allowNull: false,
      defaultValue: TaskOccurrenceStatus.PENDING,
    },
    startedAt: { type: DataTypes.DATE, allowNull: true },
    completedAt: { type: DataTypes.DATE, allowNull: true },
    completedBy: { type: DataTypes.UUID, allowNull: true },
    completedOnTime: { type: DataTypes.BOOLEAN, allowNull: true },
    remarks: { type: DataTypes.TEXT, allowNull: true },
    dueSoonNotifiedAt: { type: DataTypes.DATE, allowNull: true },
    overdueNotifiedAt: { type: DataTypes.DATE, allowNull: true },
  },
  { sequelize, tableName: 'task_occurrences', timestamps: true },
)

export default TaskOccurrence
