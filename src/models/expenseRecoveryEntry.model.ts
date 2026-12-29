import { DataTypes } from 'sequelize'
import sequelize from '../config/db/index.js'
import { ServiceType } from '../enums/billing.enum.js'
import { type BaseAttributes, BaseModel, baseModelColumns, type Creation, decimal } from './base.model.js'

export enum ExpenseRecoveryType {
  /** What a resident's payment covered of the charge for the expense, without GST. */
  RESIDENT_PAID = 'RESIDENT_PAID',
  /** What went back into petty cash because of it; has its own petty cash entry. */
  PUT_BACK = 'PUT_BACK',
}

/** Where a resident is billed for an expense from: the expense itself, or an older petty cash entry. */
export type RecoverySourceType = ServiceType.VENDOR_EXPENSE | ServiceType.LOCATION_PETTY_CASH

/** Money residents paid for the property's expenses, and what of it went back into petty cash. */
export interface ExpenseRecoveryEntryAttributes extends BaseAttributes {
  locationId: string
  sourceType: RecoverySourceType
  /** The vendor payment, or the petty cash entry. */
  sourceId: string
  type: ExpenseRecoveryType
  /** Negative when a correction took money back off. */
  amount: number
  /** RESIDENT_PAID: the resident's payment. */
  receiptId: string | null
  /** PUT_BACK: the petty cash entry it was written as. */
  pettyCashId: string | null
}

export class ExpenseRecoveryEntry
  extends BaseModel<
    ExpenseRecoveryEntryAttributes,
    Creation<ExpenseRecoveryEntryAttributes, 'locationId' | 'sourceType' | 'sourceId' | 'type' | 'amount'>
  >
  implements ExpenseRecoveryEntryAttributes
{
  declare locationId: string
  declare sourceType: RecoverySourceType
  declare sourceId: string
  declare type: ExpenseRecoveryType
  declare amount: number
  declare receiptId: string | null
  declare pettyCashId: string | null
}

ExpenseRecoveryEntry.init(
  {
    ...baseModelColumns,
    locationId: { type: DataTypes.UUID, allowNull: false },
    sourceType: {
      type: DataTypes.ENUM(ServiceType.VENDOR_EXPENSE, ServiceType.LOCATION_PETTY_CASH),
      allowNull: false,
    },
    sourceId: { type: DataTypes.UUID, allowNull: false },
    type: { type: DataTypes.ENUM(...Object.values(ExpenseRecoveryType)), allowNull: false },
    amount: decimal('amount', false, 12),
    receiptId: { type: DataTypes.UUID, allowNull: true },
    pettyCashId: { type: DataTypes.UUID, allowNull: true },
  },
  {
    sequelize,
    tableName: 'expense_recovery_entries',
    timestamps: true,
    indexes: [{ name: 'idx_expense_recovery_source', fields: ['sourceId'] }],
  },
)
