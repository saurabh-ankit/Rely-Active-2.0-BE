import type { Request, Response } from 'express'
import { MedicalTicketStatus } from '../../enums/medicalTicket.enum.js'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import { MedicalTicket } from '../../models/index.js'
import {
  assignMedicalTicket,
  cancelMedicalTicket,
  formatMedicalTicket,
  listMedicalAssignees,
  listMedicalTicketsForProperty,
  loadMedicalTicket,
  medicalTicketDetail,
  medicalTicketInclude,
  MedicalTicketError,
  staffActor,
  type MedicalTicketStatusFilter,
} from '../../services/medicalTicket.service.js'
import { sendMedical, sendMedicalError } from '../../utils/medicalTicketHttp.util.js'

/**
 * Web admin (Medical admins and Super admins, permission MEDICAL.EMERGENCY_TICKETS):
 * /api/v1/location/:locationId/medical-tickets. List, open, assign a doctor or nurse (by shift),
 * cancel; and the alert feed for the dashboard banner.
 */

const locationOf = (req: Request) => {
  const id = String(req.params.locationId || '').trim()
  if (!id) throw new MedicalTicketError(400, 'Choose a property first.', 'NO_PROPERTY')
  return id
}

const adminIdOf = (req: Request) => {
  const id = (req as AuthenticatedRequest).user?.id
  if (!id) throw new MedicalTicketError(401, 'Your session has expired. Please sign in again.', 'UNAUTHENTICATED')
  return id
}

/** The ticket, if it is at this property (else "not found"). */
async function ticketAtProperty(req: Request) {
  const ticket = await loadMedicalTicket(String(req.params.id))
  if (ticket.locId !== locationOf(req)) {
    throw new MedicalTicketError(404, 'This medical ticket was not found at this property.', 'NOT_FOUND')
  }
  return ticket
}

/** GET / ?status&search&page&limit */
export async function listMedicalTickets(req: Request, res: Response) {
  try {
    const q = req.query as unknown as {
      status?: MedicalTicketStatusFilter
      search?: string
      page: number
      limit: number
    }
    const result = await listMedicalTicketsForProperty({
      locId: locationOf(req),
      ...(q.status ? { status: q.status } : {}),
      ...(q.search ? { search: q.search } : {}),
      page: Number(q.page) || 1,
      limit: Number(q.limit) || 20,
    })
    return sendMedical(res, 200, 'Medical emergencies', result)
  } catch (error) {
    return sendMedicalError(res, error, 'Could not load medical emergencies. Please refresh the page.')
  }
}

/** GET /alerts: what still needs an admin (unassigned, or assigned but not seen) for the banner and sound. */
export async function getMedicalTicketAlerts(req: Request, res: Response) {
  try {
    const rows = await MedicalTicket.findAll({
      where: { locId: locationOf(req), status: [MedicalTicketStatus.OPEN, MedicalTicketStatus.ASSIGNED] },
      include: medicalTicketInclude(),
      order: [['createdAt', 'ASC']],
      limit: 20,
    })
    const tickets = rows.map((t) => formatMedicalTicket(t))
    return sendMedical(res, 200, 'Medical alerts', {
      unassigned: tickets.filter((t) => t.status === MedicalTicketStatus.OPEN),
      notSeen: tickets.filter((t) => t.status === MedicalTicketStatus.ASSIGNED),
    })
  } catch (error) {
    return sendMedicalError(res, error, 'Could not check for medical emergencies.')
  }
}

/** GET /:id (with timeline) */
export async function getMedicalTicket(req: Request, res: Response) {
  try {
    const ticket = await ticketAtProperty(req)
    return sendMedical(res, 200, 'Medical emergency', { ticket: await medicalTicketDetail(ticket) })
  } catch (error) {
    return sendMedicalError(res, error, 'Could not load this medical emergency. Please try again.')
  }
}

/** GET /:id/assignees: doctors and nurses here, on shift first. */
export async function getMedicalTicketAssignees(req: Request, res: Response) {
  try {
    const ticket = await ticketAtProperty(req)
    const assignees = await listMedicalAssignees(ticket.locId, ticket.unitId)
    return sendMedical(
      res,
      200,
      assignees.length ? 'Doctors and nurses' : 'No doctors or nurses are set up at this property yet.',
      { assignees, onShiftCount: assignees.filter((a) => a.onShift).length },
    )
  } catch (error) {
    return sendMedicalError(res, error, 'Could not load the doctors and nurses on shift. Please try again.')
  }
}

/** POST /:id/assign { assigneeUserId, confirmOffShift?, instruction? } */
export async function assignMedicalTicketHandler(req: Request, res: Response) {
  try {
    const body = req.body as { assigneeUserId: string; confirmOffShift: boolean; instruction?: string | null }
    const ticket = await assignMedicalTicket({
      ticketId: String(req.params.id),
      locId: locationOf(req),
      assigneeUserId: body.assigneeUserId,
      confirmOffShift: !!body.confirmOffShift,
      instruction: body.instruction ?? null,
      actor: await staffActor(adminIdOf(req)),
    })
    const view = formatMedicalTicket(ticket)
    return sendMedical(
      res,
      200,
      `Assigned to ${view.assignee?.name ?? 'the selected staff member'}. They have been alerted.`,
      {
        ticket: view,
      },
    )
  } catch (error) {
    return sendMedicalError(res, error, 'Could not assign the ticket. Please try again.')
  }
}

/** POST /:id/cancel { reason } */
export async function cancelMedicalTicketHandler(req: Request, res: Response) {
  try {
    const ticket = await cancelMedicalTicket({
      ticketId: String(req.params.id),
      reason: (req.body as { reason: string }).reason,
      actor: await staffActor(adminIdOf(req)),
      byResident: false,
      scope: { locId: locationOf(req) },
    })
    return sendMedical(res, 200, `Ticket ${ticket.ticketNumber} cancelled.`, { ticket: formatMedicalTicket(ticket) })
  } catch (error) {
    return sendMedicalError(res, error, 'Could not cancel the ticket. Please try again.')
  }
}
