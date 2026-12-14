import { Router } from 'express'
import { authenticate } from '../../../middlewares/authenticate.js'
import { validateQuery } from '../../../middlewares/validate/index.js'
import { listMyMedicationDosesQuerySchema } from '../../../validations/residentMedicationDoses.validation.js'
import { getMyMedications } from '../controllers/medicationMobile.controller.js'

const medicationMobileRouter = Router()
medicationMobileRouter.use(authenticate)

medicationMobileRouter.get('/', validateQuery(listMyMedicationDosesQuerySchema), getMyMedications)

export default medicationMobileRouter
