import { z } from 'zod'
import {
  TaskAssignmentTarget,
  TaskCompletionMode,
  TaskItemStatus,
  TaskOccurrenceStatus,
  TaskScheduleType,
} from '../enums/taskChecklist.enum.js'
import { isValidHHmm, validateSchedule } from '../utils/taskSchedule.util.js'

const uuid = (label: string) => z.string().uuid(`Valid ${label} is required`)

const ymd = (label: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, `${label} must be a date (YYYY-MM-DD)`)

const hhmm = z.string().refine(isValidHHmm, 'Time must be HH:mm (24-hour)')

const optionalText = (max: number, label: string) =>
  z
    .union([z.string(), z.null()])
    .optional()
    .transform((value) => (typeof value === 'string' ? value.trim() || null : (value ?? null)))
    .refine((value) => value == null || value.length <= max, `${label} cannot exceed ${max} characters`)

/** A multipart field arrives as a string: read JSON from it, or pass an already-parsed value on. */
const looseJson = (value: unknown): unknown => {
  if (typeof value !== 'string') return value
  const trimmed = value.trim()
  if (!trimmed) return undefined
  try {
    return JSON.parse(trimmed)
  } catch {
    return value
  }
}

// ── Params ────────────────────────────────────────────────────────────────────

export const taskChecklistLocationParamsSchema = z.object({
  locationId: uuid('locationId'),
})

export const taskChecklistParamsSchema = taskChecklistLocationParamsSchema.extend({
  id: uuid('checklist id'),
})

export const taskAssignmentParamsSchema = taskChecklistLocationParamsSchema.extend({
  assignmentId: uuid('assignment id'),
})

/** Staff app: the property comes from the app, not the path. */
export const taskOccurrenceIdParamSchema = z.object({ id: uuid('task id') })

export const taskOccurrenceParamsSchema = taskChecklistLocationParamsSchema.extend({
  id: uuid('task id'),
})

// ── Checklist ─────────────────────────────────────────────────────────────────

export const scheduleConfigSchema = z.object({
  times: z.array(hhmm).max(24).optional(),
  dueAfterMinutes: z.number().int().min(1).max(1440).optional(),
  time: hhmm.optional(),
  dueTime: hhmm.optional(),
  windowDays: z.number().int().min(1).max(366).optional(),
  daysOfWeek: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  dayOfMonth: z.union([z.number().int().min(1).max(31), z.literal('LAST')]).optional(),
  monthInQuarter: z.number().int().min(1).max(3).optional(),
  month: z.number().int().min(1).max(12).optional(),
})

export const checklistItemInputSchema = z.object({
  /** The item's id when editing a checklist; new items have none. */
  id: uuid('item id').optional(),
  title: z.string().trim().min(1, 'Item title is required').max(300, 'Item title cannot exceed 300 characters'),
  description: optionalText(2000, 'Item description'),
  isMandatory: z.boolean().default(true),
  requiresEvidence: z.boolean().default(false),
  targetCount: z.number().int().min(1, 'Target must be at least 1').max(100000).nullable().optional(),
  unitLabel: optionalText(50, 'Unit'),
})

const userTarget = (targetType: TaskAssignmentTarget.ADMIN | TaskAssignmentTarget.USER) =>
  z.object({
    targetType: z.literal(targetType),
    userId: uuid('user'),
    completionMode: z.enum(TaskCompletionMode).default(TaskCompletionMode.EACH),
  })

export const assignmentInputSchema = z.discriminatedUnion('targetType', [
  z.object({
    targetType: z.literal(TaskAssignmentTarget.DEPARTMENT),
    departmentId: uuid('department'),
    completionMode: z.enum(TaskCompletionMode).default(TaskCompletionMode.EACH),
  }),
  userTarget(TaskAssignmentTarget.ADMIN),
  z.object({
    targetType: z.literal(TaskAssignmentTarget.TEAM),
    managerUserId: uuid('admin'),
    completionMode: z.enum(TaskCompletionMode).default(TaskCompletionMode.EACH),
  }),
  userTarget(TaskAssignmentTarget.USER),
])

const CHECKLIST_STATUSES = ['DRAFT', 'ACTIVE', 'PAUSED', 'ARCHIVED'] as const

const checklistFields = {
  title: z.string().trim().min(1, 'Title is required').max(200, 'Title cannot exceed 200 characters'),
  description: optionalText(5000, 'Description'),
  departmentId: z.union([uuid('department'), z.null()]).optional(),
  /** The departments it belongs to (replaces `departmentId` when given). */
  departmentIds: z.array(uuid('department')).max(50).optional(),
  scheduleType: z.enum(TaskScheduleType),
  scheduleConfig: scheduleConfigSchema.default({}),
  startDate: ymd('Start date'),
  endDate: z.union([ymd('End date'), z.null()]).optional(),
  reminderMinutesBefore: z.number().int().min(0).max(1440).default(60),
  status: z.enum(['DRAFT', 'ACTIVE']).default('ACTIVE'),
}

type ChecklistRefineShape = {
  scheduleType: TaskScheduleType
  scheduleConfig: z.infer<typeof scheduleConfigSchema>
  startDate: string
  endDate?: string | null | undefined
  items?: z.infer<typeof checklistItemInputSchema>[] | undefined
}

const refineChecklist = (value: ChecklistRefineShape, ctx: z.RefinementCtx) => {
  const problem = validateSchedule(value.scheduleType, value.scheduleConfig)
  if (problem) ctx.addIssue({ code: 'custom', path: ['scheduleConfig'], message: problem })
  if (value.endDate && value.endDate < value.startDate) {
    ctx.addIssue({ code: 'custom', path: ['endDate'], message: 'End date cannot be before the start date' })
  }
}

export const createChecklistSchema = z
  .object({
    ...checklistFields,
    items: z.array(checklistItemInputSchema).min(1, 'Add at least one item').max(100, 'A checklist can have 100 items'),
    assignments: z.array(assignmentInputSchema).max(200).default([]),
    /** Create the checklist at several properties at once (one checklist each). Default: this property. */
    locationIds: z.array(uuid('property')).min(1).max(50).optional(),
  })
  .superRefine(refineChecklist)

export const updateChecklistSchema = z
  .object({
    ...checklistFields,
    status: z.enum(CHECKLIST_STATUSES).optional(),
    scheduleConfig: scheduleConfigSchema.optional(),
    /** When given, replaces the item list: items matched by id, new ones added, missing ones removed. */
    items: z.array(checklistItemInputSchema).min(1).max(100).optional(),
  })
  .partial()
  .superRefine((value, ctx) => {
    if (value.scheduleType && value.scheduleConfig && value.startDate) {
      refineChecklist(
        {
          scheduleType: value.scheduleType,
          scheduleConfig: value.scheduleConfig,
          startDate: value.startDate,
          endDate: value.endDate,
        },
        ctx,
      )
    }
  })

export const setChecklistStatusSchema = z.object({
  status: z.enum(CHECKLIST_STATUSES),
})

export const addAssignmentsSchema = z.object({
  assignments: z.array(assignmentInputSchema).min(1, 'Add at least one assignment').max(200),
})

export const listChecklistsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(25),
  status: z.enum(CHECKLIST_STATUSES).optional(),
  scheduleType: z.enum(TaskScheduleType).optional(),
  /** How the checklist's latest task stands; NONE = no task has opened yet. */
  taskStatus: z
    .enum(['PENDING', 'IN_PROGRESS', 'AWAITING_APPROVAL', 'OVERDUE', 'COMPLETED', 'MISSED', 'NONE'])
    .optional(),
  departmentId: uuid('department').optional(),
  search: z.string().trim().max(100).optional(),
  /** Only checklists with a task running on a day of this range (IST). */
  taskFrom: ymd('Task from').optional(),
  taskTo: ymd('Task to').optional(),
})

// ── Occurrences ───────────────────────────────────────────────────────────────

export const listOccurrencesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(25),
  /** One status, or several separated by commas. */
  status: z
    .string()
    .trim()
    .optional()
    .transform((value) => (value ? value.split(',').map((s) => s.trim().toUpperCase()) : undefined))
    .refine(
      (list) => !list || list.every((s) => (Object.values(TaskOccurrenceStatus) as string[]).includes(s)),
      `Status must be one of: ${Object.values(TaskOccurrenceStatus).join(', ')}`,
    ),
  /** open = still to do (pending, in progress, overdue); history = finished or closed. */
  bucket: z.enum(['open', 'history', 'all']).default('all'),
  from: ymd('From').optional(),
  to: ymd('To').optional(),
  /** `scheduled` (default): `from` / `to` mean the opening date. `active`: the task runs on a day between them. */
  dateField: z.enum(['scheduled', 'active']).optional(),
  departmentId: uuid('department').optional(),
  userId: uuid('user').optional(),
  checklistId: uuid('checklist').optional(),
  /** Only the tasks assigned to me (default for the staff app). */
  mine: z.enum(['true', 'false']).optional(),
})

/** Staff app: the future day to preview. */
export const upcomingTasksQuerySchema = z.object({ date: ymd('Date') })

export const adminUpcomingQuerySchema = upcomingTasksQuerySchema.extend({
  departmentId: uuid('department').optional(),
})

const submitItemSchema = z.object({
  /** The task item's id (task_occurrence_items.id). */
  id: uuid('task item id'),
  status: z.enum(TaskItemStatus),
  completedCount: z.number().int().min(0).max(100000).nullable().optional(),
  remarks: optionalText(2000, 'Item remarks'),
  /** Photos already on the item that are kept; any not listed are removed. Omit to keep all. */
  keepPhotoUrls: z.array(z.string()).max(20).optional(),
})

/** Saving or finishing a task: multipart, so `items` (only those changed) arrives as a JSON string. */
export const submitOccurrenceSchema = z.object({
  items: z.preprocess(looseJson, z.array(submitItemSchema).max(100)),
  remarks: optionalText(2000, 'Remarks'),
})

export const taskItemReviewParamsSchema = taskOccurrenceParamsSchema.extend({ itemId: uuid('task item id') })

export const reviewItemSchema = z
  .object({
    decision: z.enum(['APPROVE', 'REJECT']),
    reason: optionalText(500, 'Reason'),
  })
  .refine((value) => value.decision === 'APPROVE' || !!value.reason, {
    path: ['reason'],
    message: 'Give a reason for rejecting',
  })

export const reopenOccurrenceSchema = z.object({
  note: optionalText(500, 'Note'),
})

/** `userIds` hands the task to those people; `userId` null takes it back from whoever it was handed to. */
export const handOffOccurrenceSchema = z
  .object({
    userId: uuid('person').nullable().optional(),
    userIds: z.array(uuid('person')).min(1, 'Choose who to hand it to').max(50).optional(),
    note: optionalText(500, 'Note'),
  })
  .refine((value) => value.userIds || value.userId !== undefined, {
    path: ['userIds'],
    message: 'Choose who to hand it to',
  })

// ── Dashboards ────────────────────────────────────────────────────────────────

export const dashboardQuerySchema = z.object({
  from: ymd('From').optional(),
  to: ymd('To').optional(),
  departmentId: uuid('department').optional(),
  userId: uuid('user').optional(),
  /** Super Admin only: one property id, or ALL for every property. Default: the route's property. */
  scope: z.union([z.literal('ALL'), uuid('property')]).optional(),
})

export const allocationQuerySchema = dashboardQuerySchema.extend({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(10),
  kind: z.enum(['Team', 'Individual']).optional(),
  search: z.string().trim().max(100).optional(),
})

export type CreateChecklistInput = z.infer<typeof createChecklistSchema>
export type UpdateChecklistInput = z.infer<typeof updateChecklistSchema>
export type ChecklistItemInput = z.infer<typeof checklistItemInputSchema>
export type AssignmentInput = z.infer<typeof assignmentInputSchema>
export type ListChecklistsQuery = z.infer<typeof listChecklistsQuerySchema>
export type ListOccurrencesQuery = z.infer<typeof listOccurrencesQuerySchema>
export type SubmitOccurrenceInput = z.infer<typeof submitOccurrenceSchema>
export type DashboardQuery = z.infer<typeof dashboardQuerySchema>
export type AllocationQueryInput = z.infer<typeof allocationQuerySchema>
