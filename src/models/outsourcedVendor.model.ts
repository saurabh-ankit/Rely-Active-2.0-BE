import { DataTypes } from 'sequelize'
import sequelize from '../config/db/index.js'
import { CommissionType } from '../enums/serviceBilling.enum.js'
import { type BaseAttributes, BaseModel, baseModelColumns, type Creation, optionalMoney } from './base.model.js'

/** What is kept about an outsourced role. Everything is optional. */
export interface OutsourcedDetails {
  /** Only groups people of one agency; each person is paid individually. */
  agencyName: string | null
  gstNumber: string | null
  upiId: string | null
  bankAccountName: string | null
  bankAccountNumber: string | null
  bankIfsc: string | null
  /** This person's own commission; null = the property's billing rule applies. */
  commissionType: CommissionType | null
  commissionValue: number | null
}

/**
 * Marks a person's role in a department as outsourced (a vendor, paid per ticket), at every property
 * of that role. No row = in-house. Written only with the role itself, by userRoles.service.
 */
export interface OutsourcedVendorAttributes extends BaseAttributes, OutsourcedDetails {
  userId: string
  departmentId: string
}

export class OutsourcedVendor
  extends BaseModel<OutsourcedVendorAttributes, Creation<OutsourcedVendorAttributes, 'userId' | 'departmentId'>>
  implements OutsourcedVendorAttributes
{
  declare userId: string
  declare departmentId: string
  declare agencyName: string | null
  declare gstNumber: string | null
  declare upiId: string | null
  declare bankAccountName: string | null
  declare bankAccountNumber: string | null
  declare bankIfsc: string | null
  declare commissionType: CommissionType | null
  declare commissionValue: number | null
}

const optionalText = (length: number) => ({ type: DataTypes.STRING(length), allowNull: true })

OutsourcedVendor.init(
  {
    ...baseModelColumns,
    userId: { type: DataTypes.UUID, allowNull: false },
    departmentId: { type: DataTypes.UUID, allowNull: false },
    agencyName: optionalText(150),
    gstNumber: optionalText(15),
    upiId: optionalText(100),
    bankAccountName: optionalText(150),
    bankAccountNumber: optionalText(18),
    bankIfsc: optionalText(11),
    commissionType: { type: DataTypes.ENUM(...Object.values(CommissionType)), allowNull: true },
    commissionValue: optionalMoney('commissionValue'),
  },
  { sequelize, tableName: 'outsourced_vendors', timestamps: true },
)
