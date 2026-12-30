import { DataTypes, Model } from 'sequelize'
import sequelize from '../config/db/index.js'

export interface TaskOccurrenceDepartmentAttributes {
  occurrenceId: string
  departmentId: string
}

/** One row for each department of a occurrence. */
export class TaskOccurrenceDepartment
  extends Model<TaskOccurrenceDepartmentAttributes>
  implements TaskOccurrenceDepartmentAttributes
{
  declare occurrenceId: string
  declare departmentId: string
}

TaskOccurrenceDepartment.init(
  {
    occurrenceId: { type: DataTypes.UUID, allowNull: false, primaryKey: true },
    departmentId: { type: DataTypes.UUID, allowNull: false, primaryKey: true },
  },
  { sequelize, tableName: 'task_occurrence_departments', timestamps: false },
)

export default TaskOccurrenceDepartment
