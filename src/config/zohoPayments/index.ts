import 'dotenv/config'
import { logger } from '../logger.js'

/**
 * Zoho Payments (India). Online payment through Zoho is available only when the account and OAuth
 * credentials are set in the env:
 *  - ZOHO_PAYMENTS_ACCOUNT_ID: the Zoho Payments account ID
 *  - ZOHO_PAYMENTS_CLIENT_ID / ZOHO_PAYMENTS_CLIENT_SECRET / ZOHO_PAYMENTS_REFRESH_TOKEN: an OAuth client
 *    with ZohoPay.payments.CREATE, .READ and .UPDATE scopes, and a refresh token for it
 *  - ZOHO_PAYMENTS_API_KEY: the widget API key (Settings → Developer Space), needed for paying in the app
 * Optional: ZOHO_PAYMENTS_API_URL / ZOHO_ACCOUNTS_URL for another data centre or the sandbox, and
 * ZOHO_PAYMENTS_TEST_MODE=true to open the app widget in test mode.
 */
const accountId = process.env.ZOHO_PAYMENTS_ACCOUNT_ID?.trim() || ''
const clientId = process.env.ZOHO_PAYMENTS_CLIENT_ID?.trim() || ''
const clientSecret = process.env.ZOHO_PAYMENTS_CLIENT_SECRET?.trim() || ''
const refreshToken = process.env.ZOHO_PAYMENTS_REFRESH_TOKEN?.trim() || ''
const enabled = Boolean(accountId && clientId && clientSecret && refreshToken)

if (!enabled && (accountId || clientId || clientSecret || refreshToken)) {
  logger.warn(
    'Zoho Payments is partly configured; set ZOHO_PAYMENTS_ACCOUNT_ID, ZOHO_PAYMENTS_CLIENT_ID, ' +
      'ZOHO_PAYMENTS_CLIENT_SECRET and ZOHO_PAYMENTS_REFRESH_TOKEN to enable it',
  )
}

export const zohoPaymentsConfig = {
  enabled,
  accountId,
  clientId,
  clientSecret,
  refreshToken,
  apiKey: process.env.ZOHO_PAYMENTS_API_KEY?.trim() || '',
  apiUrl: (process.env.ZOHO_PAYMENTS_API_URL?.trim() || 'https://payments.zoho.in/api/v1').replace(/\/+$/, ''),
  accountsUrl: (process.env.ZOHO_ACCOUNTS_URL?.trim() || 'https://accounts.zoho.in').replace(/\/+$/, ''),
  currency: process.env.ZOHO_PAYMENTS_CURRENCY?.trim() || 'INR',
  isTestMode: process.env.ZOHO_PAYMENTS_TEST_MODE?.trim().toLowerCase() === 'true',
}
