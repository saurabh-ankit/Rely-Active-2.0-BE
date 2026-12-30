import {
  NotificationActionType,
  NotificationModule,
  NotificationRecipientType,
  NotificationSeverity,
} from '../../enums/notification.enum.js'
import type { NotificationActorInput } from './notificationAudience.service.js'
import { createNotificationEvent, type NotificationRecipientInput } from './notification.service.js'

/**
 * Task Checklist notifications: in-app bell plus push (createNotificationEvent does both). Every send
 * for the module goes through here, so another channel (e-mail, WhatsApp) can be added in `publish`
 * without touching the callers. A notice never blocks the task action: failures are logged and dropped.
 */

const TASK_PAGE = '/admin/task-checklist'

const users = (ids: Array<string | null | undefined>): NotificationRecipientInput[] =>
  [...new Set(ids.filter((id): id is string => !!id))].map((recipientUserId) => ({
    recipientType: NotificationRecipientType.USER,
    recipientUserId,
  }))

interface PublishInput {
  eventCode: string
  entityType: 'TASK_CHECKLIST' | 'TASK_OCCURRENCE'
  entityId: string
  entityLabel: string
  locationId: string
  title: string
  message: string
  severity: NotificationSeverity
  dedupeKey: string
  recipientUserIds: Array<string | null | undefined>
  actionValue: string
  payload: Record<string, unknown>
  actor?: NotificationActorInput | null
}

async function publish(input: PublishInput): Promise<void> {
  const recipients = users(input.recipientUserIds)
  if (recipients.length === 0) return
  try {
    await createNotificationEvent({
      module: NotificationModule.TASK_CHECKLIST,
      eventCode: input.eventCode,
      entityType: input.entityType,
      entityId: input.entityId,
      entityLabel: input.entityLabel,
      locationId: input.locationId,
      actor: input.actor ?? null,
      title: input.title,
      message: input.message,
      actionType: NotificationActionType.OPEN_URL,
      actionValue: input.actionValue,
      severity: input.severity,
      payload: input.payload,
      dedupeKey: input.dedupeKey,
      recipients,
      createdBy: input.actor?.actorUserId ?? null,
    })
  } catch (error) {
    console.error(`[TASK CHECKLIST] Failed to notify (${input.eventCode}):`, error)
  }
}

const clock = (value: Date) =>
  value.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  })

export interface ChecklistRef {
  id: string
  title: string
  locationId: string
}

export interface OccurrenceRef {
  id: string
  checklistId: string
  locationId: string
  dueAt: Date
}

/** A checklist was assigned: tells everyone it reaches (once per assignment). */
export const notifyTaskAssigned = (input: {
  checklist: ChecklistRef
  assignmentId: string
  recipientUserIds: string[]
  actor?: NotificationActorInput | null
}) =>
  publish({
    eventCode: 'TASK_ASSIGNED',
    entityType: 'TASK_CHECKLIST',
    entityId: input.checklist.id,
    entityLabel: input.checklist.title,
    locationId: input.checklist.locationId,
    title: 'New task checklist',
    message: `"${input.checklist.title}" has been added to your tasks.`,
    severity: NotificationSeverity.INFO,
    dedupeKey: `task-assigned:${input.assignmentId}`,
    recipientUserIds: input.recipientUserIds,
    actionValue: `${TASK_PAGE}?tab=my-tasks`,
    payload: { checklistId: input.checklist.id, assignmentId: input.assignmentId },
    actor: input.actor ?? null,
  })

/** A task is about to fall due. */
export const notifyTaskDueSoon = (input: {
  checklist: ChecklistRef
  occurrence: OccurrenceRef
  recipientUserIds: string[]
}) =>
  publish({
    eventCode: 'TASK_DUE_SOON',
    entityType: 'TASK_OCCURRENCE',
    entityId: input.occurrence.id,
    entityLabel: input.checklist.title,
    locationId: input.occurrence.locationId,
    title: 'Task due soon',
    message: `"${input.checklist.title}" is due by ${clock(input.occurrence.dueAt)}.`,
    severity: NotificationSeverity.INFO,
    dedupeKey: `task-due-soon:${input.occurrence.id}`,
    recipientUserIds: input.recipientUserIds,
    actionValue: `${TASK_PAGE}?tab=my-tasks&taskId=${input.occurrence.id}`,
    payload: { occurrenceId: input.occurrence.id, checklistId: input.checklist.id, dueAt: input.occurrence.dueAt },
  })

/** A task passed its deadline: tells the assignees and the admin they report to. */
export const notifyTaskOverdue = (input: {
  checklist: ChecklistRef
  occurrence: OccurrenceRef
  assigneeUserIds: string[]
  escalateToUserIds: Array<string | null | undefined>
  assigneeName?: string | null
}) => {
  const who = input.assigneeName ? ` (${input.assigneeName})` : ''
  return Promise.all([
    publish({
      eventCode: 'TASK_OVERDUE',
      entityType: 'TASK_OCCURRENCE',
      entityId: input.occurrence.id,
      entityLabel: input.checklist.title,
      locationId: input.occurrence.locationId,
      title: 'Task overdue',
      message: `"${input.checklist.title}" was due by ${clock(input.occurrence.dueAt)} and is not done yet.`,
      severity: NotificationSeverity.WARNING,
      dedupeKey: `task-overdue:${input.occurrence.id}`,
      recipientUserIds: input.assigneeUserIds,
      actionValue: `${TASK_PAGE}?tab=my-tasks&taskId=${input.occurrence.id}`,
      payload: { occurrenceId: input.occurrence.id, checklistId: input.checklist.id, dueAt: input.occurrence.dueAt },
    }),
    publish({
      eventCode: 'TASK_OVERDUE_TEAM',
      entityType: 'TASK_OCCURRENCE',
      entityId: input.occurrence.id,
      entityLabel: input.checklist.title,
      locationId: input.occurrence.locationId,
      title: 'Team task overdue',
      message: `"${input.checklist.title}"${who} was due by ${clock(input.occurrence.dueAt)} and is not done yet.`,
      severity: NotificationSeverity.WARNING,
      dedupeKey: `task-overdue-team:${input.occurrence.id}`,
      recipientUserIds: input.escalateToUserIds.filter((id) => !input.assigneeUserIds.includes(id ?? '')),
      actionValue: `${TASK_PAGE}?tab=dashboard&taskId=${input.occurrence.id}`,
      payload: { occurrenceId: input.occurrence.id, checklistId: input.checklist.id, dueAt: input.occurrence.dueAt },
    }),
  ]).then(() => undefined)
}

/** A task was handed off to this person. */
export const notifyTaskHandedOff = (input: {
  checklist: ChecklistRef
  occurrence: OccurrenceRef
  toUserIds: string[]
  byName?: string | null
  note?: string | null
  handedOffAt: Date
}) =>
  publish({
    eventCode: 'TASK_HANDED_OFF',
    entityType: 'TASK_OCCURRENCE',
    entityId: input.occurrence.id,
    entityLabel: input.checklist.title,
    locationId: input.occurrence.locationId,
    title: 'Task handed off to you',
    message: `${input.byName ?? 'Your admin'} handed "${input.checklist.title}" off to you. It is due by ${clock(input.occurrence.dueAt)}.${input.note ? ` Note: ${input.note}` : ''}`,
    severity: NotificationSeverity.INFO,
    dedupeKey: `task-handoff:${input.occurrence.id}:${input.handedOffAt.getTime()}`,
    recipientUserIds: input.toUserIds,
    actionValue: `${TASK_PAGE}?tab=my-tasks&taskId=${input.occurrence.id}`,
    payload: { occurrenceId: input.occurrence.id, checklistId: input.checklist.id, dueAt: input.occurrence.dueAt },
  })

/** A handed-off task was completed: tells the person who handed it off. */
export const notifyTaskCompleted = (input: {
  checklist: ChecklistRef
  occurrence: OccurrenceRef
  recipientUserIds: Array<string | null | undefined>
  completedByName?: string | null
}) =>
  publish({
    eventCode: 'TASK_COMPLETED',
    entityType: 'TASK_OCCURRENCE',
    entityId: input.occurrence.id,
    entityLabel: input.checklist.title,
    locationId: input.occurrence.locationId,
    title: 'Handed-off task completed',
    message: `${input.completedByName ?? 'Your colleague'} completed "${input.checklist.title}".`,
    severity: NotificationSeverity.INFO,
    dedupeKey: `task-completed:${input.occurrence.id}`,
    recipientUserIds: input.recipientUserIds,
    actionValue: `${TASK_PAGE}?tab=dashboard&taskId=${input.occurrence.id}`,
    payload: { occurrenceId: input.occurrence.id, checklistId: input.checklist.id },
  })

/** Items were done and wait for the reporting admin's approval. */
export const notifyTaskNeedsApproval = (input: {
  checklist: ChecklistRef
  occurrence: OccurrenceRef
  recipientUserIds: string[]
  doneByName: string | null
  items: string[]
  at: Date
}) =>
  publish({
    eventCode: 'TASK_NEEDS_APPROVAL',
    entityType: 'TASK_OCCURRENCE',
    entityId: input.occurrence.id,
    entityLabel: input.checklist.title,
    locationId: input.occurrence.locationId,
    title: 'Task waiting for approval',
    message: `${input.doneByName ?? 'A team member'} completed ${input.items.join(', ')} in "${input.checklist.title}".`,
    severity: NotificationSeverity.INFO,
    dedupeKey: `task-approval:${input.occurrence.id}:${input.at.getTime()}`,
    recipientUserIds: input.recipientUserIds,
    actionValue: `${TASK_PAGE}?taskId=${input.occurrence.id}`,
    payload: { occurrenceId: input.occurrence.id, checklistId: input.checklist.id },
  })

/** An item was rejected and has to be done again. */
export const notifyTaskItemRejected = (input: {
  checklist: ChecklistRef
  occurrence: OccurrenceRef
  recipientUserIds: string[]
  item: string
  reason: string
  at: Date
}) =>
  publish({
    eventCode: 'TASK_ITEM_REJECTED',
    entityType: 'TASK_OCCURRENCE',
    entityId: input.occurrence.id,
    entityLabel: input.checklist.title,
    locationId: input.occurrence.locationId,
    title: 'Checklist item rejected',
    message: `"${input.item}" in "${input.checklist.title}" was rejected: ${input.reason}`,
    severity: NotificationSeverity.WARNING,
    dedupeKey: `task-rejected:${input.occurrence.id}:${input.at.getTime()}`,
    recipientUserIds: input.recipientUserIds,
    actionValue: `${TASK_PAGE}?tab=my-tasks&taskId=${input.occurrence.id}`,
    payload: { occurrenceId: input.occurrence.id, checklistId: input.checklist.id },
  })
