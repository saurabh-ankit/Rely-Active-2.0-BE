import { familyMemberOf } from '../../utils/clinicalSubject.util.js'
import type { Response } from 'express'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import { HttpError } from '../../middlewares/error/http-error.js'
import { getInOutStatus, markResidentIn, markResidentOut } from '../../services/residentInOut.service.js'
import type { MarkResidentInInput, MarkResidentOutInput } from '../../validations/residentInOut.validation.js'

function sendError(res: Response, err: unknown, logLabel: string): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ success: false, message: err.message })
    return
  }
  console.error(logLabel, err)
  res.status(500).json({ success: false, message: err instanceof Error ? err.message : 'Unknown error' })
}

/** GET /residents/:residentId/in-out */
export async function getResidentInOut(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await getInOutStatus(String(req.params.residentId), familyMemberOf(res))
    res.status(200).json({ success: true, message: 'Resident in/out status fetched', data })
  } catch (err) {
    sendError(res, err, 'getResidentInOut')
  }
}

/** POST /residents/:residentId/in-out/out */
export async function markOut(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await markResidentOut({
      residentId: String(req.params.residentId),
      familyMemberId: familyMemberOf(res),
      input: req.body as MarkResidentOutInput,
      userId: req.user?.id ?? null,
    })
    res.status(201).json({ success: true, message: 'Resident marked out', data })
  } catch (err) {
    sendError(res, err, 'markOut')
  }
}

/** POST /residents/:residentId/in-out/in */
export async function markIn(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await markResidentIn({
      residentId: String(req.params.residentId),
      familyMemberId: familyMemberOf(res),
      input: req.body as MarkResidentInInput,
      userId: req.user?.id ?? null,
    })
    res.status(200).json({ success: true, message: 'Resident marked in', data })
  } catch (err) {
    sendError(res, err, 'markIn')
  }
}
