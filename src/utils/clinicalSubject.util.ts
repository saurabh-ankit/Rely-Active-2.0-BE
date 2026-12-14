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

/** The rows of one person of a household: the resident (no `familyMemberId`) or one family member. */
export const subjectWhere = (residentId: string, familyMemberId?: string | null) => ({
  residentId,
  familyMemberId: familyMemberId ?? null,
})

/** A map key for one person of a household. */
export const subjectKey = (residentId: string, familyMemberId?: string | null) =>
  familyMemberId ? `${residentId}:${familyMemberId}` : residentId

/** What to call the person in a message staff read. */
export const personNoun = (familyMemberId?: string | null) => (familyMemberId ? 'family member' : 'resident')

/** The family member a clinical request is about; null = the resident themselves. */
export function familyMemberOf(res: Response): string | null {
  return (res.locals.familyMemberId as string | null | undefined) ?? null
}
