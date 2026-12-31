import type { Migration } from '../config/migrations/umzug.js'

/** Entries booked before a category was renamed still carry its old name; give them the current one. */
const COPIES = [
  { table: 'petty_cash', column: 'category' },
  { table: 'vendor_payments', column: 'categoryName' },
]

export const up: Migration = async ({ context }) => {
  for (const { table, column } of COPIES) {
    await context.sequelize.query(
      `UPDATE ${table} t JOIN petty_cash_categories c ON c.id = t.categoryId
          SET t.${column} = c.name, t.updatedAt = t.updatedAt
        WHERE BINARY t.${column} <> BINARY c.name`,
    )
  }
}

/** The old names are not kept, and nothing depends on them. */
export const down: Migration = async () => {}
