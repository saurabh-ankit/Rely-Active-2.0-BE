import type { NextFunction, Response } from 'express'
import { assertSubjectAlive } from '../models/deceasedGuard.js'
import { verifyToken } from '../utils/jwt.js'
import { authenticate, type AuthenticatedRequest } from './authenticate.js'
import { HttpError } from './error/http-error.js'

export const SERVICES_STOPPED_MESSAGE = 'All services have been stopped. You can only view your information.'

/** True for a valid resident, family member or guardian token. */
function isResidentRequest(authHeader: string | undefined): boolean {
  if (!authHeader?.startsWith('Bearer ')) return false
  try {
    return !!verifyToken(authHeader.substring(7)).roles?.some((role) => role.startsWith('RESIDENT'))
  } catch {
    return false
  }
}

/**
 * Mounted on the resident app's API: once a person's death is recorded they (or a guardian acting for
 * them) can read everything but change nothing. Signing in and notifications keep working.
 */
export async function blockStoppedResidentWrites(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const readOnly = ['GET', 'HEAD', 'OPTIONS'].includes(req.method)
  const exempt = req.path.endsWith('/login') || req.path.startsWith('/notifications')
  if (readOnly || exempt || !isResidentRequest(req.headers.authorization)) {
    next()
    return
  }
  await authenticate(req, res, async () => {
    try {
      await assertSubjectAlive({
        get: () => ({ residentId: req.user?.residentId, familyMemberId: req.user?.familyMemberId ?? null }),
      })
      next()
    } catch (err) {
      if (err instanceof HttpError) {
        res.status(err.status).json({ success: false, message: SERVICES_STOPPED_MESSAGE })
        return
      }
      next(err)
    }
  })
}
