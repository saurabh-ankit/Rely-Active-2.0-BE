import { blockDeceasedWrites } from '../../middlewares/blockDeceasedWrites.js'
import { Router } from 'express'
import {
  createResident,
  deleteResident,
  getAllResidents,
  getResidentBillingData,
  getResidentById,
  getResidentsByUnit,
  updateResident,
  getResidentUnitChangeImpact,
  getResidentCareTeam,
  assignCareTeamMember,
  getCareTeamCandidates,
  removeCareTeamMember,
  getResidentClinicalData,
  getResidentLabReports,
  getResidentTimelineData,
  getResidentDocuments,
  getResidentAssets,
  createResidentDocument,
  updateResidentCondition,
} from '../controllers/resident.controller.js'
import {
  getResidentMedicines,
  createResidentMedication,
  updateResidentMedication,
  deleteResidentMedication,
  createResidentInsulin,
  updateResidentInsulin,
  deleteResidentInsulin,
  getResidentMedicationAdministrations,
  createResidentVital,
  updateResidentVital,
  deleteResidentVital,
  createResidentAllergy,
  updateResidentAllergy,
  deleteResidentAllergy,
  createResidentLabReport,
  updateResidentLabReport,
  deleteResidentLabReport,
  getResidentFluidBalanceSummary,
  getResidentFluidBalanceHistory,
  createResidentFluidBalance,
  updateResidentFluidBalance,
  deleteResidentFluidBalance,
  createResidentIncident,
  createResidentHospitalizationRequest,
  getResidentActiveHospitalization,
  getResidentHospitalizationRequest,
  saveResidentHospitalizationNote,
  submitResidentHospitalizationNote,
  downloadResidentHospitalizationDetailsPdf,
  cancelResidentHospitalizationRequest,
  markResidentHospitalizationReturned,
  saveResidentDischargeDraft,
  getResidentHospitalizationHistory,
  updateResidentIncident,
  deleteResidentIncident,
  getResidentIncidentSop,
  updateResidentIncidentSopStep,
  MAX_INCIDENT_PHOTOS,
  MAX_INCIDENT_VOICE_NOTES,
} from '../controllers/residentClinical.controller.js'
import {
  createResidentGuardian,
  deleteResidentGuardian,
  getResidentGuardians,
  updateResidentGuardian,
} from '../controllers/residentGuardian.controller.js'
import {
  createResidentGuardianSchema,
  updateResidentGuardianSchema,
} from '../../validations/residentGuardian.validation.js'
import { upload } from '../../middlewares/upload.js'
import { authenticate } from '../../middlewares/authenticate.js'
import { authorizeResource } from '../../middlewares/authorizeResource.js'
import {
  createHospitalizationRequestSchema,
  hospitalizationRequestParamSchema,
  markHospitalizationReturnedSchema,
  saveDischargeDraftSchema,
  saveHospitalizationNoteSchema,
} from '../../validations/residentHospitalization.validation.js'
import { captureFamilyMember } from '../../utils/clinicalSubject.util.js'
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate/index.js'
import { getResidentHandoffNotes } from '../controllers/residentHandoffNote.controller.js'
import { listResidentHandoffNotesQuerySchema } from '../../validations/residentHandoffNote.validation.js'
import {
  getAvailableServicesToPause,
  getResidentServicePauses,
  pauseResidentServices,
  resumeResidentServices,
} from '../controllers/residentServicePause.controller.js'
import {
  getLifeRecord,
  initiateResidentMccd,
  getResidentHospitalDeathDefaults,
  recordResidentHospitalDeath,
  saveResidentMccdDocument,
} from '../controllers/residentLifeRecord.controller.js'
import {
  lifeRecordMomentSchema,
  recordHospitalDeathSchema,
  saveMccdDocumentSchema,
} from '../../validations/residentLifeRecord.validation.js'
import { getResidentInOut, markIn, markOut } from '../controllers/residentInOut.controller.js'
import { markResidentInSchema, markResidentOutSchema } from '../../validations/residentInOut.validation.js'
import {
  listServicePausesQuerySchema,
  pauseServicesSchema,
  resumeServicesSchema,
} from '../../validations/residentServicePause.validation.js'
import {
  createResidentLabReportSchema,
  residentClinicalItemParamSchema,
  residentIdParamSchema,
  updateResidentLabReportSchema,
} from '../../validations/residentLabReport.validation.js'
import {
  createResidentMedicationSchema,
  updateResidentMedicationSchema,
} from '../../validations/residentMedication.validation.js'
import { listMedicationAdministrationsQuerySchema } from '../../validations/medicationTask.validation.js'
import { createResidentVitalSchema, updateResidentVitalSchema } from '../../validations/residentVital.validation.js'
import {
  createResidentAllergySchema,
  updateResidentAllergySchema,
} from '../../validations/residentAllergy.validation.js'
import {
  createResidentFluidBalanceSchema,
  listResidentFluidBalanceQuerySchema,
  updateResidentFluidBalanceSchema,
} from '../../validations/residentFluidBalance.validation.js'
import {
  createResidentIncidentSchema,
  incidentSopParamsSchema,
  updateIncidentSopStepSchema,
  updateResidentIncidentSchema,
} from '../../validations/residentIncident.validation.js'
import { residentTimelineQuerySchema } from '../../validations/residentTimeline.validation.js'
import { createResidentDocumentSchema } from '../../validations/residentDocument.validation.js'
import { updateResidentConditionSchema } from '../../validations/residentCondition.validation.js'
import residentPettyCashRouter from './residentPettyCash.routes.js'

const router = Router()

// Every resident route needs a signed-in user.
router.use(authenticate)
// `?familyMemberId=` scopes clinical routes to one family member; read before validateQuery strips it.
router.use(captureFamilyMember)
// A person whose death is recorded can be read, not changed.
router.use('/:residentId', blockDeceasedWrites)

const uploadResidentPhoto = upload.fields([
  { name: 'photo', maxCount: 1 },
  { name: 'avatar', maxCount: 1 },
  { name: 'image', maxCount: 1 },
])

const uploadResidentDocument = upload.fields([{ name: 'file', maxCount: 1 }])

const uploadLabReportFiles = upload.fields([
  { name: 'report', maxCount: 1 },
  { name: 'receipt', maxCount: 1 },
])

const uploadIncidentFiles = upload.fields([
  { name: 'photos', maxCount: MAX_INCIDENT_PHOTOS },
  { name: 'voiceNote', maxCount: MAX_INCIDENT_VOICE_NOTES },
])

const uploadHospitalizationDocuments = upload.fields([{ name: 'documents', maxCount: 10 }])

const uploadDischargeDocuments = upload.fields([{ name: 'dischargeDocuments', maxCount: 10 }])

const uploadGuardianPhoto = upload.fields([{ name: 'photo', maxCount: 1 }])

// Resident Billing
router.get('/billing', getResidentBillingData)
router.get('/billing/:id', getResidentBillingData)
router.get('/:id/billing', getResidentBillingData)

// ── Care Team routes ───────────────────────────────────────────────────────
router.get('/:residentId/care-team', getResidentCareTeam)
router.get('/:residentId/care-team/candidates', getCareTeamCandidates)
router.post('/:residentId/care-team', assignCareTeamMember)
router.delete('/:residentId/care-team/:memberId', removeCareTeamMember)

// ── Clinical chart routes ──────────────────────────────────────────────────
router.get('/:residentId/clinical', authenticate, getResidentClinicalData)
router.post(
  '/:residentId/condition',
  authenticate,
  validateParams(residentIdParamSchema),
  validateBody(updateResidentConditionSchema),
  updateResidentCondition,
)
router.get('/:residentId/lab-reports', authenticate, getResidentLabReports)
router.post(
  '/:residentId/lab-reports',
  authenticate,
  validateParams(residentIdParamSchema),
  uploadLabReportFiles,
  validateBody(createResidentLabReportSchema),
  createResidentLabReport,
)
router.put(
  '/:residentId/lab-reports/:id',
  authenticate,
  validateParams(residentClinicalItemParamSchema),
  uploadLabReportFiles,
  validateBody(updateResidentLabReportSchema),
  updateResidentLabReport,
)
router.delete(
  '/:residentId/lab-reports/:id',
  authenticate,
  validateParams(residentClinicalItemParamSchema),
  deleteResidentLabReport,
)

router.get('/:residentId/medicines', authenticate, validateParams(residentIdParamSchema), getResidentMedicines)
router.post(
  '/:residentId/medications',
  authenticate,
  validateParams(residentIdParamSchema),
  validateBody(createResidentMedicationSchema),
  createResidentMedication,
)
router.put(
  '/:residentId/medications/:id',
  authenticate,
  validateParams(residentClinicalItemParamSchema),
  validateBody(updateResidentMedicationSchema),
  updateResidentMedication,
)
router.delete(
  '/:residentId/medications/:id',
  authenticate,
  validateParams(residentClinicalItemParamSchema),
  deleteResidentMedication,
)

router.post(
  '/:residentId/insulin',
  authenticate,
  validateParams(residentIdParamSchema),
  validateBody(createResidentMedicationSchema),
  createResidentInsulin,
)
router.put(
  '/:residentId/insulin/:id',
  authenticate,
  validateParams(residentClinicalItemParamSchema),
  validateBody(updateResidentMedicationSchema),
  updateResidentInsulin,
)
router.delete(
  '/:residentId/insulin/:id',
  authenticate,
  validateParams(residentClinicalItemParamSchema),
  deleteResidentInsulin,
)

router.get(
  '/:residentId/medication-administrations',
  authenticate,
  validateParams(residentIdParamSchema),
  validateQuery(listMedicationAdministrationsQuerySchema),
  getResidentMedicationAdministrations,
)

router.post(
  '/:residentId/vitals',
  authenticate,
  validateParams(residentIdParamSchema),
  validateBody(createResidentVitalSchema),
  createResidentVital,
)
router.put(
  '/:residentId/vitals/:id',
  authenticate,
  validateParams(residentClinicalItemParamSchema),
  validateBody(updateResidentVitalSchema),
  updateResidentVital,
)
router.delete(
  '/:residentId/vitals/:id',
  authenticate,
  validateParams(residentClinicalItemParamSchema),
  deleteResidentVital,
)

router.post(
  '/:residentId/allergies',
  authenticate,
  validateParams(residentIdParamSchema),
  validateBody(createResidentAllergySchema),
  createResidentAllergy,
)
router.put(
  '/:residentId/allergies/:id',
  authenticate,
  validateParams(residentClinicalItemParamSchema),
  validateBody(updateResidentAllergySchema),
  updateResidentAllergy,
)
router.delete(
  '/:residentId/allergies/:id',
  authenticate,
  validateParams(residentClinicalItemParamSchema),
  deleteResidentAllergy,
)

router.get(
  '/:residentId/fluid-balance/summary',
  authenticate,
  validateParams(residentIdParamSchema),
  getResidentFluidBalanceSummary,
)
router.get(
  '/:residentId/fluid-balance',
  authenticate,
  validateParams(residentIdParamSchema),
  validateQuery(listResidentFluidBalanceQuerySchema),
  getResidentFluidBalanceHistory,
)
router.post(
  '/:residentId/fluid-balance',
  authenticate,
  validateParams(residentIdParamSchema),
  validateBody(createResidentFluidBalanceSchema),
  createResidentFluidBalance,
)
router.put(
  '/:residentId/fluid-balance/:id',
  authenticate,
  validateParams(residentClinicalItemParamSchema),
  validateBody(updateResidentFluidBalanceSchema),
  updateResidentFluidBalance,
)
router.delete(
  '/:residentId/fluid-balance/:id',
  authenticate,
  validateParams(residentClinicalItemParamSchema),
  deleteResidentFluidBalance,
)

// ── Service pause / resume ─────────────────────────────────────────────────
router.get(
  '/:residentId/service-pauses/available',
  authenticate,
  validateParams(residentIdParamSchema),
  getAvailableServicesToPause,
)
router.get(
  '/:residentId/service-pauses',
  authenticate,
  validateParams(residentIdParamSchema),
  validateQuery(listServicePausesQuerySchema),
  getResidentServicePauses,
)
router.post(
  '/:residentId/service-pauses',
  authenticate,
  validateParams(residentIdParamSchema),
  validateBody(pauseServicesSchema),
  pauseResidentServices,
)
router.post(
  '/:residentId/service-pauses/resume',
  authenticate,
  validateParams(residentIdParamSchema),
  validateBody(resumeServicesSchema),
  resumeResidentServices,
)

// ── Resident in / out ──────────────────────────────────────────────────────
router.get('/:residentId/in-out', authenticate, validateParams(residentIdParamSchema), getResidentInOut)
router.post(
  '/:residentId/in-out/out',
  authenticate,
  validateParams(residentIdParamSchema),
  validateBody(markResidentOutSchema),
  markOut,
)
router.post(
  '/:residentId/in-out/in',
  authenticate,
  validateParams(residentIdParamSchema),
  validateBody(markResidentInSchema),
  markIn,
)

// ── MCCD / life record ─────────────────────────────────────────────────────
router.get('/:residentId/life-record', authenticate, validateParams(residentIdParamSchema), getLifeRecord)
router.post(
  '/:residentId/life-record',
  authenticate,
  validateParams(residentIdParamSchema),
  validateBody(lifeRecordMomentSchema),
  initiateResidentMccd,
)

router.put(
  '/:residentId/life-record/document',
  authenticate,
  validateParams(residentIdParamSchema),
  upload.single('certificateFile'),
  validateBody(saveMccdDocumentSchema),
  saveResidentMccdDocument,
)

router.get(
  '/:residentId/life-record/hospital-death',
  authenticate,
  validateParams(residentIdParamSchema),
  getResidentHospitalDeathDefaults,
)
router.post(
  '/:residentId/life-record/hospital-death',
  authenticate,
  validateParams(residentIdParamSchema),
  upload.single('certificateFile'),
  validateBody(recordHospitalDeathSchema),
  recordResidentHospitalDeath,
)

// ── Hospitalization ────────────────────────────────────────────────────────
router.post(
  '/:residentId/hospitalization/requests',
  authenticate,
  validateParams(residentIdParamSchema),
  validateBody(createHospitalizationRequestSchema),
  createResidentHospitalizationRequest,
)
router.get(
  '/:residentId/hospitalization/requests/active',
  authenticate,
  validateParams(residentIdParamSchema),
  getResidentActiveHospitalization,
)
router.get(
  '/:residentId/hospitalization/requests/:requestId',
  authenticate,
  validateParams(hospitalizationRequestParamSchema),
  getResidentHospitalizationRequest,
)
router.put(
  '/:residentId/hospitalization/requests/:requestId/note',
  authenticate,
  validateParams(hospitalizationRequestParamSchema),
  uploadHospitalizationDocuments,
  validateBody(saveHospitalizationNoteSchema),
  saveResidentHospitalizationNote,
)
router.get(
  '/:residentId/hospitalization/requests/:requestId/details-pdf',
  authenticate,
  validateParams(hospitalizationRequestParamSchema),
  downloadResidentHospitalizationDetailsPdf,
)
router.post(
  '/:residentId/hospitalization/requests/:requestId/submit',
  authenticate,
  validateParams(hospitalizationRequestParamSchema),
  submitResidentHospitalizationNote,
)
router.delete(
  '/:residentId/hospitalization/requests/:requestId',
  authenticate,
  validateParams(hospitalizationRequestParamSchema),
  cancelResidentHospitalizationRequest,
)
router.post(
  '/:residentId/hospitalization/return',
  authenticate,
  validateParams(residentIdParamSchema),
  uploadDischargeDocuments,
  validateBody(markHospitalizationReturnedSchema),
  markResidentHospitalizationReturned,
)
router.put(
  '/:residentId/hospitalization/return-draft',
  authenticate,
  validateParams(residentIdParamSchema),
  uploadDischargeDocuments,
  validateBody(saveDischargeDraftSchema),
  saveResidentDischargeDraft,
)
router.get(
  '/:residentId/hospitalization/history',
  authenticate,
  validateParams(residentIdParamSchema),
  getResidentHospitalizationHistory,
)

router.post(
  '/:residentId/incidents',
  authenticate,
  validateParams(residentIdParamSchema),
  uploadIncidentFiles,
  validateBody(createResidentIncidentSchema),
  createResidentIncident,
)
router.put(
  '/:residentId/incidents/:id',
  authenticate,
  validateParams(residentClinicalItemParamSchema),
  uploadIncidentFiles,
  validateBody(updateResidentIncidentSchema),
  updateResidentIncident,
)
router.delete(
  '/:residentId/incidents/:id',
  authenticate,
  validateParams(residentClinicalItemParamSchema),
  deleteResidentIncident,
)
router.get(
  '/:residentId/incidents/:incidentId/sop',
  authenticate,
  validateParams(incidentSopParamsSchema),
  getResidentIncidentSop,
)
router.patch(
  '/:residentId/incidents/:incidentId/sop/:stepId',
  authenticate,
  validateParams(incidentSopParamsSchema),
  validateBody(updateIncidentSopStepSchema),
  updateResidentIncidentSopStep,
)

router.get(
  '/:residentId/handoff-notes',
  authenticate,
  validateParams(residentIdParamSchema),
  validateQuery(listResidentHandoffNotesQuerySchema),
  getResidentHandoffNotes,
)

router.get(
  '/:residentId/timeline',
  authenticate,
  validateParams(residentIdParamSchema),
  validateQuery(residentTimelineQuerySchema),
  getResidentTimelineData,
)

// ── Resident assets ────────────────────────────────────────────────────────
router.get(
  '/:residentId/assets',
  authenticate,
  authorizeResource('ASSET.ASSIGNMENTS', 'view'),
  validateParams(residentIdParamSchema),
  getResidentAssets,
)

// ── Resident documents ─────────────────────────────────────────────────────
router.get('/:residentId/documents', authenticate, validateParams(residentIdParamSchema), getResidentDocuments)
router.post(
  '/:residentId/documents',
  authenticate,
  validateParams(residentIdParamSchema),
  uploadResidentDocument,
  validateBody(createResidentDocumentSchema),
  createResidentDocument,
)

// ── Resident guardians (non-residing family who look after the flat's residents) ──
router.get('/:residentId/guardians', validateParams(residentIdParamSchema), getResidentGuardians)
router.post(
  '/:residentId/guardians',
  validateParams(residentIdParamSchema),
  uploadGuardianPhoto,
  validateBody(createResidentGuardianSchema),
  createResidentGuardian,
)
router.put(
  '/:residentId/guardians/:id',
  validateParams(residentClinicalItemParamSchema),
  uploadGuardianPhoto,
  validateBody(updateResidentGuardianSchema),
  updateResidentGuardian,
)
router.delete('/:residentId/guardians/:id', validateParams(residentClinicalItemParamSchema), deleteResidentGuardian)

// ── Resident petty cash (the resident's own money) ──────────────────────────
router.use('/:residentId/petty-cash', residentPettyCashRouter)

// Resident Onboarding & Operations
router.post('/', uploadResidentPhoto, createResident)
router.get('/', getAllResidents)
router.get('/unit/:unitId', getResidentsByUnit)
router.get('/:id/unit-change-impact', getResidentUnitChangeImpact)
router.get('/:id', getResidentById)
router.put('/:id', uploadResidentPhoto, updateResident)
router.delete('/:id', deleteResident)

export default router
