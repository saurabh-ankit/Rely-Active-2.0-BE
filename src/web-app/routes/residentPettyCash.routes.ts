import { Router } from 'express'
import { authorizeResource } from '../../middlewares/authorizeResource.js'
import { upload } from '../../middlewares/upload.js'
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate/index.js'
import {
  createResidentPettyCashSchema,
  residentPettyCashEntryParamsSchema,
  residentPettyCashListQuerySchema,
  residentPettyCashParamsSchema,
  updateResidentPettyCashSchema,
} from '../../validations/residentPettyCash.validation.js'
import {
  createResidentPettyCashEntry,
  deleteResidentPettyCashEntry,
  exportResidentPettyCash,
  getResidentPettyCashEntry,
  getResidentPettyCashSummary,
  listResidentPettyCash,
  updateResidentPettyCashEntry,
} from '../controllers/residentPettyCash.controller.js'

/**
 * Mounted at /residents/:residentId/petty-cash. The parent router has already authenticated the
 * caller and blocked writes for a deceased resident.
 */
const router = Router({ mergeParams: true })

const KEY = 'RESIDENT.PETTY_CASH'
const uploadProof = upload.fields([{ name: 'proof', maxCount: 1 }])

router.get(
  '/summary',
  authorizeResource(KEY, 'view'),
  validateParams(residentPettyCashParamsSchema),
  getResidentPettyCashSummary,
)
router.get(
  '/export',
  authorizeResource(KEY, 'view'),
  validateParams(residentPettyCashParamsSchema),
  exportResidentPettyCash,
)
router.get(
  '/',
  authorizeResource(KEY, 'view'),
  validateParams(residentPettyCashParamsSchema),
  validateQuery(residentPettyCashListQuerySchema),
  listResidentPettyCash,
)
router.get(
  '/:id',
  authorizeResource(KEY, 'view'),
  validateParams(residentPettyCashEntryParamsSchema),
  getResidentPettyCashEntry,
)
router.post(
  '/',
  authorizeResource(KEY, 'create'),
  validateParams(residentPettyCashParamsSchema),
  uploadProof,
  validateBody(createResidentPettyCashSchema),
  createResidentPettyCashEntry,
)
router.put(
  '/:id',
  authorizeResource(KEY, 'update'),
  validateParams(residentPettyCashEntryParamsSchema),
  uploadProof,
  validateBody(updateResidentPettyCashSchema),
  updateResidentPettyCashEntry,
)
router.delete(
  '/:id',
  authorizeResource(KEY, 'delete'),
  validateParams(residentPettyCashEntryParamsSchema),
  deleteResidentPettyCashEntry,
)

export default router
