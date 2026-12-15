import { Router } from 'express'
import { exchangeSwitchToken, switchToCrm } from '../controllers/auth.controller.js'
import {
  createSwitchTokenForCrm,
  getEmployeeCredentialForCrm,
  listEmployeesForCrm,
  syncFromCrm,
} from '../controllers/crmSync.controller.js'
import { getCrmUserOptions } from '../controllers/user.controller.js'
import { authenticate } from '../../middlewares/authenticate.js'
import { authorize } from '../../middlewares/authorize.js'
import { requireSyncKey } from '../../middlewares/requireSyncKey.js'

const router = Router()

// Rely CRM integration & platform-switching routes (mounted at /api/v1/crm)
router.post('/exchange-switch-token', exchangeSwitchToken)
router.post('/switch-to-crm', authenticate, switchToCrm)
router.get('/options', authenticate, authorize('USER_VIEW'), getCrmUserOptions)

// Internal server-to-server endpoints called by Rely CRM (guarded by CRM_BRIDGE_API_KEY)
router.post('/internal/sync-from-crm', requireSyncKey, syncFromCrm)
router.post('/internal/switch-token', requireSyncKey, createSwitchTokenForCrm)
router.get('/internal/employees', requireSyncKey, listEmployeesForCrm)
router.get('/internal/employee-credential/:activeUserId', requireSyncKey, getEmployeeCredentialForCrm)

export default router
