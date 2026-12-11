// Permanently ends everything running for one person, used when their death is recorded.
// Unlike a pause nothing here can be resumed; rows are closed, never deleted.
import { Op, type Transaction } from 'sequelize'
import { AmenityBookingStatus } from '../models/amenitySlotBooking.model.js'
import { AppointmentStatus } from '../enums/appointment.enum.js'
import { RegistrationStatus } from '../enums/event.enum.js'
import { FnbOrderStatus, FnbSubscriptionStatus } from '../enums/fnb.enum.js'
import { HospitalizationStatus, OPEN_HOSPITALIZATION_STATUSES } from '../enums/hospitalization.enum.js'
import { SubscriptionStatus } from '../enums/packageSubscription.enum.js'
import { ResidentInOutStatus } from '../enums/residentInOut.enum.js'
import { ServicePauseStatus } from '../enums/residentServicePause.enum.js'
import {
  AmenitySlotBooking,
  CareTaskAssignment,
  DoctorAppointment,
  EventRegistration,
  FnbResidentOrder,
  FnbResidentPackage,
  PackageSubscription,
  Resident,
  ResidentFamilyMember,
  ResidentHospitalization,
  ResidentInOutLog,
  ResidentInsulin,
  ResidentMedication,
  ResidentServicePause,
} from '../models/index.js'
import type { StoppedService } from '../models/residentLifeRecord.model.js'
import { todayYmdLocal } from '../utils/roster.util.js'
import { subjectWhere } from '../utils/clinicalSubject.util.js'
import { listPausableServices } from './residentServicePause.service.js'

/** The running and paused services of one person, for the record of what was stopped. */
export async function snapshotServices(residentId: string, familyMemberId: string | null): Promise<StoppedService[]> {
  const [active, paused] = await Promise.all([
    listPausableServices(residentId, familyMemberId),
    ResidentServicePause.findAll({
      where: { ...subjectWhere(residentId, familyMemberId), status: ServicePauseStatus.PAUSED },
    }),
  ])
  return [
    ...active.map(({ serviceType, label }) => ({ serviceType, label })),
    ...paused.map((row) => ({ serviceType: row.serviceType, label: row.sourceLabel })),
  ]
}

export async function stopAllServices(
  params: { residentId: string; familyMemberId: string | null; at: Date; userId: string },
  transaction: Transaction,
): Promise<void> {
  const { residentId, familyMemberId, at, userId } = params
  const day = todayYmdLocal(at)
  // Some tables leave `residentId` empty on a family member's rows, so those are found by member id alone.
  const own = familyMemberId ? { familyMemberId } : { residentId, familyMemberId: null }
  const upcoming = { [Op.gte]: day }
  const by = { updatedBy: userId }

  await FnbResidentPackage.update(
    { status: FnbSubscriptionStatus.CANCELLED, endDate: day, ...by },
    { where: { ...own, status: [FnbSubscriptionStatus.ACTIVE, FnbSubscriptionStatus.PAUSED] }, transaction },
  )
  await PackageSubscription.update(
    { status: SubscriptionStatus.INACTIVE, endDate: at, ...by },
    { where: { ...own, status: SubscriptionStatus.ACTIVE, isDeleted: false }, transaction },
  )
  await CareTaskAssignment.update(
    { status: 'STOPPED', isStopped: true, stoppedAt: at, stoppedBy: userId, ...by },
    { where: { ...own, status: 'ACTIVE', isStopped: false, isDeleted: false }, transaction },
  )
  for (const model of [ResidentMedication, ResidentInsulin as unknown as typeof ResidentMedication]) {
    // A course that already ended keeps its own end date.
    await model.update(
      { isActive: false, endDate: day, isUntilDischarge: false, ...by },
      {
        where: {
          ...own,
          isActive: true,
          isDeleted: false,
          [Op.or]: [{ isUntilDischarge: true }, { endDate: null }, { endDate: upcoming }],
        },
        transaction,
      },
    )
  }
  await DoctorAppointment.update(
    { status: AppointmentStatus.CANCELLED, ...by },
    {
      where: {
        ...own,
        isDeleted: false,
        status: [AppointmentStatus.PENDING, AppointmentStatus.CONFIRMED],
        appointmentDate: upcoming,
      },
      transaction,
    },
  )
  await AmenitySlotBooking.update(
    { status: AmenityBookingStatus.CANCELLED, ...by },
    { where: { ...own, isDeleted: false, status: AmenityBookingStatus.BOOKED, date: upcoming }, transaction },
  )
  await EventRegistration.update(
    { status: RegistrationStatus.CANCELLED, cancelledAt: new Date(), cancellationReason: 'Death recorded', ...by },
    {
      where: {
        ...own,
        isDeleted: false,
        status: [RegistrationStatus.PENDING, RegistrationStatus.CONFIRMED],
        registrationDate: upcoming,
      },
      transaction,
    },
  )
  await FnbResidentOrder.update(
    { orderStatus: FnbOrderStatus.CANCELLED, ...by },
    {
      where: { ...own, orderStatus: [FnbOrderStatus.PLACED, FnbOrderStatus.ACCEPTED], date: upcoming },
      transaction,
    },
  )

  const person = subjectWhere(residentId, familyMemberId)
  const pauses = await ResidentServicePause.findAll({
    where: { ...person, status: ServicePauseStatus.PAUSED },
    transaction,
  })
  for (const pause of pauses) {
    // Closed without reactivating: whatever was paused has just been ended above.
    await pause.update(
      {
        status: ServicePauseStatus.RESUMED,
        resumedAt: pause.pausedAt > at ? pause.pausedAt : at,
        resumedBy: userId,
        ...by,
      },
      { transaction },
    )
  }
  await ResidentInOutLog.update(
    { status: ResidentInOutStatus.IN, inAt: at, inBy: userId, inNote: 'Death recorded', ...by },
    { where: { ...person, status: ResidentInOutStatus.OUT }, transaction },
  )
  await ResidentHospitalization.update(
    { status: HospitalizationStatus.RETURNED, returnedAt: at, ...by },
    { where: { ...person, status: HospitalizationStatus.HOSPITALISED, isDeleted: false }, transaction },
  )
  await ResidentHospitalization.update(
    { isDeleted: true, ...by },
    { where: { ...person, status: OPEN_HOSPITALIZATION_STATUSES, isDeleted: false }, transaction },
  )

  const flags = { isDeceased: true, isHospitalized: false, ...by }
  if (familyMemberId) {
    await ResidentFamilyMember.update(flags, { where: { id: familyMemberId, residentId }, transaction })
  } else {
    // The package is cleared too, so a later edit of the resident cannot subscribe it again.
    await Resident.update({ ...flags, carePackageId: null }, { where: { id: residentId }, transaction })
  }
}
