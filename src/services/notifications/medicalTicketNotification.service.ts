import { Op } from 'sequelize'
import {
  NotificationActionType,
  NotificationModule,
  NotificationRecipientType,
  NotificationSeverity,
} from '../../enums/notification.enum.js'
import { medicalTicketTitle } from '../../enums/medicalTicket.enum.js'
import { UserLocation } from '../../models/index.js'
import type { MedicalTicket } from '../../models/medicalTicket.model.js'
import { departmentIdsOfFlow } from '../../utils/departmentFlow.util.js'
import { getPermissionSet } from '../permission.service.js'
import { listAdminRecipients } from './hospitalizationNotification.service.js'
import type { NotificationActorInput } from './notificationAudience.service.js'
import { createNotificationEvent, type NotificationRecipientInput } from './notification.service.js'

/** The permission that makes someone a "Medical admin" for emergencies. */
export const MEDICAL_EMERGENCY_RESOURCE = 'MEDICAL.EMERGENCY_TICKETS'

const ADMIN_CACHE_MS = 60_000
const adminCache = new Map<string, { at: number; userIds: string[] }>()

/**
 * Who handles a property's medical emergencies: every super admin and property admin, and staff
 * at the property (property-wide or in the Medical department) who can view Emergency tickets.
 * Cached for a minute (reminders run every minute).
 */
export async function listMedicalAdminUserIds(locId: string): Promise<string[]> {
  const cached = adminCache.get(locId)
  if (cached && Date.now() - cached.at < ADMIN_CACHE_MS) return cached.userIds

  const admins = (await listAdminRecipients(locId)).map((r) => r.recipientUserId).filter((id): id is string => !!id)
  const medicalDeptIds = await departmentIdsOfFlow('MED')
  const rows = await UserLocation.findAll({
    where: {
      locId,
      isActive: true,
      isDeleted: false,
      [Op.or]: [
        { departmentId: null },
        ...(medicalDeptIds.length ? [{ departmentId: { [Op.in]: medicalDeptIds } }] : []),
      ],
    },
    attributes: ['userId'],
  })
  const candidates = [...new Set(rows.map((r) => r.userId).filter((id) => id && !admins.includes(id)))]
  const allowed: string[] = []
  for (const userId of candidates) {
    try {
      const perms = await getPermissionSet(userId, locId)
      if (perms.can(MEDICAL_EMERGENCY_RESOURCE, 'view')) allowed.push(userId)
    } catch {
      // A broken permission row must not stop the alert to everyone else
    }
  }
  const userIds = [...new Set([...admins, ...allowed])]
  adminCache.set(locId, { at: Date.now(), userIds })
  return userIds
}

const users = (ids: Array<string | null | undefined>): NotificationRecipientInput[] =>
  [...new Set(ids.filter((id): id is string => !!id))].map((recipientUserId) => ({
    recipientType: NotificationRecipientType.USER,
    recipientUserId,
  }))

/** The resident, and the family member it is for (when it is for one). */
const household = (ticket: MedicalTicket): NotificationRecipientInput[] => [
  { recipientType: NotificationRecipientType.RESIDENT, recipientResidentId: ticket.residentId },
  ...(ticket.familyMemberId
    ? [{ recipientType: NotificationRecipientType.FAMILY_MEMBER, recipientFamilyMemberId: ticket.familyMemberId }]
    : []),
]

export const emergencyLabel = (ticket: Pick<MedicalTicket, 'emergencyType' | 'description' | 'attachments'>) =>
  medicalTicketTitle(ticket)

interface TicketContext {
  ticket: MedicalTicket
  /** Who it is for, e.g. "Mrs Sharma". */
  personName: string
  /** e.g. "Flat 302". */
  flatLabel: string | null
  actor?: NotificationActorInput | null
}

async function publish(
  ctx: TicketContext,
  input: {
    eventCode: string
    title: string
    message: string
    recipients: NotificationRecipientInput[]
    severity: NotificationSeverity
    dedupeKey: string
  },
): Promise<void> {
  if (input.recipients.length === 0) return
  const { ticket } = ctx
  await createNotificationEvent({
    module: NotificationModule.MEDICAL_EMERGENCY,
    eventCode: input.eventCode,
    entityType: 'MEDICAL_TICKET',
    entityId: ticket.id,
    entityLabel: ticket.ticketNumber,
    locationId: ticket.locId,
    actor: ctx.actor || null,
    title: input.title,
    message: input.message,
    actionType: NotificationActionType.OPEN_ENTITY,
    actionValue: `/admin/medical?section=emergencies&ticketId=${ticket.id}`,
    severity: input.severity,
    payload: {
      ticketId: ticket.id,
      ticketNumber: ticket.ticketNumber,
      status: ticket.status,
      emergencyType: ticket.emergencyType,
    },
    dedupeKey: input.dedupeKey,
    recipients: input.recipients,
    createdBy: ctx.actor?.actorUserId || null,
  })
}

/** Notifications never block the ticket action: failures are logged and swallowed. */
async function safely(label: string, run: () => Promise<void>): Promise<void> {
  try {
    await run()
  } catch (error) {
    console.error(`[MEDICAL TICKET] Failed to notify (${label}):`, error)
  }
}

const who = (ctx: TicketContext) => `${ctx.personName}${ctx.flatLabel ? ` (${ctx.flatLabel})` : ''}`

export const notifyMedicalTicketRaised = (ctx: TicketContext) =>
  safely('raised', async () => {
    const { ticket } = ctx
    await publish(ctx, {
      eventCode: 'MEDICAL_TICKET_RAISED',
      title: `Medical emergency: ${emergencyLabel(ticket)}`,
      message: `${who(ctx)} needs medical help (${ticket.ticketNumber}). Assign a doctor or nurse now.`,
      recipients: users(await listMedicalAdminUserIds(ticket.locId)),
      severity: NotificationSeverity.CRITICAL,
      dedupeKey: `medical-ticket:${ticket.id}:raised`,
    })
    await publish(ctx, {
      eventCode: 'MEDICAL_TICKET_RECEIVED',
      title: 'Help request received',
      message: `Your medical emergency request (${ticket.ticketNumber}) was sent to the medical team. A doctor or nurse will be assigned shortly.`,
      recipients: household(ticket),
      severity: NotificationSeverity.INFO,
      dedupeKey: `medical-ticket:${ticket.id}:received`,
    })
  })

export const notifyMedicalTicketAssigned = (
  ctx: TicketContext & {
    assigneeName: string
    roleLabel: string
    previousAssigneeId?: string | null
    instruction?: string | null
  },
) =>
  safely('assigned', async () => {
    const { ticket, instruction } = ctx
    const stamp = ticket.assignedAt?.getTime() ?? Date.now()
    await publish(ctx, {
      eventCode: 'MEDICAL_TICKET_ASSIGNED',
      title: `Medical emergency assigned to you: ${emergencyLabel(ticket)}`,
      message: `Please attend ${who(ctx)} now (${ticket.ticketNumber}).${instruction ? ` Instruction: ${instruction}` : ''}`,
      recipients: users([ticket.assignedToUserId]),
      severity: NotificationSeverity.CRITICAL,
      dedupeKey: `medical-ticket:${ticket.id}:assigned:${ticket.assignedToUserId}:${stamp}`,
    })
    await publish(ctx, {
      eventCode: 'MEDICAL_TICKET_ASSIGNED_RESIDENT',
      title: `${ctx.roleLabel} assigned`,
      message: `${ctx.assigneeName} is coming to help with your request (${ticket.ticketNumber}).${instruction ? ` Note: ${instruction}` : ''}`,
      recipients: household(ticket),
      severity: NotificationSeverity.INFO,
      dedupeKey: `medical-ticket:${ticket.id}:assigned-resident:${stamp}`,
    })
    if (ctx.previousAssigneeId && ctx.previousAssigneeId !== ticket.assignedToUserId) {
      await publish(ctx, {
        eventCode: 'MEDICAL_TICKET_REASSIGNED',
        title: 'Medical emergency reassigned',
        message: `${ticket.ticketNumber} for ${who(ctx)} is now with ${ctx.assigneeName}. You no longer need to attend.`,
        recipients: users([ctx.previousAssigneeId]),
        severity: NotificationSeverity.INFO,
        dedupeKey: `medical-ticket:${ticket.id}:reassigned:${ctx.previousAssigneeId}:${stamp}`,
      })
    }
  })

export const notifyMedicalTicketAcknowledged = (ctx: TicketContext & { assigneeName: string }) =>
  safely('acknowledged', () =>
    publish(ctx, {
      eventCode: 'MEDICAL_TICKET_ACKNOWLEDGED',
      title: 'Your request has been seen',
      message: `${ctx.assigneeName} has seen your request (${ctx.ticket.ticketNumber}) and is on the way.`,
      recipients: household(ctx.ticket),
      severity: NotificationSeverity.INFO,
      dedupeKey: `medical-ticket:${ctx.ticket.id}:acknowledged:${ctx.ticket.assignedToUserId}`,
    }),
  )

export const notifyMedicalTicketStarted = (ctx: TicketContext & { assigneeName: string }) =>
  safely('started', async () => {
    const { ticket } = ctx
    await publish(ctx, {
      eventCode: 'MEDICAL_TICKET_STARTED',
      title: 'Help is with you',
      message: `${ctx.assigneeName} is attending to your request (${ticket.ticketNumber}).`,
      recipients: household(ticket),
      severity: NotificationSeverity.INFO,
      dedupeKey: `medical-ticket:${ticket.id}:started:${ticket.assignedToUserId}`,
    })
    await publish(ctx, {
      eventCode: 'MEDICAL_TICKET_STARTED_ADMIN',
      title: `Attending: ${who(ctx)}`,
      message: `${ctx.assigneeName} started attending ${ticket.ticketNumber}.`,
      recipients: users(await listMedicalAdminUserIds(ticket.locId)),
      severity: NotificationSeverity.INFO,
      dedupeKey: `medical-ticket:${ticket.id}:started-admin:${ticket.assignedToUserId}`,
    })
  })

export const notifyMedicalTicketClosed = (ctx: TicketContext & { assigneeName: string }) =>
  safely('closed', async () => {
    const { ticket } = ctx
    await publish(ctx, {
      eventCode: 'MEDICAL_TICKET_FEEDBACK_REQUESTED',
      title: 'Medical request closed',
      message: `${ctx.assigneeName} closed your request (${ticket.ticketNumber}). Tap to rate the help you received.`,
      recipients: household(ticket),
      severity: NotificationSeverity.INFO,
      dedupeKey: `medical-ticket:${ticket.id}:closed`,
    })
    await publish(ctx, {
      eventCode: 'MEDICAL_TICKET_CLOSED',
      title: `Closed: ${who(ctx)}`,
      message: `${ctx.assigneeName} closed ${ticket.ticketNumber}.${ticket.resolutionNotes ? ` Notes: ${ticket.resolutionNotes.slice(0, 160)}` : ''}`,
      recipients: users(await listMedicalAdminUserIds(ticket.locId)),
      severity: NotificationSeverity.INFO,
      dedupeKey: `medical-ticket:${ticket.id}:closed-admin`,
    })
  })

export const notifyMedicalTicketCancelled = (ctx: TicketContext & { byResident: boolean }) =>
  safely('cancelled', async () => {
    const { ticket } = ctx
    const reason = ticket.cancelReason ? ` Reason: ${ticket.cancelReason}` : ''
    await publish(ctx, {
      eventCode: 'MEDICAL_TICKET_CANCELLED',
      title: 'Medical request cancelled',
      message: `${ticket.ticketNumber} for ${who(ctx)} was cancelled${ticket.cancelledByName ? ` by ${ticket.cancelledByName}` : ''}.${reason}`,
      recipients: [
        ...(ctx.byResident ? [] : household(ticket)),
        ...users([ticket.assignedToUserId, ...(ctx.byResident ? await listMedicalAdminUserIds(ticket.locId) : [])]),
      ],
      severity: NotificationSeverity.INFO,
      dedupeKey: `medical-ticket:${ticket.id}:cancelled`,
    })
  })

export const notifyMedicalTicketFeedback = (ctx: TicketContext & { ratingLabel: string }) =>
  safely('feedback', async () =>
    publish(ctx, {
      eventCode: 'MEDICAL_TICKET_FEEDBACK',
      title: `Feedback: ${ctx.ratingLabel}`,
      message: `${who(ctx)} rated the help for ${ctx.ticket.ticketNumber} as ${ctx.ratingLabel}.${ctx.ticket.feedbackComment ? ` "${ctx.ticket.feedbackComment.slice(0, 160)}"` : ''}`,
      recipients: users([...(ctx.ticket.assignedToUserId ? [ctx.ticket.assignedToUserId] : [])]).concat(
        users(await listMedicalAdminUserIds(ctx.ticket.locId)),
      ),
      severity: NotificationSeverity.INFO,
      dedupeKey: `medical-ticket:${ctx.ticket.id}:feedback:${ctx.ticket.feedbackAt?.getTime() ?? ''}`,
    }),
  )

/** Still unassigned: the admins again (alarm sound). */
export const notifyMedicalTicketUnassignedReminder = (ctx: TicketContext & { waitingMinutes: number }) =>
  safely('unassigned-reminder', async () => {
    const { ticket } = ctx
    await publish(ctx, {
      eventCode: 'MEDICAL_TICKET_UNASSIGNED_REMINDER',
      title: `Still unassigned: ${emergencyLabel(ticket)}`,
      message: `${who(ctx)} has been waiting ${ctx.waitingMinutes} min for medical help (${ticket.ticketNumber}). Assign a doctor or nurse.`,
      recipients: users(await listMedicalAdminUserIds(ticket.locId)),
      severity: NotificationSeverity.CRITICAL,
      dedupeKey: `medical-ticket:${ticket.id}:unassigned-reminder:${Date.now()}`,
    })
  })

/** Assigned but not opened: the assignee again (alarm), and the admins (warning). */
export const notifyMedicalTicketNotSeenReminder = (
  ctx: TicketContext & { waitingMinutes: number; assigneeName: string },
) =>
  safely('not-seen-reminder', async () => {
    const { ticket } = ctx
    const now = Date.now()
    await publish(ctx, {
      eventCode: 'MEDICAL_TICKET_NOT_SEEN_REMINDER',
      title: `Medical emergency waiting for you: ${emergencyLabel(ticket)}`,
      message: `${who(ctx)} is waiting (${ticket.ticketNumber}). Open the ticket and attend now.`,
      recipients: users([ticket.assignedToUserId]),
      severity: NotificationSeverity.CRITICAL,
      dedupeKey: `medical-ticket:${ticket.id}:not-seen:${now}`,
    })
    await publish(ctx, {
      eventCode: 'MEDICAL_TICKET_NOT_SEEN_ADMIN',
      title: `Not seen yet: ${who(ctx)}`,
      message: `${ctx.assigneeName} has not opened ${ticket.ticketNumber} after ${ctx.waitingMinutes} min. Consider reassigning.`,
      recipients: users(await listMedicalAdminUserIds(ticket.locId)),
      severity: NotificationSeverity.WARNING,
      dedupeKey: `medical-ticket:${ticket.id}:not-seen-admin:${now}`,
    })
  })
