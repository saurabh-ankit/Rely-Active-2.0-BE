import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

export enum BudgetTransactionType {
  TOP_UP = 'TOP_UP',
  ADJUSTMENT = 'ADJUSTMENT',
  EXPENSE = 'EXPENSE',
  REVERSAL = 'REVERSAL',
}

/** Where an expense came from (also the source of an approval request). */
export enum ExpenseSourceType {
  PETTY_CASH = 'PETTY_CASH',
  VENDOR_PAYMENT = 'VENDOR_PAYMENT',
  PO_PAYMENT = 'PO_PAYMENT',
  SERVICE_PAYMENT = 'SERVICE_PAYMENT',
}

export interface DepartmentBudgetTransactionAttributes extends BaseAttributes {
  budgetId: string
  type: BudgetTransactionType
  /** Signed: money in is positive, money out is negative. */
  amount: number | string
  balanceAfter: number | string
  sourceType: ExpenseSourceType | null
  sourceId: string | null
  requestId: string | null
  note: string | null
}

export type DepartmentBudgetTransactionCreationAttributes = Optional<
  DepartmentBudgetTransactionAttributes,
  'id' | 'sourceType' | 'sourceId' | 'requestId' | 'note' | 'createdBy' | 'updatedBy' | 'createdAt' | 'updatedAt'
>

/** The ledger behind a department budget's available amount. */
export class DepartmentBudgetTransaction
  extends BaseModel<DepartmentBudgetTransactionAttributes, DepartmentBudgetTransactionCreationAttributes>
  implements DepartmentBudgetTransactionAttributes
{
  declare budgetId: string
  declare type: BudgetTransactionType
  declare amount: number | string
  declare balanceAfter: number | string
  declare sourceType: ExpenseSourceType | null
  declare sourceId: string | null
  declare requestId: string | null
  declare note: string | null
}

DepartmentBudgetTransaction.init(
  {
    ...baseModelColumns,
    budgetId: { type: DataTypes.UUID, allowNull: false },
    type: { type: DataTypes.ENUM(...Object.values(BudgetTransactionType)), allowNull: false },
    amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
    balanceAfter: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
    sourceType: { type: DataTypes.STRING(30), allowNull: true },
    sourceId: { type: DataTypes.CHAR(36), allowNull: true },
    requestId: { type: DataTypes.CHAR(36), allowNull: true },
    note: { type: DataTypes.STRING(500), allowNull: true },
  },
  { sequelize, tableName: 'department_budget_transactions', timestamps: true },
)

export default DepartmentBudgetTransaction
