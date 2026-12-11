import type { Response } from 'express'
import type { AuthenticatedRequest } from '../../../middlewares/authenticate.js'
import { HttpError } from '../../../middlewares/error/http-error.js'
import {
  confirmMccd,
  confirmMccdForResident,
  listDoctorLifeRecords,
  listMccdCandidates,
  rejectMccd,
} from '../../../services/residentLifeRecord.service.js'
import type {
  ConfirmResidentMccdInput,
  LifeRecordMomentInput,
} from '../../../validations/residentLifeRecord.validation.js'

function sendError(res: Response, err: unknown, label: string): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ success: false, message: err.message })
    return
  }
  console.error(label, err)
  res.status(500).json({ success: false, message: err instanceof Error ? err.message : 'Unknown error' })
}

/** GET /mobile/l3/medical/doctor/life-records?status=PENDING|DECIDED|CONFIRMED */
export async function listLifeRecords(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const doctorId = req.user?.id
    if (!doctorId) {
      res.status(401).json({ success: false, message: 'Unauthorized' })
      return
    }
    const { status } = req.query
    const filter = status === 'DECIDED' || status === 'CONFIRMED' ? status : 'PENDING'
    const data = await listDoctorLifeRecords(doctorId, filter)
    res.status(200).json({ success: true, message: 'Life records fetched', data })
  } catch (err) {
    sendError(res, err, 'listLifeRecords')
  }
}

/** POST /mobile/l3/medical/doctor/life-records/:id/confirm */
export async function confirmLifeRecord(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const doctorId = req.user?.id
    if (!doctorId) {
      res.status(401).json({ success: false, message: 'Unauthorized' })
      return
    }
    const data = await confirmMccd({ id: String(req.params.id), doctorId, input: req.body as LifeRecordMomentInput })
    res.status(200).json({ success: true, message: 'MCCD confirmed', data })
  } catch (err) {
    sendError(res, err, 'confirmLifeRecord')
  }
}

/** POST /mobile/l3/medical/doctor/life-records/:id/reject */
export async function rejectLifeRecord(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const doctorId = req.user?.id
    if (!doctorId) {
      res.status(401).json({ success: false, message: 'Unauthorized' })
      return
    }
    const data = await rejectMccd({ id: String(req.params.id), doctorId })
    res.status(200).json({ success: true, message: 'MCCD request rejected', data })
  } catch (err) {
    sendError(res, err, 'rejectLifeRecord')
  }
}

/** GET /mobile/l3/medical/doctor/life-records/residents */
export async function listLifeRecordResidents(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const doctorId = req.user?.id
    if (!doctorId) {
      res.status(401).json({ success: false, message: 'Unauthorized' })
      return
    }
    const data = await listMccdCandidates(doctorId)
    res.status(200).json({ success: true, message: 'Residents fetched', data })
  } catch (err) {
    sendError(res, err, 'listLifeRecordResidents')
  }
}

/** POST /mobile/l3/medical/doctor/life-records */
export async function recordResidentDeath(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const doctorId = req.user?.id
    if (!doctorId) {
      res.status(401).json({ success: false, message: 'Unauthorized' })
      return
    }
    const data = await confirmMccdForResident({ doctorId, input: req.body as ConfirmResidentMccdInput })
    res.status(201).json({ success: true, message: 'MCCD confirmed', data })
  } catch (err) {
    sendError(res, err, 'recordResidentDeath')
  }
}
