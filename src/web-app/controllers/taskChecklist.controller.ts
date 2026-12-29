import type { Response } from 'express'
import { TaskChecklistStatus } from '../../enums/taskChecklist.enum.js'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import { HttpError } from '../../middlewares/error/http-error.js'
import { groupEvidenceFiles } from '../../middlewares/taskEvidenceUpload.js'
import * as checklists from '../../services/taskChecklist.service.js'
import { todayYmdLocal } from '../../utils/roster.util.js'
import * as occurrences from '../../services/taskOccurrence.service.js'
import { isUserSuperAdmin } from '../../services/superAdmin.service.js'
import {
  getTaskAllocation,
  getTaskDashboard,
  type DashboardScope,
} from '../../services/taskChecklistDashboard.service.js'
import { buildTaskDashboardWorkbook } from '../../services/taskChecklistDashboardExport.service.js'
import type {
  AssignmentInput,
  CreateChecklistInput,
  AllocationQueryInput,
  DashboardQuery,
  ListOccurrencesQuery,
  SubmitOccurrenceInput,
  UpdateChecklistInput,
} from '../../validations/taskChecklist.validation.js'

function sendError(res: Response, err: unknown, logLabel: string): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ success: false, message: err.message })
    return
  }
  console.error(logLabel, err)
  res.status(500).json({ success: false, message: err instanceof Error ? err.message : 'Unknown error' })
}

const requireUserId = (req: AuthenticatedRequest): string => {
  const userId = req.user?.id
  if (!userId || req.user?.residentId) throw new HttpError(401, 'User not authenticated')
  return userId
}

const locationOf = (req: AuthenticatedRequest) => req.params.locationId as string

/** Who is asking, and which checklists and tasks of the property they may see. */
async function actorOf(req: AuthenticatedRequest): Promise<checklists.TaskActor> {
  return checklists.buildTaskActor(requireUserId(req), locationOf(req))
}

// ── Checklists ────────────────────────────────────────────────────────────────

/** GET /location/:locationId/task-checklists/scope: the departments this person can create and manage checklists for. */
export async function getScope(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await checklists.getTaskScope(await actorOf(req))
    res.status(200).json({ success: true, message: 'Task checklist scope fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'Get Task Checklist Scope Error:')
  }
}

/** GET /location/:locationId/task-checklists/checklists */
export async function listChecklists(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const actor = await actorOf(req)
    const data = await checklists.listChecklists(
      locationOf(req),
      actor,
      req.query as unknown as checklists.ListChecklistsQuery,
    )
    res.status(200).json({ success: true, message: 'Checklists fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'List Task Checklists Error:')
  }
}

/** GET /location/:locationId/task-checklists/checklists/:id */
export async function getChecklist(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await checklists.getChecklist(locationOf(req), req.params.id as string, await actorOf(req))
    res.status(200).json({ success: true, message: 'Checklist fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'Get Task Checklist Error:')
  }
}

/** POST /location/:locationId/task-checklists/checklists */
export async function createChecklist(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await checklists.createChecklists(
      req.body as CreateChecklistInput,
      locationOf(req),
      await actorOf(req),
    )
    res.status(201).json({ success: true, message: 'Checklist created successfully', data })
  } catch (err) {
    sendError(res, err, 'Create Task Checklist Error:')
  }
}

/** PUT /location/:locationId/task-checklists/checklists/:id */
export async function updateChecklist(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await checklists.updateChecklist(
      locationOf(req),
      req.params.id as string,
      req.body as UpdateChecklistInput,
      await actorOf(req),
    )
    res.status(200).json({ success: true, message: 'Checklist updated successfully', data })
  } catch (err) {
    sendError(res, err, 'Update Task Checklist Error:')
  }
}

/** PUT /location/:locationId/task-checklists/checklists/:id/status */
export async function setChecklistStatus(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await checklists.setChecklistStatus(
      locationOf(req),
      req.params.id as string,
      (req.body as { status: TaskChecklistStatus }).status,
      await actorOf(req),
    )
    res.status(200).json({ success: true, message: 'Checklist status updated successfully', data })
  } catch (err) {
    sendError(res, err, 'Set Task Checklist Status Error:')
  }
}

/** DELETE /location/:locationId/task-checklists/checklists/:id */
export async function deleteChecklist(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    await checklists.deleteChecklist(locationOf(req), req.params.id as string, await actorOf(req))
    res.status(200).json({ success: true, message: 'Checklist deleted successfully' })
  } catch (err) {
    sendError(res, err, 'Delete Task Checklist Error:')
  }
}

// ── Assignments ───────────────────────────────────────────────────────────────

/** POST /location/:locationId/task-checklists/checklists/:id/assignments */
export async function addAssignments(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await checklists.addAssignments(
      locationOf(req),
      req.params.id as string,
      (req.body as { assignments: AssignmentInput[] }).assignments,
      await actorOf(req),
    )
    res.status(201).json({ success: true, message: 'Checklist assigned successfully', data })
  } catch (err) {
    sendError(res, err, 'Add Task Assignments Error:')
  }
}

/** DELETE /location/:locationId/task-checklists/assignments/:assignmentId */
export async function removeAssignment(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    await checklists.removeAssignment(locationOf(req), req.params.assignmentId as string, await actorOf(req))
    res.status(200).json({ success: true, message: 'Assignment removed successfully' })
  } catch (err) {
    sendError(res, err, 'Remove Task Assignment Error:')
  }
}

// ── Tasks (occurrences) ───────────────────────────────────────────────────────

async function viewerOf(req: AuthenticatedRequest): Promise<occurrences.TaskViewer> {
  const actor = await actorOf(req)
  return { userId: actor.userId, seeAll: actor.seeAll, departmentIds: actor.departmentIds }
}

/** GET /location/:locationId/task-checklists/occurrences */
export async function listOccurrences(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await occurrences.listOccurrences(
      locationOf(req),
      req.query as unknown as ListOccurrencesQuery,
      await viewerOf(req),
    )
    res.status(200).json({ success: true, message: 'Tasks fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'List Task Occurrences Error:')
  }
}

/** GET /location/:locationId/task-checklists/upcoming?date=YYYY-MM-DD */
export async function listUpcoming(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await occurrences.listUpcomingForAdmin(
      locationOf(req),
      await viewerOf(req),
      req.query as unknown as { date: string; departmentId?: string },
      todayYmdLocal(),
    )
    res.status(200).json({ success: true, message: 'Upcoming tasks fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'List Upcoming Tasks Error:')
  }
}

/** GET /location/:locationId/task-checklists/upcoming/mine?date= : my own tasks of a future day. */
export async function listMyUpcoming(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const { date } = req.query as unknown as { date: string }
    const data = await occurrences.listUpcomingTasks(locationOf(req), req.user!.id, date, todayYmdLocal())
    res.status(200).json({ success: true, message: 'Upcoming tasks fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'List My Upcoming Tasks Error:')
  }
}

/** GET /location/:locationId/task-checklists/occurrences/:id */
export async function getOccurrence(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await occurrences.getOccurrence(locationOf(req), req.params.id as string, await viewerOf(req))
    res.status(200).json({ success: true, message: 'Task fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'Get Task Occurrence Error:')
  }
}

/** POST /location/:locationId/task-checklists/occurrences/:id/start */
export async function startOccurrence(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await occurrences.startOccurrence(locationOf(req), req.params.id as string, requireUserId(req))
    res.status(200).json({ success: true, message: 'Task started', data })
  } catch (err) {
    sendError(res, err, 'Start Task Occurrence Error:')
  }
}

const submit = (finalize: boolean, message: string, label: string) =>
  async function (req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const data = await occurrences.submitOccurrence(
        locationOf(req),
        req.params.id as string,
        requireUserId(req),
        req.body as SubmitOccurrenceInput,
        groupEvidenceFiles(req),
        finalize,
      )
      res.status(200).json({ success: true, message, data })
    } catch (err) {
      sendError(res, err, label)
    }
  }

/** POST /location/:locationId/task-checklists/occurrences/:id/progress (multipart) */
export const saveOccurrenceProgress = submit(false, 'Progress saved', 'Save Task Progress Error:')

/** POST /location/:locationId/task-checklists/occurrences/:id/complete (multipart) */
export const completeOccurrence = submit(true, 'Task completed', 'Complete Task Error:')

/** POST /location/:locationId/task-checklists/occurrences/:id/reopen */
export async function reopenOccurrence(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await occurrences.reopenOccurrence(
      locationOf(req),
      req.params.id as string,
      await viewerOf(req),
      (req.body as { note?: string | null }).note ?? null,
    )
    res.status(200).json({ success: true, message: 'Task reopened', data })
  } catch (err) {
    sendError(res, err, 'Reopen Task Error:')
  }
}

/** GET /location/:locationId/task-checklists/occurrences/:id/handoff-candidates */
export async function getHandoffCandidates(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await occurrences.listHandoffCandidates(locationOf(req), req.params.id as string, await viewerOf(req))
    res.status(200).json({ success: true, message: 'Handoff candidates fetched', data })
  } catch (err) {
    sendError(res, err, 'Handoff Candidates Error:')
  }
}

/** POST /location/:locationId/task-checklists/occurrences/:id/handoff { userIds | userId: null, note? } */
export async function handOffOccurrence(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const body = req.body as { userId?: string | null; userIds?: string[]; note?: string | null }
    const data = await occurrences.handOffOccurrence(locationOf(req), req.params.id as string, await viewerOf(req), {
      userId: body.userId,
      userIds: body.userIds,
      note: body.note ?? null,
    })
    res.status(200).json({
      success: true,
      message: body.userIds || body.userId ? 'Task handed off' : 'Task taken back',
      data,
    })
  } catch (err) {
    sendError(res, err, 'Hand Off Task Error:')
  }
}

// ── Dashboards ────────────────────────────────────────────────────────────────

/** What the person may see: a Super Admin (or Checklists access) everything, a department admin their department. */
function departmentScope(actor: checklists.TaskActor, locationId: string, query: DashboardQuery): DashboardScope {
  if (actor.seeAll) return { locationId, departmentIds: query.departmentId ? [query.departmentId] : null }
  if (query.departmentId && !actor.departmentIds.includes(query.departmentId)) {
    throw new HttpError(403, 'You can only see your own department')
  }
  return { locationId, departmentIds: query.departmentId ? [query.departmentId] : actor.departmentIds }
}

/** GET /location/:locationId/task-checklists/dashboard/super-admin  (?scope=ALL for every property) */
export async function getSuperAdminDashboard(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const query = req.query as unknown as DashboardQuery
    const scope: DashboardScope = {
      locationId: query.scope === 'ALL' ? null : (query.scope ?? locationOf(req)),
      departmentIds: query.departmentId ? [query.departmentId] : null,
    }
    const data = await getTaskDashboard(scope, query)
    res.status(200).json({ success: true, message: 'Task dashboard fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'Get Super Admin Task Dashboard Error:')
  }
}

/** GET /location/:locationId/task-checklists/dashboard/department */
export async function getDepartmentDashboard(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const query = req.query as unknown as DashboardQuery
    const scope = departmentScope(await actorOf(req), locationOf(req), query)
    const data = await getTaskDashboard(scope, query)
    res.status(200).json({ success: true, message: 'Department task dashboard fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'Get Department Task Dashboard Error:')
  }
}

/** GET .../dashboard/super-admin/allocation: "Staff & team allocation", paged. */
export async function getSuperAdminAllocation(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const query = req.query as unknown as AllocationQueryInput
    const scope: DashboardScope = {
      locationId: query.scope === 'ALL' ? null : (query.scope ?? locationOf(req)),
      departmentIds: query.departmentId ? [query.departmentId] : null,
    }
    const data = await getTaskAllocation(scope, query, query)
    res.status(200).json({ success: true, message: 'Task allocation fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'Get Super Admin Task Allocation Error:')
  }
}

/** GET .../dashboard/department/allocation */
export async function getDepartmentAllocation(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const query = req.query as unknown as AllocationQueryInput
    const scope = departmentScope(await actorOf(req), locationOf(req), query)
    const data = await getTaskAllocation(scope, query, query)
    res.status(200).json({ success: true, message: 'Department task allocation fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'Get Department Task Allocation Error:')
  }
}

/** GET /location/:locationId/task-checklists/dashboard/export/xlsx */
export async function exportTaskDashboard(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const query = req.query as unknown as DashboardQuery
    const actor = await actorOf(req)
    // Only a Super Admin can widen the export beyond this property
    const scope =
      query.scope && actor.seeAll && (await isUserSuperAdmin(actor.userId))
        ? {
            locationId: query.scope === 'ALL' ? null : query.scope,
            departmentIds: query.departmentId ? [query.departmentId] : null,
          }
        : departmentScope(actor, locationOf(req), query)
    const buffer = await buildTaskDashboardWorkbook(await getTaskDashboard(scope, query))
    const stamp = new Date().toISOString().slice(0, 10)
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.setHeader('Content-Disposition', `attachment; filename="task-checklist-report-${stamp}.xlsx"`)
    res.status(200).send(buffer)
  } catch (err) {
    sendError(res, err, 'Export Task Dashboard Error:')
  }
}

/** POST /location/:locationId/task-checklists/occurrences/:id/items/:itemId/review */
export async function reviewOccurrenceItem(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const input = req.body as { decision: 'APPROVE' | 'REJECT'; reason: string | null }
    const data = await occurrences.reviewOccurrenceItem(
      locationOf(req),
      req.params.id as string,
      req.params.itemId as string,
      await viewerOf(req),
      input,
    )
    res
      .status(200)
      .json({ success: true, message: input.decision === 'APPROVE' ? 'Item approved' : 'Item rejected', data })
  } catch (err) {
    sendError(res, err, 'Review Task Item Error:')
  }
}
