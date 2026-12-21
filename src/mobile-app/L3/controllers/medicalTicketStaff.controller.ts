import type { Request, Response } from 'express'
import { MedicalTicketStatus } from '../../../enums/medicalTicket.enum.js'
import type { AuthenticatedRequest } from '../../../middlewares/authenticate.js'
import {
  acknowledgeMedicalTicket,
  closeMedicalTicket,
  formatMedicalTicket,
  listMedicalTicketsForAssignee,
  loadMedicalTicket,
  medicalTicketDetail,
  MedicalTicketError,
  staffActor,
  startMedicalTicket,
} from '../../../services/medicalTicket.service.js'
import { medicalTicketFilesOf, uploadMedicalTicketFiles } from '../../../middlewares/medicalTicketUpload.js'
import { activePropertyOf } from '../../../utils/staffLocation.util.js'
import { sendMedical, sendMedicalError } from '../../../utils/medicalTicketHttp.util.js'

/**
 * Doctors and nurses in the staff app (L3): the medical emergencies assigned to them. Opening one
 * marks it seen; then Start attending, then Close with notes (the resident is asked for feedback).
 */

function staffIdOf(req: Request): string {
  const r = req as AuthenticatedRequest
  if (!r.user?.id || r.user.residentId) {
    throw new MedicalTicketError(401, 'Please sign in to the staff app again.', 'UNAUTHENTICATED')
  }
  return r.user.id
}

/** GET /medical-tickets → { active, recent } (recent = closed or cancelled in the last 7 days) */
export async function listMyAssignedMedicalTickets(req: Request, res: Response) {
  try {
    const userId = staffIdOf(req)
    const locId = activePropertyOf(req as AuthenticatedRequest)
    const lists = await listMedicalTicketsForAssignee(userId, locId)
    return sendMedical(res, 200, 'Medical emergencies', lists)
  } catch (error) {
    return sendMedicalError(res, error, 'Could not load your medical emergencies. Please pull to refresh.')
  }
}

/** GET /medical-tickets/:id (only the assignee) */
export async function getAssignedMedicalTicket(req: Request, res: Response) {
  try {
    const userId = staffIdOf(req)
    const ticket = await loadMedicalTicket(String(req.params.id))
    if (ticket.assignedToUserId !== userId) {
      throw new MedicalTicketError(
        403,
        'This medical ticket is not assigned to you. It may have been reassigned to someone else.',
        'NOT_ASSIGNEE',
      )
    }
    return sendMedical(res, 200, 'Medical emergency', { ticket: await medicalTicketDetail(ticket) })
  } catch (error) {
    return sendMedicalError(res, error, 'Could not load this medical emergency. Please try again.')
  }
}

/** POST /medical-tickets/:id/acknowledge (opening it: "seen") */
export async function acknowledgeAssignedMedicalTicket(req: Request, res: Response) {
  try {
    const actor = await staffActor(staffIdOf(req))
    const ticket = await acknowledgeMedicalTicket(String(req.params.id), actor)
    return sendMedical(res, 200, 'Marked as seen. The resident has been told you are on the way.', {
      ticket: formatMedicalTicket(ticket),
    })
  } catch (error) {
    return sendMedicalError(res, error, 'Could not mark the ticket as seen. Please try again.')
  }
}

/** POST /medical-tickets/:id/start */
export async function startAssignedMedicalTicket(req: Request, res: Response) {
  try {
    const actor = await staffActor(staffIdOf(req))
    const ticket = await startMedicalTicket(String(req.params.id), actor)
    return sendMedical(res, 200, 'Started attending. Close the ticket with notes when you are done.', {
      ticket: formatMedicalTicket(ticket),
    })
  } catch (error) {
    return sendMedicalError(res, error, 'Could not start the ticket. Please try again.')
  }
}

/** POST /medical-tickets/:id/close { notes } */
export async function closeAssignedMedicalTicket(req: Request, res: Response) {
  try {
    const actor = await staffActor(staffIdOf(req))
    const notes = (req.body as { notes: string | null }).notes
    const files = medicalTicketFilesOf(req)
    const hasFiles = files.photos.length > 0 || Boolean(files.audio)
    if (!hasFiles && !notes) {
      throw new MedicalTicketError(
        400,
        'Add notes on the care given, a voice note or a photo before closing the ticket.',
        'EMPTY_NOTES',
      )
    }
    if (!hasFiles && notes && notes.length < 5) {
      throw new MedicalTicketError(400, 'Notes must be at least 5 characters.', 'NOTES_TOO_SHORT')
    }
    // Check the ticket can be closed by them before uploading anything
    const current = await loadMedicalTicket(String(req.params.id))
    if (current.assignedToUserId !== actor.userId) {
      throw new MedicalTicketError(
        403,
        'This medical ticket is not assigned to you. It may have been reassigned to someone else.',
        'NOT_ASSIGNEE',
      )
    }
    if (current.status !== MedicalTicketStatus.IN_PROGRESS) {
      throw new MedicalTicketError(
        409,
        current.status === MedicalTicketStatus.CLOSED || current.status === MedicalTicketStatus.CANCELLED
          ? 'This ticket is already finished.'
          : 'Tap "Start attending" before closing the ticket.',
        'NOT_STARTED',
      )
    }
    const uploaded = hasFiles
      ? await uploadMedicalTicketFiles(files, 'resolution', { skipFailures: false })
      : { photos: [], audio: null }
    const ticket = await closeMedicalTicket(
      String(req.params.id),
      { notes, photos: uploaded.photos, audio: uploaded.audio },
      actor,
    )
    return sendMedical(res, 200, 'Ticket closed. The resident has been asked for feedback.', {
      ticket: formatMedicalTicket(ticket),
    })
  } catch (error) {
    return sendMedicalError(res, error, 'Could not close the ticket. Please try again.')
  }
}
