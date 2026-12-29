import type { Response } from 'express'
import type { AuthenticatedRequest } from '../../../middlewares/authenticate.js'
import { HttpError } from '../../../middlewares/error/http-error.js'
import { Resident } from '../../../models/index.js'
import {
  listCareTeamHandoffNotes,
  listResidentHandoffNotes,
  resolveHandoffShift,
  saveResidentHandoffNote,
  type HandoffShiftWindow,
} from '../../../services/residentHandoffNote.service.js'
import { familyMemberOf } from '../../../utils/clinicalSubject.util.js'
import { businessClock } from '../../../utils/roster.util.js'
import { activePropertyOf } from '../../../utils/staffLocation.util.js'
import { resolveResidentCareRole } from '../../../utils/residentCareRole.util.js'
import type {
  ListResidentHandoffNotesQuery,
  SaveResidentHandoffNoteInput,
} from '../../../validations/residentHandoffNote.validation.js'
import { assertDoctorClinicalAccess } from './doctorClinical.controller.js'
import { getEmployeeActiveShifts, getStaffCareTeamSubjects } from './medical.controller.js'

function sendError(res: Response, err: unknown, logLabel: string): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ success: false, message: err.message })
    return
  }
  console.error(logLabel, err)
  res.status(500).json({ success: false, message: 'Something went wrong with the handoff note. Please try again.' })
}

/**
 * Whether the caller writes handoffs here (a nurse at the resident's property), and the shift they
 * would write for: one running now, or one that ended less than an hour ago.
 */
async function handoffContext(
  userId: string,
  residentId: string,
): Promise<{ isNurse: boolean; shift: HandoffShiftWindow | null }> {
  const resident = await Resident.findByPk(residentId, { attributes: ['id', 'locId'] })
  if (!resident) throw new HttpError(404, 'Resident not found')
  if (!resident.locId) return { isNurse: false, shift: null }

  const isNurse = (await resolveResidentCareRole(userId, resident.locId)) === 'NURSE'
  if (!isNurse) return { isNurse, shift: null }

  const shift = await resolveHandoffShift((dateStr) => getEmployeeActiveShifts(userId, dateStr, resident.locId))
  return { isNurse, shift }
}

/**
 * GET /nurse/residents/:residentId/handoff-notes?page=&limit=
 * The caller's handoff note for the current shift, and the previous handoff notes, newest first.
 */
export async function getNurseResidentHandoffNotes(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const residentId = String(req.params.residentId || '').trim()
    const userId = req.user?.id
    if (!userId) throw new HttpError(401, 'Unauthorized')

    const access = await assertDoctorClinicalAccess(req, residentId, familyMemberOf(res))
    if (!access.ok) {
      res.status(access.status).json({ success: false, message: access.message })
      return
    }

    const { isNurse, shift } = await handoffContext(userId, residentId)
    const { date, page, limit } = req.query as unknown as ListResidentHandoffNotesQuery
    const data = await listResidentHandoffNotes({
      residentId,
      familyMemberId: familyMemberOf(res),
      viewerId: userId,
      shift,
      canWrite: isNurse,
      date,
      page,
      limit,
    })
    if (!isNurse) data.message = null
    res.status(200).json({ success: true, message: 'Handoff notes fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'getNurseResidentHandoffNotes')
  }
}

/**
 * POST /nurse/residents/:residentId/handoff-notes (multipart: note, photos[], voiceNote, removePhotoIds, removeVoiceNote)
 * Writes the caller's handoff note for their current shift, or updates it if they already wrote one.
 * Open during the shift and for an hour after it ends.
 */
export async function saveNurseResidentHandoffNote(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const residentId = String(req.params.residentId || '').trim()
    const userId = req.user?.id
    if (!userId) throw new HttpError(401, 'Unauthorized')

    const access = await assertDoctorClinicalAccess(req, residentId, familyMemberOf(res))
    if (!access.ok) {
      res.status(access.status).json({ success: false, message: access.message })
      return
    }

    const { isNurse, shift } = await handoffContext(userId, residentId)
    if (!isNurse) throw new HttpError(403, 'Only nurses can write handoff notes.')

    const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined
    const photos = files?.photos ?? []
    const voiceNotes = files?.voiceNote ?? []
    if (photos.some((file) => !file.mimetype.startsWith('image/'))) {
      throw new HttpError(400, 'Photos must be images (JPG or PNG).')
    }
    if (voiceNotes.some((file) => !file.mimetype.startsWith('audio/') && file.mimetype !== 'video/webm')) {
      throw new HttpError(400, 'The voice note must be an audio recording.')
    }

    const { created, note } = await saveResidentHandoffNote({
      residentId,
      familyMemberId: familyMemberOf(res),
      authorUserId: userId,
      shift,
      input: req.body as SaveResidentHandoffNoteInput,
      files: { photos, voiceNotes },
    })
    res.status(created ? 201 : 200).json({
      success: true,
      message: created ? 'Handoff note saved' : 'Handoff note updated',
      data: note,
    })
  } catch (err) {
    sendError(res, err, 'saveNurseResidentHandoffNote')
  }
}

/**
 * GET /nurse/handoff-notes?date=YYYY-MM-DD&page=&limit=
 * Handoff notes written that day (default today) about anyone on the caller's care team, newest first.
 */
export async function getNurseCareTeamHandoffNotes(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = req.user?.id
    if (!userId) throw new HttpError(401, 'Unauthorized')
    const { date, page, limit } = req.query as unknown as ListResidentHandoffNotesQuery
    const subjects = await getStaffCareTeamSubjects(userId, undefined, activePropertyOf(req))
    const data = await listCareTeamHandoffNotes({
      subjects,
      viewerId: userId,
      date: date || businessClock().ymd,
      page,
      limit,
    })
    res.status(200).json({ success: true, message: 'Handoff notes fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'getNurseCareTeamHandoffNotes')
  }
}
