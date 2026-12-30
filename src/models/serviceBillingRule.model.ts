import { DataTypes } from 'sequelize'
import sequelize from '../config/db/index.js'
import {
  CommissionType,
  MaterialChargeType,
  ServiceBillingCycle,
  ServiceChargeType,
  ServiceExecutionType,
  ServicePayer,
  VendorSettlementCycle,
} from '../enums/serviceBilling.enum.js'
import { type BaseAttributes, BaseModel, baseModelColumns, type Creation, oneOf, optionalMoney } from './base.model.js'

/** How a service is billed: the settings a rule holds and a ticket keeps a copy of. */
export interface ServiceBillingTerms {
  executionType: ServiceExecutionType
  serviceChargeType: ServiceChargeType
  /** Prefilled as the service charge; null = entered per ticket. */
  defaultServiceAmount: number | null
  materialChargeType: MaterialChargeType
  billingCycle: ServiceBillingCycle
  paymentResponsibility: ServicePayer
  commissionEnabled: boolean
  commissionType: CommissionType | null
  /** A percentage or an amount in rupees, by commissionType. */
  commissionValue: number | null
  vendorSettlement: VendorSettlementCycle
  /** Petty cash category that pays the vendor; null = the one of the ticket's own job category. */
  pettyCashCategoryId: string | null
}

export const termColumns = {
  executionType: oneOf(ServiceExecutionType, ServiceExecutionType.BOTH),
  serviceChargeType: oneOf(ServiceChargeType, ServiceChargeType.CHARGEABLE),
  defaultServiceAmount: optionalMoney('defaultServiceAmount'),
  materialChargeType: oneOf(MaterialChargeType, MaterialChargeType.CHARGEABLE),
  billingCycle: oneOf(ServiceBillingCycle, ServiceBillingCycle.MONTHLY),
  paymentResponsibility: oneOf(ServicePayer, ServicePayer.RESIDENT),
  commissionEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  commissionType: { type: DataTypes.ENUM(...Object.values(CommissionType)), allowNull: true },
  commissionValue: optionalMoney('commissionValue'),
  vendorSettlement: oneOf(VendorSettlementCycle, VendorSettlementCycle.PER_TRANSACTION),
  pettyCashCategoryId: { type: DataTypes.UUID, allowNull: true },
}

export abstract class BilledByTerms<A extends BaseAttributes, C extends object>
  extends BaseModel<A, C>
  implements ServiceBillingTerms
{
  declare executionType: ServiceExecutionType
  declare serviceChargeType: ServiceChargeType
  declare defaultServiceAmount: number | null
  declare materialChargeType: MaterialChargeType
  declare billingCycle: ServiceBillingCycle
  declare paymentResponsibility: ServicePayer
  declare commissionEnabled: boolean
  declare commissionType: CommissionType | null
  declare commissionValue: number | null
  declare vendorSettlement: VendorSettlementCycle
  declare pettyCashCategoryId: string | null
}

/** How a property bills Repair & Maintenance and Concierge services. */
export interface ServiceBillingRuleAttributes extends BaseAttributes, ServiceBillingTerms {
  locationId: string
  /** null = the property default; otherwise the job category this rule overrides it for. */
  jobCategoryId: string | null
  /** DEFAULT or the job category id; unique per property. */
  scopeKey: string
}

export class ServiceBillingRule
  extends BilledByTerms<ServiceBillingRuleAttributes, Creation<ServiceBillingRuleAttributes, 'locationId' | 'scopeKey'>>
  implements ServiceBillingRuleAttributes
{
  declare locationId: string
  declare jobCategoryId: string | null
  declare scopeKey: string
}

ServiceBillingRule.init(
  {
    ...baseModelColumns,
    locationId: { type: DataTypes.UUID, allowNull: false },
    jobCategoryId: { type: DataTypes.UUID, allowNull: true },
    scopeKey: { type: DataTypes.STRING(36), allowNull: false },
    ...termColumns,
  },
  { sequelize, tableName: 'service_billing_rules', timestamps: true },
)
