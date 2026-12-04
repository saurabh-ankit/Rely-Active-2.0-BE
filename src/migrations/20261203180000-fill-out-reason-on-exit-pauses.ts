import { type QueryInterface } from 'sequelize'

/** Services paused by marking a resident out carry "OUT" in their reason; fills in earlier rows. */
export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  await queryInterface.sequelize.query(
    `UPDATE resident_service_pauses
     SET reason = CASE WHEN reason IS NULL OR reason = '' THEN 'OUT' ELSE CONCAT('OUT - ', reason) END
     WHERE inOutId IS NOT NULL AND (reason IS NULL OR (reason <> 'OUT' AND reason NOT LIKE 'OUT - %'))`,
  )
}

/** The earlier blank reasons carried no information, so there is nothing to restore. */
export async function down(): Promise<void> {}
