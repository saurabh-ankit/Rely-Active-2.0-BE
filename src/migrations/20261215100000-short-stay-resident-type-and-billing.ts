import { type QueryInterface } from 'sequelize'

/**
 * Short stays and the resident-type rename, in one migration (guests, trial stays, post-surgery
 * care; 1 day to 3 months):
 * - residents.residentType: OWNER -> RIGHT_TO_LIVE (RTL), TENANT -> RENTAL, and SHORT_STAY is added.
 * - property_units.occupancyStatus gains SHORT_STAY_OCCUPIED.
 * - residents.dailyRate: what a short stay is charged per day (null / 0 = complimentary stay).
 * - services_invoice.serviceType gains SHORT_STAY (appended to whatever values the column has now).
 * The planned end of a rental / short stay is stored in the existing residents.moveOutDate.
 * Every step checks the current schema first, so it is safe on a database in any earlier state.
 */
const RESIDENT_TYPE_FINAL = "ENUM('RIGHT_TO_LIVE','RENTAL','SHORT_STAY') NOT NULL"
const RESIDENT_TYPE_WIDE = "ENUM('OWNER','TENANT','SHORT_STAY','RIGHT_TO_LIVE','RENTAL') NOT NULL"
const RESIDENT_TYPE_OLD = "ENUM('OWNER','TENANT') NOT NULL"
const OCCUPANCY_NEW =
  "ENUM('VACANT','OWNER_OCCUPIED','TENANT_OCCUPIED','SHORT_STAY_OCCUPIED') NOT NULL DEFAULT 'VACANT'"
const OCCUPANCY_OLD = "ENUM('VACANT','OWNER_OCCUPIED','TENANT_OCCUPIED') NOT NULL DEFAULT 'VACANT'"

async function columnType(qi: QueryInterface, table: string, column: string): Promise<string> {
  const [rows] = await qi.sequelize.query(
    `SELECT COLUMN_TYPE AS t FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '${table}' AND COLUMN_NAME = '${column}'`,
  )
  return String((rows as { t?: string }[])[0]?.t ?? '')
}

export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const sequelize = queryInterface.sequelize

  // residents.residentType: widen so existing rows can be renamed, then narrow to the final values.
  const residentType = await columnType(queryInterface, 'residents', 'residentType')
  if (residentType.includes("'OWNER'") || residentType.includes("'TENANT'") || !residentType.includes('SHORT_STAY')) {
    await sequelize.query(`ALTER TABLE residents MODIFY COLUMN residentType ${RESIDENT_TYPE_WIDE}`)
    await sequelize.query(`UPDATE residents SET residentType = 'RIGHT_TO_LIVE' WHERE residentType = 'OWNER'`)
    await sequelize.query(`UPDATE residents SET residentType = 'RENTAL' WHERE residentType = 'TENANT'`)
    await sequelize.query(`ALTER TABLE residents MODIFY COLUMN residentType ${RESIDENT_TYPE_FINAL}`)
  }

  if (!(await columnType(queryInterface, 'property_units', 'occupancyStatus')).includes('SHORT_STAY_OCCUPIED')) {
    await sequelize.query(`ALTER TABLE property_units MODIFY COLUMN occupancyStatus ${OCCUPANCY_NEW}`)
  }

  const residentCols = await queryInterface.describeTable('residents')
  if (!residentCols.dailyRate) {
    await sequelize.query(
      `ALTER TABLE residents ADD COLUMN dailyRate DECIMAL(10,2) NULL COMMENT 'Per-day charge of a short stay'`,
    )
  }

  const serviceType = await columnType(queryInterface, 'services_invoice', 'serviceType')
  if (!serviceType.includes('SHORT_STAY')) {
    await sequelize.query(
      `ALTER TABLE services_invoice MODIFY COLUMN serviceType ${serviceType.replace(/\)$/, ",'SHORT_STAY')")} NOT NULL`,
    )
  }
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const sequelize = queryInterface.sequelize

  const [stays] = await sequelize.query(`SELECT COUNT(*) AS n FROM residents WHERE residentType = 'SHORT_STAY'`)
  if (Number((stays as { n: number }[])[0]?.n) > 0) {
    throw new Error('Cannot roll back: short-stay residents exist. Remove or convert them first.')
  }
  const [lines] = await sequelize.query(`SELECT COUNT(*) AS n FROM services_invoice WHERE serviceType = 'SHORT_STAY'`)
  if (Number((lines as { n: number }[])[0]?.n) > 0) {
    throw new Error('Cannot roll back: invoices with short-stay lines exist.')
  }

  const serviceType = await columnType(queryInterface, 'services_invoice', 'serviceType')
  if (serviceType.includes('SHORT_STAY')) {
    await sequelize.query(
      `ALTER TABLE services_invoice MODIFY COLUMN serviceType ${serviceType.replace(",'SHORT_STAY'", '')} NOT NULL`,
    )
  }

  const residentCols = await queryInterface.describeTable('residents')
  if (residentCols.dailyRate) await queryInterface.removeColumn('residents', 'dailyRate')

  await sequelize.query(
    `UPDATE property_units SET occupancyStatus = 'VACANT' WHERE occupancyStatus = 'SHORT_STAY_OCCUPIED'`,
  )
  await sequelize.query(`ALTER TABLE property_units MODIFY COLUMN occupancyStatus ${OCCUPANCY_OLD}`)

  await sequelize.query(`ALTER TABLE residents MODIFY COLUMN residentType ${RESIDENT_TYPE_WIDE}`)
  await sequelize.query(`UPDATE residents SET residentType = 'OWNER' WHERE residentType = 'RIGHT_TO_LIVE'`)
  await sequelize.query(`UPDATE residents SET residentType = 'TENANT' WHERE residentType = 'RENTAL'`)
  await sequelize.query(`ALTER TABLE residents MODIFY COLUMN residentType ${RESIDENT_TYPE_OLD}`)
}
