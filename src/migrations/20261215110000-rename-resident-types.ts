import { type QueryInterface } from 'sequelize'

/**
 * Resident types are renamed to match what the business calls them:
 * OWNER -> RIGHT_TO_LIVE (RTL) and TENANT -> RENTAL. SHORT_STAY is unchanged.
 * The enum is widened first so existing rows can be updated, then narrowed to the final values.
 */
async function columnType(qi: QueryInterface): Promise<string> {
  const [rows] = await qi.sequelize.query(
    `SELECT COLUMN_TYPE AS t FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'residents' AND COLUMN_NAME = 'residentType'`,
  )
  return String((rows as { t?: string }[])[0]?.t ?? '')
}

export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const sequelize = queryInterface.sequelize
  if (
    (await columnType(queryInterface)).includes('RIGHT_TO_LIVE') &&
    !(await columnType(queryInterface)).includes("'OWNER'")
  ) {
    return
  }
  await sequelize.query(
    `ALTER TABLE residents MODIFY COLUMN residentType ENUM('OWNER','TENANT','SHORT_STAY','RIGHT_TO_LIVE','RENTAL') NOT NULL`,
  )
  await sequelize.query(`UPDATE residents SET residentType = 'RIGHT_TO_LIVE' WHERE residentType = 'OWNER'`)
  await sequelize.query(`UPDATE residents SET residentType = 'RENTAL' WHERE residentType = 'TENANT'`)
  await sequelize.query(
    `ALTER TABLE residents MODIFY COLUMN residentType ENUM('RIGHT_TO_LIVE','RENTAL','SHORT_STAY') NOT NULL`,
  )
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const sequelize = queryInterface.sequelize
  await sequelize.query(
    `ALTER TABLE residents MODIFY COLUMN residentType ENUM('OWNER','TENANT','SHORT_STAY','RIGHT_TO_LIVE','RENTAL') NOT NULL`,
  )
  await sequelize.query(`UPDATE residents SET residentType = 'OWNER' WHERE residentType = 'RIGHT_TO_LIVE'`)
  await sequelize.query(`UPDATE residents SET residentType = 'TENANT' WHERE residentType = 'RENTAL'`)
  await sequelize.query(`ALTER TABLE residents MODIFY COLUMN residentType ENUM('OWNER','TENANT','SHORT_STAY') NOT NULL`)
}
