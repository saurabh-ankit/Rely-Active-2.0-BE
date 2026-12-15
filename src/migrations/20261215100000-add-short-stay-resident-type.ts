import { type QueryInterface } from 'sequelize'

/**
 * Short stays (guests, trial stays, post-surgery care; 1 day to 3 months):
 * - residents.residentType gains SHORT_STAY (OWNER = Right To Live, TENANT = Rental).
 * - property_units.occupancyStatus gains SHORT_STAY_OCCUPIED.
 * The planned end of a rental / short stay is stored in the existing residents.moveOutDate.
 */
const RESIDENT_TYPE_NEW = "ENUM('OWNER','TENANT','SHORT_STAY') NOT NULL"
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

  if (!(await columnType(queryInterface, 'residents', 'residentType')).includes('SHORT_STAY')) {
    await sequelize.query(`ALTER TABLE residents MODIFY COLUMN residentType ${RESIDENT_TYPE_NEW}`)
  }
  if (!(await columnType(queryInterface, 'property_units', 'occupancyStatus')).includes('SHORT_STAY_OCCUPIED')) {
    await sequelize.query(`ALTER TABLE property_units MODIFY COLUMN occupancyStatus ${OCCUPANCY_NEW}`)
  }
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const sequelize = queryInterface.sequelize

  const [stays] = await sequelize.query(`SELECT COUNT(*) AS n FROM residents WHERE residentType = 'SHORT_STAY'`)
  if (Number((stays as { n: number }[])[0]?.n) > 0) {
    throw new Error('Cannot roll back: short-stay residents exist. Remove or convert them first.')
  }
  await sequelize.query(
    `UPDATE property_units SET occupancyStatus = 'VACANT' WHERE occupancyStatus = 'SHORT_STAY_OCCUPIED'`,
  )
  await sequelize.query(`ALTER TABLE residents MODIFY COLUMN residentType ${RESIDENT_TYPE_OLD}`)
  await sequelize.query(`ALTER TABLE property_units MODIFY COLUMN occupancyStatus ${OCCUPANCY_OLD}`)
}
