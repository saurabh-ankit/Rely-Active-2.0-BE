import { Router } from 'express'
import {
  assignUserRole,
  createUser,
  getAllUsers,
  getCrmReportingManagers,
  getCrmUserOptions,
  getSelfProfile,
  getUserAccessibleProperties,
  getUserById,
  updateSelfProfile,
  updateUser,
  updateUserProperties,
} from '../controllers/user.controller.js'
import {
  getEmployeeActivityRecords,
  getEmployeeActivitySummary,
  getEmployeeWorkLog,
} from '../controllers/employeeActivity.controller.js'
import { authenticate } from '../../middlewares/authenticate.js'
import { authorize } from '../../middlewares/authorize.js'
import { authorizeResource } from '../../middlewares/authorizeResource.js'
import { validateBody } from '../../middlewares/validate/index.js'
import { assignUserRoleSchema, createUserSchema, updateUserSchema } from '../../validations/user.validation.js'
import { upload } from '../../middlewares/upload.js'

const router = Router()

const uploadUserPhoto = upload.fields([
  { name: 'photo', maxCount: 1 },
  { name: 'avatar', maxCount: 1 },
  { name: 'image', maxCount: 1 },
])

router.use(authenticate)

router.get('/profile/me', getSelfProfile)
router.put('/profile/me', uploadUserPhoto, updateSelfProfile)
router.get('/accessible-properties', getUserAccessibleProperties)
router.get('/user-properties', getUserAccessibleProperties)
router.get('/me/properties', getUserAccessibleProperties)
router.get('/crm/reporting-managers', authorize('USER_VIEW'), getCrmReportingManagers)
router.get('/crm/options', authorize('USER_VIEW'), getCrmUserOptions)
router.get('/', authorize('USER_VIEW'), getAllUsers)
router.get('/:id', authorize('USER_VIEW'), getUserById)
// Employee activity tabs and editing follow the Employee sections. The plain user list and
// details stay open: roster, ticket and other screens use them for people pickers.
const canSeeActivity = authorizeResource('EMPLOYEE.ACTIVITY', 'view')
router.get('/:id/activity/summary', authorize('USER_VIEW'), canSeeActivity, getEmployeeActivitySummary)
router.get('/:id/activity/records', authorize('USER_VIEW'), canSeeActivity, getEmployeeActivityRecords)
router.get('/:id/activity/work-log', authorize('USER_VIEW'), canSeeActivity, getEmployeeWorkLog)
router.post(
  '/',
  authorize('USER_CREATE'),
  authorizeResource('EMPLOYEE.DIRECTORY', 'create'),
  uploadUserPhoto,
  validateBody(createUserSchema),
  createUser,
)
router.put(
  '/:id',
  authorize('USER_UPDATE'),
  authorizeResource('EMPLOYEE.DIRECTORY', 'update'),
  uploadUserPhoto,
  validateBody(updateUserSchema),
  updateUser,
)
router.post('/:id/roles', authorize('USER_ASSIGN_ROLE'), validateBody(assignUserRoleSchema), assignUserRole)
router.put('/:id/properties', authorize('USER_UPDATE'), updateUserProperties)

export default router
