import { Router } from 'express'
import { authenticate } from '../../middlewares/authenticate.js'
import { authorizeResource } from '../../middlewares/authorizeResource.js'
import { upload } from '../../middlewares/upload.js'
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate/index.js'
import {
  analyticsQuerySchema,
  createPettyCashCategorySchema,
  createPettyCashSchema,
  departmentBalancesQuerySchema,
  pettyCashCategoryParamsSchema,
  pettyCashEntryParamsSchema,
  pettyCashListQuerySchema,
  pettyCashLocationParamsSchema,
  updatePettyCashCategorySchema,
  updatePettyCashSchema,
} from '../../validations/pettyCash.validation.js'
import {
  createPettyCash,
  createPettyCashCategory,
  deletePettyCash,
  deletePettyCashCategory,
  exportPettyCashAnalytics,
  getPettyCashAnalytics,
  getPettyCashById,
  getPettyCashCategories,
  getPettyCashEntries,
  getPettyCashDepartmentBalances,
  getPettyCashSummary,
  updatePettyCash,
  updatePettyCashCategory,
} from '../controllers/pettyCash.controller.js'

const RESOURCE = 'EXPENSES.PETTY_CASH' as const
const receiptUpload = upload.fields([{ name: 'receipts', maxCount: 1 }])

const router = Router({ mergeParams: true })

router.use(authenticate)
router.use(validateParams(pettyCashLocationParamsSchema))

// Summary (metric cards), department balances (paged), analytics and the petty cash log.
router.get('/summary', authorizeResource(RESOURCE, 'view'), getPettyCashSummary)
router.get(
  '/department-balances',
  authorizeResource(RESOURCE, 'view'),
  validateQuery(departmentBalancesQuerySchema),
  getPettyCashDepartmentBalances,
)
router.get(
  '/analytics',
  authorizeResource(RESOURCE, 'view'),
  validateQuery(analyticsQuerySchema),
  getPettyCashAnalytics,
)
router.get(
  '/analytics/export/xlsx',
  authorizeResource(RESOURCE, 'view'),
  validateQuery(analyticsQuerySchema),
  exportPettyCashAnalytics,
)
router.get('/', authorizeResource(RESOURCE, 'view'), validateQuery(pettyCashListQuerySchema), getPettyCashEntries)

// Categories (declared before `/:id` so "categories" is not read as an entry id).
router.get('/categories', authorizeResource(RESOURCE, 'view'), getPettyCashCategories)
router.post(
  '/categories',
  authorizeResource(RESOURCE, 'create'),
  validateBody(createPettyCashCategorySchema),
  createPettyCashCategory,
)
router.put(
  '/categories/:categoryId',
  authorizeResource(RESOURCE, 'update'),
  validateParams(pettyCashCategoryParamsSchema),
  validateBody(updatePettyCashCategorySchema),
  updatePettyCashCategory,
)
router.delete(
  '/categories/:categoryId',
  authorizeResource(RESOURCE, 'delete'),
  validateParams(pettyCashCategoryParamsSchema),
  deletePettyCashCategory,
)

// Entries.
router.get('/:id', authorizeResource(RESOURCE, 'view'), validateParams(pettyCashEntryParamsSchema), getPettyCashById)
router.post(
  '/',
  authorizeResource(RESOURCE, 'create'),
  receiptUpload,
  validateBody(createPettyCashSchema),
  createPettyCash,
)
router.put(
  '/:id',
  authorizeResource(RESOURCE, 'update'),
  validateParams(pettyCashEntryParamsSchema),
  receiptUpload,
  validateBody(updatePettyCashSchema),
  updatePettyCash,
)
router.delete(
  '/:id',
  authorizeResource(RESOURCE, 'delete'),
  validateParams(pettyCashEntryParamsSchema),
  deletePettyCash,
)

export default router
