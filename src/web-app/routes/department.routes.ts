import { Router } from 'express'
import { createDepartment, getAllDepartments, getDepartmentFlows } from '../controllers/department.controller.js'
import { authenticate } from '../../middlewares/authenticate.js'

const router = Router()

router.use(authenticate)
router.get('/', getAllDepartments)
router.get('/flows', getDepartmentFlows)
router.post('/', createDepartment)

export default router
