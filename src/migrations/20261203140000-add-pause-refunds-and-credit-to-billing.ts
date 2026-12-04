import { DataTypes, type QueryInterface } from 'sequelize'
import { ServiceType } from '../enums/billing.enum.js'

/**
 * Billing for paused services: pause refund lines are marked, and a bill whose refunds exceed its
 * charges keeps the leftover as credit that the next bill applies (a CREDIT_FORWARD line).
 */
export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const lines = await queryInterface.describeTable('services_invoice')
  if (!lines.adjustmentReason) {
    await queryInterface.addColumn('services_invoice', 'adjustmentReason', {
      type: DataTypes.STRING(20),
      allowNull: true,
    })
  }
  await queryInterface.changeColumn('services_invoice', 'serviceType', {
    type: DataTypes.ENUM(...Object.values(ServiceType)),
    allowNull: false,
  })
  const invoices = await queryInterface.describeTable('invoices')
  if (!invoices.creditAmount) {
    await queryInterface.addColumn('invoices', 'creditAmount', {
      type: DataTypes.DECIMAL(12, 2),
      allowNull: false,
      defaultValue: 0,
    })
  }
  console.log('✅ Added pause refund and credit columns to billing')
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const lines = await queryInterface.describeTable('services_invoice')
  if (lines.adjustmentReason) await queryInterface.removeColumn('services_invoice', 'adjustmentReason')
  const invoices = await queryInterface.describeTable('invoices')
  if (invoices.creditAmount) await queryInterface.removeColumn('invoices', 'creditAmount')
}
