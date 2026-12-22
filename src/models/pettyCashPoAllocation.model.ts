import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

export interface PettyCashPoAllocationAttributes extends BaseAttributes {
  pettyCashId: string
  categoryId: string | null
  poId: string
  poPaymentId: string | null
  supplierId: string | null
  allocatedAmount: number | string
  allocationPercentage: number | string | null
  allocationGroupId: string | null
  notes: string | null
  isActive: boolean
  isDeleted: boolean
}

export type PettyCashPoAllocationCreationAttributes = Optional<
  PettyCashPoAllocationAttributes,
  | 'id'
  | 'categoryId'
  | 'poPaymentId'
  | 'supplierId'
  | 'allocationPercentage'
  | 'allocationGroupId'
  | 'notes'
  | 'isActive'
  | 'isDeleted'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

/** How much of one petty cash row was spent on which purchase order. */
export class PettyCashPoAllocation
  extends BaseModel<PettyCashPoAllocationAttributes, PettyCashPoAllocationCreationAttributes>
  implements PettyCashPoAllocationAttributes
{
  declare pettyCashId: string
  declare categoryId: string | null
  declare poId: string
  declare poPaymentId: string | null
  declare supplierId: string | null
  declare allocatedAmount: number | string
  declare allocationPercentage: number | string | null
  declare allocationGroupId: string | null
  declare notes: string | null
  declare isActive: boolean
  declare isDeleted: boolean
}

PettyCashPoAllocation.init(
  {
    ...baseModelColumns,
    pettyCashId: { type: DataTypes.UUID, allowNull: false },
    categoryId: { type: DataTypes.UUID, allowNull: true },
    poId: { type: DataTypes.UUID, allowNull: false },
    poPaymentId: { type: DataTypes.UUID, allowNull: true },
    supplierId: { type: DataTypes.UUID, allowNull: true },
    allocatedAmount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    allocationPercentage: { type: DataTypes.DECIMAL(5, 2), allowNull: true },
    allocationGroupId: { type: DataTypes.CHAR(36), allowNull: true },
    notes: { type: DataTypes.TEXT, allowNull: true },
    isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  },
  { sequelize, tableName: 'petty_cash_po_allocations', timestamps: true },
)

export default PettyCashPoAllocation
