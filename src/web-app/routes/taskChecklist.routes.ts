import { Router } from 'express'
import { authenticate } from '../../middlewares/authenticate.js'
import { authorizeResource } from '../../middlewares/authorizeResource.js'
import { requireSuperAdmin } from '../../middlewares/requireSuperAdmin.js'
import { handleTaskEvidenceUpload } from '../../middlewares/taskEvidenceUpload.js'
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate/index.js'
import {
  addAssignmentsSchema,
  adminUpcomingQuerySchema,
  createChecklistSchema,
  allocationQuerySchema,
  dashboardQuerySchema,
  listChecklistsQuerySchema,
  handOffOccurrenceSchema,
  listOccurrencesQuerySchema,
  reopenOccurrenceSchema,
  reviewItemSchema,
  taskItemReviewParamsSchema,
  setChecklistStatusSchema,
  submitOccurrenceSchema,
  taskAssignmentParamsSchema,
  taskChecklistLocationParamsSchema,
  taskChecklistParamsSchema,
  upcomingTasksQuerySchema,
  taskOccurrenceParamsSchema,
  updateChecklistSchema,
} from '../../validations/taskChecklist.validation.js'
import {
  addAssignments,
  completeOccurrence,
  createChecklist,
  deleteChecklist,
  exportTaskDashboard,
  getDepartmentAllocation,
  getDepartmentDashboard,
  getScope,
  getSuperAdminAllocation,
  getSuperAdminDashboard,
  getChecklist,
  getHandoffCandidates,
  getOccurrence,
  handOffOccurrence,
  listChecklists,
  listMyUpcoming,
  listOccurrences,
  listUpcoming,
  removeAssignment,
  reopenOccurrence,
  reviewOccurrenceItem,
  saveOccurrenceProgress,
  setChecklistStatus,
  startOccurrence,
  updateChecklist,
} from '../controllers/taskChecklist.controller.js'

const CHECKLISTS = 'TASK_CHECKLIST.CHECKLISTS' as const
const MY_TASKS = 'TASK_CHECKLIST.MY_TASKS' as const
const DASHBOARD = 'TASK_CHECKLIST.DASHBOARD' as const

const router = Router({ mergeParams: true })

router.use(authenticate)
router.use(validateParams(taskChecklistLocationParamsSchema))

// ── Checklists ────────────────────────────────────────────────────────────────
// Department admins (Task dashboard access) see and pass on their own department's checklists;
// the service limits them to it.
router.get('/scope', authorizeResource([CHECKLISTS, DASHBOARD], 'view'), getScope)
router.get(
  '/checklists',
  authorizeResource([CHECKLISTS, DASHBOARD], 'view'),
  validateQuery(listChecklistsQuerySchema),
  listChecklists,
)
router.post(
  '/checklists',
  authorizeResource(CHECKLISTS, 'create'),
  validateBody(createChecklistSchema),
  createChecklist,
)
router.get(
  '/checklists/:id',
  authorizeResource([CHECKLISTS, DASHBOARD], 'view'),
  validateParams(taskChecklistParamsSchema),
  getChecklist,
)
router.put(
  '/checklists/:id',
  authorizeResource(CHECKLISTS, 'update'),
  validateParams(taskChecklistParamsSchema),
  validateBody(updateChecklistSchema),
  updateChecklist,
)
router.put(
  '/checklists/:id/status',
  authorizeResource(CHECKLISTS, 'update'),
  validateParams(taskChecklistParamsSchema),
  validateBody(setChecklistStatusSchema),
  setChecklistStatus,
)
router.delete(
  '/checklists/:id',
  authorizeResource(CHECKLISTS, 'delete'),
  validateParams(taskChecklistParamsSchema),
  deleteChecklist,
)
router.post(
  '/checklists/:id/assignments',
  authorizeResource([CHECKLISTS, DASHBOARD], 'update'),
  validateParams(taskChecklistParamsSchema),
  validateBody(addAssignmentsSchema),
  addAssignments,
)
router.delete(
  '/assignments/:assignmentId',
  authorizeResource([CHECKLISTS, DASHBOARD], 'update'),
  validateParams(taskAssignmentParamsSchema),
  removeAssignment,
)

// ── Tasks ─────────────────────────────────────────────────────────────────────
const TASK_READERS = [MY_TASKS, DASHBOARD, CHECKLISTS] as const

router.get(
  '/occurrences',
  authorizeResource(TASK_READERS, 'view'),
  validateQuery(listOccurrencesQuerySchema),
  listOccurrences,
)
router.get(
  '/upcoming',
  authorizeResource([DASHBOARD, CHECKLISTS], 'view'),
  validateQuery(adminUpcomingQuerySchema),
  listUpcoming,
)
router.get(
  '/upcoming/mine',
  authorizeResource(MY_TASKS, 'view'),
  validateQuery(upcomingTasksQuerySchema),
  listMyUpcoming,
)
router.get(
  '/occurrences/:id',
  authorizeResource(TASK_READERS, 'view'),
  validateParams(taskOccurrenceParamsSchema),
  getOccurrence,
)
router.post(
  '/occurrences/:id/start',
  authorizeResource(MY_TASKS, 'update'),
  validateParams(taskOccurrenceParamsSchema),
  startOccurrence,
)
router.post(
  '/occurrences/:id/progress',
  authorizeResource(MY_TASKS, 'update'),
  validateParams(taskOccurrenceParamsSchema),
  handleTaskEvidenceUpload,
  validateBody(submitOccurrenceSchema),
  saveOccurrenceProgress,
)
router.post(
  '/occurrences/:id/complete',
  authorizeResource(MY_TASKS, 'update'),
  validateParams(taskOccurrenceParamsSchema),
  handleTaskEvidenceUpload,
  validateBody(submitOccurrenceSchema),
  completeOccurrence,
)
router.post(
  '/occurrences/:id/reopen',
  authorizeResource([CHECKLISTS, DASHBOARD], 'update'),
  validateParams(taskOccurrenceParamsSchema),
  validateBody(reopenOccurrenceSchema),
  reopenOccurrence,
)
router.post(
  '/occurrences/:id/items/:itemId/review',
  // Who may review a given item is decided by the service: the doer's reporting admin
  authorizeResource(TASK_READERS, 'view'),
  validateParams(taskItemReviewParamsSchema),
  validateBody(reviewItemSchema),
  reviewOccurrenceItem,
)
router.get(
  '/occurrences/:id/handoff-candidates',
  authorizeResource(TASK_READERS, 'view'),
  validateParams(taskOccurrenceParamsSchema),
  getHandoffCandidates,
)
router.post(
  '/occurrences/:id/handoff',
  authorizeResource(TASK_READERS, 'update'),
  validateParams(taskOccurrenceParamsSchema),
  validateBody(handOffOccurrenceSchema),
  handOffOccurrence,
)

// ── Dashboards ────────────────────────────────────────────────────────────────
router.get('/dashboard/super-admin', requireSuperAdmin, validateQuery(dashboardQuerySchema), getSuperAdminDashboard)
router.get(
  '/dashboard/super-admin/allocation',
  requireSuperAdmin,
  validateQuery(allocationQuerySchema),
  getSuperAdminAllocation,
)
router.get(
  '/dashboard/department/allocation',
  authorizeResource([DASHBOARD, CHECKLISTS], 'view'),
  validateQuery(allocationQuerySchema),
  getDepartmentAllocation,
)
router.get(
  '/dashboard/department',
  authorizeResource([DASHBOARD, CHECKLISTS], 'view'),
  validateQuery(dashboardQuerySchema),
  getDepartmentDashboard,
)
router.get(
  '/dashboard/export/xlsx',
  authorizeResource([DASHBOARD, CHECKLISTS], 'view'),
  validateQuery(dashboardQuerySchema),
  exportTaskDashboard,
)

export default router
