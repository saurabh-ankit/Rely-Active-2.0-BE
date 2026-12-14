// What the resident app needs to know about stopped and paused services.
import { Op } from 'sequelize'
import { PausableServiceType, ServicePauseStatus } from '../enums/residentServicePause.enum.js'
import { EventRegistration, Resident, ResidentFamilyMember, ResidentServicePause } from '../models/index.js'
import { subjectWhere } from '../utils/clinicalSubject.util.js'

/**
 * `stopped` is about the signed-in person. `paused` holds their pauses; the resident also gets those of
 * their family members (`mine: false`), whose bookings they can see.
 */
export async function getServiceStatus(residentId: string, familyMemberId: string | null) {
  const [person, rows] = await Promise.all([
    familyMemberId
      ? ResidentFamilyMember.findByPk(familyMemberId, { attributes: ['id', 'isDeceased'] })
      : Resident.findByPk(residentId, { attributes: ['id', 'isDeceased'] }),
    ResidentServicePause.findAll({
      where: {
        ...(familyMemberId ? subjectWhere(residentId, familyMemberId) : { residentId }),
        status: ServicePauseStatus.PAUSED,
      },
      order: [['pausedAt', 'DESC']],
    }),
  ])

  // The app lists events, not registrations, so say which event each paused registration is for.
  const registrationIds = rows
    .filter((row) => row.serviceType === PausableServiceType.EVENT_REGISTRATION)
    .map((row) => row.sourceId)
  const registrations = registrationIds.length
    ? await EventRegistration.findAll({
        where: { id: { [Op.in]: registrationIds } },
        attributes: ['id', 'eventId'],
      })
    : []
  const eventIds = new Map(registrations.map((row) => [row.id, row.eventId]))

  return {
    stopped: !!person?.isDeceased,
    paused: rows.map((row) => ({
      serviceType: row.serviceType,
      sourceId: row.sourceId,
      timeOfDay: row.timeOfDay,
      eventId: eventIds.get(row.sourceId) ?? null,
      label: row.sourceLabel,
      expectedResumeDate: row.expectedResumeDate,
      mine: (row.familyMemberId ?? null) === familyMemberId,
    })),
  }
}

/** Whether this person's own food package is on hold. */
export async function hasPausedFoodPackage(residentId: string, familyMemberId: string | null): Promise<boolean> {
  const count = await ResidentServicePause.count({
    where: {
      ...subjectWhere(residentId, familyMemberId),
      serviceType: PausableServiceType.FOOD_PACKAGE,
      status: ServicePauseStatus.PAUSED,
    },
  })
  return count > 0
}
