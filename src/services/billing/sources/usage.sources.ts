import { Op } from 'sequelize'
import { AppointmentStatus } from '../../../enums/appointment.enum.js'
import { ServiceType } from '../../../enums/billing.enum.js'
import { EventRequestStatus, RegistrationStatus } from '../../../enums/event.enum.js'
import { FnbOrderStatus } from '../../../enums/fnb.enum.js'
import { ServicePayer, TicketChargeStatus } from '../../../enums/serviceBilling.enum.js'
import { TicketStatus } from '../../../enums/ticket.enum.js'
import {
  AdditionalTaskCharge,
  Amenity,
  AmenitySlotBooking,
  AmenitySlotConfig,
  CareTaskAssignment,
  DoctorAppointment,
  Event,
  EventRegistration,
  EventRequest,
  EventVenue,
  FnbDish,
  FnbResidentOrder,
  FnbResidentOrderDetail,
  LabTestSetting,
  PropertyAmenity,
  ResidentLabReport,
  PettyCash,
  ResidentPettyCash,
  Ticket,
  TicketCharge,
  UnitMiscellaneousItem,
  User,
  UserDetail,
  VendorPayment,
} from '../../../models/index.js'
import {
  InventoryIssueAllocation,
  InventoryStockTransaction,
  InventoryStockTransactionLine,
} from '../../../models/inventoryStock.model.js'
import { AmenityBookingStatus } from '../../../models/amenitySlotBooking.model.js'
import { AmenityBookingUnit } from '../../../models/amenitySlotConfig.model.js'
import { formatTimeLabel, unitNoun } from '../../amenityBooking.service.js'
import { PausableServiceType } from '../../../enums/residentServicePause.enum.js'
import { CHARGE_TYPE_LABELS } from '../../../utils/serviceBilling.util.js'
import { addDaysYmd, parseTimeToMinutes } from '../../../utils/roster.util.js'
import {
  addDays,
  daysInclusive,
  endOfMonth,
  localDay,
  localDayBounds,
  overlapRange,
  parseDay,
  roundMoney,
  startOfMonth,
  toDay,
} from '../../../utils/billing/dates.js'
import { clipRanges, fullPausedDays, isDayHeld, isMomentHeld, momentOn, pausesOf } from '../pauses.js'
import { PettyCashType } from '../../../models/pettyCash.model.js'
import { VendorPaymentSourceType, isNoVendorName } from '../../../models/vendorPayment.model.js'
import { chargeResidentId, flatFamilyMemberId, isMovedAway } from '../context.js'
import { usageLine, type ServiceLine, type UsageSource, type UnitBillingContext } from '../types.js'

type ChargeWithAssignment = AdditionalTaskCharge & { taskAssignment?: CareTaskAssignment | null }
type AppointmentWithDoctor = DoctorAppointment & { doctor?: User | null }
type IssueWithLines = InventoryStockTransaction & { lines?: InventoryStockTransactionLine[] }
type RegistrationWithEvent = EventRegistration & { event?: Event | null }
type RequestWithVenue = EventRequest & { venue?: EventVenue | null }
type BookingWithAmenity = AmenitySlotBooking & {
  slotConfig?:
    (AmenitySlotConfig & { propertyAmenity?: (PropertyAmenity & { amenity?: Amenity | null }) | null }) | null
}

const residentOrFamily = (ctx: UnitBillingContext) => ({
  [Op.or]: [
    { residentId: ctx.residentIds },
    ...(ctx.familyMemberIds.length ? [{ familyMemberId: ctx.familyMemberIds }] : []),
  ],
})

/**
 * Delivered à-la-carte orders. totalAmount already includes the delivery charge, and a
 * package-covered order can still carry a delivery charge, so any order above ₹0 is billed.
 */
export const foodOrderSource: UsageSource = {
  serviceType: ServiceType.FOOD_ORDER,
  async load(ctx, from, to) {
    if (!ctx.residentIds.length) return []
    const orders = await FnbResidentOrder.findAll({
      where: {
        ...residentOrFamily(ctx),
        orderStatus: { [Op.in]: [FnbOrderStatus.DELIVERED, FnbOrderStatus.COMPLETED] },
        totalAmount: { [Op.gt]: 0 },
        date: { [Op.between]: [from, to] },
      },
      include: [
        {
          model: FnbResidentOrderDetail,
          as: 'details',
          required: false,
          include: [{ model: FnbDish, as: 'dish', attributes: ['name'] }],
        },
      ],
    })
    const billable = orders.filter(
      (order) =>
        !isDayHeld(pausesOf(ctx.pauses, PausableServiceType.FOOD_ORDER, order.id), toDay(order.date) as string),
    )
    return billable.map((order) => {
      const dishes = (order.details ?? [])
        .map((d) => `${d.dish?.name || 'Item'}${Number(d.quantity) > 1 ? ` × ${Number(d.quantity)}` : ''}`)
        .join(', ')
      const delivery = Number(order.deliveryCharge || 0)
      const total = roundMoney(Number(order.totalAmount))
      const day = toDay(order.date) as string
      return usageLine(ServiceType.FOOD_ORDER, {
        sourceId: order.id,
        residentId: chargeResidentId(ctx, order.residentId, order.familyMemberId),
        familyMemberId: flatFamilyMemberId(ctx, order.familyMemberId),
        name: order.isPackageCovered ? 'Food Order – delivery' : 'Food Order',
        description: [dishes, delivery > 0 ? `incl. delivery ₹${delivery}` : '', `on ${day}`]
          .filter(Boolean)
          .join(' · '),
        quantity: 1,
        price: total,
        total,
        serviceDate: day,
      })
    })
  },
}

/**
 * What a care task charge bills after pauses and stops: a session done while the task (or its
 * package) was paused is not billed; a monthly add-on fee loses its paused days, and every day
 * from the one the task was stopped. Null: nothing to bill.
 */
export function billableTaskAmount(
  ctx: Pick<UnitBillingContext, 'pauses'>,
  charge: ChargeWithAssignment,
): { total: number; note: string } | null {
  const total = roundMoney(Number(charge.price))
  const assignment = charge.taskAssignment
  const windows = [
    ...pausesOf(ctx.pauses, PausableServiceType.CARE_TASK, charge.taskAssignmentId ?? ''),
    ...pausesOf(ctx.pauses, PausableServiceType.CARE_PACKAGE, assignment?.packageSubscriptionId ?? ''),
  ]
  const monthlyFee = assignment?.source !== 'PACKAGE' && String(assignment?.billingType ?? '').startsWith('MONTH')
  const stoppedDay = monthlyFee && assignment?.isStopped ? localDay(assignment.stoppedAt) : null
  if (!windows.length && !stoppedDay) return { total, note: '' }
  if (!monthlyFee) return isMomentHeld(windows, new Date(charge.completedAt as Date)) ? null : { total, note: '' }

  const month = localDay(charge.completedAt) as string
  const active = overlapRange(
    startOfMonth(month),
    endOfMonth(month),
    toDay(assignment?.startDate),
    toDay(assignment?.endDate),
  )
  if (!active) return { total, note: '' }
  const activeDays = daysInclusive(active.from, active.to)
  const used = stoppedDay ? overlapRange(active.from, active.to, null, addDays(stoppedDay, -1)) : active
  if (!used) return null
  const usedDays = daysInclusive(used.from, used.to)
  const paused = clipRanges(fullPausedDays(windows), used.from, used.to).reduce(
    (sum, r) => sum + daysInclusive(r.from, r.to),
    0,
  )
  const stopped = activeDays - usedDays
  if (!paused && !stopped) return { total, note: '' }
  const reduced = roundMoney((total * (usedDays - paused)) / activeDays)
  const note = [paused ? `${paused} paused day(s)` : '', stopped ? `${stopped} stopped day(s)` : '']
    .filter(Boolean)
    .join(' and ')
  return reduced > 0 ? { total: reduced, note: ` · ${note} not charged` } : null
}

/**
 * Care task charges. Sessions covered by a care package's complimentary quota never create a
 * charge, so only these are billed: sessions done after the package's free sessions ran out, and
 * add-on tasks outside the package (per session, or the prorated monthly add-on fee).
 */
export const additionalTaskSource: UsageSource = {
  serviceType: ServiceType.ADDITIONAL_TASK,
  async load(ctx, from, to) {
    if (!ctx.residentIds.length) return []
    const charges = (await AdditionalTaskCharge.findAll({
      where: {
        residentId: ctx.residentIds,
        isDeleted: false,
        price: { [Op.gt]: 0 },
        completedAt: { [Op.between]: localDayBounds(from, to) },
      },
      include: [
        {
          model: CareTaskAssignment,
          as: 'taskAssignment',
          attributes: [
            'source',
            'billingType',
            'packageSubscriptionId',
            'startDate',
            'endDate',
            'isStopped',
            'stoppedAt',
          ],
          required: false,
        },
      ],
    })) as ChargeWithAssignment[]
    return charges.flatMap((charge) => {
      const amount = billableTaskAmount(ctx, charge)
      if (amount === null) return []
      const total = amount.total
      const rate = Number(charge.unitPrice) > 0 ? Number(charge.unitPrice) : total
      // Whole sessions show as qty × rate; a prorated monthly fee shows as one line at its amount.
      const sessions = total / rate
      const wholeSessions = Number.isInteger(sessions) && sessions >= 1
      const day = localDay(charge.completedAt) as string
      // A package task is only charged once its free sessions are used up.
      const kind = charge.taskAssignment?.source === 'PACKAGE' ? 'beyond package limit' : 'additional task'
      return usageLine(ServiceType.ADDITIONAL_TASK, {
        sourceId: charge.id,
        residentId: charge.residentId,
        familyMemberId: flatFamilyMemberId(ctx, charge.familyMemberId),
        name: `${charge.taskName || 'Care Task'} – ${kind}`,
        description: `${charge.description ? `${charge.description} ` : ''}(on ${day})${amount.note}`,
        quantity: wholeSessions ? sessions : 1,
        price: wholeSessions ? rate : total,
        total,
        serviceDate: day,
      })
    })
  },
}

/** Attended doctor appointments, at the fee captured when the appointment was booked. */
export const doctorConsultationSource: UsageSource = {
  serviceType: ServiceType.DOCTOR_CONSULTATION,
  async load(ctx, from, to) {
    if (!ctx.residentIds.length) return []
    const appointments = (await DoctorAppointment.findAll({
      where: {
        residentId: ctx.residentIds,
        isDeleted: false,
        status: AppointmentStatus.ATTENDED,
        appointmentDate: { [Op.between]: [from, to] },
      },
      include: [
        {
          model: User,
          as: 'doctor',
          attributes: ['id'],
          include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName', 'consultantFee'] }],
        },
      ],
    })) as AppointmentWithDoctor[]
    const lines: ServiceLine[] = []
    for (const appt of appointments) {
      const profile = appt.doctor?.profile
      // Appointments booked before the fee was captured fall back to the doctor's current fee.
      const fee = roundMoney(Number(appt.fee ?? profile?.consultantFee ?? 0))
      if (fee <= 0) continue
      const startsAt = parseTimeToMinutes(appt.slotTimeRange?.split('-')[0]?.trim()) ?? 0
      const held = pausesOf(ctx.pauses, PausableServiceType.DOCTOR_APPOINTMENT, appt.id)
      if (isMomentHeld(held, momentOn(toDay(appt.appointmentDate) as string, startsAt))) continue
      const doctorName = `${profile?.firstName || ''} ${profile?.lastName || ''}`.trim() || 'Doctor'
      const day = toDay(appt.appointmentDate) as string
      lines.push(
        usageLine(ServiceType.DOCTOR_CONSULTATION, {
          sourceId: appt.id,
          residentId: chargeResidentId(ctx, appt.residentId, appt.familyMemberId),
          familyMemberId: flatFamilyMemberId(ctx, appt.familyMemberId),
          name: `Consultation – Dr. ${doctorName}`,
          description: `${appt.slotTimeRange ? `${appt.slotTimeRange} ` : ''}(on ${day})`,
          quantity: 1,
          price: fee,
          total: fee,
          serviceDate: day,
        }),
      )
    }
    return lines
  },
}

/** Lab tests with a cost that were not already paid at the lab. */
export const labTestSource: UsageSource = {
  serviceType: ServiceType.LAB_TEST,
  async load(ctx, from, to) {
    if (!ctx.residentIds.length) return []
    const reports = await ResidentLabReport.findAll({
      where: {
        residentId: ctx.residentIds,
        isDeleted: false,
        cost: { [Op.gt]: 0 },
        [Op.and]: [{ [Op.or]: [{ paymentMethod: null }, { paymentMethod: '' }] }],
        reportDate: { [Op.between]: [from, to] },
      },
      include: [{ model: LabTestSetting, as: 'labTestSetting', attributes: ['name'] }],
    })
    return reports.map((report) => {
      const cost = roundMoney(Number(report.cost))
      const day = toDay(report.reportDate) as string
      return usageLine(ServiceType.LAB_TEST, {
        sourceId: report.id,
        residentId: report.residentId,
        name: `Lab Test – ${report.labTestSetting?.name || 'Lab Test'}`,
        description: `(on ${day})`,
        quantity: 1,
        price: cost,
        total: cost,
        serviceDate: day,
      })
    })
  },
}

/** Medicines and consumables issued from center inventory, at MRP. */
export const inventoryItemSource: UsageSource = {
  serviceType: ServiceType.INVENTORY_ITEM,
  async load(ctx, from, to) {
    if (!ctx.residentIds.length) return []
    const issues = (await InventoryStockTransaction.findAll({
      where: { residentId: ctx.residentIds, transactionType: 'issue', date: { [Op.between]: [from, to] } },
      include: [{ model: InventoryStockTransactionLine, as: 'lines' }],
    })) as IssueWithLines[]
    const lineIds = issues.flatMap((tx) => (tx.lines ?? []).map((l) => l.id))
    const allocations = lineIds.length
      ? await InventoryIssueAllocation.findAll({
          where: { issueLineId: lineIds },
          attributes: ['issueLineId', 'mrpAmount'],
        })
      : []
    const mrpByLine = new Map<string, number>()
    for (const a of allocations) mrpByLine.set(a.issueLineId, (mrpByLine.get(a.issueLineId) ?? 0) + Number(a.mrpAmount))

    const lines: ServiceLine[] = []
    for (const tx of issues) {
      const day = toDay(tx.date) as string
      for (const line of tx.lines ?? []) {
        const packQty = Number(line.packQuantity) > 0 ? Number(line.packQuantity) : 1
        const qty = Number(line.quantity)
        const total = roundMoney(mrpByLine.get(line.id) ?? (qty / packQty) * Number(line.mrpPrice))
        if (total <= 0) continue
        lines.push(
          usageLine(ServiceType.INVENTORY_ITEM, {
            sourceId: line.id,
            residentId: tx.residentId,
            name: line.itemName || 'Inventory Item',
            description: `${line.batchNumber ? `Batch ${line.batchNumber} ` : ''}(on ${day})`,
            quantity: qty,
            price: qty > 0 ? roundMoney(total / qty) : total,
            total,
            serviceDate: day,
          }),
        )
      }
    }
    return lines
  },
}

/** Paid event registrations: entry fee × seats. */
export const eventFeeSource: UsageSource = {
  serviceType: ServiceType.EVENT_FEE,
  async load(ctx, from, to) {
    if (!ctx.residentIds.length) return []
    const registrations = (await EventRegistration.findAll({
      where: {
        residentId: ctx.residentIds,
        isDeleted: false,
        status: { [Op.in]: [RegistrationStatus.CONFIRMED, RegistrationStatus.ATTENDED] },
        registrationDate: { [Op.between]: [from, to] },
      },
      include: [{ model: Event, as: 'event', where: { entryFee: { [Op.gt]: 0 } } }],
    })) as RegistrationWithEvent[]
    const billable = registrations.filter(
      (reg) =>
        !isDayHeld(
          pausesOf(ctx.pauses, PausableServiceType.EVENT_REGISTRATION, reg.id),
          toDay(reg.registrationDate) as string,
        ),
    )
    return billable.map((reg) => {
      const fee = Number(reg.event?.entryFee || 0)
      const seats = Number(reg.seatCount) || 1
      const day = toDay(reg.registrationDate) as string
      return usageLine(ServiceType.EVENT_FEE, {
        sourceId: reg.id,
        residentId: reg.residentId,
        // Walk-ins at events without reservations are recorded per person.
        familyMemberId: flatFamilyMemberId(ctx, reg.familyMemberId),
        name: `Event – ${reg.event?.title || 'Community Event'}`,
        description: `${seats} seat${seats > 1 ? 's' : ''} (on ${day})`,
        quantity: seats,
        price: fee,
        total: roundMoney(fee * seats),
        serviceDate: day,
      })
    })
  },
}

/** Confirmed venue bookings: venue price + add-on services. */
export const venueBookingSource: UsageSource = {
  serviceType: ServiceType.VENUE_BOOKING,
  async load(ctx, from, to) {
    if (!ctx.residentIds.length) return []
    const requests = (await EventRequest.findAll({
      where: {
        residentId: ctx.residentIds,
        isDeleted: false,
        status: EventRequestStatus.CLOSED,
        confirmedEventId: { [Op.ne]: null },
        startDate: { [Op.between]: localDayBounds(from, to) },
      },
      include: [{ model: EventVenue, as: 'venue' }],
    })) as RequestWithVenue[]
    const lines: ServiceLine[] = []
    for (const req of requests) {
      const venueCost = Number(req.venue?.price ?? 0) || 0
      const servicesCost = (Array.isArray(req.selectedServices) ? req.selectedServices : []).reduce(
        (sum, s) => sum + (Number(s.price ?? 0) || 0) * (Number((s as { quantity?: number }).quantity ?? 1) || 1),
        0,
      )
      const total = roundMoney(venueCost + servicesCost)
      if (total <= 0) continue
      const day = localDay(req.startDate) as string
      lines.push(
        usageLine(ServiceType.VENUE_BOOKING, {
          sourceId: req.id,
          residentId: req.residentId,
          name: `Venue Booking – ${req.venue?.name || 'Venue'}`,
          description: `${req.title}${req.requestNumber ? ` (#${req.requestNumber})` : ''} (on ${day})`,
          quantity: 1,
          price: total,
          total,
          serviceDate: day,
        }),
      )
    }
    return lines
  },
}

/**
 * Payable amenity bookings, at the price captured when booked: one line per booking, with the slots,
 * days or nights as the quantity. Billed in the month the booking starts (a stay is billed whole on
 * its check-in month), whether or not the resident turned up, unless it was cancelled before it started.
 */
export const amenityBookingSource: UsageSource = {
  serviceType: ServiceType.AMENITY_BOOKING,
  async load(ctx, from, to) {
    if (!ctx.residentIds.length) return []
    // Booked for the resident or one of their family members; both bill to the flat.
    const bookings = (await AmenitySlotBooking.findAll({
      where: {
        ...residentOrFamily(ctx),
        isDeleted: false,
        status: AmenityBookingStatus.BOOKED,
        chargeAmount: { [Op.gt]: 0 },
        date: { [Op.between]: [from, to] },
      },
      include: [
        {
          model: AmenitySlotConfig,
          as: 'slotConfig',
          attributes: ['id', 'durationMin', 'bookingUnit', 'checkOutMinutes'],
          required: false,
          include: [
            {
              model: PropertyAmenity,
              as: 'propertyAmenity',
              attributes: ['id'],
              required: false,
              include: [{ model: Amenity, as: 'amenity', attributes: ['name'], required: false }],
            },
          ],
        },
      ],
    })) as BookingWithAmenity[]
    const billable = bookings.filter(
      (booking) =>
        !isMomentHeld(
          pausesOf(ctx.pauses, PausableServiceType.AMENITY_BOOKING, booking.id),
          momentOn(toDay(booking.date) as string, booking.startMinutes),
        ),
    )
    return billable.map((booking) => {
      const total = roundMoney(Number(booking.chargeAmount))
      const count = Number(booking.unitCount) || 1
      const price = booking.unitPrice != null ? roundMoney(Number(booking.unitPrice)) : roundMoney(total / count)
      const day = toDay(booking.date) as string
      const lastDay = toDay(booking.endDate) ?? day
      const unit = booking.slotConfig?.bookingUnit ?? AmenityBookingUnit.SLOT
      const start = formatTimeLabel(booking.startMinutes)
      let description: string
      if (unit === AmenityBookingUnit.NIGHT) {
        const checkOut = booking.endMinutes ?? booking.slotConfig?.checkOutMinutes
        description = `${count} ${unitNoun(unit, count)} · check-in ${day} ${start} → check-out ${addDaysYmd(
          lastDay,
          1,
        )}${checkOut != null ? ` ${formatTimeLabel(checkOut)}` : ''}`
      } else if (unit === AmenityBookingUnit.FULL_DAY) {
        description = `${count} ${unitNoun(unit, count)} · ${day === lastDay ? `on ${day}` : `${day} to ${lastDay}`}`
      } else {
        const end = booking.endMinutes ?? booking.startMinutes + (booking.slotConfig?.durationMin ?? 0)
        description = `${start} – ${formatTimeLabel(end)} (on ${day})`
      }
      return usageLine(ServiceType.AMENITY_BOOKING, {
        sourceId: booking.id,
        residentId: chargeResidentId(ctx, booking.residentId, booking.familyMemberId),
        familyMemberId: flatFamilyMemberId(ctx, booking.familyMemberId),
        name: `Amenity – ${booking.slotConfig?.propertyAmenity?.amenity?.name || 'Booking'}`,
        description,
        quantity: count,
        price,
        total,
        serviceDate: day,
      })
    })
  },
}

/**
 * What tickets cost the resident: their service and material charges, a line each. A ticket without
 * charge lines is billed for the single amount staff recorded on it, if any. A ticket raised by a
 * resident who has since moved to another flat is billed there, with the flat it was raised for.
 */
export const maintenanceSource: UsageSource = {
  serviceType: ServiceType.MAINTENANCE,
  async load(ctx, from, to) {
    const ofThisFlat = {
      [Op.or]: [{ unitId: ctx.unitId }, ...(ctx.residentIds.length ? [{ residentId: ctx.residentIds }] : [])],
      status: { [Op.in]: [TicketStatus.RESOLVED, TicketStatus.CLOSED] },
    }
    const [tickets, charges] = await Promise.all([
      Ticket.findAll({ where: { ...ofThisFlat, invoiceAmount: { [Op.gt]: 0 } } }),
      TicketCharge.findAll({
        where: { isDeleted: false },
        include: [{ model: Ticket, as: 'ticket', required: true, where: ofThisFlat }],
        order: [
          ['createdAt', 'ASC'],
          ['chargeType', 'ASC'],
          ['id', 'ASC'],
        ],
      }) as Promise<(TicketCharge & { ticket: Ticket })[]>,
    ])
    const withLines = new Set(charges.map((c) => c.ticketId))

    const lines: ServiceLine[] = []
    /** A line of this ticket, unless it is billed on another flat or outside these dates. */
    const add = (
      ticket: Ticket,
      line: { sourceId: string; name: string; quantity: number; price: number; total: number },
      isAdjustment = false,
    ) => {
      if (isMovedAway(ctx, ticket.residentId, ticket.familyMemberId)) return
      const day = localDay(ticket.completedAt ?? ticket.resolvedAt ?? ticket.closedAt ?? ticket.updatedAt)
      if (!day || day < from || day > to) return
      lines.push({
        ...usageLine(ServiceType.MAINTENANCE, {
          ...line,
          residentId: chargeResidentId(ctx, ticket.residentId, ticket.familyMemberId),
          familyMemberId: flatFamilyMemberId(ctx, ticket.familyMemberId),
          description: `Ticket #${ticket.ticketNumber} (on ${day})`,
          serviceDate: day,
          fromUnitId: ticket.unitId,
        }),
        isAdjustment,
      })
    }

    for (const ticket of tickets) {
      if (withLines.has(ticket.id)) continue
      const amount = roundMoney(Number(ticket.invoiceAmount))
      const name = `Maintenance – ${ticket.title || 'Repair'}`
      add(ticket, { sourceId: ticket.id, name, quantity: 1, price: amount, total: amount })
    }
    for (const charge of charges) {
      if (charge.payer !== ServicePayer.RESIDENT || charge.status !== TicketChargeStatus.CONFIRMED) continue
      const { id, chargeType, description, quantity, unitPrice, amount, adjustsChargeId } = charge
      const label = `${CHARGE_TYPE_LABELS[chargeType]} – ${description}`
      const name = (adjustsChargeId ? `Correction: ${label}` : label).slice(0, 255)
      add(charge.ticket, { sourceId: id, name, quantity, price: unitPrice, total: amount }, !!adjustsChargeId)
    }
    return lines
  },
}

/**
 * Charges staff logged against the flat before billing. One logged for a resident follows them
 * when they move to another flat.
 */
export const miscellaneousItemSource: UsageSource = {
  serviceType: ServiceType.MISCELLANEOUS_AS_SERVICE,
  async load(ctx, from, to) {
    const items = await UnitMiscellaneousItem.findAll({
      where: {
        [Op.or]: [{ unitId: ctx.unitId }, ...(ctx.residentIds.length ? [{ residentId: ctx.residentIds }] : [])],
        isDeleted: false,
        serviceDate: { [Op.between]: [from, to] },
      },
    })
    return items
      .filter((item) => !isMovedAway(ctx, item.residentId, null))
      .map((item) => {
        const day = toDay(item.serviceDate) as string
        return usageLine(ServiceType.MISCELLANEOUS_AS_SERVICE, {
          sourceId: item.id,
          residentId: item.residentId,
          name: item.name,
          description: `${item.description ? `${item.description} ` : ''}(on ${day})`,
          quantity: Number(item.quantity),
          price: Number(item.price),
          total: roundMoney(Number(item.total)),
          serviceDate: day,
          fromUnitId: item.unitId,
        })
      })
  },
}

/**
 * Money added to a resident's petty cash. The facility holds it for them, so it is billed to the
 * flat on the day it was added; spending it (a DEDUCT) is drawn from that money and is not billed.
 */
export const residentPettyCashSource: UsageSource = {
  serviceType: ServiceType.RESIDENT_PETTY_CASH,
  async load(ctx, from, to) {
    if (!ctx.residentIds.length) return []
    const entries = await ResidentPettyCash.findAll({
      where: {
        residentId: ctx.residentIds,
        type: PettyCashType.ADD,
        isDeleted: false,
        date: { [Op.between]: [from, to] },
      },
      order: [['date', 'ASC']],
    })
    return entries
      .filter((entry) => !isMovedAway(ctx, entry.residentId, null))
      .map((entry) => {
        const day = toDay(entry.date) as string
        const amount = roundMoney(Number(entry.amount))
        return usageLine(ServiceType.RESIDENT_PETTY_CASH, {
          sourceId: entry.id,
          residentId: entry.residentId,
          name: `Resident Petty Cash – ${entry.category}`,
          description: `${entry.description} (added on ${day})`,
          quantity: 1,
          price: amount,
          total: amount,
          serviceDate: day,
        })
      })
  },
}

/**
 * A spend from the property's petty cash that was tied to a resident. It is billed on the day it
 * was spent, at the price entered for the resident (e.g. cost ₹100, billed ₹120) or, with none, at cost.
 */
export const locationPettyCashSource: UsageSource = {
  serviceType: ServiceType.LOCATION_PETTY_CASH,
  async load(ctx, from, to) {
    if (!ctx.residentIds.length) return []
    const entries = await PettyCash.findAll({
      where: {
        residentId: ctx.residentIds,
        type: PettyCashType.DEDUCT,
        isDeleted: false,
        // The entry's date is a calendar day stored as UTC midnight.
        date: { [Op.between]: [parseDay(from), new Date(parseDay(to).getTime() + 86_400_000 - 1)] },
      },
      order: [['date', 'ASC']],
    })
    return entries
      .filter((entry) => entry.residentId && !isMovedAway(ctx, entry.residentId, null))
      .map((entry) => {
        const day = toDay(entry.date) as string
        const price = roundMoney(Number(entry.priceToResident ?? entry.amount))
        return usageLine(ServiceType.LOCATION_PETTY_CASH, {
          sourceId: entry.id,
          residentId: entry.residentId as string,
          name: `Petty Cash – ${entry.category}`,
          description: `${entry.description} (on ${day})`,
          quantity: 1,
          price,
          total: price,
          serviceDate: day,
        })
      })
      .filter((line) => line.total > 0)
  },
}

/**
 * The charge entered for a resident on a vendor expense, billed on the day of the expense. The expense
 * record is the one place it is billed from: the petty cash rows a vendor expense writes carry no resident,
 * and expenses mirrored from a petty cash entry are billed through that entry instead.
 */
export const vendorExpenseSource: UsageSource = {
  serviceType: ServiceType.VENDOR_EXPENSE,
  async load(ctx, from, to) {
    if (!ctx.residentIds.length) return []
    const records = await VendorPayment.findAll({
      where: {
        residentId: ctx.residentIds,
        residentCharge: { [Op.gt]: 0 },
        sourceType: VendorPaymentSourceType.MANUAL,
        isDeleted: false,
        // The expense date is a calendar day stored as UTC midnight.
        expenseDate: { [Op.between]: [parseDay(from), new Date(parseDay(to).getTime() + 86_400_000 - 1)] },
      },
      order: [['expenseDate', 'ASC']],
    })
    return records
      .filter((record) => record.residentId && !isMovedAway(ctx, record.residentId, null))
      .map((record) => {
        const day = toDay(record.expenseDate) as string
        const charge = roundMoney(Number(record.residentCharge))
        return usageLine(ServiceType.VENDOR_EXPENSE, {
          sourceId: record.id,
          residentId: record.residentId as string,
          // Never the internal "no vendor" text on a resident's bill.
          name: isNoVendorName(record.vendorName)
            ? `Expense – ${record.categoryName}`
            : `Vendor Expense – ${record.vendorName}`,
          description: `${record.particulars} (on ${day})`,
          quantity: 1,
          price: charge,
          total: charge,
          serviceDate: day,
        })
      })
  },
}

export const USAGE_SOURCES: UsageSource[] = [
  foodOrderSource,
  additionalTaskSource,
  doctorConsultationSource,
  labTestSource,
  inventoryItemSource,
  eventFeeSource,
  venueBookingSource,
  amenityBookingSource,
  maintenanceSource,
  miscellaneousItemSource,
  residentPettyCashSource,
  locationPettyCashSource,
  vendorExpenseSource,
]
