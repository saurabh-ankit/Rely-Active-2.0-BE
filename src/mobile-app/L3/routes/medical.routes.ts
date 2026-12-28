import { captureFamilyMember } from '../../../utils/clinicalSubject.util.js'
import { Router, type NextFunction, type Request, type Response } from 'express'
import multer from 'multer'
import { authenticate, type AuthenticatedRequest } from '../../../middlewares/authenticate.js'
import { upload } from '../../../middlewares/upload.js'
import { validateBody, validateParams, validateQuery } from '../../../middlewares/validate/index.js'
import {
  createResidentLabReportSchema,
  residentClinicalItemParamSchema,
  residentIdParamSchema,
} from '../../../validations/residentLabReport.validation.js'
import { createResidentVitalSchema, updateResidentVitalSchema } from '../../../validations/residentVital.validation.js'
import {
  createResidentFluidBalanceSchema,
  listResidentFluidBalanceQuerySchema,
} from '../../../validations/residentFluidBalance.validation.js'
import {
  cancelMedicationTaskSchema,
  completeMedicationTaskSchema,
  listMedicationTasksQuerySchema,
  medicationTaskDetailQuerySchema,
  medicationTaskParamsSchema,
} from '../../../validations/medicationTask.validation.js'
import {
  MAX_MEDICATION_TASK_PHOTOS,
  MAX_MEDICATION_TASK_VOICE_NOTES,
} from '../../../services/medicationTask.service.js'
import {
  cancelNurseMedicationTask,
  completeNurseMedicationTask,
  getNurseMedicationTaskDetail,
  getNurseMedicationTasks,
} from '../controllers/nurseMedication.controller.js'
import {
  createResidentIncidentSchema,
  incidentSopParamsSchema,
  updateIncidentSopStepSchema,
} from '../../../validations/residentIncident.validation.js'
import {
  addNurseResidentFluidBalance,
  addNurseResidentIncident,
  addNurseResidentVital,
  getNurseIncidentSop,
  getNurseResidentFluidBalanceHistory,
  getNurseResidentFluidBalanceSummary,
  getNurseResidentIncidents,
  updateNurseIncidentSopStep,
  MAX_INCIDENT_PHOTOS,
  MAX_INCIDENT_VOICE_NOTES,
} from '../controllers/nurseClinical.controller.js'
import { listNurseTasksQuerySchema } from '../../../validations/nurseTask.validation.js'
import {
  listResidentHandoffNotesQuerySchema,
  saveResidentHandoffNoteSchema,
} from '../../../validations/residentHandoffNote.validation.js'
import { MAX_HANDOFF_PHOTOS, MAX_HANDOFF_VOICE_NOTES } from '../../../services/residentHandoffNote.service.js'
import {
  getNurseCareTeamHandoffNotes,
  getNurseResidentHandoffNotes,
  saveNurseResidentHandoffNote,
} from '../controllers/nurseHandoff.controller.js'
import { getNurseCareTasks, getNurseTasks } from '../controllers/nurseTask.controller.js'
import {
  completeNurseCareTask,
  getCaregiverResidents,
  isCaregiverAt,
  resolveUserLocationId,
  getNurseResidents,
  getDoctorResidents,
  getDoctorResidentDetails,
  getDoctorResidentCareTasks,
  getAvailableCareTasks,
  assignDoctorCareTask,
  deleteDoctorCareTask,
} from '../controllers/medical.controller.js'
import {
  getDoctorShifts,
  getDoctorShiftBookings,
  getDoctorShiftResidents,
  ensureDoctorShiftAppointment,
} from '../controllers/doctorShift.controller.js'
import {
  getResidentClinical,
  updateDoctorResidentAllergy,
  deleteDoctorResidentAllergy,
  updateDoctorResidentVital,
  deleteDoctorResidentVital,
  updateDoctorResidentMedication,
  deleteDoctorResidentMedication,
  updateDoctorResidentInsulin,
  deleteDoctorResidentInsulin,
} from '../controllers/doctorClinical.controller.js'
import { updateResidentAllergySchema } from '../../../validations/residentAllergy.validation.js'
import { updateResidentMedicationSchema } from '../../../validations/residentMedication.validation.js'
import {
  getAppointmentDiagnosis,
  upsertAppointmentDiagnosis,
  submitAppointmentDiagnosis,
  listVitalSettingsForDoctor,
  uploadDiagnosisAttachments,
  deleteDiagnosisAttachment,
  MAX_DIAGNOSIS_FILES,
  MAX_DIAGNOSIS_VOICE_NOTES,
} from '../controllers/doctorDiagnosis.controller.js'
import {
  acknowledgeHospitalization,
  initiateHospitalization,
  listHospitalizationReviews,
} from '../controllers/doctorHospitalization.controller.js'
import {
  acknowledgeHospitalizationSchema,
  createDoctorHospitalizationRequestSchema,
  hospitalizationReviewIdParamSchema,
  listHospitalizationReviewsQuerySchema,
} from '../../../validations/residentHospitalization.validation.js'
import {
  confirmLifeRecord,
  listLifeRecordResidents,
  listLifeRecords,
  recordResidentDeath,
  rejectLifeRecord,
} from '../controllers/doctorLifeRecord.controller.js'
import {
  confirmResidentMccdSchema,
  lifeRecordIdParamSchema,
  lifeRecordMomentSchema,
} from '../../../validations/residentLifeRecord.validation.js'
import { listLocationMedicines } from '../controllers/doctorMedication.controller.js'
import {
  listLabTestSettingsForDoctor,
  listResidentLabReports,
  createResidentLabReport,
} from '../controllers/doctorLabReport.controller.js'

const router = Router()

const uploadLabReportFiles = upload.fields([
  { name: 'report', maxCount: 1 },
  { name: 'receipt', maxCount: 1 },
])

const diagnosisFilesUpload = upload.fields([
  { name: 'files', maxCount: MAX_DIAGNOSIS_FILES },
  { name: 'voiceNotes', maxCount: MAX_DIAGNOSIS_VOICE_NOTES },
])

/** Returns multer failures (file too large, unexpected field, too many files) as 400s. */
function handleDiagnosisUpload(req: Request, res: Response, next: NextFunction): void {
  diagnosisFilesUpload(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      const message =
        err.code === 'LIMIT_FILE_SIZE'
          ? 'Each file must be 10MB or smaller'
          : err.code === 'LIMIT_UNEXPECTED_FILE'
            ? `Unexpected or too many files for field "${err.field}" (files: max ${MAX_DIAGNOSIS_FILES}, voiceNotes: max ${MAX_DIAGNOSIS_VOICE_NOTES})`
            : err.message
      res.status(400).json({ success: false, message })
      return
    }
    if (err) {
      next(err)
      return
    }
    next()
  })
}

const medicationTaskUpload = upload.fields([
  { name: 'photos', maxCount: MAX_MEDICATION_TASK_PHOTOS },
  { name: 'voiceNote', maxCount: MAX_MEDICATION_TASK_VOICE_NOTES },
])

function handleMedicationTaskUpload(req: Request, res: Response, next: NextFunction): void {
  medicationTaskUpload(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      const message =
        err.code === 'LIMIT_FILE_SIZE'
          ? 'Each file must be 10MB or smaller'
          : err.code === 'LIMIT_UNEXPECTED_FILE'
            ? `Unexpected or too many files for field "${err.field}" (photos: max ${MAX_MEDICATION_TASK_PHOTOS}, voiceNote: max ${MAX_MEDICATION_TASK_VOICE_NOTES})`
            : err.message
      res.status(400).json({ success: false, message })
      return
    }
    if (err) {
      next(err)
      return
    }
    next()
  })
}

const incidentUpload = upload.fields([
  { name: 'photos', maxCount: MAX_INCIDENT_PHOTOS },
  { name: 'voiceNote', maxCount: MAX_INCIDENT_VOICE_NOTES },
])

function handleIncidentUpload(req: Request, res: Response, next: NextFunction): void {
  incidentUpload(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      const message =
        err.code === 'LIMIT_FILE_SIZE'
          ? 'Each file must be 10MB or smaller'
          : err.code === 'LIMIT_UNEXPECTED_FILE'
            ? `Unexpected or too many files for field "${err.field}" (photos: max ${MAX_INCIDENT_PHOTOS}, voiceNote: max ${MAX_INCIDENT_VOICE_NOTES})`
            : err.message
      res.status(400).json({ success: false, message })
      return
    }
    if (err) {
      next(err)
      return
    }
    next()
  })
}

const handoffUpload = upload.fields([
  { name: 'photos', maxCount: MAX_HANDOFF_PHOTOS },
  { name: 'voiceNote', maxCount: MAX_HANDOFF_VOICE_NOTES },
])

function handleHandoffUpload(req: Request, res: Response, next: NextFunction): void {
  handoffUpload(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      const message =
        err.code === 'LIMIT_FILE_SIZE'
          ? 'Each photo or voice note must be 10 MB or smaller.'
          : err.code === 'LIMIT_UNEXPECTED_FILE'
            ? `You can attach up to ${MAX_HANDOFF_PHOTOS} photos and one voice note.`
            : 'The attachment could not be read. Please try again.'
      res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ success: false, message })
      return
    }
    if (err) {
      next(err)
      return
    }
    next()
  })
}

// Require authentication for L3 medical staff endpoints
router.use(authenticate)
// `?familyMemberId=` scopes resident clinical routes to one family member of the household.
router.use(captureFamilyMember)

// Caregivers (role CAREGIVER) work on care tasks only: every other medical route is closed to them.
const CAREGIVER_ROUTES: Array<[method: string, path: RegExp]> = [
  ['GET', /^\/nurse\/tasks\/?$/],
  ['GET', /^\/care-tasks\/?$/],
  ['POST', /^\/care-tasks\/[^/]+\/complete\/?$/],
  ['GET', /^\/caregiver\/residents\/?$/],
]
async function limitCaregiverToCareTasks(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (CAREGIVER_ROUTES.some(([method, path]) => req.method === method && path.test(req.path))) {
      next()
      return
    }
    const authReq = req as AuthenticatedRequest
    const userId = authReq.user?.id
    if (userId && (await isCaregiverAt(userId, await resolveUserLocationId(authReq)))) {
      res.status(403).json({ success: false, message: 'Caregivers can only view and complete care tasks.' })
      return
    }
    next()
  } catch (err) {
    next(err)
  }
}
router.use(limitCaregiverToCareTasks)

// ── Nurse Endpoints ──────────────────────────────────────────────────────────
router.get('/nurse/tasks', validateQuery(listNurseTasksQuerySchema), getNurseTasks)
router.get('/care-tasks', getNurseCareTasks)
router.post('/care-tasks/:id/complete', completeNurseCareTask)
router.get('/nurse/residents', getNurseResidents)
router.get('/caregiver/residents', getCaregiverResidents)
router.post(
  '/nurse/residents/:residentId/vitals',
  validateParams(residentIdParamSchema),
  validateBody(createResidentVitalSchema),
  addNurseResidentVital,
)
router.get(
  '/nurse/residents/:residentId/fluid-balance/summary',
  validateParams(residentIdParamSchema),
  getNurseResidentFluidBalanceSummary,
)
router.get(
  '/nurse/residents/:residentId/fluid-balance',
  validateParams(residentIdParamSchema),
  validateQuery(listResidentFluidBalanceQuerySchema),
  getNurseResidentFluidBalanceHistory,
)
router.get('/nurse/residents/:residentId/incidents', validateParams(residentIdParamSchema), getNurseResidentIncidents)
router.post(
  '/nurse/residents/:residentId/incidents',
  validateParams(residentIdParamSchema),
  handleIncidentUpload,
  validateBody(createResidentIncidentSchema),
  addNurseResidentIncident,
)
router.get(
  '/nurse/residents/:residentId/incidents/:incidentId/sop',
  validateParams(incidentSopParamsSchema),
  getNurseIncidentSop,
)
router.patch(
  '/nurse/residents/:residentId/incidents/:incidentId/sop/:stepId',
  validateParams(incidentSopParamsSchema),
  validateBody(updateIncidentSopStepSchema),
  updateNurseIncidentSopStep,
)
router.post(
  '/nurse/residents/:residentId/fluid-balance',
  validateParams(residentIdParamSchema),
  validateBody(createResidentFluidBalanceSchema),
  addNurseResidentFluidBalance,
)
router.get('/nurse/handoff-notes', validateQuery(listResidentHandoffNotesQuerySchema), getNurseCareTeamHandoffNotes)
router.get(
  '/nurse/residents/:residentId/handoff-notes',
  validateParams(residentIdParamSchema),
  validateQuery(listResidentHandoffNotesQuerySchema),
  getNurseResidentHandoffNotes,
)
router.post(
  '/nurse/residents/:residentId/handoff-notes',
  validateParams(residentIdParamSchema),
  handleHandoffUpload,
  validateBody(saveResidentHandoffNoteSchema),
  saveNurseResidentHandoffNote,
)
router.get('/medication-tasks', validateQuery(listMedicationTasksQuerySchema), getNurseMedicationTasks)
router.post(
  '/medication-tasks/complete',
  handleMedicationTaskUpload,
  validateBody(completeMedicationTaskSchema),
  completeNurseMedicationTask,
)
router.post(
  '/medication-tasks/cancel',
  handleMedicationTaskUpload,
  validateBody(cancelMedicationTaskSchema),
  cancelNurseMedicationTask,
)
router.get(
  '/medication-tasks/:kind/:medicationId',
  validateParams(medicationTaskParamsSchema),
  validateQuery(medicationTaskDetailQuerySchema),
  getNurseMedicationTaskDetail,
)

// ── Doctor Care Tasks & Templates Endpoints ─────────────────────────────────
router.get('/care-tasks/templates', getAvailableCareTasks)
router.post('/care-tasks/assign', assignDoctorCareTask)
router.get('/care-task/assignments', getDoctorResidentCareTasks)
router.delete('/care-task/assignments/:id', deleteDoctorCareTask)
router.delete('/care-tasks/:id', deleteDoctorCareTask)

// ── Doctor Shift / Roster (Visiting + In-house) ──────────────────────────────
router.get('/doctor/shifts', getDoctorShifts)
router.get('/doctor/shifts/:shiftEmployeeDateId/bookings', getDoctorShiftBookings)
router.get('/doctor/shifts/:shiftEmployeeDateId/residents', getDoctorShiftResidents)
router.post(
  '/doctor/shifts/:shiftEmployeeDateId/residents/:residentId/ensure-appointment',
  ensureDoctorShiftAppointment,
)

// ── Doctor Hospitalization Reviews ───────────────────────────────────────────
router.get(
  '/doctor/hospitalization-requests',
  validateQuery(listHospitalizationReviewsQuerySchema),
  listHospitalizationReviews,
)
router.post(
  '/doctor/hospitalization-requests/:id/acknowledge',
  validateParams(hospitalizationReviewIdParamSchema),
  validateBody(acknowledgeHospitalizationSchema),
  acknowledgeHospitalization,
)

router.post(
  '/doctor/residents/:residentId/hospitalization/requests',
  validateParams(residentIdParamSchema),
  validateBody(createDoctorHospitalizationRequestSchema),
  initiateHospitalization,
)

// ── Doctor Life Records (MCCD) ───────────────────────────────────────────────
router.get('/doctor/life-records', listLifeRecords)
router.get('/doctor/life-records/residents', listLifeRecordResidents)
router.post('/doctor/life-records', validateBody(confirmResidentMccdSchema), recordResidentDeath)
router.post(
  '/doctor/life-records/:id/confirm',
  validateParams(lifeRecordIdParamSchema),
  validateBody(lifeRecordMomentSchema),
  confirmLifeRecord,
)
router.post('/doctor/life-records/:id/reject', validateParams(lifeRecordIdParamSchema), rejectLifeRecord)

// ── Doctor Appointment Diagnosis (consultants table) ─────────────────────────
router.get('/doctor/appointments/:appointmentId/diagnosis', getAppointmentDiagnosis)
router.put('/doctor/appointments/:appointmentId/diagnosis', upsertAppointmentDiagnosis)
router.post('/doctor/appointments/:appointmentId/diagnosis/submit', submitAppointmentDiagnosis)
router.post(
  '/doctor/appointments/:appointmentId/diagnosis/attachments',
  handleDiagnosisUpload,
  uploadDiagnosisAttachments,
)
router.delete('/doctor/appointments/:appointmentId/diagnosis/attachments/:fileId', deleteDiagnosisAttachment)
router.get('/doctor/vital-settings', listVitalSettingsForDoctor)
router.get('/doctor/lab-test-settings', listLabTestSettingsForDoctor)

// ── Doctor Resident Clinical Chart (aggregated from consultants) ─────────────
router.get('/doctor/residents/:residentId/clinical', getResidentClinical)
// The active property's medicines (x-location-id header); the path form is kept for older apps.
router.get('/doctor/medicines', listLocationMedicines)
router.get('/doctor/locations/:locationId/medicines', listLocationMedicines)

// ── Doctor edits of existing resident clinical rows ──────────────────────────
router.put(
  '/doctor/residents/:residentId/allergies/:id',
  validateParams(residentClinicalItemParamSchema),
  validateBody(updateResidentAllergySchema),
  updateDoctorResidentAllergy,
)
router.delete(
  '/doctor/residents/:residentId/allergies/:id',
  validateParams(residentClinicalItemParamSchema),
  deleteDoctorResidentAllergy,
)
router.put(
  '/doctor/residents/:residentId/vitals/:id',
  validateParams(residentClinicalItemParamSchema),
  validateBody(updateResidentVitalSchema),
  updateDoctorResidentVital,
)
router.delete(
  '/doctor/residents/:residentId/vitals/:id',
  validateParams(residentClinicalItemParamSchema),
  deleteDoctorResidentVital,
)
router.put(
  '/doctor/residents/:residentId/medications/:id',
  validateParams(residentClinicalItemParamSchema),
  validateBody(updateResidentMedicationSchema),
  updateDoctorResidentMedication,
)
router.delete(
  '/doctor/residents/:residentId/medications/:id',
  validateParams(residentClinicalItemParamSchema),
  deleteDoctorResidentMedication,
)
router.put(
  '/doctor/residents/:residentId/insulin/:id',
  validateParams(residentClinicalItemParamSchema),
  validateBody(updateResidentMedicationSchema),
  updateDoctorResidentInsulin,
)
router.delete(
  '/doctor/residents/:residentId/insulin/:id',
  validateParams(residentClinicalItemParamSchema),
  deleteDoctorResidentInsulin,
)

// ── Doctor Resident Lab Reports ──────────────────────────────────────────────
router.get('/doctor/residents/:residentId/lab-reports', validateParams(residentIdParamSchema), listResidentLabReports)
router.post(
  '/doctor/residents/:residentId/lab-reports',
  validateParams(residentIdParamSchema),
  uploadLabReportFiles,
  validateBody(createResidentLabReportSchema),
  createResidentLabReport,
)

// ── Doctor Resident Endpoints ────────────────────────────────────────────────
router.get('/doctor/residents', getDoctorResidents)
router.get('/doctor/residents/:id', getDoctorResidentDetails)

export default router
