import type { Response } from 'express'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import { HttpError } from '../../middlewares/error/http-error.js'
import {
  getHospitalDeathDefaults,
  getResidentLifeRecord,
  initiateMccd,
  recordHospitalDeath,
  saveMccdDocument,
} from '../../services/residentLifeRecord.service.js'
import { familyMemberOf } from '../../utils/clinicalSubject.util.js'
import type {
  LifeRecordMomentInput,
  RecordHospitalDeathInput,
  SaveMccdDocumentInput,
} from '../../validations/residentLifeRecord.validation.js'

function sendError(res: Response, err: unknown, logLabel: string): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ success: false, message: err.message })
    return
  }
  console.error(logLabel, err)
  res.status(500).json({ success: false, message: err instanceof Error ? err.message : 'Unknown error' })
}

/** GET /residents/:residentId/life-record */
export async function getLifeRecord(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await getResidentLifeRecord(String(req.params.residentId), familyMemberOf(res))
    res.status(200).json({ success: true, message: 'Life record fetched', data })
  } catch (err) {
    sendError(res, err, 'getLifeRecord')
  }
}

/** POST /residents/:residentId/life-record */
export async function initiateResidentMccd(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await initiateMccd({
      residentId: String(req.params.residentId),
      familyMemberId: familyMemberOf(res),
      input: req.body as LifeRecordMomentInput,
      userId: req.user?.id ?? null,
    })
    res.status(201).json({ success: true, message: 'MCCD process initiated', data })
  } catch (err) {
    sendError(res, err, 'initiateResidentMccd')
  }
}

/** PUT /residents/:residentId/life-record/document (multipart, optional `certificateFile`) */
export async function saveResidentMccdDocument(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await saveMccdDocument({
      residentId: String(req.params.residentId),
      familyMemberId: familyMemberOf(res),
      input: req.body as SaveMccdDocumentInput,
      file: req.file,
      userId: req.user?.id ?? null,
    })
    res.status(200).json({ success: true, message: 'MCCD document saved', data })
  } catch (err) {
    sendError(res, err, 'saveResidentMccdDocument')
  }
}

/** GET /residents/:residentId/life-record/hospital-death */
export async function getResidentHospitalDeathDefaults(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await getHospitalDeathDefaults(String(req.params.residentId), familyMemberOf(res))
    res.status(200).json({ success: true, message: 'MCCD details fetched', data })
  } catch (err) {
    sendError(res, err, 'getResidentHospitalDeathDefaults')
  }
}

/** POST /residents/:residentId/life-record/hospital-death (multipart, `certificateFile`) */
export async function recordResidentHospitalDeath(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = req.user?.id
    if (!userId) throw new HttpError(401, 'Unauthorized')
    const data = await recordHospitalDeath({
      residentId: String(req.params.residentId),
      familyMemberId: familyMemberOf(res),
      input: req.body as RecordHospitalDeathInput,
      file: req.file,
      userId,
    })
    res.status(201).json({ success: true, message: 'MCCD document saved', data })
  } catch (err) {
    sendError(res, err, 'recordResidentHospitalDeath')
  }
}
