import { Op } from 'sequelize'
import {
  NotificationActionType,
  NotificationActorType,
  NotificationModule,
  NotificationRecipientType,
  NotificationSeverity,
} from '../../enums/notification.enum.js'
import { Role, User, UserLocation } from '../../models/index.js'
import { SEEDED_SUPER_ADMIN_USERNAME, SUPER_ADMIN_ROLE_CODE } from '../superAdmin.service.js'
import { createNotificationEvent, type NotificationRecipientInput } from './notification.service.js'

const PROPERTY_ADMIN_ROLE_CODE = 'ADMIN'

/** Every super admin, plus the admins of the resident's property. */
export async function listAdminRecipients(locationId: string): Promise<NotificationRecipientInput[]> {
  const roles = await Role.findAll({
    where: { code: { [Op.in]: [SUPER_ADMIN_ROLE_CODE, PROPERTY_ADMIN_ROLE_CODE] } },
    attributes: ['id', 'code'],
  })
  const roleId = (code: string) => roles.find((r) => r.code === code)?.id
  const wanted = [
    ...(roleId(SUPER_ADMIN_ROLE_CODE) ? [{ roleId: roleId(SUPER_ADMIN_ROLE_CODE)! }] : []),
    ...(roleId(PROPERTY_ADMIN_ROLE_CODE) ? [{ roleId: roleId(PROPERTY_ADMIN_ROLE_CODE)!, locId: locationId }] : []),
  ]
  const [rows, seeded] = await Promise.all([
    wanted.length
      ? UserLocation.findAll({
          where: { isActive: true, isDeleted: false, [Op.or]: wanted },
          attributes: ['userId'],
          include: [{ model: User, as: 'user', attributes: [], where: { isActive: true, isDeleted: false } }],
        })
      : [],
    User.findOne({
      where: { username: SEEDED_SUPER_ADMIN_USERNAME, isActive: true, isDeleted: false },
      attributes: ['id'],
    }),
  ])
  const userIds = new Set([...rows.map((row) => row.userId), seeded?.id].filter((id): id is string => !!id))
  return [...userIds].map((userId) => ({ recipientType: NotificationRecipientType.USER, recipientUserId: userId }))
}

/** Tells the web admins a doctor raised a hospitalization request. Never blocks the request itself. */
export async function notifyHospitalizationRequestedSafe(input: {
  requestId: string
  locationId: string
  residentId: string
  familyMemberId?: string | null
  residentName: string
  doctorId: string
  doctorName: string | null
  reason: string | null
}): Promise<void> {
  try {
    const recipients = await listAdminRecipients(input.locationId)
    if (recipients.length === 0) return
    const doctor = input.doctorName ? `Dr. ${input.doctorName}` : 'A doctor'
    await createNotificationEvent({
      module: NotificationModule.HOSPITALIZATION,
      eventCode: 'HOSPITALIZATION_REQUESTED',
      entityType: 'RESIDENT_HOSPITALIZATION',
      entityId: input.requestId,
      entityLabel: input.residentName,
      locationId: input.locationId,
      actor: { actorType: NotificationActorType.USER, actorUserId: input.doctorId, actorName: doctor },
      title: `Hospitalization requested: ${input.residentName}`,
      message: `${doctor} initiated a hospitalization request.${input.reason ? ` Reason: ${input.reason}` : ''}`,
      actionType: NotificationActionType.OPEN_URL,
      actionValue: `/admin/residents/details/${input.residentId}${input.familyMemberId ? `/member/${input.familyMemberId}` : ''}`,
      severity: NotificationSeverity.WARNING,
      dedupeKey: `hospitalization-requested:${input.requestId}`,
      recipients,
      createdBy: input.doctorId,
    })
  } catch (error) {
    console.error('Failed to notify admins of hospitalization request:', error)
  }
}
