import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

export interface PettyCashServiceAllocationAttributes extends BaseAttributes {
  pettyCashId: string
  categoryId: string | null
  serviceLogId: string
  servicePaymentId: string | null
  assetVendorId: string | null
  allocatedAmount: number | string
  allocationPercentage: number | string | null
  allocationGroupId: string | null
  notes: string | null
  isActive: boolean
  isDeleted: boolean
}

export type PettyCashServiceAllocationCreationAttributes = Optional<
  PettyCashServiceAllocationAttributes,
  | 'id'
  | 'categoryId'
  | 'servicePaymentId'
  | 'assetVendorId'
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

/** How much of one petty cash row was spent on which asset service. */
export class PettyCashServiceAllocation
  extends BaseModel<PettyCashServiceAllocationAttributes, PettyCashServiceAllocationCreationAttributes>
  implements PettyCashServiceAllocationAttributes
{
  declare pettyCashId: string
  declare categoryId: string | null
  declare serviceLogId: string
  declare servicePaymentId: string | null
  declare assetVendorId: string | null
  declare allocatedAmount: number | string
  declare allocationPercentage: number | string | null
  declare allocationGroupId: string | null
  declare notes: string | null
  declare isActive: boolean
  declare isDeleted: boolean
}

PettyCashServiceAllocation.init(
  {
    ...baseModelColumns,
    pettyCashId: { type: DataTypes.UUID, allowNull: false },
    categoryId: { type: DataTypes.UUID, allowNull: true },
    serviceLogId: { type: DataTypes.UUID, allowNull: false },
    servicePaymentId: { type: DataTypes.UUID, allowNull: true },
    assetVendorId: { type: DataTypes.UUID, allowNull: true },
    allocatedAmount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    allocationPercentage: { type: DataTypes.DECIMAL(5, 2), allowNull: true },
    allocationGroupId: { type: DataTypes.CHAR(36), allowNull: true },
    notes: { type: DataTypes.TEXT, allowNull: true },
    isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  },
  { sequelize, tableName: 'petty_cash_service_allocations', timestamps: true },
)

export default PettyCashServiceAllocation
