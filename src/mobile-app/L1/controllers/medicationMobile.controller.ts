import type { Response } from 'express'
import type { AuthenticatedRequest } from '../../../middlewares/authenticate.js'
import { listResidentMedicationDoses } from '../../../services/residentMedicationDoses.service.js'
import type { ListMyMedicationDosesQuery } from '../../../validations/residentMedicationDoses.validation.js'
import { resolveResidentContext } from './appointmentMobile.controller.js'

/**
 * GET /medical/medications?tab=current|overdue&date=YYYY-MM-DD&page=1&limit=10
 * View-only dose schedule for the signed-in resident (or family member).
 */
export async function getMyMedications(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const ctx = await resolveResidentContext(req)
    if (!ctx) {
      res.status(401).json({ success: false, message: 'Unable to resolve resident context' })
      return
    }

    const { tab, date, page, limit } = req.query as unknown as ListMyMedicationDosesQuery
    const data = await listResidentMedicationDoses({
      subject: { residentId: ctx.residentId, familyMemberId: ctx.familyMemberId },
      tab,
      date,
      page,
      limit,
    })

    res.status(200).json({ success: true, message: 'Medications retrieved successfully', data })
  } catch (err) {
    console.error('Get My Medications Error:', err)
    res.status(500).json({ success: false, message: 'Failed to fetch medications' })
  }
}
