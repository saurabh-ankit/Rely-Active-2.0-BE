import { Router } from 'express'
import { authenticate } from '../../../middlewares/authenticate.js'
import { handleTaskEvidenceUpload } from '../../../middlewares/taskEvidenceUpload.js'
import { validateBody, validateParams, validateQuery } from '../../../middlewares/validate/index.js'
import {
  listOccurrencesQuerySchema,
  submitOccurrenceSchema,
  taskOccurrenceIdParamSchema,
  upcomingTasksQuerySchema,
} from '../../../validations/taskChecklist.validation.js'
import {
  completeMyTask,
  getMySummary,
  getMyTask,
  getMyTasks,
  getMyUpcomingTasks,
  saveMyTaskProgress,
  startMyTask,
} from '../controllers/taskChecklist.controller.js'

const router = Router()

// Any signed-in staff member: they only ever see and complete the tasks assigned to them.
router.use(authenticate)

const validateId = validateParams(taskOccurrenceIdParamSchema)

router.get('/summary', getMySummary)
router.get('/tasks', validateQuery(listOccurrencesQuerySchema), getMyTasks)
router.get('/upcoming', validateQuery(upcomingTasksQuerySchema), getMyUpcomingTasks)
router.get('/tasks/:id', validateId, getMyTask)
router.post('/tasks/:id/start', validateId, startMyTask)
router.post(
  '/tasks/:id/progress',
  validateId,
  handleTaskEvidenceUpload,
  validateBody(submitOccurrenceSchema),
  saveMyTaskProgress,
)
router.post(
  '/tasks/:id/complete',
  validateId,
  handleTaskEvidenceUpload,
  validateBody(submitOccurrenceSchema),
  completeMyTask,
)

export default router
