import { Router } from 'express'
import {
  createDepartment,
  createDesignation,
  deactivateDepartment,
  getAllDepartments,
  getDepartmentFlows,
  getManagedDepartments,
  updateDepartment,
  updateDesignation,
} from '../controllers/department.controller.js'
import { authenticate } from '../../middlewares/authenticate.js'
import { requireSuperAdmin } from '../../middlewares/requireSuperAdmin.js'
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate/index.js'
import {
  changeDepartmentFundsSchema,
  departmentBudgetLocationQuerySchema,
  departmentBudgetParamsSchema,
  departmentBudgetTransactionsQuerySchema,
  saveDepartmentBudgetSchema,
} from '../../validations/departmentBudget.validation.js'
import {
  changeDepartmentFunds,
  getDepartmentBudget,
  getDepartmentBudgetTransactions,
  getLocationBudgets,
  saveDepartmentBudget,
} from '../controllers/departmentBudget.controller.js'

const router = Router()

router.use(authenticate)
router.get('/', getAllDepartments)
router.get('/flows', getDepartmentFlows)
router.get('/manage', getManagedDepartments)

// Manage Budget (Super Admin): a department's per-expense limit and available money, per property.
// Fixed paths first so "budgets" is not read as a department id.
router.get('/budgets', requireSuperAdmin, validateQuery(departmentBudgetLocationQuerySchema), getLocationBudgets)
router.get(
  '/:id/budget',
  requireSuperAdmin,
  validateParams(departmentBudgetParamsSchema),
  validateQuery(departmentBudgetLocationQuerySchema),
  getDepartmentBudget,
)
router.get(
  '/:id/budget/transactions',
  requireSuperAdmin,
  validateParams(departmentBudgetParamsSchema),
  validateQuery(departmentBudgetTransactionsQuerySchema),
  getDepartmentBudgetTransactions,
)
router.put(
  '/:id/budget',
  requireSuperAdmin,
  validateParams(departmentBudgetParamsSchema),
  validateBody(saveDepartmentBudgetSchema),
  saveDepartmentBudget,
)
router.post(
  '/:id/budget/funds',
  requireSuperAdmin,
  validateParams(departmentBudgetParamsSchema),
  validateBody(changeDepartmentFundsSchema),
  changeDepartmentFunds,
)
router.post('/', createDepartment)
router.post('/:id/designations', createDesignation)
router.patch('/designations/:designationId', updateDesignation)
router.patch('/:id', updateDepartment)
router.delete('/:id', deactivateDepartment)

export default router
