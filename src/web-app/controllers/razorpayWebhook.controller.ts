import type { Request, Response } from 'express'
import { logger } from '../../config/logger.js'
import { BillingError } from '../../services/billing/context.js'
import { handleRazorpayWebhook } from '../../services/billing/paymentLink.service.js'

/** Razorpay webhook; mounted with express.raw because the signature covers the exact request body. */
export async function razorpayWebhook(req: Request, res: Response) {
  try {
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.from('')
    await handleRazorpayWebhook(body, req.header('x-razorpay-signature'))
    res.json({ success: true })
  } catch (error) {
    if (error instanceof BillingError) {
      res.status(error.status).json({ success: false, message: error.message })
      return
    }
    logger.error({ error }, 'Razorpay webhook failed')
    // A 5xx makes Razorpay retry; the scheduled sync also picks the payment up.
    res.status(500).json({ success: false })
  }
}
