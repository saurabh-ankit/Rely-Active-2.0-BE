import { Router } from 'express'
import {
  createDepartment,
  deactivateDepartment,
  getAllDepartments,
  getDepartmentFlows,
  getManagedDepartments,
  updateDepartment,
} from '../controllers/department.controller.js'
import { authenticate } from '../../middlewares/authenticate.js'

const router = Router()

router.use(authenticate)
router.get('/', getAllDepartments)
router.get('/flows', getDepartmentFlows)
router.get('/manage', getManagedDepartments)
router.post('/', createDepartment)
router.patch('/:id', updateDepartment)
router.delete('/:id', deactivateDepartment)

export default router
