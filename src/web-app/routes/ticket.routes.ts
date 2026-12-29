import { Router } from 'express'
import { authenticate } from '../../middlewares/authenticate.js'
import { upload } from '../../middlewares/upload.js'
import { authorizeResource } from '../../middlewares/authorizeResource.js'
import { validateBody, validateParams } from '../../middlewares/validate/index.js'
import { handleWorkDetailsUpload } from '../../middlewares/workDetailsUpload.js'
import {
  adminCompleteTicketSchema,
  closeTicketSchema,
  editTicketWorkDetailsSchema,
} from '../../validations/ticketStaff.validation.js'
import {
  adjustTicketChargeSchema,
  saveTicketChargeSchema,
  ticketChargeParamsSchema,
  verifyTicketSchema,
  waiveTicketChargeSchema,
  payTicketVendorSchema,
} from '../../validations/serviceBilling.validation.js'
import {
  addCharge,
  adjustCharge,
  createInvoice,
  editCharge,
  getChargeHistory,
  removeCharge,
  waiveCharge,
  getSettlement,
  payVendor,
} from '../controllers/serviceBilling.controller.js'
import {
  addTicketComment,
  assignTicket,
  closeTicketWithoutCompletion,
  completeTicketWork,
  editTicketWorkDetails,
  createTicket,
  deleteTicket,
  getAssignableEmployees,
  getCategoriesAndSubCategories,
  getPropertyUnitsForLocation,
  getTicketAutoAssignLog,
  getTicketAutoAssignSettings,
  getTicketById,
  getTickets,
  startTicketWork,
  getTicketStats,
  updateTicketAutoAssignSettings,
  updateTicketOptions,
  verifyTicket,
} from '../controllers/ticket.controller.js'

const ticketRouter = Router({ mergeParams: true })

ticketRouter.use(authenticate)

ticketRouter.get('/categories', getCategoriesAndSubCategories)
ticketRouter.get('/units', getPropertyUnitsForLocation)
ticketRouter.get('/assignable-employees', getAssignableEmployees)
ticketRouter.get('/stats', getTicketStats)
ticketRouter.get('/auto-assign-settings', getTicketAutoAssignSettings)
ticketRouter.put('/auto-assign-settings', updateTicketAutoAssignSettings)
ticketRouter.get('/', getTickets)
// A voice note (`audio`) plus up to 10 `photos`; `attachment` is the older single-file field.
ticketRouter.post(
  '/',
  upload.fields([
    { name: 'attachment', maxCount: 1 },
    { name: 'audio', maxCount: 1 },
    { name: 'photos', maxCount: 10 },
  ]),
  createTicket,
)
ticketRouter.get('/:id', getTicketById)
ticketRouter.get('/:id/auto-assign-log', getTicketAutoAssignLog)
ticketRouter.patch('/:id/options', updateTicketOptions)
ticketRouter.patch('/:id/assign', assignTicket)
ticketRouter.patch('/:id/verify', validateBody(verifyTicketSchema), verifyTicket)
// The admin doing the work themselves, or completing it for the assigned staff member
ticketRouter.post('/:id/start-work', startTicketWork)
// Close an Open / In Progress ticket without completing it (raised by mistake, duplicate, …)
ticketRouter.post('/:id/close', validateBody(closeTicketSchema), closeTicketWithoutCompletion)
ticketRouter.post('/:id/complete', handleWorkDetailsUpload, validateBody(adminCompleteTicketSchema), completeTicketWork)
// Correct the invoice amount / photos of a completed ticket
ticketRouter.patch(
  '/:id/work-details',
  handleWorkDetailsUpload,
  validateBody(editTicketWorkDetailsSchema),
  editTicketWorkDetails,
)
// Service and material charges: only people who manage tickets change them outside the work details
const manageCharges = [validateParams(ticketChargeParamsSchema), authorizeResource('TICKETS', 'update')]
ticketRouter.get(
  '/:id/charges/history',
  validateParams(ticketChargeParamsSchema),
  authorizeResource('TICKETS', 'view'),
  getChargeHistory,
)
ticketRouter.post('/:id/charges', manageCharges, validateBody(saveTicketChargeSchema), addCharge)
ticketRouter.put('/:id/charges/:chargeId', manageCharges, validateBody(saveTicketChargeSchema), editCharge)
ticketRouter.delete('/:id/charges/:chargeId', manageCharges, removeCharge)
ticketRouter.post('/:id/charges/:chargeId/waive', manageCharges, validateBody(waiveTicketChargeSchema), waiveCharge)
ticketRouter.post('/:id/charges/:chargeId/adjust', manageCharges, validateBody(adjustTicketChargeSchema), adjustCharge)
ticketRouter.post('/:id/invoice', manageCharges, createInvoice)
// Paying the outsourced person: for people who work petty cash or vendor payments
const EXPENSES = ['EXPENSES.VENDOR_PAYMENTS', 'EXPENSES.PETTY_CASH'] as const
ticketRouter.get(
  '/:id/settlement',
  validateParams(ticketChargeParamsSchema),
  authorizeResource(EXPENSES, 'view'),
  getSettlement,
)
ticketRouter.post(
  '/:id/settlement/payments',
  validateParams(ticketChargeParamsSchema),
  authorizeResource(EXPENSES, 'create'),
  upload.single('bill'),
  validateBody(payTicketVendorSchema),
  payVendor,
)
ticketRouter.post('/:id/comments', upload.single('attachment'), addTicketComment)
ticketRouter.delete('/:id', deleteTicket)

export default ticketRouter
