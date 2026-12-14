import type { Response } from 'express'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import { addDaysYmd, listStaffDuties } from '../../utils/staffAvailability.util.js'

const YMD = /^\d{4}-\d{2}-\d{2}$/

/**
 * GET /location/:locationId/shift-roster/employees/:employeeId/busy-elsewhere?from&to
 * When this employee is on duty at other properties, as times only (no property or shift names),
 * so this property's admin can plan around them without seeing another property's roster.
 */
export async function getEmployeeBusyElsewhere(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const locationId = String(req.params.locationId)
    const employeeId = String(req.params.employeeId)
    const today = new Date().toISOString().slice(0, 10)
    const from = typeof req.query.from === 'string' && YMD.test(req.query.from) ? req.query.from : today
    const to = typeof req.query.to === 'string' && YMD.test(req.query.to) ? req.query.to : addDaysYmd(from, 30)
    if (to < from || addDaysYmd(from, 92) < to) {
      res.status(400).json({ success: false, message: 'Use a range of up to 92 days' })
      return
    }
    const duties = await listStaffDuties(employeeId, from, to)
    const hhmm = (d: Date) => d.toISOString().slice(11, 16)
    res.status(200).json({
      success: true,
      data: duties
        .filter((d) => d.locationId !== locationId)
        .map((d) => ({ date: d.start.toISOString().slice(0, 10), start: hhmm(d.start), end: hhmm(d.end) })),
    })
  } catch (err) {
    res
      .status(500)
      .json({ success: false, message: err instanceof Error ? err.message : 'Failed to load availability' })
  }
}
