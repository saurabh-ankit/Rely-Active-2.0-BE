import { QueryTypes, type QueryInterface } from 'sequelize'

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']

type AssignmentRow = { id: string; startDate: string; endDate: string; workingDays: unknown }
type DateRow = { employeeShiftAssignmentId: string; date: string }

function parseWorkingDays(value: unknown): string[] {
  if (Array.isArray(value)) return value as string[]
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }
  return []
}

/**
 * Rosters whose days were deleted before the roster period started shrinking still show the old
 * start/end dates and working days. Trim them to the days that remain; soft-delete empty ones.
 */
export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const sequelize = queryInterface.sequelize

  const assignments = await sequelize.query<AssignmentRow>(
    'SELECT id, startDate, endDate, workingDays FROM shift_assignments WHERE isDeleted = false',
    { type: QueryTypes.SELECT },
  )
  const dates = await sequelize.query<DateRow>(
    'SELECT employeeShiftAssignmentId, date FROM shift_dates WHERE isDeleted = false ORDER BY date ASC',
    { type: QueryTypes.SELECT },
  )

  const byAssignment = new Map<string, string[]>()
  for (const d of dates) {
    const list = byAssignment.get(d.employeeShiftAssignmentId) ?? []
    list.push(String(d.date).slice(0, 10))
    byAssignment.set(d.employeeShiftAssignmentId, list)
  }

  let trimmed = 0
  for (const a of assignments) {
    const list = byAssignment.get(a.id)
    // Rosters that never had day rows are left alone.
    if (!list || list.length === 0) continue

    const start = list[0]!
    const end = list[list.length - 1]!
    const current = parseWorkingDays(a.workingDays)
    let nextDays: string[] | null = null
    if (current.length > 0) {
      const present = new Set(
        list.map((d) => {
          const [y, m, day] = d.split('-').map(Number)
          return WEEKDAYS[new Date(Date.UTC(y!, (m ?? 1) - 1, day ?? 1)).getUTCDay()]!
        }),
      )
      nextDays = current.filter((w) => present.has(w))
    }

    const changed =
      String(a.startDate).slice(0, 10) !== start ||
      String(a.endDate).slice(0, 10) !== end ||
      (nextDays !== null && nextDays.length !== current.length)
    if (!changed) continue

    await sequelize.query(
      'UPDATE shift_assignments SET startDate = :start, endDate = :end' +
        (nextDays ? ', workingDays = :days' : '') +
        ' WHERE id = :id',
      { replacements: { start, end, days: nextDays ? JSON.stringify(nextDays) : null, id: a.id } },
    )
    trimmed++
  }
  console.log(`✅ Trimmed ${trimmed} roster(s) to their remaining days`)
}

export async function down(): Promise<void> {
  // Data repair only; the original (stale) periods are not recoverable.
}
