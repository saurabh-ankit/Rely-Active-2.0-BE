import type { Response } from 'express'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import { HttpError } from '../../middlewares/error/http-error.js'
import { listSubjectHandoffNotes } from '../../services/residentHandoffNote.service.js'
import { familyMemberOf } from '../../utils/clinicalSubject.util.js'
import type { ListResidentHandoffNotesQuery } from '../../validations/residentHandoffNote.validation.js'

/**
 * GET /residents/:residentId/handoff-notes?date=YYYY-MM-DD&page=&limit=
 * The nurses' handoff notes about this person (read only), newest first; `date` = written that day.
 */
export async function getResidentHandoffNotes(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const residentId = String(req.params.residentId || '').trim()
    const { date, page, limit } = req.query as unknown as ListResidentHandoffNotesQuery
    const data = await listSubjectHandoffNotes({
      residentId,
      familyMemberId: familyMemberOf(res),
      viewerId: null,
      date,
      page,
      limit,
    })
    res.status(200).json({ success: true, message: 'Handoff notes fetched successfully', data })
  } catch (err) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ success: false, message: err.message })
      return
    }
    console.error('getResidentHandoffNotes', err)
    res.status(500).json({ success: false, message: 'Handoff notes could not be loaded. Please try again.' })
  }
}
