import type { Response } from 'express'
import { logger } from '../config/logger.js'
import { MedicalTicketError } from '../services/medicalTicket.service.js'

/** A success reply: `{ success, message, data }`. */
export const sendMedical = (res: Response, status: number, message: string, data?: unknown) =>
  res.status(status).json({ success: true, message, ...(data !== undefined ? { data } : {}) })

/**
 * A failure reply the apps can show as is: `{ success: false, message, code }` (plus `data` when the
 * app needs it, e.g. OFF_SHIFT). Unexpected errors are logged and get `fallback`, never the raw
 * error text.
 */
export function sendMedicalError(res: Response, error: unknown, fallback: string) {
  if (error instanceof MedicalTicketError) {
    return res.status(error.status).json({
      success: false,
      message: error.message,
      code: error.code,
      ...(error.data !== undefined ? { data: error.data } : {}),
    })
  }
  logger.error({ err: error }, `[MEDICAL TICKET] ${fallback}`)
  return res.status(500).json({ success: false, message: fallback, code: 'SERVER_ERROR' })
}
