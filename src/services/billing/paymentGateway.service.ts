import { razorpayConfig } from '../../config/razorpay/index.js'
import { zohoPaymentsConfig } from '../../config/zohoPayments/index.js'
import { Company, CompanyCustomField, Property } from '../../models/index.js'
import { BillingError } from './context.js'

/** Online payment gateways. Which one a property uses is set in Global Settings → Payment Gateway. */
export const PAYMENT_GATEWAYS = ['RAZORPAY', 'ZOHO_PAYMENTS'] as const
export type PaymentGateway = (typeof PAYMENT_GATEWAYS)[number]
/** A gateway, or NONE to turn online payment off. */
export type GatewayChoice = PaymentGateway | 'NONE'

const DEFAULT_FIELD = 'payment_gateway_default'
const PROPERTY_FIELD_PREFIX = 'payment_gateway_property:'

/** Gateways whose keys are set in the env; only these can be used. */
export const configuredGateways = (): Record<PaymentGateway, boolean> => ({
  RAZORPAY: razorpayConfig.enabled,
  ZOHO_PAYMENTS: zohoPaymentsConfig.enabled,
})

const isChoice = (value: unknown): value is GatewayChoice =>
  value === 'NONE' || (PAYMENT_GATEWAYS as readonly unknown[]).includes(value)

/** Before anything is saved: the first configured gateway (so existing Razorpay setups keep working). */
const fallbackDefault = (): GatewayChoice => {
  const configured = configuredGateways()
  return PAYMENT_GATEWAYS.find((g) => configured[g]) ?? 'NONE'
}

/** The saved choices: the default, and the properties that use something else. */
export async function getGatewayChoices(): Promise<{
  defaultGateway: GatewayChoice
  saved: boolean
  overrides: Record<string, GatewayChoice>
}> {
  const company = await Company.findOne({ where: { isDeleted: false }, attributes: ['id'] })
  const fields = company ? await CompanyCustomField.findAll({ where: { companyId: company.id, isDeleted: false } }) : []
  let defaultGateway: GatewayChoice | null = null
  const overrides: Record<string, GatewayChoice> = {}
  for (const field of fields) {
    if (field.fieldName === DEFAULT_FIELD && isChoice(field.fieldValue)) defaultGateway = field.fieldValue
    if (field.fieldName.startsWith(PROPERTY_FIELD_PREFIX) && isChoice(field.fieldValue)) {
      overrides[field.fieldName.slice(PROPERTY_FIELD_PREFIX.length)] = field.fieldValue
    }
  }
  return { defaultGateway: defaultGateway ?? fallbackDefault(), saved: defaultGateway !== null, overrides }
}

/**
 * The gateway a property's bills are paid through: its own choice, else the default. Null when online
 * payment is off there, or the chosen gateway's keys are not set.
 */
export async function resolveGateway(propertyId: string | null | undefined): Promise<PaymentGateway | null> {
  const { defaultGateway, overrides } = await getGatewayChoices()
  const choice = (propertyId && overrides[propertyId]) || defaultGateway
  return choice !== 'NONE' && configuredGateways()[choice] ? choice : null
}

/** Settings screen: the choices, which gateways are configured, and every property with its own choice. */
export async function getGatewaySettings() {
  const { defaultGateway, saved, overrides } = await getGatewayChoices()
  const properties = await Property.findAll({
    where: { isDeleted: false },
    attributes: ['id', 'property_name'],
    order: [['property_name', 'ASC']],
  })
  return {
    defaultGateway,
    saved,
    configured: configuredGateways(),
    properties: properties.map((p) => ({
      propertyId: p.id,
      propertyName: p.property_name,
      /** null: uses the default. */
      gateway: overrides[p.id] ?? null,
    })),
  }
}

/** Saves the default gateway and each property's choice (null = use the default). */
export async function saveGatewaySettings(
  input: { defaultGateway: GatewayChoice; properties: { propertyId: string; gateway: GatewayChoice | null }[] },
  userId: string | null,
) {
  const configured = configuredGateways()
  const unconfigured = [input.defaultGateway, ...input.properties.map((p) => p.gateway)].find(
    (g): g is PaymentGateway => !!g && g !== 'NONE' && !configured[g],
  )
  if (unconfigured) {
    throw new BillingError(
      `${unconfigured === 'RAZORPAY' ? 'Razorpay' : 'Zoho Payments'} is not configured: add its keys to the server env first`,
    )
  }
  const company = await Company.findOne({ where: { isDeleted: false }, attributes: ['id'] })
  if (!company) throw new BillingError('No active company profile found', 404)

  const upsert = async (fieldName: string, fieldLabel: string, value: GatewayChoice | null) => {
    const existing = await CompanyCustomField.findOne({ where: { companyId: company.id, fieldName, isDeleted: false } })
    if (value === null) {
      if (existing) await existing.update({ isDeleted: true, updatedBy: userId })
      return
    }
    if (existing) {
      await existing.update({ fieldValue: value, updatedBy: userId })
      return
    }
    await CompanyCustomField.create({
      companyId: company.id,
      fieldName,
      fieldLabel,
      fieldType: 'select',
      fieldValue: value,
      isActive: true,
      isDeleted: false,
      createdBy: userId,
      updatedBy: userId,
    })
  }

  await upsert(DEFAULT_FIELD, 'Default payment gateway', input.defaultGateway)
  for (const p of input.properties) {
    await upsert(`${PROPERTY_FIELD_PREFIX}${p.propertyId}`, 'Property payment gateway', p.gateway)
  }
  return getGatewaySettings()
}
