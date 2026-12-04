import type { Response } from 'express'
import type { AuthenticatedRequest } from '../../../middlewares/authenticate.js'
import { HttpError } from '../../../middlewares/error/http-error.js'
import {
  acknowledgeHospitalizationRequest,
  createDoctorHospitalizationRequest,
  listDoctorHospitalizationReviews,
} from '../../../services/residentHospitalization.service.js'
import type {
  AcknowledgeHospitalizationInput,
  CreateDoctorHospitalizationRequestInput,
} from '../../../validations/residentHospitalization.validation.js'
import { familyMemberOf } from '../../../utils/clinicalSubject.util.js'
import { assertDoctorClinicalAccess } from './doctorClinical.controller.js'

function sendError(res: Response, err: unknown, label: string): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ success: false, message: err.message })
    return
  }
  console.error(label, err)
  res.status(500).json({ success: false, message: err instanceof Error ? err.message : 'Unknown error' })
}

/** GET /mobile/l3/medical/doctor/hospitalization-requests?status=PENDING|ACKNOWLEDGED */
export async function listHospitalizationReviews(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const doctorId = req.user?.id
    if (!doctorId) {
      res.status(401).json({ success: false, message: 'Unauthorized' })
      return
    }
    const status = req.query.status === 'ACKNOWLEDGED' ? 'ACKNOWLEDGED' : 'PENDING'
    const data = await listDoctorHospitalizationReviews(doctorId, status)
    res.status(200).json({ success: true, message: 'Hospitalization requests fetched', data })
  } catch (err) {
    sendError(res, err, 'listHospitalizationReviews')
  }
}

/** POST /mobile/l3/medical/doctor/hospitalization-requests/:id/acknowledge */
export async function acknowledgeHospitalization(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const doctorId = req.user?.id
    if (!doctorId) {
      res.status(401).json({ success: false, message: 'Unauthorized' })
      return
    }
    const data = await acknowledgeHospitalizationRequest({
      requestId: String(req.params.id),
      doctorId,
      input: req.body as AcknowledgeHospitalizationInput,
    })
    res.status(200).json({ success: true, message: 'Hospitalization request approved', data })
  } catch (err) {
    sendError(res, err, 'acknowledgeHospitalization')
  }
}

/** POST /mobile/l3/medical/doctor/residents/:residentId/hospitalization/requests */
export async function initiateHospitalization(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const doctorId = req.user?.id
    if (!doctorId) {
      res.status(401).json({ success: false, message: 'Unauthorized' })
      return
    }
    const residentId = String(req.params.residentId)
    const familyMemberId = familyMemberOf(res)
    const access = await assertDoctorClinicalAccess(req, residentId, familyMemberId)
    if (!access.ok) {
      res.status(access.status).json({ success: false, message: access.message })
      return
    }
    const data = await createDoctorHospitalizationRequest({
      residentId,
      familyMemberId,
      doctorId,
      input: req.body as CreateDoctorHospitalizationRequestInput,
    })
    res.status(201).json({ success: true, message: 'Hospitalization request sent to admin', data })
  } catch (err) {
    sendError(res, err, 'initiateHospitalization')
  }
}
