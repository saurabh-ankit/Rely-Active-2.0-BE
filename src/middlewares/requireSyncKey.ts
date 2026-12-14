import { createHash, timingSafeEqual } from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'
import { getInternalSyncApiKey } from '../services/crmIntegration.service.js'

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest()
}

/**
 * Guards the Active <-> CRM internal APIs. The only way in is an `x-sync-key` header equal to
 * INTERNAL_SYNC_API_KEY from .env. With no (valid) key configured the APIs stay closed (503).
 */
export function requireSyncKey(req: Request, res: Response, next: NextFunction): void {
  const expected = getInternalSyncApiKey()
  if (!expected) {
    res.status(503).json({ success: false, message: 'Internal sync is not configured' })
    return
  }
  const provided = req.headers['x-sync-key']
  // Hashing both sides gives equal-length buffers, so the comparison is constant time.
  if (typeof provided !== 'string' || !timingSafeEqual(digest(provided), digest(expected))) {
    res.status(401).json({ success: false, message: 'Invalid sync key' })
    return
  }
  next()
}
