import { Router } from 'express'
import { authenticate } from '../../middlewares/authenticate.js'
import { authorizeResource } from '../../middlewares/authorizeResource.js'
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate/index.js'
import {
  expenseApprovalListQuerySchema,
  expenseApprovalLocationParamsSchema,
  expenseApprovalParamsSchema,
  rejectExpenseSchema,
} from '../../validations/expenseApproval.validation.js'
import {
  approveExpense,
  getExpenseApproval,
  listExpenseApprovals,
  listExpenseBudgets,
  rejectExpense,
} from '../controllers/expenseApproval.controller.js'

const APPROVALS = 'EXPENSES.APPROVALS' as const
// Anyone who can raise an expense can see their own requests; deciding needs the approvals permission
// and, in the service, being the person it was sent to (or a Super Admin).
const VIEWERS = [APPROVALS, 'EXPENSES.PETTY_CASH', 'EXPENSES.VENDOR_PAYMENTS'] as const

const router = Router({ mergeParams: true })

router.use(authenticate)
router.use(validateParams(expenseApprovalLocationParamsSchema))

router.get(
  '/',
  authorizeResource([...VIEWERS], 'view'),
  validateQuery(expenseApprovalListQuerySchema),
  listExpenseApprovals,
)
// Fixed path before `/:id`, so "budgets" is not read as a request id.
router.get('/budgets', authorizeResource([...VIEWERS], 'view'), listExpenseBudgets)
router.get(
  '/:id',
  authorizeResource([...VIEWERS], 'view'),
  validateParams(expenseApprovalParamsSchema),
  getExpenseApproval,
)
router.post(
  '/:id/approve',
  authorizeResource(APPROVALS, 'update'),
  validateParams(expenseApprovalParamsSchema),
  approveExpense,
)
router.post(
  '/:id/reject',
  authorizeResource(APPROVALS, 'update'),
  validateParams(expenseApprovalParamsSchema),
  validateBody(rejectExpenseSchema),
  rejectExpense,
)

export default router
