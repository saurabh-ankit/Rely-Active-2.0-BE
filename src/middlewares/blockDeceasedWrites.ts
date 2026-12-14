import type { NextFunction, Request, Response } from 'express'
import { assertSubjectAlive } from '../models/deceasedGuard.js'
import { familyMemberOf } from '../utils/clinicalSubject.util.js'
import { HttpError } from './error/http-error.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Mounted on `/:residentId`: once a death is recorded that person's records are read-only.
 * Two things stay writable: the MCCD itself, and the household record (`/residents/:id`), which
 * also holds the family members who are still living.
 */
export async function blockDeceasedWrites(req: Request, res: Response, next: NextFunction): Promise<void> {
  const residentId = String(req.params.residentId)
  const readOnly = ['GET', 'HEAD', 'OPTIONS'].includes(req.method)
  if (readOnly || req.path === '/' || req.path.startsWith('/life-record') || !UUID_RE.test(residentId)) {
    next()
    return
  }
  try {
    await assertSubjectAlive({ get: () => ({ residentId, familyMemberId: familyMemberOf(res) }) })
    next()
  } catch (err) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ success: false, message: err.message })
      return
    }
    next(err)
  }
}
