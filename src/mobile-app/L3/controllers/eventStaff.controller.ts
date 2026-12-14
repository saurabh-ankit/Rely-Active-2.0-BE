import type { NextFunction, Request, Response } from 'express'
import { Op } from 'sequelize'
import { EventType, RegistrationStatus } from '../../../enums/event.enum.js'
import type { AuthenticatedRequest } from '../../../middlewares/authenticate.js'
import { Department, Event, EventRegistration, EventVenue, UserLocation } from '../../../models/index.js'
import { AuthorizationService } from '../../../services/authorization.service.js'
import { localDayBounds, todayDay } from '../../../utils/billing/dates.js'
import { activePropertyOf } from '../../../utils/staffLocation.util.js'
import { flowWhere } from '../../../utils/departmentFlow.util.js'

/** Department whose staff run the property's events. */
export const EVENT_DEPARTMENT_CODE = 'EVT' as const

/** Days ahead the events list covers by default (and at most). */
const DEFAULT_DAYS = 14
const MAX_DAYS = 60
/** Days back of ended events (Completed), by default and at most. */
const DEFAULT_PAST_DAYS = 30
const MAX_PAST_DAYS = 90

/** Registrations that hold seats: booked, attended or marked absent. */
const SEAT_STATUSES = [RegistrationStatus.CONFIRMED, RegistrationStatus.ATTENDED, RegistrationStatus.NO_SHOW]

/** Only Event department staff (and super admins) see the events list. */
export async function requireEventStaff(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = (req as AuthenticatedRequest).user?.id
    if (!id) {
      res.status(401).json({ success: false, message: 'Not authenticated' })
      return
    }
    const ctx = await AuthorizationService.getUserAuthorizationContext(id)
    if (ctx.isSuperAdmin) return next()
    const inEvents = await UserLocation.count({
      where: { userId: id, isDeleted: false, isActive: true },
      include: [{ model: Department, as: 'department', where: flowWhere(EVENT_DEPARTMENT_CODE), required: true }],
    })
    if (!inEvents) {
      res.status(403).json({ success: false, message: 'Only Event staff can see the events list.' })
      return
    }
    next()
  } catch (error) {
    res.status(500).json({ success: false, message: error instanceof Error ? error.message : 'Access check failed' })
  }
}

const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00`)
  d.setDate(d.getDate() + n)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

type EventRow = Event & { venue?: EventVenue | null; registrations?: EventRegistration[] }

/**
 * GET /mobile/l3/events?days=&pastDays= — the active property's events from `pastDays` back
 * (default 30, the completed ones) to `days` ahead (default 14), including ones on now.
 */
export async function listPropertyEvents(req: Request, res: Response): Promise<void> {
  try {
    const locationId = String(activePropertyOf(req as AuthenticatedRequest) || '').trim()
    if (!locationId) {
      res.status(400).json({ success: false, message: 'Choose a property first.' })
      return
    }
    const days = Math.min(Math.max(Number(req.query.days) || DEFAULT_DAYS, 1), MAX_DAYS)
    const pastRaw = req.query.pastDays === undefined ? DEFAULT_PAST_DAYS : Number(req.query.pastDays)
    const pastDays = Math.min(Math.max(Number.isFinite(pastRaw) ? pastRaw : DEFAULT_PAST_DAYS, 0), MAX_PAST_DAYS)
    const today = todayDay()
    const [rangeStart, rangeEnd] = localDayBounds(addDays(today, -pastDays), addDays(today, days - 1))

    const events = (await Event.findAll({
      where: {
        locationId,
        isDeleted: false,
        isActive: true,
        startDate: { [Op.lte]: rangeEnd },
        endDate: { [Op.gte]: rangeStart },
      },
      include: [
        { model: EventVenue, as: 'venue', attributes: ['id', 'name'], required: false },
        {
          model: EventRegistration,
          as: 'registrations',
          attributes: ['id', 'status', 'seatCount'],
          where: { isDeleted: false, status: { [Op.in]: SEAT_STATUSES } },
          required: false,
        },
      ],
      order: [['startDate', 'ASC']],
    })) as EventRow[]

    const now = Date.now()
    res.json({
      success: true,
      data: {
        locationId,
        from: addDays(today, -pastDays),
        to: addDays(today, days - 1),
        events: events.map((e) => {
          const start = new Date(e.startDate).getTime()
          const end = new Date(e.endDate).getTime()
          const regs = e.registrations ?? []
          const seats = regs.reduce((s, r) => s + (Number(r.seatCount) || 1), 0)
          return {
            id: e.id,
            title: e.title,
            description: e.description ?? null,
            eventType: e.eventType ?? EventType.REGULAR,
            frequencyType: e.frequencyType,
            status: now < start ? 'UPCOMING' : now > end ? 'CONCLUDED' : 'LIVE_NOW',
            startDate: e.startDate,
            endDate: e.endDate,
            venue: e.venue?.name ?? null,
            poster: e.poster ?? null,
            entryFee: Number(e.entryFee) || 0,
            /** No reservations: open to every residing resident. */
            openToAll: !e.allowReservation,
            capacity: e.maxCapacity ?? (Number(e.occupancy) || null),
            registrations: regs.length,
            bookedSeats: e.allowReservation ? seats : null,
          }
        }),
      },
    })
  } catch (error) {
    res.status(500).json({ success: false, message: error instanceof Error ? error.message : 'Could not load events' })
  }
}
