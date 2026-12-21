import { Router } from 'express'
import { authenticate } from '../../middlewares/authenticate.js'
import { authorizeResource } from '../../middlewares/authorizeResource.js'
import { upload } from '../../middlewares/upload.js'
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate/index.js'
import {
  payablePoQuerySchema,
  poPaymentParamsSchema,
  poPaymentsParamsSchema,
  recordPoPaymentSchema,
} from '../../validations/poPayment.validation.js'
import {
  payableServiceQuerySchema,
  recordServicePaymentSchema,
  servicePaymentParamsSchema,
  servicePaymentsParamsSchema,
} from '../../validations/assetServicePayment.validation.js'
import {
  addVendorPaymentDocumentsSchema,
  createVendorPaymentSchema,
  updateVendorPaymentSchema,
  vendorPaymentDocumentParamsSchema,
  vendorPaymentListQuerySchema,
  vendorPaymentLocationParamsSchema,
  vendorPaymentParamsSchema,
} from '../../validations/vendorPayment.validation.js'
import {
  addVendorPaymentDocuments,
  createVendorPayment,
  deleteVendorPayment,
  exportVendorPayments,
  getVendorPaymentById,
  getPayableAssetServices,
  getAssetServicePayments,
  getPayablePurchaseOrders,
  getPurchaseOrderPayments,
  getVendorPaymentOptions,
  listVendorPayments,
  recordPoPayment,
  recordServicePayment,
  removeVendorPaymentDocument,
  voidPoPayment,
  voidServicePayment,
  updateVendorPayment,
} from '../controllers/vendorPayment.controller.js'

// Anyone who can work the register — or the petty cash it mirrors — may use it.
const RESOURCES = ['EXPENSES.VENDOR_PAYMENTS', 'EXPENSES.PETTY_CASH'] as const
const documentUpload = upload.array('files', 10)
const invoiceUpload = upload.fields([{ name: 'invoice', maxCount: 1 }])

const router = Router({ mergeParams: true })

router.use(authenticate)
router.use(validateParams(vendorPaymentLocationParamsSchema))

// Fixed paths first, so "export" and "options" are not read as a record id.
router.get(
  '/export/xlsx',
  authorizeResource([...RESOURCES], 'view'),
  validateQuery(vendorPaymentListQuerySchema),
  exportVendorPayments,
)
router.get('/options', authorizeResource([...RESOURCES], 'view'), getVendorPaymentOptions)

// Purchase orders: what is left to pay, a payment against them, and taking one back.
router.get(
  '/purchase-orders',
  authorizeResource([...RESOURCES], 'view'),
  validateQuery(payablePoQuerySchema),
  getPayablePurchaseOrders,
)
router.get(
  '/purchase-orders/:poId/payments',
  authorizeResource([...RESOURCES], 'view'),
  validateParams(poPaymentsParamsSchema),
  getPurchaseOrderPayments,
)
router.post(
  '/po-payments',
  authorizeResource([...RESOURCES], 'create'),
  invoiceUpload,
  validateBody(recordPoPaymentSchema),
  recordPoPayment,
)
router.delete(
  '/po-payments/:paymentId',
  authorizeResource([...RESOURCES], 'delete'),
  validateParams(poPaymentParamsSchema),
  voidPoPayment,
)

// Asset services: completed service logs with a balance to pay, a payment against them, and taking one back.
router.get(
  '/asset-services',
  authorizeResource([...RESOURCES], 'view'),
  validateQuery(payableServiceQuerySchema),
  getPayableAssetServices,
)
router.get(
  '/asset-services/:serviceLogId/payments',
  authorizeResource([...RESOURCES], 'view'),
  validateParams(servicePaymentsParamsSchema),
  getAssetServicePayments,
)
router.post(
  '/service-payments',
  authorizeResource([...RESOURCES], 'create'),
  invoiceUpload,
  validateBody(recordServicePaymentSchema),
  recordServicePayment,
)
router.delete(
  '/service-payments/:paymentId',
  authorizeResource([...RESOURCES], 'delete'),
  validateParams(servicePaymentParamsSchema),
  voidServicePayment,
)

router.get(
  '/',
  authorizeResource([...RESOURCES], 'view'),
  validateQuery(vendorPaymentListQuerySchema),
  listVendorPayments,
)
router.get(
  '/:id',
  authorizeResource([...RESOURCES], 'view'),
  validateParams(vendorPaymentParamsSchema),
  getVendorPaymentById,
)

router.post(
  '/',
  authorizeResource([...RESOURCES], 'create'),
  documentUpload,
  validateBody(createVendorPaymentSchema),
  createVendorPayment,
)
router.put(
  '/:id',
  authorizeResource([...RESOURCES], 'update'),
  validateParams(vendorPaymentParamsSchema),
  documentUpload,
  validateBody(updateVendorPaymentSchema),
  updateVendorPayment,
)
router.post(
  '/:id/documents',
  authorizeResource([...RESOURCES], 'update'),
  validateParams(vendorPaymentParamsSchema),
  documentUpload,
  validateBody(addVendorPaymentDocumentsSchema),
  addVendorPaymentDocuments,
)
router.delete(
  '/:id/documents/:docId',
  authorizeResource([...RESOURCES], 'update'),
  validateParams(vendorPaymentDocumentParamsSchema),
  removeVendorPaymentDocument,
)
router.delete(
  '/:id',
  authorizeResource([...RESOURCES], 'delete'),
  validateParams(vendorPaymentParamsSchema),
  deleteVendorPayment,
)

export default router
