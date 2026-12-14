// Whether staff can currently act on a resident's service: not while it is paused, and not while
// the person is in hospital. A paused service blocks that service alone; only being in hospital or out
// tags the person. Each person of a household (the resident and every family member) is judged on their own.
import { Op } from 'sequelize'
import { HospitalizationStatus } from '../enums/hospitalization.enum.js'
import { ResidentInOutStatus } from '../enums/residentInOut.enum.js'
import { PausableServiceType, ServicePauseStatus } from '../enums/residentServicePause.enum.js'
import { HttpError } from '../middlewares/error/http-error.js'
import { assertSubjectAlive } from '../models/deceasedGuard.js'
import {
  Resident,
  ResidentFamilyMember,
  ResidentHospitalization,
  ResidentInOutLog,
  ResidentServicePause,
} from '../models/index.js'
import { personNoun, subjectKey } from '../utils/clinicalSubject.util.js'
import { careTaskTimeToMinutes } from '../utils/careTaskOverdue.util.js'
import { momentOn } from './billing/pauses.js'

export type AvailabilityStatus = 'HOSPITALIZED' | 'NOT_AVAILABLE'

export interface Availability {
  status: AvailabilityStatus
  /** When the pause, the exit or the admission began (ISO). */
  since: string | null
  reason: string | null
  /** Set when the resident tag comes from them being out. */
  cause?: 'OUT'
}

export interface AvailabilityContext {
  /** By person (`subjectKey`). */
  hospitalized: Map<string, Availability>
  /** People who are out, by person. */
  out: Map<string, Availability>
  /** Open pauses by `serviceType:sourceId`. */
  pauses: Map<string, Availability>
}

export interface AvailabilitySubject {
  residentId: string
  familyMemberId?: string | null | undefined
}

export async function loadAvailability(residentIds: Array<string | null | undefined>): Promise<AvailabilityContext> {
  const ctx: AvailabilityContext = { hospitalized: new Map(), out: new Map(), pauses: new Map() }
  const ids = [...new Set(residentIds.filter((id): id is string => !!id))]
  if (!ids.length) return ctx

  const [residents, members, pauses, exits] = await Promise.all([
    Resident.findAll({ where: { id: { [Op.in]: ids }, isHospitalized: true }, attributes: ['id'] }),
    ResidentFamilyMember.findAll({
      where: { residentId: { [Op.in]: ids }, isHospitalized: true, isDeleted: false },
      attributes: ['id', 'residentId'],
    }),
    ResidentServicePause.findAll({
      where: { residentId: { [Op.in]: ids }, status: ServicePauseStatus.PAUSED },
      order: [['pausedAt', 'ASC']],
    }),
    ResidentInOutLog.findAll({ where: { residentId: { [Op.in]: ids }, status: ResidentInOutStatus.OUT } }),
  ])

  for (const exit of exits) {
    ctx.out.set(subjectKey(exit.residentId, exit.familyMemberId), {
      status: 'NOT_AVAILABLE',
      since: exit.outAt.toISOString(),
      reason: exit.outReason ?? null,
      cause: 'OUT',
    })
  }

  const inHospital = [...residents.map((r) => subjectKey(r.id)), ...members.map((m) => subjectKey(m.residentId, m.id))]
  if (inHospital.length) {
    const admissions = await ResidentHospitalization.findAll({
      where: {
        residentId: { [Op.in]: ids },
        status: HospitalizationStatus.HOSPITALISED,
        isDeleted: false,
      },
      order: [['submittedAt', 'ASC']],
    })
    const byPerson = new Map(admissions.map((row) => [subjectKey(row.residentId, row.familyMemberId), row]))
    for (const key of inHospital) {
      const admission = byPerson.get(key)
      ctx.hospitalized.set(key, {
        status: 'HOSPITALIZED',
        since: admission?.submittedAt ? new Date(admission.submittedAt).toISOString() : null,
        reason: admission?.reasonForHospitalization ?? null,
      })
    }
  }

  for (const row of pauses) {
    const availability: Availability = {
      status: 'NOT_AVAILABLE',
      since: row.pausedAt.toISOString(),
      reason: row.reason ?? null,
    }
    // A medication paused for one time of day is keyed `type:id:timeOfDay`; a whole-item pause has no time.
    ctx.pauses.set(`${row.serviceType}:${row.sourceId}${row.timeOfDay ? `:${row.timeOfDay}` : ''}`, availability)
  }
  return ctx
}

const keyOf = (subject: AvailabilitySubject) => subjectKey(subject.residentId, subject.familyMemberId)

const admissionOf = (ctx: AvailabilityContext, subject: AvailabilitySubject) => ctx.hospitalized.get(keyOf(subject))

/**
 * The tag on a person's card: in hospital or out. A paused service (e.g. insulin) shows on that
 * service alone and does not make them "Not available".
 */
export function residentAvailability(ctx: AvailabilityContext, subject: AvailabilitySubject): Availability | null {
  const key = keyOf(subject)
  return ctx.hospitalized.get(key) ?? ctx.out.get(key) ?? null
}

type ServiceRef = [PausableServiceType, string | null | undefined]

/**
 * One service of a person. With `dueAt`, only what had already started by then counts: a dose or
 * task that was due before the pause or admission can still be recorded late.
 * "Hospitalized" wins over "Not available" when both apply.
 */
function serviceAvailability(
  ctx: AvailabilityContext,
  subject: AvailabilitySubject,
  refs: ServiceRef[],
  dueAt?: Date,
): Availability | null {
  const found = [
    admissionOf(ctx, subject),
    ...refs.map(([type, sourceId]) => (sourceId ? ctx.pauses.get(`${type}:${sourceId}`) : undefined)),
  ].filter((a): a is Availability => !!a && (!dueAt || !a.since || dueAt >= new Date(a.since)))
  return found[0] ?? null
}

/**
 * A medicine is held when it is paused whole, or when the dose's own time of day is paused.
 * `timeOfDay` as a list is for the whole card: held only if every one of those times is paused.
 */
export function medicationAvailability(
  ctx: AvailabilityContext,
  kind: 'MEDICATION' | 'INSULIN',
  row: AvailabilitySubject & { id: string },
  dueAt?: Date,
  timeOfDay?: string | string[] | null,
): Availability | null {
  const type = PausableServiceType[kind]
  const whole = serviceAvailability(ctx, row, [[type, row.id]], dueAt)
  if (whole || !timeOfDay || (Array.isArray(timeOfDay) && timeOfDay.length === 0)) return whole
  if (!Array.isArray(timeOfDay)) return serviceAvailability(ctx, row, [[type, `${row.id}:${timeOfDay}`]], dueAt)
  const each = timeOfDay.map((t) => serviceAvailability(ctx, row, [[type, `${row.id}:${t}`]], dueAt))
  return each.every(Boolean) ? each[0]! : null
}

export const careTaskAvailability = (
  ctx: AvailabilityContext,
  row: AvailabilitySubject & { id: string; packageSubscriptionId?: string | null | undefined },
  dueAt?: Date,
) =>
  serviceAvailability(
    ctx,
    row,
    [
      [PausableServiceType.CARE_TASK, row.id],
      [PausableServiceType.CARE_PACKAGE, row.packageSubscriptionId],
    ],
    dueAt,
  )

/** A pause names this very appointment, so it holds even if made after the slot began; an admission goes by `dueAt`. */
export const appointmentAvailability = (
  ctx: AvailabilityContext,
  row: AvailabilitySubject & { id: string },
  dueAt?: Date,
) =>
  serviceAvailability(ctx, row, [], dueAt) ??
  ctx.pauses.get(`${PausableServiceType.DOCTOR_APPOINTMENT}:${row.id}`) ??
  null

/** When something scheduled at "08:00", "8:00 PM" or "10:00 - 10:30" on `day` falls due. */
export const dueMoment = (day: string, time: string | null | undefined): Date =>
  momentOn(day.slice(0, 10), careTaskTimeToMinutes(time))

export const unavailableMessage = (availability: Availability, what: string) =>
  availability.status === 'HOSPITALIZED'
    ? `The resident is hospitalized, so this ${what} cannot be recorded`
    : `This service is paused for the resident, so this ${what} cannot be recorded`

export function assertAvailable(availability: Availability | null, what: string): void {
  if (availability) throw new HttpError(409, unavailableMessage(availability, what))
}

/**
 * A nurse can do nothing at all for someone in hospital or out, so every nursing task of theirs carries
 * that tag. A task's own pause, if any, wins.
 */
export const nurseTaskAvailability = (
  ctx: AvailabilityContext,
  subject: AvailabilitySubject,
  own: Availability | null,
): Availability | null => own ?? residentAvailability(ctx, subject)

/** Rejects (409) any nursing action for someone in hospital or out. */
export async function assertNurseCanAct(subject: AvailabilitySubject): Promise<void> {
  await assertSubjectAlive({ get: () => subject })
  const availability = residentAvailability(await loadAvailability([subject.residentId]), subject)
  if (!availability) return
  const state = availability.status === 'HOSPITALIZED' ? 'hospitalized' : 'out'
  throw new HttpError(409, `This ${personNoun(subject.familyMemberId)} is ${state}, so nursing actions are blocked`)
}
