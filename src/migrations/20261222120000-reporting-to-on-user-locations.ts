import { QueryTypes, type QueryInterface } from 'sequelize'

/**
 * Reports to moves onto user_locations: `user_locations.reportingToId` is who the person reports to at
 * that property. A person has one Reports to per property, so every row of theirs at a property (one
 * per role) holds the same value.
 *
 * - Adds user_locations.reportingToId (indexed) and copies employee_managers.managerId onto every row
 *   of that user at that property.
 * - employee_managers is kept in _bak_employee_managers_20261222 and dropped.
 *
 * down() rebuilds employee_managers from the backup (or, without one, from user_locations) and drops
 * the column.
 */

const BACKUP = '_bak_employee_managers_20261222'

async function tableExists(queryInterface: QueryInterface, table: string): Promise<boolean> {
  const rows = await queryInterface.sequelize.query<{ n: number }>(
    'SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = :table',
    { replacements: { table }, type: QueryTypes.SELECT },
  )
  return Number(rows[0]?.n) > 0
}

async function columnExists(queryInterface: QueryInterface, table: string, column: string): Promise<boolean> {
  const rows = await queryInterface.sequelize.query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM information_schema.columns
      WHERE table_schema = DATABASE() AND table_name = :table AND column_name = :column`,
    { replacements: { table, column }, type: QueryTypes.SELECT },
  )
  return Number(rows[0]?.n) > 0
}

export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const sequelize = queryInterface.sequelize

  if (!(await columnExists(queryInterface, 'user_locations', 'reportingToId'))) {
    await sequelize.query(
      `ALTER TABLE user_locations
         ADD COLUMN reportingToId CHAR(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL AFTER designationId,
         ADD KEY idx_user_locations_reporting_to (reportingToId)`,
    )
  }

  if (await tableExists(queryInterface, 'employee_managers')) {
    if (!(await tableExists(queryInterface, BACKUP))) {
      await sequelize.query(`CREATE TABLE ${BACKUP} AS SELECT * FROM employee_managers`)
    }
    // One Reports to per property: the newest live row wins if there were ever two.
    await sequelize.query(
      `UPDATE user_locations ul
         JOIN (
           SELECT em.userId, em.locId, em.managerId
             FROM employee_managers em
            WHERE em.isDeleted = 0 AND em.managerId IS NOT NULL
              AND NOT EXISTS (
                SELECT 1 FROM employee_managers newer
                 WHERE newer.userId = em.userId AND newer.locId = em.locId
                   AND newer.isDeleted = 0 AND newer.managerId IS NOT NULL
                   AND (newer.updatedAt > em.updatedAt OR (newer.updatedAt = em.updatedAt AND newer.id > em.id))
              )
         ) m ON m.userId = ul.userId AND m.locId = ul.locId
          SET ul.reportingToId = m.managerId`,
    )
    await sequelize.query('DROP TABLE employee_managers')
  }
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const sequelize = queryInterface.sequelize

  if (!(await tableExists(queryInterface, 'employee_managers'))) {
    await sequelize.query(
      `CREATE TABLE employee_managers (
         id CHAR(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL PRIMARY KEY,
         userId CHAR(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
         managerId CHAR(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,
         locId CHAR(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
         isActive TINYINT(1) NOT NULL DEFAULT 1,
         isDeleted TINYINT(1) NOT NULL DEFAULT 0,
         createdBy VARCHAR(255) DEFAULT NULL,
         updatedBy VARCHAR(255) DEFAULT NULL,
         createdAt DATETIME NOT NULL,
         updatedAt DATETIME NOT NULL
       )`,
    )
    if (await tableExists(queryInterface, BACKUP)) {
      await sequelize.query(
        `INSERT INTO employee_managers (id, userId, managerId, locId, isActive, isDeleted, createdBy, updatedBy, createdAt, updatedAt)
         SELECT id, userId, managerId, locId, isActive, isDeleted, createdBy, updatedBy, createdAt, updatedAt FROM ${BACKUP}`,
      )
      await sequelize.query(`DROP TABLE ${BACKUP}`)
    } else if (await columnExists(queryInterface, 'user_locations', 'reportingToId')) {
      await sequelize.query(
        `INSERT INTO employee_managers (id, userId, managerId, locId, isActive, isDeleted, createdAt, updatedAt)
         SELECT UUID(), userId, MIN(reportingToId), locId, 1, 0, NOW(), NOW()
           FROM user_locations WHERE reportingToId IS NOT NULL GROUP BY userId, locId`,
      )
    }
  }

  if (await columnExists(queryInterface, 'user_locations', 'reportingToId')) {
    await sequelize.query(
      'ALTER TABLE user_locations DROP KEY idx_user_locations_reporting_to, DROP COLUMN reportingToId',
    )
  }
}
