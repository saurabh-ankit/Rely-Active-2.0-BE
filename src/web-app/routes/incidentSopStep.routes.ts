import { Router } from 'express'
import { authenticate } from '../../middlewares/authenticate.js'
import { authorize } from '../../middlewares/authorize.js'
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate/index.js'
import {
  createIncidentSopStepsSchema,
  incidentSopStepIdParamSchema,
  listIncidentSopStepsQuerySchema,
  reorderIncidentSopStepsSchema,
  updateIncidentSopStepDefinitionSchema,
} from '../../validations/incidentSopStep.validation.js'
import {
  createIncidentSopSteps,
  deleteIncidentSopStep,
  getIncidentSopSteps,
  reorderIncidentSopSteps,
  updateIncidentSopStep,
} from '../controllers/incidentSopStep.controller.js'

const router = Router()

router.use(authenticate)

router.get('/', validateQuery(listIncidentSopStepsQuerySchema), getIncidentSopSteps)
router.post('/', authorize('USER_CREATE'), validateBody(createIncidentSopStepsSchema), createIncidentSopSteps)
router.put('/reorder', authorize('USER_UPDATE'), validateBody(reorderIncidentSopStepsSchema), reorderIncidentSopSteps)
router.put(
  '/:id',
  authorize('USER_UPDATE'),
  validateParams(incidentSopStepIdParamSchema),
  validateBody(updateIncidentSopStepDefinitionSchema),
  updateIncidentSopStep,
)
router.delete('/:id', authorize('USER_DELETE'), validateParams(incidentSopStepIdParamSchema), deleteIncidentSopStep)

export default router
