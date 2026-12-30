import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

export interface TaskChecklistItemAttributes extends BaseAttributes {
  checklistId: string
  title: string
  description?: string | null
  sortOrder: number
  isMandatory: boolean
  /** A photo has to be uploaded before the item can be marked done. */
  requiresEvidence: boolean
  /** How many have to be covered (e.g. 200 apartments). Null = a plain tick. */
  targetCount?: number | null
  /** What targetCount counts, e.g. "apartments". */
  unitLabel?: string | null
  isActive: boolean
  isDeleted: boolean
}

export type TaskChecklistItemCreationAttributes = Optional<
  TaskChecklistItemAttributes,
  | 'id'
  | 'description'
  | 'sortOrder'
  | 'isMandatory'
  | 'requiresEvidence'
  | 'targetCount'
  | 'unitLabel'
  | 'isActive'
  | 'isDeleted'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

export class TaskChecklistItem
  extends BaseModel<TaskChecklistItemAttributes, TaskChecklistItemCreationAttributes>
  implements TaskChecklistItemAttributes
{
  declare checklistId: string
  declare title: string
  declare description: string | null
  declare sortOrder: number
  declare isMandatory: boolean
  declare requiresEvidence: boolean
  declare targetCount: number | null
  declare unitLabel: string | null
  declare isActive: boolean
  declare isDeleted: boolean
}

TaskChecklistItem.init(
  {
    ...baseModelColumns,
    checklistId: { type: DataTypes.UUID, allowNull: false },
    title: { type: DataTypes.STRING(300), allowNull: false },
    description: { type: DataTypes.TEXT, allowNull: true },
    sortOrder: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    isMandatory: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    requiresEvidence: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    targetCount: { type: DataTypes.INTEGER, allowNull: true },
    unitLabel: { type: DataTypes.STRING(50), allowNull: true },
    isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  },
  { sequelize, tableName: 'task_checklist_items', timestamps: true },
)

export default TaskChecklistItem
