import { Router } from 'express'
import { authenticate } from '../../../middlewares/authenticate.js'
import { handleMedicalTicketUpload } from '../../../middlewares/medicalTicketUpload.js'
import { validateBody, validateParams } from '../../../middlewares/validate/index.js'
import { closeMedicalTicketSchema, medicalTicketIdParamsSchema } from '../../../validations/medicalTicket.validation.js'
import {
  acknowledgeAssignedMedicalTicket,
  closeAssignedMedicalTicket,
  getAssignedMedicalTicket,
  listMyAssignedMedicalTickets,
  startAssignedMedicalTicket,
} from '../controllers/medicalTicketStaff.controller.js'

/** Medical emergencies assigned to a doctor or nurse: /api/v1/mobile/l3/medical-tickets */
const router = Router()

router.use(authenticate)

router.get('/', listMyAssignedMedicalTickets)
router.get('/:id', validateParams(medicalTicketIdParamsSchema), getAssignedMedicalTicket)
router.post('/:id/acknowledge', validateParams(medicalTicketIdParamsSchema), acknowledgeAssignedMedicalTicket)
router.post('/:id/start', validateParams(medicalTicketIdParamsSchema), startAssignedMedicalTicket)
router.post(
  '/:id/close',
  validateParams(medicalTicketIdParamsSchema),
  // multipart: notes?, photos[≤3]?, audio? (plain JSON { notes } still works)
  handleMedicalTicketUpload,
  validateBody(closeMedicalTicketSchema),
  closeAssignedMedicalTicket,
)

export default router
