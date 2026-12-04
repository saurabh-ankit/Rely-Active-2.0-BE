// Marking a resident out pauses the chosen services; marking them back in resumes those again.
import { Op, type Transaction } from 'sequelize'
import sequelize from '../config/db/index.js'
import { HospitalizationStatus } from '../enums/hospitalization.enum.js'
import { ResidentInOutStatus } from '../enums/residentInOut.enum.js'
import { ServicePauseStatus } from '../enums/residentServicePause.enum.js'
import { HttpError } from '../middlewares/error/http-error.js'
import {
  Resident,
  ResidentFamilyMember,
  ResidentHospitalization,
  ResidentInOutLog,
  ResidentServicePause,
} from '../models/index.js'
import { personNoun, subjectKey, subjectWhere } from '../utils/clinicalSubject.util.js'
import { userInclude, userName } from './residentCondition.service.js'
import { closePauses, createPauses, formatServicePause, pickPausableServices } from './residentServicePause.service.js'
import type { MarkResidentInInput, MarkResidentOutInput } from '../validations/residentInOut.validation.js'

/** The reason on a service paused by an exit, so it is never blank: "OUT" or "OUT - Travelling". */
export const exitPauseReason = (reason: string | null) => (reason ? `OUT - ${reason}` : 'OUT')

/** The person going out or coming back: the resident, or the family member of their household. */
async function findPerson(residentId: string, familyMemberId?: string | null, transaction?: Transaction) {
  // Locking the row makes two people toggling at once take turns.
  const locking = transaction ? { transaction, lock: transaction.LOCK.UPDATE } : {}
  const resident = await Resident.findOne({
    where: { id: residentId, isDeleted: false },
    attributes: ['id', 'locId', 'isResiding', 'isHospitalized'],
    ...(familyMemberId ? (transaction ? { transaction } : {}) : locking),
  })
  if (!resident) throw new HttpError(404, 'Resident not found')
  if (!familyMemberId) {
    return { locId: resident.locId, isResiding: resident.isResiding, isHospitalized: resident.isHospitalized }
  }
  const member = await ResidentFamilyMember.findOne({
    where: { id: familyMemberId, residentId, isDeleted: false },
    attributes: ['id', 'isResiding', 'isHospitalized'],
    ...locking,
  })
  if (!member) throw new HttpError(404, 'Family member not found in this household')
  return { locId: resident.locId, isResiding: member.isResiding, isHospitalized: member.isHospitalized }
}

const findOpenExit = (residentId: string, familyMemberId?: string | null, transaction?: Transaction) =>
  ResidentInOutLog.findOne({
    where: { ...subjectWhere(residentId, familyMemberId), status: ResidentInOutStatus.OUT },
    include: [userInclude('outByUser')],
    order: [['outAt', 'DESC']],
    ...(transaction ? { transaction } : {}),
  })

/** Whether the resident is in or out, and which services their current exit still has paused. */
export async function getInOutStatus(residentId: string, familyMemberId?: string | null) {
  await findPerson(residentId, familyMemberId)
  const exit = await findOpenExit(residentId, familyMemberId)
  if (!exit) return { status: ResidentInOutStatus.IN, current: null, pauses: [] }
  const pauses = await ResidentServicePause.findAll({
    where: { residentId, inOutId: exit.id, status: ServicePauseStatus.PAUSED },
    include: [userInclude('pausedByUser')],
    order: [['pausedAt', 'ASC']],
  })
  return {
    status: ResidentInOutStatus.OUT,
    current: {
      id: exit.id,
      outAt: exit.outAt.toISOString(),
      outByName: userName(exit.outByUser),
      reason: exit.outReason,
      expectedReturnDate: exit.expectedReturnDate,
    },
    pauses: pauses.map(formatServicePause),
  }
}

export async function markResidentOut(params: {
  residentId: string
  familyMemberId?: string | null
  input: MarkResidentOutInput
  userId: string | null
}) {
  const { residentId, familyMemberId, input, userId } = params

  await sequelize.transaction(async (transaction) => {
    const resident = await findPerson(residentId, familyMemberId, transaction)
    if (!resident.isResiding)
      throw new HttpError(409, `Only a residing ${personNoun(familyMemberId)} can be marked out`)
    if (resident.isHospitalized)
      throw new HttpError(409, `This ${personNoun(familyMemberId)} is hospitalized and cannot be marked out`)
    const request = await ResidentHospitalization.findOne({
      where: {
        ...subjectWhere(residentId, familyMemberId),
        isDeleted: false,
        status: {
          [Op.in]: [HospitalizationStatus.PENDING_DOCTOR_REVIEW, HospitalizationStatus.HOSPITALIZATION_PENDING],
        },
      },
      attributes: ['id'],
      transaction,
    })
    if (request) throw new HttpError(409, `This ${personNoun(familyMemberId)} has a pending hospitalization request`)
    if (await findOpenExit(residentId, familyMemberId, transaction))
      throw new HttpError(409, `This ${personNoun(familyMemberId)} is already marked out`)

    const items = await pickPausableServices(residentId, input.items, familyMemberId)
    const at = new Date()
    const exit = await ResidentInOutLog.create(
      {
        ...subjectWhere(residentId, familyMemberId),
        locationId: resident.locId,
        status: ResidentInOutStatus.OUT,
        outAt: at,
        outBy: userId,
        outReason: input.reason,
        expectedReturnDate: input.expectedReturnDate,
        createdBy: userId,
        updatedBy: userId,
      },
      { transaction },
    )
    await createPauses(
      {
        residentId,
        locationId: resident.locId,
        items,
        reason: exitPauseReason(input.reason),
        expectedResumeDate: input.expectedReturnDate,
        userId,
        at,
        inOutId: exit.id,
      },
      transaction,
    )
  })
  return getInOutStatus(residentId, familyMemberId)
}

export async function markResidentIn(params: {
  residentId: string
  familyMemberId?: string | null
  input: MarkResidentInInput
  userId: string | null
}) {
  const { residentId, familyMemberId, input, userId } = params

  await sequelize.transaction(async (transaction) => {
    await findPerson(residentId, familyMemberId, transaction)
    const exit = await findOpenExit(residentId, familyMemberId, transaction)
    if (!exit) throw new HttpError(409, `This ${personNoun(familyMemberId)} is not marked out`)

    const rows = input.pauseIds.length
      ? await ResidentServicePause.findAll({
          where: {
            id: { [Op.in]: input.pauseIds },
            residentId,
            inOutId: exit.id,
            status: ServicePauseStatus.PAUSED,
          },
          transaction,
        })
      : []
    if (rows.length !== new Set(input.pauseIds).size) {
      throw new HttpError(409, 'One of the selected services is no longer paused by this exit')
    }

    // The same moment on both, so the timeline can tell what was resumed on return.
    const at = new Date()
    await closePauses(rows, userId, at, transaction)
    await exit.update(
      { status: ResidentInOutStatus.IN, inAt: at, inBy: userId, inNote: input.note, updatedBy: userId },
      { transaction },
    )
  })
  return getInOutStatus(residentId, familyMemberId)
}

/** Who is currently out among these households: `residentId`, or `residentId:familyMemberId` for a family member. */
export async function getOutSubjectKeys(residentIds: string[]): Promise<Set<string>> {
  if (!residentIds.length) return new Set()
  const rows = await ResidentInOutLog.findAll({
    where: { residentId: { [Op.in]: residentIds }, status: ResidentInOutStatus.OUT },
    attributes: ['residentId', 'familyMemberId'],
  })
  return new Set(rows.map((r) => subjectKey(r.residentId, r.familyMemberId)))
}
