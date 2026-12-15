import { type QueryInterface } from 'sequelize'

/**
 * Billing for short stays:
 * - residents.dailyRate: what a short stay is charged per day (null / 0 = complimentary stay).
 * - services_invoice.serviceType gains SHORT_STAY (appended to whatever values the column has now).
 */
async function columnType(qi: QueryInterface, table: string, column: string): Promise<string> {
  const [rows] = await qi.sequelize.query(
    `SELECT COLUMN_TYPE AS t FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '${table}' AND COLUMN_NAME = '${column}'`,
  )
  return String((rows as { t?: string }[])[0]?.t ?? '')
}

export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const sequelize = queryInterface.sequelize

  const residentCols = await queryInterface.describeTable('residents')
  if (!residentCols.dailyRate) {
    await sequelize.query(
      `ALTER TABLE residents ADD COLUMN dailyRate DECIMAL(10,2) NULL COMMENT 'Per-day charge of a short stay'`,
    )
  }

  const type = await columnType(queryInterface, 'services_invoice', 'serviceType')
  if (!type.includes('SHORT_STAY')) {
    await sequelize.query(
      `ALTER TABLE services_invoice MODIFY COLUMN serviceType ${type.replace(/\)$/, ",'SHORT_STAY')")} NOT NULL`,
    )
  }
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const sequelize = queryInterface.sequelize

  const [lines] = await sequelize.query(`SELECT COUNT(*) AS n FROM services_invoice WHERE serviceType = 'SHORT_STAY'`)
  if (Number((lines as { n: number }[])[0]?.n) > 0) {
    throw new Error('Cannot roll back: invoices with short-stay lines exist.')
  }
  const type = await columnType(queryInterface, 'services_invoice', 'serviceType')
  if (type.includes('SHORT_STAY')) {
    await sequelize.query(
      `ALTER TABLE services_invoice MODIFY COLUMN serviceType ${type.replace(",'SHORT_STAY'", '')} NOT NULL`,
    )
  }
  const residentCols = await queryInterface.describeTable('residents')
  if (residentCols.dailyRate) await queryInterface.removeColumn('residents', 'dailyRate')
}
