import { Router } from 'express'
import { getMe, login } from '../controllers/auth.controller.js'
import { getEmployeeCredentialForCrm, listEmployeesForCrm, syncFromCrm } from '../controllers/crmSync.controller.js'
import { authenticate } from '../../middlewares/authenticate.js'
import { requireSyncKey } from '../../middlewares/requireSyncKey.js'
import { validateBody } from '../../middlewares/validate/index.js'
import { loginSchema } from '../../validations/login.validation.js'

const router = Router()

router.post('/login', validateBody(loginSchema), login)
router.post('/internal/sync-from-crm', requireSyncKey, syncFromCrm)
router.get('/internal/employees', requireSyncKey, listEmployeesForCrm)
router.get('/internal/employee-credential/:activeUserId', requireSyncKey, getEmployeeCredentialForCrm)
router.get('/profile', authenticate, getMe)
router.get('/user-profile', authenticate, getMe)
router.get('/me', authenticate, getMe)

export default router
