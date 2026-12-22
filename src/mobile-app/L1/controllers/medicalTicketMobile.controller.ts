import type { Request, Response } from 'express'
import { NotificationActorType } from '../../../enums/notification.enum.js'
import type { MedicalEmergencyType, MedicalTicketRating } from '../../../enums/medicalTicket.enum.js'
import type { AuthenticatedRequest } from '../../../middlewares/authenticate.js'
import { medicalTicketFilesOf, uploadMedicalTicketFiles } from '../../../middlewares/medicalTicketUpload.js'
import { Resident, ResidentFamilyMember } from '../../../models/index.js'
import {
  cancelMedicalTicket,
  emergencyTypeOptions,
  findRecentOpenTicket,
  formatMedicalTicket,
  giveMedicalTicketFeedback,
  listMedicalTicketsForResident,
  loadMedicalTicket,
  medicalTicketDetail,
  MedicalTicketError,
  raiseMedicalTicket,
  type MedicalTicketActor,
  type MedicalTicketStatusFilter,
} from '../../../services/medicalTicket.service.js'
import { resolveHousehold } from '../../../utils/household.util.js'
import { sendMedical, sendMedicalError } from '../../../utils/medicalTicketHttp.util.js'

/**
 * Resident app (L1): raise a medical emergency, follow it, cancel it before help starts, and rate the
 * help once it is closed. A family member or guardian acts for the flat's household.
 */

function householdOf(req: Request) {
  const household = resolveHousehold(req as AuthenticatedRequest)
  if (!household) throw new MedicalTicketError(401, 'Please sign in again to continue.', 'UNAUTHENTICATED')
  return household
}

const fullName = (p?: { firstName?: string | null; lastName?: string | null } | null) =>
  p ? `${p.firstName ?? ''} ${p.lastName ?? ''}`.trim() : ''

async function residentActor(req: Request): Promise<MedicalTicketActor> {
  const r = req as AuthenticatedRequest
  const { residentId, familyMemberId } = householdOf(req)
  let name = ''
  if (r.user?.guardianName) name = `${r.user.guardianName} (guardian)`
  else if (familyMemberId)
    name = fullName(await ResidentFamilyMember.findByPk(familyMemberId, { attributes: ['firstName', 'lastName'] }))
  else name = fullName(await Resident.findByPk(residentId, { attributes: ['firstName', 'lastName'] }))
  return {
    userId: familyMemberId || residentId,
    name: name || 'Resident',
    type: familyMemberId ? NotificationActorType.FAMILY_MEMBER : NotificationActorType.RESIDENT,
    residentId,
    familyMemberId,
  }
}

/** The ticket, if it belongs to this household (else "not found"). */
async function ownTicket(req: Request) {
  const { residentId } = householdOf(req)
  const ticket = await loadMedicalTicket(String(req.params.id))
  if (ticket.residentId !== residentId) {
    throw new MedicalTicketError(404, 'This medical ticket was not found. It may have been removed.', 'NOT_FOUND')
  }
  return ticket
}

/** GET /medical-tickets/emergency-types */
export function getEmergencyTypes(_req: Request, res: Response) {
  return sendMedical(res, 200, 'Emergency types', { types: emergencyTypeOptions() })
}

/** GET /medical-tickets?status=ACTIVE|CLOSED|CANCELLED|ALL */
export async function listMyMedicalTickets(req: Request, res: Response) {
  try {
    const { residentId } = householdOf(req)
    const status =
      typeof req.query.status === 'string' ? (req.query.status.toUpperCase() as MedicalTicketStatusFilter) : undefined
    const tickets = await listMedicalTicketsForResident(residentId, status)
    return sendMedical(res, 200, 'Medical requests', { tickets })
  } catch (error) {
    return sendMedicalError(res, error, 'Could not load your medical requests. Please pull to refresh.')
  }
}

/** POST /medical-tickets (multipart: description?, photos[≤3]?, audio?, emergencyType?, familyMemberId?); at least one of the first three. */
export async function raiseMyMedicalTicket(req: Request, res: Response) {
  try {
    const household = householdOf(req)
    const body = req.body as {
      emergencyType: MedicalEmergencyType
      description: string | null
      familyMemberId?: string | null
    }
    // A family member's own login (or a guardian acting for one) is always for that person.
    const familyMemberId = household.familyMemberId || body.familyMemberId || null

    // Any one is enough: a message, a voice note or a photo.
    const files = medicalTicketFilesOf(req)
    if (!body.description && files.photos.length === 0 && !files.audio) {
      throw new MedicalTicketError(
        400,
        'Tell us what is happening: type a message, record a voice note or add a photo.',
        'EMPTY_REQUEST',
      )
    }

    // Double tap or retry: hand back the request that is already open.
    const recent = await findRecentOpenTicket(household.residentId, familyMemberId)
    if (recent) {
      const ticket = await loadMedicalTicket(recent.id)
      return res.status(200).json({
        success: true,
        code: 'ALREADY_OPEN',
        message: `Your request ${ticket.ticketNumber} is already with the medical team. Help is on the way.`,
        data: { ticket: formatMedicalTicket(ticket) },
      })
    }

    // Attachments help but must never stop the alert: a failed upload is skipped.
    const uploaded = await uploadMedicalTicketFiles(files, '', { skipFailures: true })

    const actor = await residentActor(req)
    const ticket = await raiseMedicalTicket({
      residentId: household.residentId,
      familyMemberId,
      emergencyType: body.emergencyType,
      description: body.description,
      attachments: uploaded.photos.length || uploaded.audio ? { photos: uploaded.photos, audio: uploaded.audio } : null,
      raisedByName: actor.name,
      actor,
    })
    const { skipped } = uploaded
    return sendMedical(
      res,
      201,
      `Help request ${ticket.ticketNumber} sent. The medical team has been alerted.${skipped ? ' Some attachments could not be uploaded.' : ''}`,
      { ticket: formatMedicalTicket(ticket) },
    )
  } catch (error) {
    return sendMedicalError(
      res,
      error,
      'Could not send your emergency request. Please try again, or call the front desk right away.',
    )
  }
}

/** GET /medical-tickets/:id (with timeline) */
export async function getMyMedicalTicket(req: Request, res: Response) {
  try {
    const ticket = await ownTicket(req)
    return sendMedical(res, 200, 'Medical request', { ticket: await medicalTicketDetail(ticket) })
  } catch (error) {
    return sendMedicalError(res, error, 'Could not load this medical request. Please try again.')
  }
}

/** POST /medical-tickets/:id/cancel { reason? } */
export async function cancelMyMedicalTicket(req: Request, res: Response) {
  try {
    const { residentId } = householdOf(req)
    const ticket = await cancelMedicalTicket({
      ticketId: String(req.params.id),
      reason: (req.body as { reason: string | null }).reason,
      actor: await residentActor(req),
      byResident: true,
      scope: { residentId },
    })
    return sendMedical(res, 200, `Request ${ticket.ticketNumber} cancelled.`, { ticket: formatMedicalTicket(ticket) })
  } catch (error) {
    return sendMedicalError(res, error, 'Could not cancel the request. Please try again.')
  }
}

/** POST /medical-tickets/:id/feedback { rating, comment? } */
export async function giveMyMedicalTicketFeedback(req: Request, res: Response) {
  try {
    const { residentId } = householdOf(req)
    const body = req.body as { rating: MedicalTicketRating; comment: string | null }
    const ticket = await giveMedicalTicketFeedback({
      ticketId: String(req.params.id),
      residentId,
      rating: body.rating,
      comment: body.comment,
      actor: await residentActor(req),
    })
    return sendMedical(res, 200, 'Thank you for your feedback.', { ticket: formatMedicalTicket(ticket) })
  } catch (error) {
    return sendMedicalError(res, error, 'Could not save your feedback. Please try again.')
  }
}
