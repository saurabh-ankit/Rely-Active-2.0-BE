import { Router } from 'express'
import { exchangeSwitchToken, switchToCrm } from '../controllers/auth.controller.js'
import {
  createSwitchTokenForCrm,
  listEmployeesForCrm,
  syncFromCrm,
  verifyCredentialsForCrm,
} from '../controllers/crmSync.controller.js'
import { getCrmUserOptions } from '../controllers/user.controller.js'
import { authenticate } from '../../middlewares/authenticate.js'
import { requireSuperAdmin } from '../../middlewares/requireSuperAdmin.js'
import { requireSyncKey } from '../../middlewares/requireSyncKey.js'
import { createRateLimiter } from '../../middlewares/rateLimit.js'

const router = Router()

const switchLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 30,
  message: 'Too many switch requests, please try again shortly.',
})

// Rely CRM integration & platform-switching routes (mounted at /api/v1/crm)
router.post('/exchange-switch-token', switchLimiter, exchangeSwitchToken)
router.post('/switch-to-crm', switchLimiter, authenticate, switchToCrm)
router.get('/options', authenticate, requireSuperAdmin, getCrmUserOptions)

// Internal server-to-server endpoints called by Rely CRM (guarded by CRM_BRIDGE_API_KEY)
router.post('/internal/sync-from-crm', requireSyncKey, syncFromCrm)
router.post('/internal/switch-token', requireSyncKey, createSwitchTokenForCrm)
router.get('/internal/employees', requireSyncKey, listEmployeesForCrm)
router.post('/internal/verify-credentials', requireSyncKey, verifyCredentialsForCrm)

export default router
