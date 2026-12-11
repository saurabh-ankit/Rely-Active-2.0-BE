import {
  NotificationActionType,
  NotificationActorType,
  NotificationModule,
  NotificationSeverity,
} from '../../enums/notification.enum.js'
import { listAdminRecipients } from './hospitalizationNotification.service.js'
import { createNotificationEvent } from './notification.service.js'

/** Tells the web admins what a doctor decided on an MCCD request. Never blocks the decision itself. */
export async function notifyMccdDecisionSafe(input: {
  recordId: string
  locationId: string
  residentId: string
  familyMemberId?: string | null
  residentName: string
  doctorId: string
  doctorName: string | null
  confirmed: boolean
}): Promise<void> {
  try {
    const recipients = await listAdminRecipients(input.locationId)
    if (recipients.length === 0) return
    const doctor = input.doctorName ? `Dr. ${input.doctorName}` : 'A doctor'
    const decision = input.confirmed ? 'confirmed' : 'rejected'
    await createNotificationEvent({
      module: NotificationModule.LIFE_RECORD,
      eventCode: input.confirmed ? 'MCCD_CONFIRMED' : 'MCCD_REJECTED',
      entityType: 'RESIDENT_LIFE_RECORD',
      entityId: input.recordId,
      entityLabel: input.residentName,
      locationId: input.locationId,
      actor: { actorType: NotificationActorType.USER, actorUserId: input.doctorId, actorName: doctor },
      title: `MCCD ${decision}: ${input.residentName}`,
      message: input.confirmed
        ? `${doctor} confirmed the MCCD. All services have been stopped.`
        : `${doctor} rejected the MCCD request.`,
      actionType: NotificationActionType.OPEN_URL,
      actionValue: `/admin/residents/details/${input.residentId}${input.familyMemberId ? `/member/${input.familyMemberId}` : ''}`,
      severity: input.confirmed ? NotificationSeverity.CRITICAL : NotificationSeverity.WARNING,
      dedupeKey: `mccd-${decision}:${input.recordId}`,
      recipients,
      createdBy: input.doctorId,
    })
  } catch (error) {
    console.error('Failed to notify admins of MCCD decision:', error)
  }
}
