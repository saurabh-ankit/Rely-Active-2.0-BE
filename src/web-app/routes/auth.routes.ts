import { Router } from 'express'
import { getMe, login } from '../controllers/auth.controller.js'
import { authenticate } from '../../middlewares/authenticate.js'
import { validateBody } from '../../middlewares/validate/index.js'
import { loginSchema } from '../../validations/login.validation.js'
import { createRateLimiter } from '../../middlewares/rateLimit.js'

const router = Router()
const loginLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 30,
  message: 'Too many login attempts, please try again shortly.',
})

router.post('/login', loginLimiter, validateBody(loginSchema), login)
router.get('/profile', authenticate, getMe)
router.get('/user-profile', authenticate, getMe)
router.get('/me', authenticate, getMe)

export default router
