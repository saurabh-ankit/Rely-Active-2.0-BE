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

const router = Router()

router.use(authenticate)
router.get('/', getAllDepartments)
router.get('/flows', getDepartmentFlows)
router.get('/manage', getManagedDepartments)
router.post('/', createDepartment)
router.post('/:id/designations', createDesignation)
router.patch('/designations/:designationId', updateDesignation)
router.patch('/:id', updateDepartment)
router.delete('/:id', deactivateDepartment)

export default router
