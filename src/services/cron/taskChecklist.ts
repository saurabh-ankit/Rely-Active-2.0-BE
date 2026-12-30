import cron from 'node-cron'
import { todayYmdLocal } from '../../utils/roster.util.js'
import { generateOccurrences, sweepOccurrences } from '../taskOccurrence.service.js'

let generating = false
let sweeping = false

async function generate(): Promise<void> {
  // A slow run must not overlap the next one
  if (generating) return
  generating = true
  try {
    const created = await generateOccurrences({ ymd: todayYmdLocal() })
    if (created > 0) console.log(`[TASK CHECKLIST CRON] ${created} task(s) generated`)
  } catch (error) {
    console.error('[TASK CHECKLIST CRON] Generation failed:', error)
  } finally {
    generating = false
  }
}

/**
 * Task checklists:
 * - generation: at the start of each hour (and on boot) the tasks that come due today are created. It is
 *   safe to repeat, and picks up people who joined a department or team since the last run.
 * - sweep: every minute, tasks past their deadline become overdue, past their window missed, and the
 *   one-time due-soon and overdue notices go out.
 */
export const startTaskChecklistCron = () => {
  void generate()
  cron.schedule('5 * * * *', generate, { timezone: 'Asia/Kolkata' })

  cron.schedule('* * * * *', async () => {
    if (sweeping) return
    sweeping = true
    try {
      const r = await sweepOccurrences()
      if (r.missed + r.overdue + r.overdueNotified + r.dueSoonNotified > 0) {
        console.log(
          `[TASK CHECKLIST CRON] ${r.overdue} overdue, ${r.missed} missed, ${r.overdueNotified} overdue and ${r.dueSoonNotified} due-soon notice(s)`,
        )
      }
    } catch (error) {
      console.error('[TASK CHECKLIST CRON] Sweep failed:', error)
    } finally {
      sweeping = false
    }
  })
}
