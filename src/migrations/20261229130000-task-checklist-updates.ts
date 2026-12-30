import { randomUUID } from 'node:crypto'
import { DataTypes, QueryTypes, type QueryInterface, type Transaction } from 'sequelize'
import type { Migration } from '../config/migrations/umzug.js'

/**
 * Task checklists:
 * 1. One task per period, shared by everyone it is assigned to. Open tasks created one per person are merged:
 *    the copy with the most done is kept and takes over the others' finished items (with who did them, and
 *    their photos); the rest are cancelled. Finished and missed tasks are left as they were. Not reversible.
 * 2. Each done item is approved or rejected by the doer's reporting admin.
 * 3. Task activity times keep milliseconds, so entries of the same second stay in order.
 * 4. A checklist, and its tasks, can belong to several departments.
 * 5. A task can be handed off to several people.
 */

// ── Shared tasks ──────────────────────────────────────────────────────────────

const OPEN = ['PENDING', 'IN_PROGRESS', 'OVERDUE']

interface Occurrence {
  id: string
  checklistId: string
  periodKey: string
  status: string
  startedAt: string | null
  done: number
}

interface Item {
  id: string
  checklistItemId: string
  status: string
  completedCount: number | null
  remarks: string | null
  attachments: string | { photos?: Array<{ url: string }> } | null
  completedAt: string | null
  completedBy: string | null
}

const photosOf = (item: Item) =>
  (typeof item.attachments === 'string' ? JSON.parse(item.attachments) : item.attachments)?.photos ?? []

/** Merges the open per-person copies of a task into one. */
async function mergeSharedTasks({ sequelize: db }: QueryInterface) {
  await db.transaction(async (transaction: Transaction) => {
    const select = <T extends object>(sql: string, replacements: Record<string, unknown>) =>
      db.query<T>(sql, { replacements, type: QueryTypes.SELECT, transaction })
    const run = (sql: string, replacements: Record<string, unknown>) => db.query(sql, { replacements, transaction })
    const itemsOf = (id: string) =>
      // Dates are copied as text: a round trip through Date shifts them by the server's UTC offset
      select<Item>(
        `SELECT id, checklistItemId, status, completedCount, remarks, attachments, completedBy,
           CAST(completedAt AS CHAR) AS completedAt
         FROM task_occurrence_items WHERE occurrenceId = :id`,
        { id },
      )

    const open = await select<Occurrence>(
      `SELECT o.id, o.checklistId, o.periodKey, o.status, CAST(o.startedAt AS CHAR) AS startedAt,
         (SELECT COUNT(*) FROM task_occurrence_items i WHERE i.occurrenceId = o.id AND i.status = 'DONE') AS done
       FROM task_occurrences o WHERE o.status IN (:open) ORDER BY done DESC, o.createdAt ASC`,
      { open: OPEN },
    )
    const groups = new Map<string, Occurrence[]>()
    for (const o of open) {
      const key = `${o.checklistId}|${o.periodKey}`
      groups.set(key, [...(groups.get(key) ?? []), o])
    }

    for (const [keeper, ...copies] of groups.values()) {
      for (const copy of copies) {
        const kept = new Map((await itemsOf(keeper!.id)).map((i) => [i.checklistItemId, i]))
        for (const item of await itemsOf(copy.id)) {
          const target = kept.get(item.checklistItemId)
          if (!target) continue
          const takeOver = target.status !== 'DONE' && item.status === 'DONE'
          const photos = [...photosOf(target), ...photosOf(item)]
          const source = takeOver ? item : target
          await run(
            `UPDATE task_occurrence_items SET status = :status, completedCount = :completedCount,
               remarks = :remarks, attachments = :attachments, completedAt = :completedAt,
               completedBy = :completedBy, updatedAt = NOW() WHERE id = :id`,
            {
              id: target.id,
              status: source.status,
              completedCount: Math.max(target.completedCount ?? 0, item.completedCount ?? 0) || null,
              remarks: [...new Set([target.remarks, item.remarks].filter(Boolean))].join(' · ') || null,
              attachments: photos.length ? JSON.stringify({ photos }) : null,
              completedAt: source.completedAt,
              completedBy: source.completedBy,
            },
          )
        }
        await run("UPDATE task_occurrences SET status = 'CANCELLED', updatedAt = NOW() WHERE id = :id", {
          id: copy.id,
        })
        await run(
          `INSERT INTO task_occurrence_logs (id, occurrenceId, action, fromStatus, toStatus, note, createdAt, updatedAt)
           VALUES (:logId, :id, 'CANCELLED', :from, 'CANCELLED', 'Merged into one shared task', NOW(), NOW())`,
          { logId: randomUUID(), id: copy.id, from: copy.status },
        )
      }
      // A started copy means the shared task has been started
      const started = [keeper!, ...copies].find((o) => o.startedAt)
      await run(
        `UPDATE task_occurrences SET assigneeUserId = NULL, handedOffToUserId = NULL, handedOffByUserId = NULL,
           handedOffAt = NULL, startedAt = :startedAt,
           status = IF(status = 'PENDING' AND :startedAt IS NOT NULL, 'IN_PROGRESS', status), updatedAt = NOW()
         WHERE id = :id`,
        { id: keeper!.id, startedAt: started?.startedAt ?? null },
      )
    }
  })
}

// ── Item approval ─────────────────────────────────────────────────────────────

const ITEMS = 'task_occurrence_items'
const columns = {
  approvalStatus: { type: DataTypes.ENUM('PENDING', 'APPROVED', 'REJECTED'), allowNull: true },
  reviewedBy: { type: DataTypes.UUID, allowNull: true },
  reviewedAt: { type: DataTypes.DATE, allowNull: true },
  rejectionReason: { type: DataTypes.TEXT, allowNull: true },
}

const STATUSES = "'PENDING','IN_PROGRESS','COMPLETED','OVERDUE','MISSED','CANCELLED'"
const ACTIONS = [
  'GENERATED',
  'STARTED',
  'ITEM_UPDATED',
  'COMPLETED',
  'MARKED_OVERDUE',
  'MARKED_MISSED',
  'REOPENED',
  'CANCELLED',
  'HANDED_OFF',
  'HANDOFF_REVOKED',
]
const list = (values: string[]) => values.map((v) => `'${v}'`).join(',')

async function addApproval(context: QueryInterface) {
  const existing = await context.describeTable(ITEMS)
  for (const [name, definition] of Object.entries(columns)) {
    if (!existing[name]) await context.addColumn(ITEMS, name, definition)
  }
  await context.sequelize.query(
    `ALTER TABLE task_occurrences MODIFY status ENUM(${STATUSES},'AWAITING_APPROVAL') NOT NULL DEFAULT 'PENDING'`,
  )
  await context.sequelize.query(
    `ALTER TABLE task_occurrence_logs MODIFY action ENUM(${list([...ACTIONS, 'SUBMITTED', 'APPROVED', 'REJECTED'])}) NOT NULL`,
  )
}

async function removeApproval(context: QueryInterface) {
  await context.sequelize.query("UPDATE task_occurrences SET status = 'IN_PROGRESS' WHERE status = 'AWAITING_APPROVAL'")
  await context.sequelize.query("DELETE FROM task_occurrence_logs WHERE action IN ('SUBMITTED','APPROVED','REJECTED')")
  await context.sequelize.query(
    `ALTER TABLE task_occurrences MODIFY status ENUM(${STATUSES}) NOT NULL DEFAULT 'PENDING'`,
  )
  await context.sequelize.query(`ALTER TABLE task_occurrence_logs MODIFY action ENUM(${list(ACTIONS)}) NOT NULL`)
  for (const name of Object.keys(columns)) await context.removeColumn(ITEMS, name)
}

// ── Activity times, departments, hand-off ────────────────────────────────────

const setLogTime = (context: QueryInterface, type: string) =>
  context.sequelize.query(`ALTER TABLE task_occurrence_logs MODIFY createdAt ${type} NOT NULL`)

/** A JSON list column that starts as the single value already stored. */
const LISTS = [
  { table: 'task_checklists', column: 'departmentIds', from: 'departmentId' },
  { table: 'task_occurrences', column: 'departmentIds', from: 'departmentId' },
  { table: 'task_occurrences', column: 'handedOffToUserIds', from: 'handedOffToUserId' },
]

async function addListColumns(context: QueryInterface) {
  for (const { table, column, from } of LISTS) {
    const existing = await context.describeTable(table)
    if (!existing[column]) await context.addColumn(table, column, { type: DataTypes.JSON, allowNull: true })
    // Absent when sequelize.sync() created the table from a later model: nothing to copy
    if (!existing[from]) continue
    await context.sequelize.query(
      `UPDATE ${table} SET ${column} = JSON_ARRAY(${from}), updatedAt = updatedAt
       WHERE ${column} IS NULL AND ${from} IS NOT NULL`,
    )
  }
}

export const up: Migration = async ({ context }) => {
  await mergeSharedTasks(context)
  await addApproval(context)
  await setLogTime(context, 'DATETIME(3)')
  await addListColumns(context)
}

export const down: Migration = async ({ context }) => {
  for (const { table, column } of LISTS) await context.removeColumn(table, column)
  await setLogTime(context, 'DATETIME')
  await removeApproval(context)
}
