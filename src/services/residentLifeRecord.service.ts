// MCCD (Medical Certificate of Cause of Death): initiated on the web, decided by an in-house doctor.
import { Op, type Transaction } from 'sequelize'
import sequelize from '../config/db/index.js'
import { LifeRecordStatus } from '../enums/lifeRecord.enum.js'
import { HospitalizationStatus } from '../enums/hospitalization.enum.js'
import { HttpError } from '../middlewares/error/http-error.js'
import { uploadFileToS3 } from '../middlewares/s3/index.js'
import {
  JobCategory,
  Property,
  PropertyBlock,
  PropertyFloor,
  PropertyUnit,
  Resident,
  ResidentFamilyMember,
  ResidentHospitalization,
  ResidentLifeRecord,
  Role,
  User,
  UserDetail,
  UserLocation,
} from '../models/index.js'
import { personNoun, subjectKey, subjectWhere } from '../utils/clinicalSubject.util.js'
import { assertValidDeathMoment, momentOfDeath } from '../utils/lifeRecord.util.js'
import { businessClock } from '../utils/roster.util.js'
import type {
  ConfirmResidentMccdInput,
  RecordHospitalDeathInput,
  LifeRecordMomentInput,
  SaveMccdDocumentInput,
} from '../validations/residentLifeRecord.validation.js'
import { notifyMccdDecisionSafe } from './notifications/lifeRecordNotification.service.js'
import { getCurrentConditions, userInclude, userName } from './residentCondition.service.js'
import { snapshotServices, stopAllServices } from './residentServiceStop.service.js'

/** The statuses that matter on screen; a rejected request leaves the person as they were. */
const CONFIRMED_STATUSES = [LifeRecordStatus.DEATH_RECORDED, LifeRecordStatus.MCCD_COMPLETED]
const CURRENT_STATUSES = [LifeRecordStatus.DEATH_INITIATED, ...CONFIRMED_STATUSES]

const INCLUDE = [
  userInclude('initiator'),
  userInclude('confirmer'),
  userInclude('rejecter'),
  {
    model: Resident,
    as: 'resident',
    attributes: ['id', 'firstName', 'lastName', 'photoUrl'],
    required: false,
    include: [{ model: PropertyUnit, as: 'unit', required: false }],
  },
  {
    model: ResidentFamilyMember,
    as: 'familyMember',
    attributes: ['id', 'firstName', 'lastName', 'relation'],
    required: false,
  },
]

const iso = (value: Date | null | undefined) => (value ? new Date(value).toISOString() : null)

const nameOf = (person: { firstName?: string | null; lastName?: string | null } | null | undefined) =>
  person ? `${person.firstName || ''} ${person.lastName || ''}`.trim() || null : null

function formatLifeRecord(row: ResidentLifeRecord) {
  const unit = row.resident?.unit as { unit_number?: string } | undefined
  return {
    id: row.id,
    residentId: row.residentId,
    familyMemberId: row.familyMemberId ?? null,
    residentName: nameOf(row.familyMemberId ? row.familyMember : row.resident),
    familyMemberRelation: row.familyMember?.relation ?? null,
    unitNumber: unit?.unit_number ?? null,
    photoUrl: row.familyMemberId ? null : (row.resident?.photoUrl ?? null),
    status: row.status,
    incidentAt: iso(row.incidentAt),
    initiatedByName: userName(row.initiator),
    initiatedAt: iso(row.createdAt),
    confirmedDeathAt: iso(row.confirmedDeathAt),
    confirmedByName: userName(row.confirmer),
    confirmedAt: iso(row.confirmedAt),
    rejectedByName: userName(row.rejecter),
    rejectedAt: iso(row.rejectedAt),
    stoppedServices: row.stoppedServices ?? [],
  }
}

/** The certificate details are for the web only, so doctors' lists leave them out. */
const formatDocument = (row: ResidentLifeRecord) =>
  row.status === LifeRecordStatus.MCCD_COMPLETED
    ? {
        patientName: row.patientName,
        placeOfDeath: row.placeOfDeath,
        dateOfDeath: row.dateOfDeath,
        timeOfDeath: row.timeOfDeath,
        patientAddress: row.patientAddress,
        primaryCauseOfDeath: row.primaryCauseOfDeath,
        secondaryCauseOfDeath: row.secondaryCauseOfDeath,
        ancillaryCauseOfDeath: row.ancillaryCauseOfDeath,
        certificateNumber: row.certificateNumber,
        certificateIssuedBy: row.certificateIssuedBy,
        certificateFile: row.certificateFile ? { url: row.certificateFile.url, name: row.certificateFile.name } : null,
        savedAt: iso(row.documentSavedAt),
      }
    : null

/** The person's name, their property and their postal address, as printed on the certificate. */
async function patientDetails(residentId: string, familyMemberId: string | null) {
  const resident = await Resident.findByPk(residentId, {
    attributes: ['id', 'firstName', 'lastName'],
    include: [
      {
        model: PropertyUnit,
        as: 'unit',
        include: [{ model: PropertyFloor, as: 'floor', include: [{ model: PropertyBlock, as: 'block' }] }],
      },
      { model: Property, as: 'property' },
    ],
  })
  const member = familyMemberId
    ? await ResidentFamilyMember.findByPk(familyMemberId, { attributes: ['firstName', 'lastName'] })
    : null
  const unit = resident?.unit
  const block = (unit?.floor as (PropertyFloor & { block?: PropertyBlock }) | undefined)?.block
  const property = resident?.property
  return {
    patientName: nameOf(familyMemberId ? member : resident) ?? '',
    propertyName: property?.property_name ?? '',
    patientAddress: [
      unit?.unit_number ? `Flat ${unit.unit_number}` : null,
      block?.block_name,
      property?.property_name,
      property?.street,
      property?.city,
      property?.state,
      property?.pincode,
    ]
      .filter(Boolean)
      .join(', '),
  }
}

/** What the certificate form starts with: the person, their flat and the doctor's date and time of death. */
async function documentDefaults(row: ResidentLifeRecord) {
  const { patientName, propertyName, patientAddress } = await patientDetails(row.residentId, row.familyMemberId ?? null)
  const died = row.confirmedDeathAt ? businessClock(row.confirmedDeathAt) : null
  const two = (value: number) => String(value).padStart(2, '0')
  return {
    patientName,
    placeOfDeath: propertyName,
    dateOfDeath: died?.ymd ?? '',
    timeOfDeath: died ? `${two(Math.floor(died.minutes / 60))}:${two(died.minutes % 60)}` : '',
    patientAddress,
  }
}

/** Checks the certificate file and stores it; returns the columns to save, if there is a new file. */
async function uploadCertificate(residentId: string, file: Express.Multer.File | undefined, hasFile: boolean) {
  if (!file) {
    if (!hasFile) throw new HttpError(400, 'Death certificate file is required')
    return {}
  }
  if (!/^(application\/pdf|image\/(jpeg|png|webp))$/.test(file.mimetype)) {
    throw new HttpError(400, 'The death certificate must be a PDF or an image (JPG, PNG, WEBP)')
  }
  const uploaded = await uploadFileToS3(file, `resident-mccd/${residentId}`)
  return { certificateFile: { url: uploaded.location, key: uploaded.key, name: file.originalname } }
}

async function formatForWeb(row: ResidentLifeRecord) {
  return {
    ...formatLifeRecord(row),
    document: formatDocument(row),
    documentDefaults: row.status === LifeRecordStatus.DEATH_RECORDED ? await documentDefaults(row) : null,
  }
}

/** Saves (or corrects) the certificate details of a confirmed death and marks the MCCD completed. */
export async function saveMccdDocument(params: {
  residentId: string
  familyMemberId: string | null
  input: SaveMccdDocumentInput
  file: Express.Multer.File | undefined
  userId: string | null
}) {
  const { residentId, familyMemberId, input, file, userId } = params
  const row = await ResidentLifeRecord.findOne({
    where: { ...subjectWhere(residentId, familyMemberId), status: CONFIRMED_STATUSES },
  })
  if (!row) throw new HttpError(409, 'The MCCD must be confirmed by a doctor first')
  // Saving without a new file keeps the one already uploaded.
  const certificate = await uploadCertificate(residentId, file, !!row.certificateFile)
  const filled = await documentDefaults(await findRecord(row.id))
  await row.update({
    ...input,
    patientName: filled.patientName,
    // A place already saved stays: for a death in hospital it is the hospital, not the property.
    placeOfDeath: row.placeOfDeath || filled.placeOfDeath || null,
    dateOfDeath: filled.dateOfDeath || null,
    timeOfDeath: filled.timeOfDeath || null,
    patientAddress: filled.patientAddress || null,
    ...certificate,
    status: LifeRecordStatus.MCCD_COMPLETED,
    documentSavedBy: userId,
    documentSavedAt: new Date(),
    updatedBy: userId,
  })
  return formatForWeb(await findRecord(row.id))
}

/** The person, locked so two requests about them cannot run at once. */
async function lockPerson(residentId: string, familyMemberId: string | null, transaction: Transaction) {
  const resident = await Resident.findOne({
    where: { id: residentId, isDeleted: false },
    transaction,
    lock: transaction.LOCK.UPDATE,
  })
  if (!resident) throw new HttpError(404, 'Resident not found')
  if (!familyMemberId) return { ...resident.get(), locId: resident.locId }
  const member = await ResidentFamilyMember.findOne({
    where: { id: familyMemberId, residentId, isDeleted: false },
    transaction,
  })
  if (!member) throw new HttpError(404, 'Family member not found in this household')
  return { ...member.get(), locId: resident.locId }
}

async function findRecord(id: string): Promise<ResidentLifeRecord> {
  const row = await ResidentLifeRecord.findByPk(id, { include: INCLUDE })
  if (!row) throw new HttpError(404, 'MCCD request not found')
  return row
}

export async function initiateMccd(params: {
  residentId: string
  familyMemberId: string | null
  input: LifeRecordMomentInput
  userId: string | null
}) {
  const { residentId, familyMemberId, input, userId } = params
  const incidentAt = momentOfDeath(input.date, input.time)
  assertValidDeathMoment(incidentAt)

  const id = await sequelize.transaction(async (transaction) => {
    const person = await lockPerson(residentId, familyMemberId, transaction)
    const noun = personNoun(familyMemberId)
    if (person.isResiding === false) throw new HttpError(409, `Only a residing ${noun} can have an MCCD initiated`)
    const existing = await ResidentLifeRecord.findOne({
      where: { ...subjectWhere(residentId, familyMemberId), status: CURRENT_STATUSES },
      transaction,
      lock: transaction.LOCK.UPDATE,
    })
    if (existing) {
      throw new HttpError(
        409,
        CONFIRMED_STATUSES.includes(existing.status)
          ? `This ${noun}'s death is already recorded`
          : `An MCCD is already initiated for this ${noun}`,
      )
    }
    const row = await ResidentLifeRecord.create(
      {
        ...subjectWhere(residentId, familyMemberId),
        locationId: person.locId,
        incidentAt,
        initiatedBy: userId,
        createdBy: userId,
        updatedBy: userId,
      },
      { transaction },
    )
    return row.id
  })
  return formatForWeb(await findRecord(id))
}

/** The person's open or confirmed record; failing that, their latest rejected one. */
export async function getResidentLifeRecord(residentId: string, familyMemberId: string | null) {
  const row = await ResidentLifeRecord.findOne({
    where: subjectWhere(residentId, familyMemberId),
    include: INCLUDE,
    order: [['createdAt', 'DESC']],
  })
  return row ? formatForWeb(row) : null
}

/** MCCD status of each person in these households, keyed by `subjectKey`. */
export async function getLifeRecordStatuses(residentIds: string[]): Promise<Map<string, LifeRecordStatus>> {
  if (!residentIds.length) return new Map()
  const rows = await ResidentLifeRecord.findAll({
    where: { residentId: { [Op.in]: residentIds }, status: CURRENT_STATUSES },
    attributes: ['residentId', 'familyMemberId', 'status'],
  })
  return new Map(rows.map((row) => [subjectKey(row.residentId, row.familyMemberId), row.status]))
}

/** The properties where this user is an in-house doctor. Visiting doctors and other staff get none. */
async function getInHouseDoctorLocations(userId: string): Promise<string[]> {
  const rows = (await UserLocation.findAll({
    where: { userId, isActive: true, isDeleted: false },
    include: [
      { model: Role, as: 'role', required: true },
      { model: JobCategory, as: 'jobCategory', required: true },
    ],
  })) as Array<UserLocation & { role: Role; jobCategory: JobCategory }>
  return rows
    .filter(
      (row) =>
        row.role.code?.toUpperCase() === 'DOCTOR' &&
        /in[-_ ]?house/i.test(`${row.jobCategory.code} ${row.jobCategory.name}`),
    )
    .map((row) => row.locId)
}

/**
 * PENDING: requests at the properties where the user is an in-house doctor, on shift or not.
 * DECIDED: the requests this doctor confirmed or rejected.
 * CONFIRMED: every recorded death at the properties where the user is an in-house doctor.
 */
export async function listDoctorLifeRecords(doctorId: string, filter: 'PENDING' | 'DECIDED' | 'CONFIRMED') {
  if (filter === 'DECIDED') {
    const rows = await ResidentLifeRecord.findAll({
      where: { [Op.or]: [{ confirmedBy: doctorId }, { rejectedBy: doctorId }] },
      include: INCLUDE,
      order: [['updatedAt', 'DESC']],
      limit: 100,
    })
    return rows.map(formatLifeRecord)
  }
  const locationIds = await getInHouseDoctorLocations(doctorId)
  if (!locationIds.length) return []
  const confirmed = filter === 'CONFIRMED'
  const rows = await ResidentLifeRecord.findAll({
    where: {
      locationId: { [Op.in]: locationIds },
      status: confirmed ? CONFIRMED_STATUSES : LifeRecordStatus.DEATH_INITIATED,
    },
    include: INCLUDE,
    order: [confirmed ? ['confirmedDeathAt', 'DESC'] : ['createdAt', 'ASC']],
  })
  return rows.map(formatLifeRecord)
}

/**
 * Everyone living at the properties where the user is an in-house doctor whose death is not
 * recorded yet, whatever their care team or the doctor's shift.
 */
export async function listMccdCandidates(doctorId: string) {
  const locationIds = await getInHouseDoctorLocations(doctorId)
  if (!locationIds.length) return []
  const households = await Resident.findAll({
    where: { locId: { [Op.in]: locationIds }, isDeleted: false },
    attributes: ['id', 'firstName', 'lastName', 'dob', 'photoUrl', 'isResiding', 'isDeceased'],
    include: [
      { model: PropertyUnit, as: 'unit', required: false },
      { model: ResidentFamilyMember, as: 'familyMembers', where: { isDeleted: false }, required: false },
    ],
  })
  const residentIds = households.map((household) => household.id)
  const [conditions, pending] = await Promise.all([
    getCurrentConditions(residentIds),
    ResidentLifeRecord.findAll({
      where: { residentId: { [Op.in]: residentIds }, status: LifeRecordStatus.DEATH_INITIATED },
      attributes: ['residentId', 'familyMemberId', 'incidentAt'],
    }),
  ])
  const initiated = new Map(pending.map((row) => [subjectKey(row.residentId, row.familyMemberId), row.incidentAt]))

  return households
    .flatMap((household) => {
      const unit = household.unit as { unit_number?: string } | undefined
      const people = [
        { person: household, familyMemberId: null as string | null, relation: null as string | null },
        ...(household.familyMembers ?? []).map((member) => ({
          person: member,
          familyMemberId: member.id as string | null,
          relation: member.relation ?? null,
        })),
      ]
      return people
        .filter(({ person }) => person.isResiding !== false && !person.isDeceased)
        .map(({ person, familyMemberId, relation }) => {
          const key = subjectKey(household.id, familyMemberId)
          return {
            residentId: household.id,
            familyMemberId,
            residentName: nameOf(person),
            familyMemberRelation: relation,
            dob: person.dob || null,
            photoUrl: person.photoUrl || null,
            unitNumber: unit?.unit_number ?? null,
            healthStatus: conditions.get(key) ?? null,
            incidentAt: iso(initiated.get(key)),
          }
        })
    })
    .sort((a, b) => (a.residentName ?? '').localeCompare(b.residentName ?? ''))
}

/** The pending request, locked: the first doctor to act wins and the next one gets a 409. */
async function lockPendingRequest(id: string, doctorId: string, transaction: Transaction) {
  const row = await ResidentLifeRecord.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE })
  if (!row) throw new HttpError(404, 'MCCD request not found')
  if (row.status !== LifeRecordStatus.DEATH_INITIATED) {
    throw new HttpError(409, 'This request has already been handled')
  }
  const locationIds = await getInHouseDoctorLocations(doctorId)
  if (!locationIds.includes(row.locationId)) {
    throw new HttpError(403, 'Only an in-house doctor of this property can act on this request')
  }
  return row
}

/** Stops the person's services and records the death on an open request. */
async function recordDeath(row: ResidentLifeRecord, doctorId: string, at: Date, transaction: Transaction) {
  const person = { residentId: row.residentId, familyMemberId: row.familyMemberId ?? null }
  const stoppedServices = await snapshotServices(person.residentId, person.familyMemberId)
  // Services end at the incident, not at the moment the doctor gets to the request.
  await stopAllServices({ ...person, at: row.incidentAt, userId: doctorId }, transaction)
  await row.update(
    {
      status: LifeRecordStatus.DEATH_RECORDED,
      confirmedDeathAt: at,
      confirmedBy: doctorId,
      confirmedAt: new Date(),
      stoppedServices,
      updatedBy: doctorId,
    },
    { transaction },
  )
}

async function notifyDecision(row: ResidentLifeRecord, doctorId: string, confirmed: boolean) {
  const doctor = await User.findByPk(doctorId, {
    attributes: ['id', 'username'],
    include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'], required: false }],
  })
  await notifyMccdDecisionSafe({
    recordId: row.id,
    locationId: row.locationId,
    residentId: row.residentId,
    familyMemberId: row.familyMemberId,
    residentName: formatLifeRecord(row).residentName ?? 'Resident',
    doctorId,
    doctorName: userName(doctor),
    confirmed,
  })
}

export async function confirmMccd(params: { id: string; doctorId: string; input: LifeRecordMomentInput }) {
  const { id, doctorId, input } = params
  const confirmedDeathAt = momentOfDeath(input.date, input.time)

  await sequelize.transaction(async (transaction) => {
    const row = await lockPendingRequest(id, doctorId, transaction)
    assertValidDeathMoment(confirmedDeathAt, new Date(), row.incidentAt)
    await recordDeath(row, doctorId, confirmedDeathAt, transaction)
  })
  const row = await findRecord(id)
  await notifyDecision(row, doctorId, true)
  return formatLifeRecord(row)
}

/**
 * A doctor recording a death directly. A request already initiated on the web is confirmed;
 * otherwise one is created with the doctor's date and time as the incident.
 */
export async function confirmMccdForResident(params: { doctorId: string; input: ConfirmResidentMccdInput }) {
  const { doctorId, input } = params
  const { residentId, familyMemberId } = input
  const confirmedDeathAt = momentOfDeath(input.date, input.time)

  const id = await sequelize.transaction(async (transaction) => {
    const person = await lockPerson(residentId, familyMemberId, transaction)
    const locationIds = await getInHouseDoctorLocations(doctorId)
    if (!locationIds.includes(person.locId)) {
      throw new HttpError(403, 'Only an in-house doctor of this property can record this death')
    }
    const noun = personNoun(familyMemberId)
    const existing = await ResidentLifeRecord.findOne({
      where: { ...subjectWhere(residentId, familyMemberId), status: CURRENT_STATUSES },
      transaction,
      lock: transaction.LOCK.UPDATE,
    })
    if (existing && CONFIRMED_STATUSES.includes(existing.status)) {
      throw new HttpError(409, `This ${noun}'s death is already recorded`)
    }
    if (!existing && person.isResiding === false) {
      throw new HttpError(409, `Only a residing ${noun} can have an MCCD recorded`)
    }
    assertValidDeathMoment(confirmedDeathAt, new Date(), existing?.incidentAt)
    const row =
      existing ??
      (await ResidentLifeRecord.create(
        {
          ...subjectWhere(residentId, familyMemberId),
          locationId: person.locId,
          incidentAt: confirmedDeathAt,
          initiatedBy: doctorId,
          createdBy: doctorId,
          updatedBy: doctorId,
        },
        { transaction },
      ))
    await recordDeath(row, doctorId, confirmedDeathAt, transaction)
    return row.id
  })
  const row = await findRecord(id)
  await notifyDecision(row, doctorId, true)
  return formatLifeRecord(row)
}

export async function rejectMccd(params: { id: string; doctorId: string }) {
  const { id, doctorId } = params
  await sequelize.transaction(async (transaction) => {
    const row = await lockPendingRequest(id, doctorId, transaction)
    await row.update(
      { status: LifeRecordStatus.REJECTED, rejectedBy: doctorId, rejectedAt: new Date(), updatedBy: doctorId },
      { transaction },
    )
  })
  const row = await findRecord(id)
  await notifyDecision(row, doctorId, false)
  return formatLifeRecord(row)
}

/** The hospital stay a death in hospital is recorded against. */
async function activeHospitalization(residentId: string, familyMemberId: string | null, transaction?: Transaction) {
  const stay = await ResidentHospitalization.findOne({
    where: {
      ...subjectWhere(residentId, familyMemberId),
      status: HospitalizationStatus.HOSPITALISED,
      isDeleted: false,
    },
    order: [['createdAt', 'DESC']],
    transaction: transaction ?? null,
  })
  if (!stay) throw new HttpError(409, `This ${personNoun(familyMemberId)} is not hospitalized`)
  return {
    hospitalName: stay.hospitalName || stay.doctorSuggestedHospital || '',
    admittedOn: stay.submittedAt ? businessClock(stay.submittedAt).ymd : null,
  }
}

/** What the MCCD upload on the Mark Returned screen starts with. */
export async function getHospitalDeathDefaults(residentId: string, familyMemberId: string | null) {
  const stay = await activeHospitalization(residentId, familyMemberId)
  const { patientName, patientAddress } = await patientDetails(residentId, familyMemberId)
  return { patientName, patientAddress, placeOfDeath: stay.hospitalName, admittedOn: stay.admittedOn }
}

/**
 * A death in hospital, recorded by the admin from the death certificate: no doctor confirms it,
 * so `confirmedBy` stays empty. A request still waiting for a doctor is completed by this.
 */
export async function recordHospitalDeath(params: {
  residentId: string
  familyMemberId: string | null
  input: RecordHospitalDeathInput
  file: Express.Multer.File | undefined
  userId: string
}) {
  const { residentId, familyMemberId, input, file, userId } = params
  const { date, time, placeOfDeath, ...details } = input
  const diedAt = momentOfDeath(date, time)
  assertValidDeathMoment(diedAt)
  const stay = await activeHospitalization(residentId, familyMemberId)
  if (stay.admittedOn && date < stay.admittedOn) {
    throw new HttpError(400, 'Date of death cannot be before the hospitalization date')
  }
  const certificate = await uploadCertificate(residentId, file, false)
  const patient = await patientDetails(residentId, familyMemberId)

  const id = await sequelize.transaction(async (transaction) => {
    const person = await lockPerson(residentId, familyMemberId, transaction)
    // Checked again under the lock: they may have been marked returned meanwhile.
    await activeHospitalization(residentId, familyMemberId, transaction)
    const existing = await ResidentLifeRecord.findOne({
      where: { ...subjectWhere(residentId, familyMemberId), status: CURRENT_STATUSES },
      transaction,
      lock: transaction.LOCK.UPDATE,
    })
    if (existing && CONFIRMED_STATUSES.includes(existing.status)) {
      throw new HttpError(409, `This ${personNoun(familyMemberId)}'s death is already recorded`)
    }
    const row =
      existing ??
      (await ResidentLifeRecord.create(
        {
          ...subjectWhere(residentId, familyMemberId),
          locationId: person.locId,
          incidentAt: diedAt,
          initiatedBy: userId,
          createdBy: userId,
          updatedBy: userId,
        },
        { transaction },
      ))
    const stoppedServices = await snapshotServices(residentId, familyMemberId)
    await stopAllServices({ residentId, familyMemberId, at: diedAt, userId }, transaction)
    await row.update(
      {
        ...details,
        ...certificate,
        status: LifeRecordStatus.MCCD_COMPLETED,
        confirmedDeathAt: diedAt,
        confirmedAt: new Date(),
        stoppedServices,
        patientName: patient.patientName,
        placeOfDeath: stay.hospitalName || placeOfDeath,
        dateOfDeath: date,
        timeOfDeath: time,
        patientAddress: patient.patientAddress || null,
        documentSavedBy: userId,
        documentSavedAt: new Date(),
        updatedBy: userId,
      },
      { transaction },
    )
    return row.id
  })
  return formatForWeb(await findRecord(id))
}
