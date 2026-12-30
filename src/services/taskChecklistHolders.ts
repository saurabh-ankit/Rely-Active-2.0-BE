import { literal } from 'sequelize'
import sequelize from '../config/db/index.js'

/**
 * Who a task has been handed to. `handedOffToUserIds` holds them all; `handedOffToUserId` stays the first of
 * them, and is null when the task is not handed off.
 */
export function holdersOf(row: {
  handedOffToUserId?: string | null
  handedOffToUserIds?: string[] | string | null
}): string[] {
  if (!row.handedOffToUserId) return []
  const list =
    typeof row.handedOffToUserIds === 'string'
      ? (JSON.parse(row.handedOffToUserIds) as string[])
      : row.handedOffToUserIds
  return list?.length ? list : [row.handedOffToUserId]
}

/** SQL: has the task (by table alias) been handed to `quotedUserId` (an escaped value or a replacement)? */
export const heldBySql = (alias: string, quotedUserId: string) =>
  `JSON_CONTAINS(COALESCE(\`${alias}\`.handedOffToUserIds, JSON_ARRAY(\`${alias}\`.handedOffToUserId)), JSON_QUOTE(${quotedUserId}))`

/** The same as a Sequelize condition on TaskOccurrence. */
export const heldBy = (userId: string) => literal(heldBySql('TaskOccurrence', sequelize.escape(userId)))
