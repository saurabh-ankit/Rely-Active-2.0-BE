import { familyMemberOf } from '../../utils/clinicalSubject.util.js'
import type { Response } from 'express'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import { HttpError } from '../../middlewares/error/http-error.js'
import {
  listPausableServices,
  listServicePauses,
  pauseServices,
  resumeServices,
} from '../../services/residentServicePause.service.js'
import type { PauseServicesInput, ResumeServicesInput } from '../../validations/residentServicePause.validation.js'

function sendError(res: Response, err: unknown, logLabel: string): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ success: false, message: err.message })
    return
  }
  console.error(logLabel, err)
  res.status(500).json({ success: false, message: err instanceof Error ? err.message : 'Unknown error' })
}

/** GET /residents/:residentId/service-pauses/available — active services that can be paused */
export async function getAvailableServicesToPause(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await listPausableServices(String(req.params.residentId), familyMemberOf(res))
    res.status(200).json({ success: true, message: 'Pausable services fetched', data })
  } catch (err) {
    sendError(res, err, 'getAvailableServicesToPause')
  }
}

/** GET /residents/:residentId/service-pauses?includeResumed=true */
export async function getResidentServicePauses(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const includeResumed = (req.query as { includeResumed?: unknown }).includeResumed === true
    const data = await listServicePauses(String(req.params.residentId), includeResumed, familyMemberOf(res))
    res.status(200).json({ success: true, message: 'Service pauses fetched', data })
  } catch (err) {
    sendError(res, err, 'getResidentServicePauses')
  }
}

/** POST /residents/:residentId/service-pauses */
export async function pauseResidentServices(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await pauseServices({
      residentId: String(req.params.residentId),
      familyMemberId: familyMemberOf(res),
      input: req.body as PauseServicesInput,
      userId: req.user?.id ?? null,
    })
    res.status(201).json({ success: true, message: 'Services paused', data })
  } catch (err) {
    sendError(res, err, 'pauseResidentServices')
  }
}

/** POST /residents/:residentId/service-pauses/resume */
export async function resumeResidentServices(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await resumeServices({
      residentId: String(req.params.residentId),
      familyMemberId: familyMemberOf(res),
      pauseIds: (req.body as ResumeServicesInput).pauseIds,
      userId: req.user?.id ?? null,
    })
    res.status(200).json({ success: true, message: 'Services resumed', data })
  } catch (err) {
    sendError(res, err, 'resumeResidentServices')
  }
}
