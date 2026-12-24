import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { TaskAssignmentTarget, TaskCompletionMode } from '../enums/taskChecklist.enum.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

import type { Department } from './department.model.js'
import type { TaskChecklist } from './taskChecklist.model.js'
import type { User } from './user.model.js'

export interface TaskChecklistAssignmentAttributes extends BaseAttributes {
  checklistId: string
  targetType: TaskAssignmentTarget
  /** DEPARTMENT target. */
  departmentId?: string | null
  /** ADMIN / USER target. */
  userId?: string | null
  /** TEAM target: everyone reporting to this admin at the property. */
  managerUserId?: string | null
  completionMode: TaskCompletionMode
  /** Set when an admin passes a checklist assigned to them on to their staff. */
  parentAssignmentId?: string | null
  assignedBy?: string | null
  isActive: boolean
  isDeleted: boolean
}

export type TaskChecklistAssignmentCreationAttributes = Optional<
  TaskChecklistAssignmentAttributes,
  | 'id'
  | 'departmentId'
  | 'userId'
  | 'managerUserId'
  | 'completionMode'
  | 'parentAssignmentId'
  | 'assignedBy'
  | 'isActive'
  | 'isDeleted'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

export class TaskChecklistAssignment
  extends BaseModel<TaskChecklistAssignmentAttributes, TaskChecklistAssignmentCreationAttributes>
  implements TaskChecklistAssignmentAttributes
{
  declare checklistId: string
  declare targetType: TaskAssignmentTarget
  declare departmentId: string | null
  declare userId: string | null
  declare managerUserId: string | null
  declare completionMode: TaskCompletionMode
  declare parentAssignmentId: string | null
  declare assignedBy: string | null
  declare isActive: boolean
  declare isDeleted: boolean

  declare checklist?: TaskChecklist
  declare department?: Department | null
  declare user?: User | null
  declare manager?: User | null
}

TaskChecklistAssignment.init(
  {
    ...baseModelColumns,
    checklistId: { type: DataTypes.UUID, allowNull: false },
    targetType: { type: DataTypes.ENUM(...Object.values(TaskAssignmentTarget)), allowNull: false },
    departmentId: { type: DataTypes.UUID, allowNull: true },
    userId: { type: DataTypes.UUID, allowNull: true },
    managerUserId: { type: DataTypes.UUID, allowNull: true },
    completionMode: {
      type: DataTypes.ENUM(...Object.values(TaskCompletionMode)),
      allowNull: false,
      defaultValue: TaskCompletionMode.EACH,
    },
    parentAssignmentId: { type: DataTypes.UUID, allowNull: true },
    assignedBy: { type: DataTypes.UUID, allowNull: true },
    isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  },
  { sequelize, tableName: 'task_checklist_assignments', timestamps: true },
)

export default TaskChecklistAssignment
