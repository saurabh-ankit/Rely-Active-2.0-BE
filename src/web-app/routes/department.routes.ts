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
  departmentBudgetLocationQuerySchema,
  departmentBudgetParamsSchema,
  saveDepartmentBudgetSchema,
} from '../../validations/departmentBudget.validation.js'
import {
  getDepartmentBudget,
  getLocationBudgets,
  saveDepartmentBudget,
} from '../controllers/departmentBudget.controller.js'

const router = Router()

router.use(authenticate)
router.get('/', getAllDepartments)
router.get('/flows', getDepartmentFlows)
router.get('/manage', getManagedDepartments)

// Manage Budget (Super Admin): a department's per-expense limit, per property. What it has available is its petty cash balance.
// Fixed paths first so "budgets" is not read as a department id.
router.get('/budgets', requireSuperAdmin, validateQuery(departmentBudgetLocationQuerySchema), getLocationBudgets)
router.get(
  '/:id/budget',
  requireSuperAdmin,
  validateParams(departmentBudgetParamsSchema),
  validateQuery(departmentBudgetLocationQuerySchema),
  getDepartmentBudget,
)
router.put(
  '/:id/budget',
  requireSuperAdmin,
  validateParams(departmentBudgetParamsSchema),
  validateBody(saveDepartmentBudgetSchema),
  saveDepartmentBudget,
)
router.post('/', createDepartment)
router.post('/:id/designations', createDesignation)
router.patch('/designations/:designationId', updateDesignation)
router.patch('/:id', updateDepartment)
router.delete('/:id', deactivateDepartment)

export default router
