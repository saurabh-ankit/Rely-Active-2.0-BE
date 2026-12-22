import { createHash, timingSafeEqual } from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'
import { getInternalSyncApiKey, isCrmIntegrationEnabled } from '../services/crmIntegration.service.js'

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest()
}

/**
 * Guards the Active <-> CRM internal APIs. The integration must be enabled (ACTIVE_CRM_ENABLED=true)
 * and the request must carry an `x-sync-key` header equal to CRM_BRIDGE_API_KEY from .env.
 */
export function requireSyncKey(req: Request, res: Response, next: NextFunction): void {
  if (!isCrmIntegrationEnabled()) {
    res.status(503).json({ success: false, message: 'Internal sync is disabled' })
    return
  }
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
