import { Router } from 'express'
import { authenticate } from '../../../middlewares/authenticate.js'
import { listPropertyEvents, requireEventStaff } from '../controllers/eventStaff.controller.js'

/** Event department staff: the events at the property the app is showing. */
const router = Router()

router.use(authenticate, requireEventStaff)
router.get('/', listPropertyEvents)

export default router
