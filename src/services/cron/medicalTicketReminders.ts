import cron from 'node-cron'
import { runMedicalTicketReminders } from '../medicalTicket.service.js'

let running = false

/**
 * Medical emergencies: every minute, tickets still unassigned (or assigned but not opened) for
 * 5 minutes remind the admins (and the assignee) again, every 5 minutes.
 */
export const startMedicalTicketReminderCron = () => {
  cron.schedule('* * * * *', async () => {
    // A slow run must not overlap the next one
    if (running) return
    running = true
    try {
      const sent = await runMedicalTicketReminders()
      if (sent > 0) console.log(`[MEDICAL TICKET CRON] ${sent} reminder(s) sent`)
    } catch (error) {
      console.error('[MEDICAL TICKET CRON] Failed:', error)
    } finally {
      running = false
    }
  })
}
