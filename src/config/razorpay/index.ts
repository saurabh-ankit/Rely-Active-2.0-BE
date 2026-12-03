import 'dotenv/config'
import { logger } from '../logger.js'

/**
 * Razorpay keys. Set RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET in the env (the client's keys) to turn on
 * online bill payments. When they are not set, online payment is off and billing works as before
 * (staff record payments manually); the app is told not to show the Razorpay pay option.
 */
const keyId = process.env.RAZORPAY_KEY_ID?.trim() || ''
const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim() || ''
const enabled = Boolean(keyId && keySecret)

if (!enabled) {
  if (keyId || keySecret) {
    logger.warn('Only one of RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET is set; online payment is disabled')
  } else {
    logger.info('RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET not set; online payment is disabled')
  }
}

export const razorpayConfig = {
  enabled,
  keyId,
  keySecret,
  currency: process.env.RAZORPAY_CURRENCY?.trim() || 'INR',
  /** Optional: the secret of a Razorpay webhook (payment_link.paid) so paid links are recorded instantly. */
  webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET?.trim() || '',
  /** True for rzp_test_ keys (no real money moves). */
  get isTestMode() {
    return this.keyId.startsWith('rzp_test_')
  },
}
