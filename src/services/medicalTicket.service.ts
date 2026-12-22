import { randomInt } from 'node:crypto'
import { Op, UniqueConstraintError, type Transaction, type WhereOptions } from 'sequelize'
import sequelize from '../config/db/index.js'
import {
  ACTIVE_MEDICAL_TICKET_STATUSES,
  MEDICAL_EMERGENCY_TYPE_LABELS,
  MedicalEmergencyType,
  MedicalTicketAction,
  MedicalTicketAssigneeRole,
  MedicalTicketRating,
  MedicalTicketStatus,
  medicalTicketTitle,
} from '../enums/medicalTicket.enum.js'
import { NotificationActorType } from '../enums/notification.enum.js'
import {
  MedicalTicket,
  MedicalTicketLog,
  PropertyFloor,
  PropertyUnit,
  Resident,
  ResidentFamilyMember,
  Role,
  ShiftAssignment,
  ShiftDate,
  ShiftResidentPool,
  User,
  UserDetail,
  UserLocation,
} from '../models/index.js'
import type { MedicalTicketAttachments } from '../models/medicalTicket.model.js'
import { businessClock } from '../utils/roster.util.js'
import {
  notifyMedicalTicketAcknowledged,
  notifyMedicalTicketAssigned,
  notifyMedicalTicketCancelled,
  notifyMedicalTicketClosed,
  notifyMedicalTicketFeedback,
  notifyMedicalTicketNotSeenReminder,
  notifyMedicalTicketRaised,
  notifyMedicalTicketStarted,
  notifyMedicalTicketUnassignedReminder,
} from './notifications/medicalTicketNotification.service.js'
import type { NotificationActorInput } from './notifications/notificationAudience.service.js'
import { getShiftInfoForEmployees } from './staffShift.service.js'

/**
 * Medical emergency tickets (see enums/medicalTicket.enum.ts for the flow). Every step runs in a
 * transaction with the ticket row locked, so two admins assigning at once, or a close racing a
 * reassign, can't leave it in a mixed state. Notifications go out after the commit and never
 * fail the request.
 */

// ── Errors ────────────────────────────────────────────────────────────────────

/** A refusal with a message the apps can show as is (and a code they can act on). */
export class MedicalTicketError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code: string = 'MEDICAL_TICKET_ERROR',
    public readonly data?: unknown,
  ) {
    super(message)
  }
}

const notFound = () =>
  new MedicalTicketError(404, 'This medical ticket was not found. It may have been removed.', 'NOT_FOUND')

// ── Labels ────────────────────────────────────────────────────────────────────

export const MEDICAL_TICKET_STATUS_LABELS: Record<MedicalTicketStatus, string> = {
  [MedicalTicketStatus.OPEN]: 'Waiting for assignment',
  [MedicalTicketStatus.ASSIGNED]: 'Assigned',
  [MedicalTicketStatus.ACKNOWLEDGED]: 'Seen, on the way',
  [MedicalTicketStatus.IN_PROGRESS]: 'Attending',
  [MedicalTicketStatus.CLOSED]: 'Closed',
  [MedicalTicketStatus.CANCELLED]: 'Cancelled',
}

const ROLE_LABELS: Record<MedicalTicketAssigneeRole, string> = {
  [MedicalTicketAssigneeRole.DOCTOR]: 'Doctor',
  [MedicalTicketAssigneeRole.NURSE]: 'Nurse',
}

const RATING_LABELS: Record<MedicalTicketRating, string> = {
  [MedicalTicketRating.GOOD]: 'Good',
  [MedicalTicketRating.AVERAGE]: 'Average',
  [MedicalTicketRating.POOR]: 'Poor',
}

const ACTION_LABELS: Record<MedicalTicketAction, string> = {
  [MedicalTicketAction.CREATED]: 'Request raised',
  [MedicalTicketAction.ASSIGNED]: 'Assigned',
  [MedicalTicketAction.REASSIGNED]: 'Reassigned',
  [MedicalTicketAction.ACKNOWLEDGED]: 'Seen by the assignee',
  [MedicalTicketAction.STARTED]: 'Started attending',
  [MedicalTicketAction.CLOSED]: 'Closed',
  [MedicalTicketAction.CANCELLED]: 'Cancelled',
  [MedicalTicketAction.FEEDBACK]: 'Feedback given',
  [MedicalTicketAction.REMINDER]: 'Reminder sent',
}

export const emergencyTypeOptions = () =>
  Object.values(MedicalEmergencyType).map((value) => ({ value, label: MEDICAL_EMERGENCY_TYPE_LABELS[value] }))

// ── Ticket number ─────────────────────────────────────────────────────────────

const REF_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

/** MED-YYMMDD-XXXX (the date in Indian time). */
export function newMedicalTicketNumber(now = new Date()): string {
  const ymd = businessClock(now).ymd.replace(/-/g, '').slice(2)
  let tail = ''
  for (let i = 0; i < 4; i++) tail += REF_ALPHABET[randomInt(REF_ALPHABET.length)]
  return `MED-${ymd}-${tail}`
}

// ── Loading and formatting ────────────────────────────────────────────────────

const unitInclude = (as = 'unit') => ({
  model: PropertyUnit,
  as,
  attributes: ['id', 'unit_number'],
  include: [{ model: PropertyFloor, as: 'floor', attributes: ['id', 'floor_number'], required: false }],
  required: false,
})

export const medicalTicketInclude = () => [
  {
    model: Resident,
    as: 'resident',
    attributes: ['id', 'firstName', 'lastName', 'phone', 'gender', 'dob'],
    required: false,
  },
  {
    model: ResidentFamilyMember,
    as: 'familyMember',
    attributes: ['id', 'firstName', 'lastName', 'relation', 'phone', 'gender', 'dob'],
    required: false,
  },
  unitInclude(),
  {
    model: User,
    as: 'assignee',
    attributes: ['id', 'email', 'phone'],
    include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName', 'phone', 'photoUrl'] }],
    required: false,
  },
]

const fullName = (p?: { firstName?: string | null; lastName?: string | null } | null) =>
  p ? `${p.firstName ?? ''} ${p.lastName ?? ''}`.trim() : ''

const ageOf = (dob: Date | string | null | undefined): number | null => {
  if (!dob) return null
  const d = new Date(dob)
  if (Number.isNaN(d.getTime())) return null
  const now = new Date()
  let age = now.getFullYear() - d.getFullYear()
  if (now.getMonth() < d.getMonth() || (now.getMonth() === d.getMonth() && now.getDate() < d.getDate())) age--
  return age >= 0 && age < 130 ? age : null
}

type LoadedTicket = MedicalTicket & {
  resident?: (Resident & { firstName: string }) | null
  familyMember?: ResidentFamilyMember | null
  unit?: (PropertyUnit & { unit_number?: string; floor?: { floor_number?: number | null } | null }) | null
  assignee?: (User & { profile?: UserDetail | null }) | null
}

/** Who the emergency is for: the family member when there is one, else the resident. */
export function personOf(ticket: LoadedTicket) {
  const fm = ticket.familyMember
  const res = ticket.resident
  const person = fm || res
  return {
    name: fullName(person) || 'Resident',
    relation: fm?.relation || null,
    residentName: fullName(res) || null,
    phone: person?.phone || null,
    gender: person?.gender || null,
    age: ageOf(person?.dob),
  }
}

export function flatOf(ticket: LoadedTicket) {
  const unitNumber = ticket.unit?.unit_number || null
  const floorNumber = ticket.unit?.floor?.floor_number ?? null
  return { unitNumber, floorNumber, flatLabel: unitNumber ? `Flat ${unitNumber}` : null }
}

export function assigneeOf(ticket: LoadedTicket) {
  if (!ticket.assignedToUserId) return null
  const u = ticket.assignee
  return {
    id: ticket.assignedToUserId,
    name: fullName(u?.profile) || u?.email || 'Staff',
    role: ticket.assignedRole,
    roleLabel: ticket.assignedRole ? ROLE_LABELS[ticket.assignedRole] : 'Staff',
    phone: u?.profile?.phone || u?.phone || null,
    photoUrl: u?.profile?.photoUrl || null,
  }
}

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null)

export function formatMedicalTicket(ticket: LoadedTicket) {
  const attachments = (ticket.attachments || {}) as MedicalTicketAttachments
  const person = personOf(ticket)
  const flat = flatOf(ticket)
  const waitingMinutes =
    ticket.status === MedicalTicketStatus.OPEN
      ? Math.max(0, Math.floor((Date.now() - new Date(ticket.createdAt).getTime()) / 60_000))
      : null
  return {
    id: ticket.id,
    ticketNumber: ticket.ticketNumber,
    status: ticket.status,
    statusLabel: MEDICAL_TICKET_STATUS_LABELS[ticket.status],
    isActive: ACTIVE_MEDICAL_TICKET_STATUSES.includes(ticket.status),
    emergencyType: ticket.emergencyType,
    emergencyLabel: medicalTicketTitle(ticket),
    description: ticket.description,
    photos: Array.isArray(attachments.photos) ? attachments.photos : [],
    audio: attachments.audio || null,
    resolutionPhotos: Array.isArray(attachments.resolution?.photos) ? attachments.resolution.photos : [],
    resolutionAudio: attachments.resolution?.audio || null,
    residentId: ticket.residentId,
    familyMemberId: ticket.familyMemberId,
    person,
    ...flat,
    raisedByName: ticket.raisedByName,
    assignee: assigneeOf(ticket),
    assignedAt: iso(ticket.assignedAt),
    assignmentInstruction: ticket.assignmentInstruction ?? null,
    acknowledgedAt: iso(ticket.acknowledgedAt),
    workStartedAt: iso(ticket.workStartedAt),
    closedAt: iso(ticket.closedAt),
    resolutionNotes: ticket.resolutionNotes,
    cancelledAt: iso(ticket.cancelledAt),
    cancelledByName: ticket.cancelledByName,
    cancelReason: ticket.cancelReason,
    feedback: ticket.feedbackRating
      ? {
          rating: ticket.feedbackRating,
          ratingLabel: RATING_LABELS[ticket.feedbackRating],
          comment: ticket.feedbackComment,
          at: iso(ticket.feedbackAt),
        }
      : null,
    canGiveFeedback: ticket.status === MedicalTicketStatus.CLOSED && !ticket.feedbackRating,
    waitingMinutes,
    createdAt: iso(ticket.createdAt),
    updatedAt: iso(ticket.updatedAt),
  }
}

export type MedicalTicketView = ReturnType<typeof formatMedicalTicket>

export async function loadMedicalTicket(id: string, transaction?: Transaction): Promise<LoadedTicket> {
  const ticket = (await MedicalTicket.findByPk(id, {
    include: medicalTicketInclude(),
    ...(transaction ? { transaction } : {}),
  })) as LoadedTicket | null
  if (!ticket) throw notFound()
  return ticket
}

/** The ticket and its timeline. */
export async function medicalTicketDetail(ticket: LoadedTicket) {
  const logs = await MedicalTicketLog.findAll({
    where: { ticketId: ticket.id },
    order: [['createdAt', 'ASC']],
  })
  return {
    ...formatMedicalTicket(ticket),
    timeline: logs.map((log) => ({
      id: log.id,
      action: log.action,
      label: ACTION_LABELS[log.action] || log.action,
      fromStatus: log.fromStatus,
      toStatus: log.toStatus,
      by: log.performedByName,
      comment: log.comment,
      at: iso(log.createdAt),
    })),
  }
}

// ── Actors and logs ───────────────────────────────────────────────────────────

export interface MedicalTicketActor {
  userId: string | null
  name: string
  type: NotificationActorType
  residentId?: string | null
  familyMemberId?: string | null
}

export async function staffActor(userId: string): Promise<MedicalTicketActor> {
  const profile = await UserDetail.findOne({ where: { userId }, attributes: ['firstName', 'lastName'] })
  const user = profile ? null : await User.findByPk(userId, { attributes: ['email', 'username'] })
  return {
    userId,
    name: fullName(profile) || user?.username || user?.email || 'Staff',
    type: NotificationActorType.USER,
  }
}

/**
 * The staff user for the audit columns (createdBy / updatedBy reference users). Residents and family
 * members are not users, so their steps leave these empty (the ticket and log say who it was).
 */
const auditUserId = (actor: MedicalTicketActor | null | undefined) =>
  actor?.type === NotificationActorType.USER ? actor.userId : null

const notificationActor = (actor: MedicalTicketActor): NotificationActorInput => ({
  actorType: actor.type,
  actorUserId: actor.type === NotificationActorType.USER ? actor.userId : null,
  actorResidentId: actor.residentId ?? null,
  actorFamilyMemberId: actor.familyMemberId ?? null,
  actorName: actor.name,
})

async function writeLog(
  ticket: MedicalTicket,
  action: MedicalTicketAction,
  actor: MedicalTicketActor | null,
  fromStatus: MedicalTicketStatus | null,
  comment: string | null,
  transaction?: Transaction,
) {
  await MedicalTicketLog.create(
    {
      ticketId: ticket.id,
      action,
      fromStatus,
      toStatus: ticket.status,
      performedByUserId: actor?.type === NotificationActorType.USER ? actor.userId : null,
      performedByName: actor?.name ?? 'System',
      comment,
      createdBy: auditUserId(actor),
    },
    transaction ? { transaction } : {},
  )
}

/** Runs `fn` with the ticket row locked; then reloads it (with names) for the reply and notifications. */
async function withLockedTicket(
  id: string,
  fn: (ticket: MedicalTicket, transaction: Transaction) => Promise<void>,
): Promise<LoadedTicket> {
  await sequelize.transaction(async (transaction) => {
    const ticket = await MedicalTicket.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE })
    if (!ticket) throw notFound()
    await fn(ticket, transaction)
  })
  return loadMedicalTicket(id)
}

const notifyContext = (ticket: LoadedTicket, actor: MedicalTicketActor | null) => ({
  ticket,
  personName: personOf(ticket).name,
  flatLabel: flatOf(ticket).flatLabel,
  actor: actor ? notificationActor(actor) : null,
})

const finishedMessage = (status: MedicalTicketStatus) =>
  status === MedicalTicketStatus.CLOSED ? 'This ticket is already closed.' : 'This ticket was cancelled.'

const isFinished = (status: MedicalTicketStatus) =>
  status === MedicalTicketStatus.CLOSED || status === MedicalTicketStatus.CANCELLED

// ── Raise (resident app) ──────────────────────────────────────────────────────

/** A second request from the same person within this time returns the open one instead. */
const DUPLICATE_WINDOW_MINUTES = 10

export interface RaiseMedicalTicketInput {
  residentId: string
  familyMemberId: string | null
  emergencyType: MedicalEmergencyType
  description: string | null
  attachments: MedicalTicketAttachments | null
  raisedByName: string
  actor: MedicalTicketActor
}

/** The open request this person raised a moment ago, if any (double taps, retries). */
export async function findRecentOpenTicket(residentId: string, familyMemberId: string | null) {
  return MedicalTicket.findOne({
    where: {
      residentId,
      familyMemberId,
      status: { [Op.in]: ACTIVE_MEDICAL_TICKET_STATUSES },
      createdAt: { [Op.gte]: new Date(Date.now() - DUPLICATE_WINDOW_MINUTES * 60_000) },
    },
    order: [['createdAt', 'DESC']],
  })
}

export async function raiseMedicalTicket(input: RaiseMedicalTicketInput): Promise<LoadedTicket> {
  const resident = await Resident.findByPk(input.residentId, {
    attributes: ['id', 'locId', 'unitId', 'isDeleted', 'isActive'],
  })
  if (!resident || resident.isDeleted) {
    throw new MedicalTicketError(
      404,
      'Your resident account was not found. Please sign in again.',
      'RESIDENT_NOT_FOUND',
    )
  }
  if (!resident.locId) {
    throw new MedicalTicketError(
      400,
      'Your account is not linked to a property yet, so the request cannot be sent. Please call the front desk.',
      'NO_PROPERTY',
    )
  }
  if (input.familyMemberId) {
    const fm = await ResidentFamilyMember.findOne({
      where: { id: input.familyMemberId, residentId: resident.id },
      attributes: ['id'],
    })
    if (!fm) {
      throw new MedicalTicketError(
        400,
        'The family member you chose is not part of your flat.',
        'INVALID_FAMILY_MEMBER',
      )
    }
  }

  let id = ''
  for (let attempt = 0; attempt < 5 && !id; attempt++) {
    try {
      await sequelize.transaction(async (transaction) => {
        const ticket = await MedicalTicket.create(
          {
            ticketNumber: newMedicalTicketNumber(),
            locId: resident.locId,
            unitId: resident.unitId || null,
            residentId: resident.id,
            familyMemberId: input.familyMemberId,
            raisedByName: input.raisedByName,
            emergencyType: input.emergencyType,
            description: input.description,
            attachments: input.attachments,
            status: MedicalTicketStatus.OPEN,
            createdBy: auditUserId(input.actor),
          },
          { transaction },
        )
        await writeLog(ticket, MedicalTicketAction.CREATED, input.actor, null, input.description, transaction)
        id = ticket.id
      })
    } catch (error) {
      // Same ticket number generated twice: try another one
      if (error instanceof UniqueConstraintError) continue
      throw error
    }
  }
  if (!id) throw new MedicalTicketError(500, 'Could not create the request. Please try again.', 'NUMBER_CLASH')

  const ticket = await loadMedicalTicket(id)
  void notifyMedicalTicketRaised(notifyContext(ticket, input.actor))
  return ticket
}

// ── Assignees (doctors and nurses on shift) ───────────────────────────────────

export interface MedicalAssignee {
  userId: string
  name: string
  role: MedicalTicketAssigneeRole
  roleLabel: string
  phone: string | null
  photoUrl: string | null
  onShift: boolean
  scheduledToday: boolean
  offToday: boolean
  shiftLabel: string | null
  /** Today's shift covers the resident's flat (the roster's resident pool). */
  coversFlat: boolean
  /** Medical tickets they are handling now. */
  activeTickets: number
}

const ASSIGNEE_ROLE_CODES: Record<string, MedicalTicketAssigneeRole> = {
  DOCTOR: MedicalTicketAssigneeRole.DOCTOR,
  NURSE: MedicalTicketAssigneeRole.NURSE,
}

/** Doctors and nurses at the property, on-shift first, then whose shift covers the flat, then least busy. */
export async function listMedicalAssignees(locId: string, unitId: string | null): Promise<MedicalAssignee[]> {
  const roles = await Role.findAll({
    where: { code: { [Op.in]: Object.keys(ASSIGNEE_ROLE_CODES) } },
    attributes: ['id', 'code'],
  })
  if (roles.length === 0) return []
  const roleCodeById = new Map(roles.map((r) => [r.id, r.code]))

  const rows = (await UserLocation.findAll({
    where: { locId, roleId: { [Op.in]: roles.map((r) => r.id) }, isActive: true, isDeleted: false },
    attributes: ['userId', 'roleId'],
    include: [
      {
        model: User,
        as: 'user',
        attributes: ['id', 'email', 'phone'],
        where: { isActive: true, isDeleted: false },
        include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName', 'phone', 'photoUrl'] }],
      },
    ],
  })) as Array<UserLocation & { user?: User & { profile?: UserDetail | null } }>

  const byUser = new Map<string, { role: MedicalTicketAssigneeRole; row: (typeof rows)[number] }>()
  for (const row of rows) {
    const role = ASSIGNEE_ROLE_CODES[roleCodeById.get(row.roleId as string) || '']
    if (!role || !row.userId) continue
    // Someone who is both: list them as a doctor
    const existing = byUser.get(row.userId)
    if (!existing || role === MedicalTicketAssigneeRole.DOCTOR) byUser.set(row.userId, { role, row })
  }
  const userIds = [...byUser.keys()]
  if (userIds.length === 0) return []

  const [shifts, coveringIds, busy] = await Promise.all([
    getShiftInfoForEmployees(userIds, locId),
    usersCoveringFlatToday(userIds, unitId),
    MedicalTicket.findAll({
      where: {
        assignedToUserId: { [Op.in]: userIds },
        status: {
          [Op.in]: [MedicalTicketStatus.ASSIGNED, MedicalTicketStatus.ACKNOWLEDGED, MedicalTicketStatus.IN_PROGRESS],
        },
      },
      attributes: ['assignedToUserId'],
    }),
  ])
  const busyCount = new Map<string, number>()
  for (const t of busy) {
    if (t.assignedToUserId) busyCount.set(t.assignedToUserId, (busyCount.get(t.assignedToUserId) || 0) + 1)
  }

  const list: MedicalAssignee[] = userIds.map((userId) => {
    const { role, row } = byUser.get(userId)!
    const shift = shifts[userId]
    const u = row.user
    return {
      userId,
      name: fullName(u?.profile) || u?.email || 'Staff',
      role,
      roleLabel: ROLE_LABELS[role],
      phone: u?.profile?.phone || u?.phone || null,
      photoUrl: u?.profile?.photoUrl || null,
      onShift: !!shift?.isOnShift,
      scheduledToday: !!shift?.isScheduledToday,
      offToday: !!shift?.isOffToday,
      shiftLabel: shift?.shiftName
        ? `${shift.shiftName}${shift.startTime && shift.endTime ? ` ${shift.startTime.slice(0, 5)}–${shift.endTime.slice(0, 5)}` : ''}`
        : null,
      coversFlat: coveringIds.has(userId),
      activeTickets: busyCount.get(userId) || 0,
    }
  })

  return list.sort(
    (a, b) =>
      Number(b.onShift) - Number(a.onShift) ||
      Number(b.coversFlat) - Number(a.coversFlat) ||
      Number(b.scheduledToday && !b.offToday) - Number(a.scheduledToday && !a.offToday) ||
      a.activeTickets - b.activeTickets ||
      a.name.localeCompare(b.name),
  )
}

/** Staff whose shift today has the flat in its resident pool. */
async function usersCoveringFlatToday(userIds: string[], unitId: string | null): Promise<Set<string>> {
  if (!unitId || userIds.length === 0) return new Set()
  const { ymd } = businessClock()
  const pools = (await ShiftResidentPool.findAll({
    where: { unitId, isActive: true, isDeleted: false },
    attributes: ['id'],
    include: [
      {
        model: ShiftDate,
        as: 'shiftEmployeeDate',
        attributes: ['id'],
        where: { date: ymd, isActive: true, isDeleted: false },
        required: true,
        include: [
          {
            model: ShiftAssignment,
            as: 'shiftAssignment',
            attributes: ['employeeId'],
            where: { employeeId: { [Op.in]: userIds } },
            required: true,
          },
        ],
      },
    ],
  })) as Array<ShiftResidentPool & { shiftEmployeeDate?: ShiftDate & { shiftAssignment?: ShiftAssignment } }>
  return new Set(pools.map((p) => p.shiftEmployeeDate?.shiftAssignment?.employeeId).filter((id): id is string => !!id))
}

// ── Admin: assign, cancel ─────────────────────────────────────────────────────

export async function assignMedicalTicket(input: {
  ticketId: string
  locId: string
  assigneeUserId: string
  confirmOffShift: boolean
  instruction?: string | null
  actor: MedicalTicketActor
}): Promise<LoadedTicket> {
  const current = await MedicalTicket.findByPk(input.ticketId, { attributes: ['id', 'locId', 'unitId'] })
  if (!current || current.locId !== input.locId) throw notFound()

  // Checked before the lock: the roster lookups are slow and read-only.
  const candidates = await listMedicalAssignees(current.locId, current.unitId)
  const candidate = candidates.find((c) => c.userId === input.assigneeUserId)
  if (!candidate) {
    throw new MedicalTicketError(
      400,
      'Choose a doctor or nurse who works at this property. The selected person is not one of them.',
      'NOT_MEDICAL_STAFF',
    )
  }
  if (!candidate.onShift && !input.confirmOffShift) {
    throw new MedicalTicketError(
      409,
      `${candidate.name} is not on shift right now. Confirm to assign anyway.`,
      'OFF_SHIFT',
      { assignee: candidate },
    )
  }

  let previousAssigneeId: string | null = null
  const ticket = await withLockedTicket(input.ticketId, async (t, transaction) => {
    if (isFinished(t.status)) {
      throw new MedicalTicketError(409, `${finishedMessage(t.status)} It can't be assigned.`, 'TICKET_FINISHED')
    }
    if (t.assignedToUserId === candidate.userId) {
      throw new MedicalTicketError(409, `This ticket is already assigned to ${candidate.name}.`, 'ALREADY_ASSIGNED')
    }
    previousAssigneeId = t.assignedToUserId
    const fromStatus = t.status
    await t.update(
      {
        assignedToUserId: candidate.userId,
        assignedRole: candidate.role,
        assignedAt: new Date(),
        assignedByUserId: input.actor.userId,
        assignmentInstruction: input.instruction ?? null,
        acknowledgedAt: null,
        workStartedAt: null,
        status: MedicalTicketStatus.ASSIGNED,
        lastReminderAt: null,
        updatedBy: auditUserId(input.actor),
      },
      { transaction },
    )
    const logComment = `${candidate.roleLabel}: ${candidate.name}${candidate.onShift ? '' : ' (off shift)'}${
      input.instruction ? `\nInstruction: ${input.instruction}` : ''
    }`
    await writeLog(
      t,
      previousAssigneeId ? MedicalTicketAction.REASSIGNED : MedicalTicketAction.ASSIGNED,
      input.actor,
      fromStatus,
      logComment,
      transaction,
    )
  })

  void notifyMedicalTicketAssigned({
    ...notifyContext(ticket, input.actor),
    assigneeName: candidate.name,
    roleLabel: candidate.roleLabel,
    previousAssigneeId,
    instruction: input.instruction ?? null,
  })
  return ticket
}

/** Admins cancel any open ticket (with a reason); residents only before help has started. */
export async function cancelMedicalTicket(input: {
  ticketId: string
  reason: string | null
  actor: MedicalTicketActor
  byResident: boolean
  /** Admins: the property they act at. Residents: their resident id. */
  scope: { locId?: string; residentId?: string }
}): Promise<LoadedTicket> {
  const ticket = await withLockedTicket(input.ticketId, async (t, transaction) => {
    if (input.scope.locId && t.locId !== input.scope.locId) throw notFound()
    if (input.scope.residentId && t.residentId !== input.scope.residentId) throw notFound()
    if (isFinished(t.status)) {
      throw new MedicalTicketError(409, `${finishedMessage(t.status)} There is nothing to cancel.`, 'TICKET_FINISHED')
    }
    if (input.byResident && t.status === MedicalTicketStatus.IN_PROGRESS) {
      throw new MedicalTicketError(
        409,
        'The doctor or nurse is already attending, so the request cannot be cancelled now. They will close it when done.',
        'ALREADY_ATTENDING',
      )
    }
    const fromStatus = t.status
    await t.update(
      {
        status: MedicalTicketStatus.CANCELLED,
        cancelledAt: new Date(),
        cancelledByUserId: input.actor.type === NotificationActorType.USER ? input.actor.userId : null,
        cancelledByName: input.actor.name,
        cancelReason: input.reason,
        updatedBy: auditUserId(input.actor),
      },
      { transaction },
    )
    await writeLog(t, MedicalTicketAction.CANCELLED, input.actor, fromStatus, input.reason, transaction)
  })
  void notifyMedicalTicketCancelled({ ...notifyContext(ticket, input.actor), byResident: input.byResident })
  return ticket
}

// ── Doctor / nurse (L3): seen, start, close ───────────────────────────────────

function assertAssignee(t: MedicalTicket, userId: string) {
  if (t.assignedToUserId !== userId) {
    throw new MedicalTicketError(
      403,
      'This medical ticket is not assigned to you. It may have been reassigned to someone else.',
      'NOT_ASSIGNEE',
    )
  }
}

/** Opening the ticket marks it seen (once). Safe to call again. */
export async function acknowledgeMedicalTicket(ticketId: string, actor: MedicalTicketActor): Promise<LoadedTicket> {
  let changed = false
  const ticket = await withLockedTicket(ticketId, async (t, transaction) => {
    assertAssignee(t, actor.userId!)
    if (isFinished(t.status)) throw new MedicalTicketError(409, finishedMessage(t.status), 'TICKET_FINISHED')
    if (t.status !== MedicalTicketStatus.ASSIGNED) return
    await t.update(
      { status: MedicalTicketStatus.ACKNOWLEDGED, acknowledgedAt: new Date(), updatedBy: auditUserId(actor) },
      { transaction },
    )
    await writeLog(t, MedicalTicketAction.ACKNOWLEDGED, actor, MedicalTicketStatus.ASSIGNED, null, transaction)
    changed = true
  })
  if (changed) void notifyMedicalTicketAcknowledged({ ...notifyContext(ticket, actor), assigneeName: actor.name })
  return ticket
}

export async function startMedicalTicket(ticketId: string, actor: MedicalTicketActor): Promise<LoadedTicket> {
  const ticket = await withLockedTicket(ticketId, async (t, transaction) => {
    assertAssignee(t, actor.userId!)
    if (isFinished(t.status)) throw new MedicalTicketError(409, finishedMessage(t.status), 'TICKET_FINISHED')
    if (t.status === MedicalTicketStatus.IN_PROGRESS) {
      throw new MedicalTicketError(409, 'You have already started attending this ticket.', 'ALREADY_STARTED')
    }
    const fromStatus = t.status
    const now = new Date()
    await t.update(
      {
        status: MedicalTicketStatus.IN_PROGRESS,
        acknowledgedAt: t.acknowledgedAt ?? now,
        workStartedAt: now,
        updatedBy: auditUserId(actor),
      },
      { transaction },
    )
    await writeLog(t, MedicalTicketAction.STARTED, actor, fromStatus, null, transaction)
  })
  void notifyMedicalTicketStarted({ ...notifyContext(ticket, actor), assigneeName: actor.name })
  return ticket
}

/** The doctor's or nurse's closing record: notes, a voice note, photos (at least one; checked by the controller). */
export interface MedicalTicketResolution {
  notes: string | null
  photos: string[]
  audio: string | null
}

export async function closeMedicalTicket(
  ticketId: string,
  resolution: MedicalTicketResolution,
  actor: MedicalTicketActor,
): Promise<LoadedTicket> {
  const { notes, photos, audio } = resolution
  const ticket = await withLockedTicket(ticketId, async (t, transaction) => {
    assertAssignee(t, actor.userId!)
    if (isFinished(t.status)) throw new MedicalTicketError(409, finishedMessage(t.status), 'TICKET_FINISHED')
    if (t.status !== MedicalTicketStatus.IN_PROGRESS) {
      throw new MedicalTicketError(409, 'Tap "Start attending" before closing the ticket.', 'NOT_STARTED')
    }
    await t.update(
      {
        status: MedicalTicketStatus.CLOSED,
        closedAt: new Date(),
        closedByUserId: actor.userId,
        resolutionNotes: notes,
        attachments:
          photos.length || audio ? { ...(t.attachments || {}), resolution: { photos, audio } } : t.attachments,
        updatedBy: auditUserId(actor),
      },
      { transaction },
    )
    const attached = [audio ? 'voice note' : null, photos.length ? `${photos.length} photo(s)` : null]
      .filter(Boolean)
      .join(' and ')
    const logComment = notes || (attached ? `Closed with a ${attached}.` : null)
    await writeLog(t, MedicalTicketAction.CLOSED, actor, MedicalTicketStatus.IN_PROGRESS, logComment, transaction)
  })
  void notifyMedicalTicketClosed({ ...notifyContext(ticket, actor), assigneeName: actor.name })
  return ticket
}

// ── Resident feedback ─────────────────────────────────────────────────────────

export async function giveMedicalTicketFeedback(input: {
  ticketId: string
  residentId: string
  rating: MedicalTicketRating
  comment: string | null
  actor: MedicalTicketActor
}): Promise<LoadedTicket> {
  const ticket = await withLockedTicket(input.ticketId, async (t, transaction) => {
    if (t.residentId !== input.residentId) throw notFound()
    if (t.status === MedicalTicketStatus.CANCELLED) {
      throw new MedicalTicketError(409, 'This request was cancelled, so there is nothing to rate.', 'TICKET_CANCELLED')
    }
    if (t.status !== MedicalTicketStatus.CLOSED) {
      throw new MedicalTicketError(409, 'You can rate the help once the ticket is closed.', 'NOT_CLOSED')
    }
    if (t.feedbackRating) {
      throw new MedicalTicketError(
        409,
        'You have already given feedback for this request. Thank you!',
        'FEEDBACK_EXISTS',
      )
    }
    await t.update(
      { feedbackRating: input.rating, feedbackComment: input.comment, feedbackAt: new Date() },
      { transaction },
    )
    await writeLog(
      t,
      MedicalTicketAction.FEEDBACK,
      input.actor,
      MedicalTicketStatus.CLOSED,
      `${RATING_LABELS[input.rating]}${input.comment ? `: ${input.comment}` : ''}`,
      transaction,
    )
  })
  void notifyMedicalTicketFeedback({ ...notifyContext(ticket, input.actor), ratingLabel: RATING_LABELS[input.rating] })
  return ticket
}

// ── Lists ─────────────────────────────────────────────────────────────────────

export type MedicalTicketStatusFilter = 'ACTIVE' | 'UNASSIGNED' | 'CLOSED' | 'CANCELLED' | 'ALL'

const statusWhere = (filter: MedicalTicketStatusFilter | undefined): WhereOptions => {
  switch (filter) {
    case 'ACTIVE':
      return { status: { [Op.in]: ACTIVE_MEDICAL_TICKET_STATUSES } }
    case 'UNASSIGNED':
      return { status: MedicalTicketStatus.OPEN }
    case 'CLOSED':
      return { status: MedicalTicketStatus.CLOSED }
    case 'CANCELLED':
      return { status: MedicalTicketStatus.CANCELLED }
    default:
      return {}
  }
}

/** Admin list for one property: newest first, active ones on top. */
export async function listMedicalTicketsForProperty(input: {
  locId: string
  status?: MedicalTicketStatusFilter
  search?: string
  page: number
  limit: number
}) {
  const search = input.search?.trim()
  const where: WhereOptions = {
    locId: input.locId,
    ...statusWhere(input.status),
    ...(search
      ? {
          [Op.or]: [
            { ticketNumber: { [Op.like]: `%${search}%` } },
            { '$resident.firstName$': { [Op.like]: `%${search}%` } },
            { '$resident.lastName$': { [Op.like]: `%${search}%` } },
            { '$familyMember.firstName$': { [Op.like]: `%${search}%` } },
            { '$unit.unit_number$': { [Op.like]: `%${search}%` } },
          ],
        }
      : {}),
  }
  const { rows, count } = await MedicalTicket.findAndCountAll({
    where,
    include: medicalTicketInclude(),
    order: [
      [
        sequelize.literal(
          `FIELD(\`MedicalTicket\`.\`status\`, 'OPEN', 'ASSIGNED', 'ACKNOWLEDGED', 'IN_PROGRESS', 'CLOSED', 'CANCELLED')`,
        ),
        'ASC',
      ],
      ['createdAt', 'DESC'],
    ],
    limit: input.limit,
    offset: (input.page - 1) * input.limit,
    distinct: true,
    subQuery: false,
  })

  const counts = await MedicalTicket.findAll({
    where: { locId: input.locId },
    attributes: ['status', [sequelize.fn('COUNT', sequelize.col('id')), 'count']],
    group: ['status'],
    raw: true,
  })
  const byStatus = Object.fromEntries(
    (counts as unknown as Array<{ status: string; count: number | string }>).map((c) => [c.status, Number(c.count)]),
  ) as Record<string, number>
  const summary = {
    unassigned: byStatus.OPEN || 0,
    active: ACTIVE_MEDICAL_TICKET_STATUSES.reduce((n, s) => n + (byStatus[s] || 0), 0),
    closed: byStatus.CLOSED || 0,
    cancelled: byStatus.CANCELLED || 0,
  }

  return {
    tickets: (rows as LoadedTicket[]).map(formatMedicalTicket),
    pagination: { page: input.page, limit: input.limit, total: count, totalPages: Math.ceil(count / input.limit) },
    summary,
  }
}

/** The flat's requests (resident app). */
export async function listMedicalTicketsForResident(residentId: string, status?: MedicalTicketStatusFilter) {
  const rows = (await MedicalTicket.findAll({
    where: { residentId, ...statusWhere(status) },
    include: medicalTicketInclude(),
    order: [['createdAt', 'DESC']],
    limit: 50,
  })) as LoadedTicket[]
  return rows.map(formatMedicalTicket)
}

/** What a doctor or nurse is handling, and what they closed in the last week. */
export async function listMedicalTicketsForAssignee(userId: string, locId: string | null) {
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60_000)
  const rows = (await MedicalTicket.findAll({
    where: {
      assignedToUserId: userId,
      ...(locId ? { locId } : {}),
      [Op.or]: [
        { status: { [Op.in]: ACTIVE_MEDICAL_TICKET_STATUSES } },
        {
          status: { [Op.in]: [MedicalTicketStatus.CLOSED, MedicalTicketStatus.CANCELLED] },
          updatedAt: { [Op.gte]: weekAgo },
        },
      ],
    },
    include: medicalTicketInclude(),
    order: [['createdAt', 'DESC']],
    limit: 100,
  })) as LoadedTicket[]
  const tickets = rows.map(formatMedicalTicket)
  return {
    active: tickets.filter((t) => t.isActive),
    recent: tickets.filter((t) => !t.isActive),
  }
}

// ── Reminders (cron, every minute) ────────────────────────────────────────────

export const MEDICAL_REMINDER_MINUTES = 5
/** Stop reminding about tickets older than this (left open by mistake). */
const REMINDER_MAX_AGE_HOURS = 12

/**
 * Still unassigned after 5 minutes: remind the admins, every 5 minutes. Assigned but not opened
 * after 5 minutes: remind the assignee (and tell the admins). Returns how many reminders went out.
 */
export async function runMedicalTicketReminders(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - MEDICAL_REMINDER_MINUTES * 60_000)
  const oldest = new Date(now.getTime() - REMINDER_MAX_AGE_HOURS * 60 * 60_000)
  const due = (since: 'createdAt' | 'assignedAt') => ({
    [Op.or]: [{ lastReminderAt: null, [since]: { [Op.lte]: cutoff } }, { lastReminderAt: { [Op.lte]: cutoff } }],
  })
  const tickets = (await MedicalTicket.findAll({
    where: {
      createdAt: { [Op.gte]: oldest },
      [Op.or]: [
        { status: MedicalTicketStatus.OPEN, ...due('createdAt') },
        { status: MedicalTicketStatus.ASSIGNED, ...due('assignedAt') },
      ],
    },
    include: medicalTicketInclude(),
    limit: 100,
  })) as LoadedTicket[]

  let sent = 0
  for (const ticket of tickets) {
    // Mark first, so a slow notification can't make the next run send it again
    const [updated] = await MedicalTicket.update(
      { lastReminderAt: now },
      { where: { id: ticket.id, status: ticket.status, lastReminderAt: ticket.lastReminderAt } },
    )
    if (!updated) continue
    const since = ticket.status === MedicalTicketStatus.OPEN ? ticket.createdAt : ticket.assignedAt
    const waitingMinutes = Math.max(1, Math.round((now.getTime() - new Date(since ?? now).getTime()) / 60_000))
    await writeLog(ticket, MedicalTicketAction.REMINDER, null, ticket.status, `Waiting ${waitingMinutes} min`)
    const ctx = notifyContext(ticket, null)
    if (ticket.status === MedicalTicketStatus.OPEN) {
      await notifyMedicalTicketUnassignedReminder({ ...ctx, waitingMinutes })
    } else {
      await notifyMedicalTicketNotSeenReminder({
        ...ctx,
        waitingMinutes,
        assigneeName: assigneeOf(ticket)?.name || 'The assignee',
      })
    }
    sent++
  }
  return sent
}
