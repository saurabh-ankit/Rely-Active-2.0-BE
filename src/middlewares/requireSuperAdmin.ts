import type { NextFunction, Response } from 'express'
import type { AuthenticatedRequest } from './authenticate.js'
import { isUserSuperAdmin } from '../services/superAdmin.service.js'

/** Allows access only to authenticated Active Super Admins. */
export async function requireSuperAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!req.user?.id || req.user.residentId || req.user.guardianId || req.user.familyMemberId) {
      res.status(403).json({ success: false, message: 'Forbidden: Super Admin access required.' })
      return
    }
    if (!(await isUserSuperAdmin(req.user.id))) {
      res.status(403).json({ success: false, message: 'Forbidden: Super Admin access required.' })
      return
    }
    next()
  } catch (err) {
    next(err)
  }
}
