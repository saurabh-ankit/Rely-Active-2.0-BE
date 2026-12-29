export enum TaskScheduleType {
  /** One time only, on the start date. */
  ONCE = 'ONCE',
  /** Several times a day, at the times in scheduleConfig.times. */
  MULTIPLE_DAILY = 'MULTIPLE_DAILY',
  DAILY = 'DAILY',
  WEEKLY = 'WEEKLY',
  MONTHLY = 'MONTHLY',
  QUARTERLY = 'QUARTERLY',
  YEARLY = 'YEARLY',
}

export enum TaskChecklistStatus {
  DRAFT = 'DRAFT',
  ACTIVE = 'ACTIVE',
  PAUSED = 'PAUSED',
  ARCHIVED = 'ARCHIVED',
}

export enum TaskAssignmentTarget {
  /** Every active staff member (and admin) of a department at the property. */
  DEPARTMENT = 'DEPARTMENT',
  /** One admin. */
  ADMIN = 'ADMIN',
  /** Everyone reporting to the chosen admin at the property. */
  TEAM = 'TEAM',
  /** One staff member. */
  USER = 'USER',
}

export enum TaskCompletionMode {
  /** One occurrence per person: everyone must complete it. */
  EACH = 'EACH',
  /** One occurrence for the whole group: any member can complete it. */
  SHARED = 'SHARED',
}

export enum TaskOccurrenceStatus {
  PENDING = 'PENDING',
  IN_PROGRESS = 'IN_PROGRESS',
  COMPLETED = 'COMPLETED',
  /** Past its deadline and not completed; it can still be completed (late). */
  OVERDUE = 'OVERDUE',
  /** Its window closed without completion; locked. */
  MISSED = 'MISSED',
  CANCELLED = 'CANCELLED',
  /** Everything is done; the reporting admin has not approved it all yet. */
  AWAITING_APPROVAL = 'AWAITING_APPROVAL',
}

/** Statuses that still count as open work. */
export const OPEN_OCCURRENCE_STATUSES = [
  TaskOccurrenceStatus.PENDING,
  TaskOccurrenceStatus.IN_PROGRESS,
  TaskOccurrenceStatus.OVERDUE,
  TaskOccurrenceStatus.AWAITING_APPROVAL,
] as const

export enum TaskItemStatus {
  PENDING = 'PENDING',
  DONE = 'DONE',
  SKIPPED = 'SKIPPED',
  NOT_APPLICABLE = 'NOT_APPLICABLE',
}

export enum TaskOccurrenceLogAction {
  GENERATED = 'GENERATED',
  STARTED = 'STARTED',
  ITEM_UPDATED = 'ITEM_UPDATED',
  COMPLETED = 'COMPLETED',
  MARKED_OVERDUE = 'MARKED_OVERDUE',
  MARKED_MISSED = 'MARKED_MISSED',
  REOPENED = 'REOPENED',
  CANCELLED = 'CANCELLED',
  HANDED_OFF = 'HANDED_OFF',
  HANDOFF_REVOKED = 'HANDOFF_REVOKED',
  SUBMITTED = 'SUBMITTED',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
}
