import type { NextFunction, Request, Response } from 'express'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Clinical routes are addressed by the household (`/residents/:residentId/...`); `?familyMemberId=`
 * narrows them to one family member of that household. It is captured here, before route-level
 * `validateQuery` replaces `req.query` with its parsed (and stripped) copy.
 */
export function captureFamilyMember(req: Request, res: Response, next: NextFunction): void {
  const raw = req.query.familyMemberId
  const value = typeof raw === 'string' ? raw.trim() : ''
  if (value && !UUID_RE.test(value)) {
    res.status(400).json({ success: false, message: 'familyMemberId must be a valid UUID' })
    return
  }
  res.locals.familyMemberId = value || null
  next()
}

/** The family member a clinical request is about; null = the resident themselves. */
export function familyMemberOf(res: Response): string | null {
  return (res.locals.familyMemberId as string | null | undefined) ?? null
}
