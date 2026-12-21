import { Router } from 'express'
import { authenticate } from '../../middlewares/authenticate.js'
import { resourceGuard } from '../../middlewares/authorizeResource.js'
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate/index.js'
import {
  assignMedicalTicketSchema,
  cancelMedicalTicketAdminSchema,
  medicalTicketIdParamsSchema,
  medicalTicketListQuerySchema,
} from '../../validations/medicalTicket.validation.js'
import {
  assignMedicalTicketHandler,
  cancelMedicalTicketHandler,
  getMedicalTicket,
  getMedicalTicketAlerts,
  getMedicalTicketAssignees,
  listMedicalTickets,
} from '../controllers/medicalTicket.controller.js'

/** Medical emergencies (web admin): /api/v1/location/:locationId/medical-tickets */
const router = Router({ mergeParams: true })

router.use(authenticate)
// Assign and cancel change a ticket: "update" (not "create", which a POST would mean).
router.use(
  resourceGuard(
    [{ match: /^\/[^/]+\/(assign|cancel)$/, keys: 'MEDICAL.EMERGENCY_TICKETS', action: 'update' }],
    'MEDICAL.EMERGENCY_TICKETS',
  ),
)

router.get('/', validateQuery(medicalTicketListQuerySchema), listMedicalTickets)
router.get('/alerts', getMedicalTicketAlerts)
router.get('/:id', validateParams(medicalTicketIdParamsSchema), getMedicalTicket)
router.get('/:id/assignees', validateParams(medicalTicketIdParamsSchema), getMedicalTicketAssignees)
router.post(
  '/:id/assign',
  validateParams(medicalTicketIdParamsSchema),
  validateBody(assignMedicalTicketSchema),
  assignMedicalTicketHandler,
)
router.post(
  '/:id/cancel',
  validateParams(medicalTicketIdParamsSchema),
  validateBody(cancelMedicalTicketAdminSchema),
  cancelMedicalTicketHandler,
)

export default router
