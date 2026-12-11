import { randomUUID } from 'node:crypto'
import { Op, type Transaction } from 'sequelize'
import { HospitalizationStatus, OPEN_HOSPITALIZATION_STATUSES } from '../enums/hospitalization.enum.js'
import { HttpError } from '../middlewares/error/http-error.js'
import { uploadFileToS3 } from '../middlewares/s3/index.js'
import {
  Resident,
  ResidentHospitalization,
  ResidentFamilyMember,
  ResidentHospitalizationCaregiver,
  Shift,
  ShiftAssignment,
  ShiftDate,
  User,
  UserDetail,
} from '../models/index.js'
import { ShiftEmployeeDateStatus } from '../enums/roster.enum.js'
import { businessClock, parseTimeToMinutes } from '../utils/roster.util.js'
import type { ConsultantFileEntry } from '../models/consultant.model.js'
import type {
  AcknowledgeHospitalizationInput,
  CreateDoctorHospitalizationRequestInput,
  CreateHospitalizationRequestInput,
  MarkHospitalizationReturnedInput,
  SaveDischargeDraftInput,
  SaveHospitalizationNoteInput,
} from '../validations/residentHospitalization.validation.js'
import sequelize from '../config/db/index.js'
import { personNoun, subjectWhere } from '../utils/clinicalSubject.util.js'
import { generateAndStoreNotePdf } from './residentHospitalizationPdf.service.js'
import { getClinicalResident } from './residentClinical.service.js'
import { userInclude, userName } from './residentCondition.service.js'
import { notifyHospitalizationRequestedSafe } from './notifications/hospitalizationNotification.service.js'

const MAX_DOCUMENTS = 10

function fileList(value: unknown): ConsultantFileEntry[] {
  if (Array.isArray(value)) return value as ConsultantFileEntry[]
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value)
      return Array.isArray(parsed) ? (parsed as ConsultantFileEntry[]) : []
    } catch {
      return []
    }
  }
  return []
}

const iso = (value: Date | string | null | undefined) => (value ? new Date(value).toISOString() : null)

export function formatHospitalization(row: ResidentHospitalization) {
  return {
    id: row.id,
    residentId: row.residentId,
    familyMemberId: row.familyMemberId ?? null,
    locationId: row.locationId,
    status: row.status,
    isDoctorApprovalNeeded: row.isDoctorApprovalNeeded,
    reasonForHospitalization: row.reasonForHospitalization ?? null,
    doctorSuggestedHospital: row.doctorSuggestedHospital ?? null,
    internalNotes: row.internalNotes ?? null,
    initiatingPhysicianName: row.initiatingPhysicianName ?? null,
    hospitalName: row.hospitalName ?? null,
    hospitalContact: row.hospitalContact ?? null,
    hospitalAddress: row.hospitalAddress ?? null,
    hospitalEmail: row.hospitalEmail ?? null,
    hospitalWebsite: row.hospitalWebsite ?? null,
    emergencyHotline: row.emergencyHotline ?? null,
    ambulanceDirectLine: row.ambulanceDirectLine ?? null,
    ambulanceMobile: row.ambulanceMobile ?? null,
    ambulanceDriverName: row.ambulanceDriverName ?? null,
    ambulanceDriverPhone: row.ambulanceDriverPhone ?? null,
    ambulancePickupAddress: row.ambulancePickupAddress ?? null,
    ambulanceNotes: row.ambulanceNotes ?? null,
    timeRange: row.timeRange,
    includeVitals: row.includeVitals,
    includeMedications: row.includeMedications,
    includeDoctorNotes: row.includeDoctorNotes,
    includeCriticalInfo: row.includeCriticalInfo,
    includeLastHospitalization: row.includeLastHospitalization,
    includeMedicalReports: row.includeMedicalReports,
    assignedCaregiverUserIds: (row.caregivers ?? []).map((c) => c.userId),
    caregivers: (row.caregivers ?? []).map((c) => ({ userId: c.userId, name: userName(c.user) })),
    additionalNotes: row.additionalNotes ?? null,
    documents: fileList(row.documents),
    pdfUrl: row.pdfUrl ?? null,
    dischargeDate: row.dischargeDate ?? null,
    followUpDate: row.followUpDate ?? null,
    dischargingPhysicianSignatureDate: row.dischargingPhysicianSignatureDate ?? null,
    dischargeTime: row.dischargeTime ?? null,
    dischargeDisposition: row.dischargeDisposition ?? null,
    dischargeCondition: row.dischargeCondition ?? null,
    followUpDoctor: row.followUpDoctor ?? null,
    dischargingPhysicianName: row.dischargingPhysicianName ?? null,
    dischargeNotes: row.dischargeNotes ?? null,
    primaryDiagnosis: row.primaryDiagnosis ?? null,
    secondaryDiagnoses: row.secondaryDiagnoses ?? null,
    proceduresPerformed: row.proceduresPerformed ?? null,
    dischargeMedications: row.dischargeMedications ?? null,
    medicationChanges: row.medicationChanges ?? null,
    followUpInstructions: row.followUpInstructions ?? null,
    activityRestrictions: row.activityRestrictions ?? null,
    dietInstructions: row.dietInstructions ?? null,
    hospitalCourseSummary: row.hospitalCourseSummary ?? null,
    patientEducationProvided: row.patientEducationProvided ?? null,
    warningSignsToWatchFor: row.warningSignsToWatchFor ?? null,
    dischargeDocuments: fileList(row.dischargeDocuments),
    submittedAt: iso(row.submittedAt),
    returnedAt: iso(row.returnedAt),
    initiatedByName: userName(row.creator),
    acknowledgedByName: userName(row.acknowledger),
    acknowledgedAt: iso(row.acknowledgedAt),
    createdAt: iso(row.createdAt),
  }
}

const personName = (person: { firstName?: string | null; lastName?: string | null } | null | undefined) =>
  person ? `${person.firstName || ''} ${person.lastName || ''}`.trim() || null : null

const isHospitalizedNow = async (residentId: string, familyMemberId?: string | null): Promise<boolean> => {
  const row = familyMemberId
    ? await ResidentFamilyMember.findOne({
        where: { id: familyMemberId, residentId },
        attributes: ['id', 'isHospitalized'],
      })
    : await Resident.findOne({ where: { id: residentId }, attributes: ['id', 'isHospitalized'] })
  return !!row?.isHospitalized
}

/** The hospitalized flag lives on the person themselves: the resident, or the family member. */
async function setHospitalized(
  params: { residentId: string; familyMemberId?: string | null; value: boolean; userId: string | null },
  transaction: Transaction,
) {
  const { residentId, familyMemberId, value, userId } = params
  const patch = { isHospitalized: value, updatedBy: userId }
  if (familyMemberId) {
    await ResidentFamilyMember.update(patch, { where: { id: familyMemberId, residentId }, transaction })
  } else {
    await Resident.update(patch, { where: { id: residentId }, transaction })
  }
}

const CAREGIVERS_INCLUDE = {
  model: ResidentHospitalizationCaregiver,
  as: 'caregivers',
  required: false,
  include: [userInclude('user')],
}

async function findRequest(
  residentId: string,
  requestId: string,
  familyMemberId?: string | null,
  transaction?: Transaction,
) {
  const row = await ResidentHospitalization.findOne({
    where: { id: requestId, ...subjectWhere(residentId, familyMemberId), isDeleted: false },
    include: [userInclude('creator'), userInclude('acknowledger'), CAREGIVERS_INCLUDE],
    ...(transaction ? { transaction } : {}),
  })
  if (!row) throw new HttpError(404, 'Hospitalization request not found')
  return row
}

export async function createHospitalizationRequest(params: {
  residentId: string
  familyMemberId?: string | null
  input: CreateHospitalizationRequestInput
  userId: string | null
}) {
  const { residentId, familyMemberId, input, userId } = params
  const resident = await getClinicalResident(residentId, familyMemberId)

  const open = await ResidentHospitalization.findOne({
    where: {
      ...subjectWhere(residentId, familyMemberId),
      isDeleted: false,
      status: { [Op.in]: OPEN_HOSPITALIZATION_STATUSES },
    },
    attributes: ['id'],
  })
  if (open) throw new HttpError(409, `This ${personNoun(familyMemberId)} already has an open hospitalization request`)

  if (await isHospitalizedNow(residentId, familyMemberId))
    throw new HttpError(409, `This ${personNoun(familyMemberId)} is already hospitalized`)

  const created = await ResidentHospitalization.create({
    ...subjectWhere(residentId, familyMemberId),
    locationId: resident.locId,
    status: input.isDoctorApprovalNeeded
      ? HospitalizationStatus.PENDING_DOCTOR_REVIEW
      : HospitalizationStatus.HOSPITALIZATION_PENDING,
    isDoctorApprovalNeeded: input.isDoctorApprovalNeeded,
    reasonForHospitalization: input.reasonForHospitalization ?? null,
    doctorSuggestedHospital: input.doctorSuggestedHospital ?? null,
    internalNotes: input.internalNotes ?? null,
    documents: [],
    isDeleted: false,
    createdBy: userId,
    updatedBy: userId,
  })
  return formatHospitalization(await findRequest(residentId, created.id, familyMemberId))
}

/**
 * A doctor raises the request from the mobile app. Their own approval is implied, so it goes straight
 * to the web admins to create the hospitalization note.
 */
export async function createDoctorHospitalizationRequest(params: {
  residentId: string
  familyMemberId?: string | null
  doctorId: string
  input: CreateDoctorHospitalizationRequestInput
}) {
  const { residentId, familyMemberId, doctorId, input } = params
  const created = await createHospitalizationRequest({
    residentId,
    familyMemberId: familyMemberId ?? null,
    input: { ...input, isDoctorApprovalNeeded: false },
    userId: doctorId,
  })
  const doctorName = await submitterName(doctorId)
  await ResidentHospitalization.update(
    {
      acknowledgedBy: doctorId,
      acknowledgedAt: new Date(),
      // The web note form accepts letters only in a doctor's name.
      initiatingPhysicianName: doctorName?.replace(/[^\p{L} ]/gu, '').trim() || null,
    },
    { where: { id: created.id } },
  )
  const person = familyMemberId
    ? await ResidentFamilyMember.findByPk(familyMemberId, { attributes: ['id', 'firstName', 'lastName'] })
    : await Resident.findByPk(residentId, { attributes: ['id', 'firstName', 'lastName'] })
  await notifyHospitalizationRequestedSafe({
    requestId: created.id,
    locationId: created.locationId,
    residentId,
    familyMemberId: familyMemberId ?? null,
    residentName: personName(person) ?? (familyMemberId ? 'Family member' : 'Resident'),
    doctorId,
    doctorName,
    reason: created.reasonForHospitalization,
  })
  return formatHospitalization(await findRequest(residentId, created.id, familyMemberId))
}

/** Where this person stands, for the doctor's chart. */
export async function getResidentHospitalizationState(residentId: string, familyMemberId?: string | null) {
  const [hospitalized, open] = await Promise.all([
    isHospitalizedNow(residentId, familyMemberId),
    ResidentHospitalization.findOne({
      where: {
        ...subjectWhere(residentId, familyMemberId),
        isDeleted: false,
        status: { [Op.in]: OPEN_HOSPITALIZATION_STATUSES },
      },
      attributes: ['id'],
    }),
  ])
  if (hospitalized) return 'HOSPITALIZED' as const
  return open ? ('REQUESTED' as const) : ('NONE' as const)
}

/** The person's open request, or null. */
export async function getActiveHospitalizationRequest(residentId: string, familyMemberId?: string | null) {
  await getClinicalResident(residentId, familyMemberId)
  const row = await ResidentHospitalization.findOne({
    where: {
      ...subjectWhere(residentId, familyMemberId),
      isDeleted: false,
      status: { [Op.in]: OPEN_HOSPITALIZATION_STATUSES },
    },
    include: [userInclude('creator'), userInclude('acknowledger'), CAREGIVERS_INCLUDE],
    order: [['createdAt', 'DESC']],
  })
  return row ? formatHospitalization(row) : null
}

export async function getHospitalizationRequest(residentId: string, requestId: string, familyMemberId?: string | null) {
  return formatHospitalization(await findRequest(residentId, requestId, familyMemberId))
}

/** All of the person's hospitalizations, newest first. */
export async function listHospitalizationHistory(residentId: string, familyMemberId?: string | null) {
  await getClinicalResident(residentId, familyMemberId)
  const rows = await ResidentHospitalization.findAll({
    where: { ...subjectWhere(residentId, familyMemberId), isDeleted: false },
    include: [userInclude('creator'), userInclude('acknowledger'), CAREGIVERS_INCLUDE],
    order: [['createdAt', 'DESC']],
  })
  return rows.map(formatHospitalization)
}

const NOTE_FIELDS = [
  'reasonForHospitalization',
  'doctorSuggestedHospital',
  'initiatingPhysicianName',
  'hospitalName',
  'hospitalContact',
  'hospitalAddress',
  'hospitalEmail',
  'hospitalWebsite',
  'emergencyHotline',
  'ambulanceDirectLine',
  'ambulanceMobile',
  'ambulanceDriverName',
  'ambulanceDriverPhone',
  'ambulancePickupAddress',
  'ambulanceNotes',
  'timeRange',
  'includeVitals',
  'includeMedications',
  'includeDoctorNotes',
  'includeCriticalInfo',
  'includeLastHospitalization',
  'includeMedicalReports',
  'additionalNotes',
] as const

async function uploadDocuments(files: Express.Multer.File[], residentId: string, userId: string | null) {
  const uploaded: ConsultantFileEntry[] = []
  for (const file of files) {
    const result = await uploadFileToS3(file, `resident-hospitalizations/${residentId}`)
    uploaded.push({
      id: randomUUID(),
      url: result.location,
      key: result.key,
      name: file.originalname || result.key.split('/').pop() || 'file',
      contentType: result.contentType,
      size: result.size,
      fileType: file.mimetype.startsWith('image/') ? 'IMAGE' : 'PDF',
      uploadedAt: new Date().toISOString(),
      uploadedByUserId: userId ?? '',
    })
  }
  return uploaded
}

/** Saves the hospitalization note onto the request. Only fields that are sent change. */
export async function saveHospitalizationNote(params: {
  residentId: string
  familyMemberId?: string | null
  requestId: string
  input: SaveHospitalizationNoteInput
  files: Express.Multer.File[]
  userId: string | null
}) {
  const { residentId, familyMemberId, requestId, input, files, userId } = params
  const row = await findRequest(residentId, requestId, familyMemberId)
  if (!OPEN_HOSPITALIZATION_STATUSES.includes(row.status)) {
    throw new HttpError(409, 'This hospitalization has already been submitted')
  }

  const patch: Record<string, unknown> = {}
  for (const key of NOTE_FIELDS) {
    if (input[key] !== undefined) patch[key] = input[key]
  }

  const removeIds = new Set(input.removeDocumentIds ?? [])
  const kept = fileList(row.documents).filter((doc) => !removeIds.has(doc.id))
  if (kept.length + files.length > MAX_DOCUMENTS) {
    throw new HttpError(400, `You can attach at most ${MAX_DOCUMENTS} documents`)
  }
  if (files.length > 0 || removeIds.size > 0) {
    patch.documents = [...kept, ...(await uploadDocuments(files, residentId, userId))]
  }

  await sequelize.transaction(async (transaction) => {
    await row.update({ ...patch, status: HospitalizationStatus.NOTE_CREATED, updatedBy: userId }, { transaction })
    if (input.assignedCaregiverUserIds !== undefined) {
      const ids = input.assignedCaregiverUserIds
      if (ids.length > 0) {
        const found = await User.count({ where: { id: { [Op.in]: ids }, isDeleted: false }, transaction })
        if (found !== ids.length) throw new HttpError(400, 'One or more selected caregivers were not found')
      }
      await ResidentHospitalizationCaregiver.destroy({ where: { hospitalizationId: row.id }, transaction })
      if (ids.length > 0) {
        await ResidentHospitalizationCaregiver.bulkCreate(
          ids.map((id) => ({ hospitalizationId: row.id, userId: id, createdBy: userId, updatedBy: userId })),
          { transaction },
        )
      }
    }
  })
  return formatHospitalization(await findRequest(residentId, requestId, familyMemberId))
}

async function submitterName(userId: string | null): Promise<string | null> {
  if (!userId) return null
  const user = await User.findByPk(userId, {
    attributes: ['id', 'username'],
    include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'], required: false }],
  })
  return userName(user)
}

/** Submits the note: the request becomes hospitalised and the person is flagged hospitalized. */
export async function submitHospitalizationNote(params: {
  residentId: string
  familyMemberId?: string | null
  requestId: string
  userId: string | null
}) {
  const { residentId, familyMemberId, requestId, userId } = params
  await sequelize.transaction(async (transaction) => {
    const row = await findRequest(residentId, requestId, familyMemberId, transaction)
    if (!OPEN_HOSPITALIZATION_STATUSES.includes(row.status)) {
      throw new HttpError(409, 'This hospitalization has already been submitted')
    }
    if (!row.reasonForHospitalization?.trim()) {
      throw new HttpError(400, 'Reason for hospitalization is required')
    }
    if (!row.initiatingPhysicianName?.trim()) {
      throw new HttpError(400, 'Doctor name is required')
    }

    await row.update(
      { status: HospitalizationStatus.HOSPITALISED, submittedAt: new Date(), submittedBy: userId, updatedBy: userId },
      { transaction },
    )
    await setHospitalized({ residentId, familyMemberId: familyMemberId ?? null, value: true, userId }, transaction)
  })
  // The note PDF is rendered on the server once the submit is committed; a failure here must not undo it.
  await generateAndStoreNotePdf(residentId, requestId, await submitterName(userId), familyMemberId)
  return formatHospitalization(await findRequest(residentId, requestId, familyMemberId))
}

const RETURN_FIELDS = [
  'dischargeDate',
  'followUpDate',
  'dischargingPhysicianSignatureDate',
  'dischargeTime',
  'dischargeDisposition',
  'dischargeCondition',
  'followUpDoctor',
  'dischargingPhysicianName',
  'dischargeNotes',
  'primaryDiagnosis',
  'secondaryDiagnoses',
  'proceduresPerformed',
  'dischargeMedications',
  'medicationChanges',
  'followUpInstructions',
  'activityRestrictions',
  'dietInstructions',
  'hospitalCourseSummary',
  'patientEducationProvided',
  'warningSignsToWatchFor',
] as const

type DischargeInput = SaveDischargeDraftInput

/**
 * Saves the discharge details onto the resident's current hospitalization. With `finalize` the
 * hospitalization is also closed and the hospitalized flag cleared; without it, it stays a draft.
 */
async function applyDischarge(params: {
  residentId: string
  familyMemberId?: string | null
  input: DischargeInput
  files: Express.Multer.File[]
  userId: string | null
  finalize: boolean
}) {
  const { residentId, familyMemberId, input, files, userId, finalize } = params
  await getClinicalResident(residentId, familyMemberId)
  if (files.length > MAX_DOCUMENTS) throw new HttpError(400, `You can attach at most ${MAX_DOCUMENTS} documents`)

  await sequelize.transaction(async (transaction) => {
    const row = await ResidentHospitalization.findOne({
      where: {
        ...subjectWhere(residentId, familyMemberId),
        isDeleted: false,
        status: HospitalizationStatus.HOSPITALISED,
      },
      order: [['createdAt', 'DESC']],
      transaction,
    })
    if (!row) throw new HttpError(409, `This ${personNoun(familyMemberId)} is not hospitalized`)

    const admittedOn = row.submittedAt ? new Date(row.submittedAt).toISOString().slice(0, 10) : null
    if (admittedOn && input.dischargeDate && input.dischargeDate < admittedOn) {
      throw new HttpError(400, 'Discharge date cannot be before the hospitalization date')
    }
    const signedOn = input.dischargingPhysicianSignatureDate
    if (admittedOn && signedOn && signedOn < admittedOn) {
      throw new HttpError(400, 'Signature date cannot be before the hospitalization date')
    }

    const removeIds = new Set(input.removeDocumentIds ?? [])
    const kept = fileList(row.dischargeDocuments).filter((doc) => !removeIds.has(doc.id))
    if (kept.length + files.length > MAX_DOCUMENTS) {
      throw new HttpError(400, `You can attach at most ${MAX_DOCUMENTS} documents`)
    }
    const added = files.length > 0 ? await uploadDocuments(files, `${residentId}/discharge`, userId) : []

    const patch: Record<string, unknown> = {}
    for (const key of RETURN_FIELDS) {
      if (input[key] !== undefined) patch[key] = input[key]
    }
    await row.update(
      {
        ...patch,
        dischargeDocuments: [...kept, ...added],
        ...(finalize ? { status: HospitalizationStatus.RETURNED, returnedAt: new Date() } : {}),
        updatedBy: userId,
      },
      { transaction },
    )
    if (finalize) {
      await setHospitalized({ residentId, familyMemberId: familyMemberId ?? null, value: false, userId }, transaction)
    }
  })
}

/** The resident is back: saves the discharge details, closes the hospitalization and clears the flag. */
export async function markResidentReturned(params: {
  residentId: string
  familyMemberId?: string | null
  input: MarkHospitalizationReturnedInput
  files: Express.Multer.File[]
  userId: string | null
}) {
  await applyDischarge({ ...params, finalize: true })
}

/** Saves the discharge details without marking the resident as returned. */
export async function saveDischargeDraft(params: {
  residentId: string
  familyMemberId?: string | null
  input: SaveDischargeDraftInput
  files: Express.Multer.File[]
  userId: string | null
}) {
  await applyDischarge({ ...params, finalize: false })
}

/** Cancel an open request (before the note is submitted). */
export async function cancelHospitalizationRequest(params: {
  residentId: string
  familyMemberId?: string | null
  requestId: string
  userId: string | null
}) {
  const row = await findRequest(params.residentId, params.requestId, params.familyMemberId)
  if (!OPEN_HOSPITALIZATION_STATUSES.includes(row.status)) {
    throw new HttpError(409, 'Only an open request can be cancelled')
  }
  await row.update({ isDeleted: true, updatedBy: params.userId })
}

// ── Doctor review (L3 mobile) ───────────────────────────────────────────────

type DoctorShiftRow = ShiftDate & {
  shiftAssignment?: ShiftAssignment & { shift?: Shift | null; slotTimeRange?: string | null }
}

const addDaysYmd = (ymd: string, days: number): string => {
  const d = new Date(`${ymd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** Whether `nowMinutes` falls in "HH:mm"–"HH:mm"; `offsetDays` is how many days ago the shift started. */
function isWithinWindow(start: string, end: string, nowMinutes: number, offsetDays: number): boolean {
  const s = parseTimeToMinutes(start)
  const e = parseTimeToMinutes(end)
  if (s === null || e === null) return false
  const overnight = e <= s
  const endAbs = overnight ? e + 1440 : e
  const nowAbs = nowMinutes + offsetDays * 1440
  return nowAbs >= s && nowAbs < endAbs
}

/** Location ids where the doctor has a shift running right now (overnight-aware). */
export async function getLocationsWhereDoctorIsOnShift(doctorId: string, now = new Date()): Promise<string[]> {
  const clock = businessClock(now)
  const yesterday = addDaysYmd(clock.ymd, -1)
  const rows = (await ShiftDate.findAll({
    where: {
      date: { [Op.in]: [yesterday, clock.ymd] },
      isDeleted: false,
      status: { [Op.notIn]: [ShiftEmployeeDateStatus.DAY_OFF, ShiftEmployeeDateStatus.ABSENT] },
    },
    include: [
      {
        model: ShiftAssignment,
        as: 'shiftAssignment',
        where: { isDeleted: false, employeeId: doctorId },
        required: true,
        include: [{ model: Shift, as: 'shift', attributes: ['id', 'startTime', 'endTime'], required: false }],
      },
    ],
  })) as DoctorShiftRow[]

  const locations = new Set<string>()
  for (const row of rows) {
    const assignment = row.shiftAssignment
    const slot = assignment?.slotTimeRange?.split('-').map((x) => x.trim())
    const start = slot?.length === 2 ? slot[0] : assignment?.shift?.startTime
    const end = slot?.length === 2 ? slot[1] : assignment?.shift?.endTime
    if (!start || !end) continue
    const offsetDays = row.date === yesterday ? 1 : 0
    if (isWithinWindow(start, end, clock.minutes, offsetDays)) locations.add(row.locationId)
  }
  return [...locations]
}

function formatDoctorReviewItem(row: ResidentHospitalization) {
  return {
    ...formatHospitalization(row),
    residentName: personName(row.familyMemberId ? row.familyMember : row.resident),
    familyMemberRelation: row.familyMember?.relation ?? null,
  }
}

const REVIEW_INCLUDE = [
  userInclude('creator'),
  userInclude('acknowledger'),
  { model: Resident, as: 'resident', attributes: ['id', 'firstName', 'lastName'], required: false },
  {
    model: ResidentFamilyMember,
    as: 'familyMember',
    attributes: ['id', 'firstName', 'lastName', 'relation'],
    required: false,
  },
]

/**
 * Requests awaiting a doctor. PENDING: open requests (doctor approval needed) at locations where the doctor is
 * on shift now. ACKNOWLEDGED: requests this doctor approved.
 */
export async function listDoctorHospitalizationReviews(doctorId: string, status: 'PENDING' | 'ACKNOWLEDGED') {
  if (status === 'ACKNOWLEDGED') {
    const rows = await ResidentHospitalization.findAll({
      where: { acknowledgedBy: doctorId, isDeleted: false },
      include: REVIEW_INCLUDE,
      order: [['acknowledgedAt', 'DESC']],
      limit: 100,
    })
    return rows.map(formatDoctorReviewItem)
  }
  const locationIds = await getLocationsWhereDoctorIsOnShift(doctorId)
  if (locationIds.length === 0) return []
  const rows = await ResidentHospitalization.findAll({
    where: {
      locationId: { [Op.in]: locationIds },
      status: HospitalizationStatus.PENDING_DOCTOR_REVIEW,
      isDoctorApprovalNeeded: true,
      acknowledgedBy: null,
      isDeleted: false,
    },
    include: REVIEW_INCLUDE,
    order: [['createdAt', 'ASC']],
  })
  return rows.map(formatDoctorReviewItem)
}

/** First doctor to approve wins; the row lock makes a second doctor get a 409. */
export async function acknowledgeHospitalizationRequest(params: {
  requestId: string
  doctorId: string
  input: AcknowledgeHospitalizationInput
}) {
  const { requestId, doctorId, input } = params
  await sequelize.transaction(async (transaction) => {
    const row = await ResidentHospitalization.findOne({
      where: { id: requestId, isDeleted: false },
      transaction,
      lock: transaction.LOCK.UPDATE,
    })
    if (!row) throw new HttpError(404, 'Hospitalization request not found')
    if (row.status !== HospitalizationStatus.PENDING_DOCTOR_REVIEW || row.acknowledgedBy) {
      throw new HttpError(409, 'This request has already been acknowledged by another doctor')
    }
    const locationIds = await getLocationsWhereDoctorIsOnShift(doctorId)
    if (!locationIds.includes(row.locationId)) {
      throw new HttpError(403, 'You are not on shift at this resident’s location')
    }
    const doctor = await User.findByPk(doctorId, {
      attributes: ['id', 'username'],
      include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'], required: false }],
      transaction,
    })
    const doctorName = userName(doctor)
    const note = input.notes?.trim()
    await row.update(
      {
        status: HospitalizationStatus.HOSPITALIZATION_PENDING,
        acknowledgedBy: doctorId,
        acknowledgedAt: new Date(),
        initiatingPhysicianName: doctorName,
        reasonForHospitalization: input.reasonForHospitalization ?? row.reasonForHospitalization,
        doctorSuggestedHospital: input.doctorSuggestedHospital ?? row.doctorSuggestedHospital,
        internalNotes: note
          ? [row.internalNotes, `Doctor note: ${note}`].filter(Boolean).join('\n')
          : row.internalNotes,
        updatedBy: doctorId,
      },
      { transaction },
    )
  })
  const row = await ResidentHospitalization.findOne({
    where: { id: requestId },
    include: REVIEW_INCLUDE,
  })
  return formatDoctorReviewItem(row!)
}
