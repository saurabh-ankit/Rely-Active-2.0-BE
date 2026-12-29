import type { Response } from 'express'
import type { AuthenticatedRequest } from '../../../middlewares/authenticate.js'
import { HttpError } from '../../../middlewares/error/http-error.js'
import { groupEvidenceFiles } from '../../../middlewares/taskEvidenceUpload.js'
import * as occurrences from '../../../services/taskOccurrence.service.js'
import { todayYmdLocal } from '../../../utils/roster.util.js'
import { activePropertyOf } from '../../../utils/staffLocation.util.js'
import type { ListOccurrencesQuery, SubmitOccurrenceInput } from '../../../validations/taskChecklist.validation.js'

function sendError(res: Response, err: unknown, logLabel: string): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ success: false, message: err.message })
    return
  }
  console.error(logLabel, err)
  res.status(500).json({ success: false, message: err instanceof Error ? err.message : 'Internal server error' })
}

/** The signed-in staff member and the property the app is on. */
async function staffContext(req: AuthenticatedRequest): Promise<{ userId: string; locationId: string }> {
  const userId = req.user?.id
  if (!userId || req.user?.residentId) throw new HttpError(401, 'Staff authentication required')
  const locationId = await activePropertyOf(req)
  if (!locationId) throw new HttpError(400, 'Select a property first')
  return { userId, locationId }
}

/** Staff only ever see the tasks that are theirs. */
const staffViewer = (userId: string): occurrences.TaskViewer => ({ userId, seeAll: false, departmentIds: [] })

/** GET /mobile/l3/task-checklists/summary */
export async function getMySummary(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const { userId, locationId } = await staffContext(req)
    const data = await occurrences.getMyTaskSummary(locationId, userId, todayYmdLocal())
    res.status(200).json({ success: true, message: 'Task summary fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'L3 Task Summary Error:')
  }
}

/** GET /mobile/l3/task-checklists/tasks?bucket=open|history */
export async function getMyTasks(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const { userId, locationId } = await staffContext(req)
    const data = await occurrences.listOccurrences(
      locationId,
      req.query as unknown as ListOccurrencesQuery,
      staffViewer(userId),
      { mineOnly: true, dateField: 'dueAt' },
    )
    res.status(200).json({ success: true, message: 'Tasks fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'L3 My Tasks Error:')
  }
}

/** GET /mobile/l3/task-checklists/upcoming?date=YYYY-MM-DD */
export async function getMyUpcomingTasks(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const { userId, locationId } = await staffContext(req)
    const data = await occurrences.listUpcomingTasks(locationId, userId, req.query.date as string, todayYmdLocal())
    res.status(200).json({ success: true, message: 'Upcoming tasks fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'L3 Upcoming Tasks Error:')
  }
}

/** GET /mobile/l3/task-checklists/tasks/:id */
export async function getMyTask(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const { userId, locationId } = await staffContext(req)
    const data = await occurrences.getOccurrence(locationId, req.params.id as string, staffViewer(userId))
    res.status(200).json({ success: true, message: 'Task fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'L3 Task Detail Error:')
  }
}

/** POST /mobile/l3/task-checklists/tasks/:id/start */
export async function startMyTask(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const { userId, locationId } = await staffContext(req)
    const data = await occurrences.startOccurrence(locationId, req.params.id as string, userId)
    res.status(200).json({ success: true, message: 'Task started', data })
  } catch (err) {
    sendError(res, err, 'L3 Start Task Error:')
  }
}

const submit = (finalize: boolean, message: string, label: string) =>
  async function (req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const { userId, locationId } = await staffContext(req)
      const data = await occurrences.submitOccurrence(
        locationId,
        req.params.id as string,
        userId,
        req.body as SubmitOccurrenceInput,
        groupEvidenceFiles(req),
        finalize,
      )
      res.status(200).json({ success: true, message, data })
    } catch (err) {
      sendError(res, err, label)
    }
  }

/** POST /mobile/l3/task-checklists/tasks/:id/progress (multipart) */
export const saveMyTaskProgress = submit(false, 'Progress saved', 'L3 Save Task Progress Error:')

/** POST /mobile/l3/task-checklists/tasks/:id/complete (multipart) */
export const completeMyTask = submit(true, 'Task completed', 'L3 Complete Task Error:')
