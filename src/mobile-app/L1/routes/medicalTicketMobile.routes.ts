import { Router } from 'express'
import { authenticate } from '../../../middlewares/authenticate.js'
import { handleMedicalTicketUpload } from '../../../middlewares/medicalTicketUpload.js'
import { validateBody, validateParams } from '../../../middlewares/validate/index.js'
import {
  cancelMedicalTicketResidentSchema,
  medicalTicketFeedbackSchema,
  medicalTicketIdParamsSchema,
  raiseMedicalTicketSchema,
} from '../../../validations/medicalTicket.validation.js'
import {
  cancelMyMedicalTicket,
  getEmergencyTypes,
  getMyMedicalTicket,
  giveMyMedicalTicketFeedback,
  listMyMedicalTickets,
  raiseMyMedicalTicket,
} from '../controllers/medicalTicketMobile.controller.js'

/** Medical emergencies from the resident app: /api/v1/mobile/l1/medical-tickets */
const router = Router()

router.use(authenticate)

router.get('/emergency-types', getEmergencyTypes)
router.get('/', listMyMedicalTickets)
router.post('/', handleMedicalTicketUpload, validateBody(raiseMedicalTicketSchema), raiseMyMedicalTicket)
router.get('/:id', validateParams(medicalTicketIdParamsSchema), getMyMedicalTicket)
router.post(
  '/:id/cancel',
  validateParams(medicalTicketIdParamsSchema),
  validateBody(cancelMedicalTicketResidentSchema),
  cancelMyMedicalTicket,
)
router.post(
  '/:id/feedback',
  validateParams(medicalTicketIdParamsSchema),
  validateBody(medicalTicketFeedbackSchema),
  giveMyMedicalTicketFeedback,
)

export default router
