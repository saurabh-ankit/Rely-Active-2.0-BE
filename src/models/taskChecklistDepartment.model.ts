import { DataTypes, Model } from 'sequelize'
import sequelize from '../config/db/index.js'

export interface TaskChecklistDepartmentAttributes {
  checklistId: string
  departmentId: string
}

/** One row for each department of a checklist. */
export class TaskChecklistDepartment
  extends Model<TaskChecklistDepartmentAttributes>
  implements TaskChecklistDepartmentAttributes
{
  declare checklistId: string
  declare departmentId: string
}

TaskChecklistDepartment.init(
  {
    checklistId: { type: DataTypes.UUID, allowNull: false, primaryKey: true },
    departmentId: { type: DataTypes.UUID, allowNull: false, primaryKey: true },
  },
  { sequelize, tableName: 'task_checklist_departments', timestamps: false },
)

export default TaskChecklistDepartment
