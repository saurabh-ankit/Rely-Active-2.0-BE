import { Router } from 'express'
import { getMyLocations, getStaffProfile, staffLogin } from '../controllers/staffAuth.controller.js'
import { authenticate } from '../../../middlewares/authenticate.js'

const router = Router()

router.post('/login', staffLogin)
router.get('/profile', getStaffProfile)
// Staff at several properties: which ones, what's on at each, and the active one.
router.get('/my-locations', authenticate, getMyLocations)

export default router
