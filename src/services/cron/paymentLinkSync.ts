import cron from 'node-cron'
import { logger } from '../../config/logger.js'
import { configuredGateways } from '../billing/paymentGateway.service.js'
import { syncAllPendingPayments } from '../billing/onlinePayment.service.js'

/**
 * Every 5 minutes, checks payment links and in-app payments awaiting payment (Razorpay and Zoho Payments)
 * and records the paid ones as receipts. The fallback for when no webhook is set up (e.g. a local backend),
 * and for app payments whose verify call never arrived. Off when no gateway has keys.
 */
export const startPaymentLinkSyncCron = () => {
  if (!Object.values(configuredGateways()).some(Boolean)) return
  let running = false
  cron.schedule('*/5 * * * *', async () => {
    if (running) return
    running = true
    try {
      await syncAllPendingPayments()
    } catch (error) {
      logger.error({ error }, 'Online payment sync failed')
    } finally {
      running = false
    }
  })
}
