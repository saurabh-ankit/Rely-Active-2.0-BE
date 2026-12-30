import { Router } from 'express'
import { authenticate } from '../../middlewares/authenticate.js'
import { authorizeResource } from '../../middlewares/authorizeResource.js'
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate/index.js'
import {
  removeServiceBillingRuleSchema,
  saveServiceBillingRuleSchema,
  serviceBillingAuditQuerySchema,
  serviceBillingLocationParamsSchema,
  serviceBillingRuleParamsSchema,
} from '../../validations/serviceBilling.validation.js'
import { getHistory, getRules, removeRule, saveRule } from '../controllers/serviceBilling.controller.js'

const RESOURCE = 'SETTINGS.SERVICE_BILLING'

const router = Router({ mergeParams: true })

router.use(authenticate)
router.use(validateParams(serviceBillingLocationParamsSchema))

router.get('/rules', authorizeResource(RESOURCE, 'view'), getRules)
router.put('/rules', authorizeResource(RESOURCE, 'update'), validateBody(saveServiceBillingRuleSchema), saveRule)
router.delete(
  '/rules/:ruleId',
  authorizeResource(RESOURCE, 'update'),
  validateParams(serviceBillingRuleParamsSchema),
  validateBody(removeServiceBillingRuleSchema),
  removeRule,
)
router.get('/history', authorizeResource(RESOURCE, 'view'), validateQuery(serviceBillingAuditQuerySchema), getHistory)

export default router
