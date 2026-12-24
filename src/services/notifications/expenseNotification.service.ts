import {
  NotificationActionType,
  NotificationActorType,
  NotificationModule,
  NotificationRecipientType,
  NotificationSeverity,
} from '../../enums/notification.enum.js'
import { createNotificationEvent } from './notification.service.js'
import type { NotificationActorInput } from './notificationAudience.service.js'

export const EXPENSE_EVENTS = {
  /** An expense is over a department's limit or available budget: its approver is asked to decide. */
  APPROVAL_REQUESTED: 'EXPENSE_APPROVAL_REQUESTED',
  /** Sent to the person who raised it. */
  APPROVED: 'EXPENSE_APPROVED',
  REJECTED: 'EXPENSE_REJECTED',
} as const

/** What a notification needs to say about a request (kept free of models, so it is easy to build). */
export interface ExpenseRequestNotice {
  id: string
  locationId: string
  amount: number
  summary: string
  departmentName: string
  reasons: string[]
  requesterId: string
  requesterName: string | null
}

const rupees = (value: number) => `₹${value.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`

/** The Approvals tab of the expenses page, open on this request. */
export const expenseRequestLink = (requestId: string) => `/admin/expenses/petty-cash?tab=approvals&request=${requestId}`

const reasonText = (reasons: string[]) =>
  [
    reasons.includes('LIMIT_EXCEEDED') && 'over the per-expense limit',
    reasons.includes('BUDGET_EXCEEDED') && 'over the available budget',
  ]
    .filter(Boolean)
    .join(' and ')

const userActor = (userId: string, name: string | null): NotificationActorInput => ({
  actorType: NotificationActorType.USER,
  actorUserId: userId,
  actorName: name || 'Someone',
})

/** The approver (or the property's Admins and Super Admins) is asked to approve or reject. */
export async function publishExpenseApprovalRequested(notice: ExpenseRequestNotice, recipientIds: string[]) {
  if (recipientIds.length === 0) return
  await createNotificationEvent({
    module: NotificationModule.EXPENSES,
    eventCode: EXPENSE_EVENTS.APPROVAL_REQUESTED,
    entityType: 'EXPENSE_APPROVAL_REQUEST',
    entityId: notice.id,
    entityLabel: notice.summary,
    locationId: notice.locationId,
    actor: userActor(notice.requesterId, notice.requesterName),
    title: 'Expense needs your approval',
    message: `${notice.requesterName || 'Someone'} asked to spend ${rupees(notice.amount)} (${notice.summary}) from ${notice.departmentName}: ${reasonText(notice.reasons)}.`,
    actionType: NotificationActionType.OPEN_ENTITY,
    actionValue: expenseRequestLink(notice.id),
    severity: NotificationSeverity.WARNING,
    payload: { amount: notice.amount, departmentName: notice.departmentName, reasons: notice.reasons },
    recipients: recipientIds.map((id) => ({ recipientType: NotificationRecipientType.USER, recipientUserId: id })),
    createdBy: notice.requesterId,
  })
}

/** The requester is told the decision; a rejection carries the approver's note. */
export async function publishExpenseDecision(
  notice: ExpenseRequestNotice,
  decision: 'Approved' | 'Rejected',
  decider: { id: string; name: string | null },
  note?: string | null,
) {
  const approved = decision === 'Approved'
  await createNotificationEvent({
    module: NotificationModule.EXPENSES,
    eventCode: approved ? EXPENSE_EVENTS.APPROVED : EXPENSE_EVENTS.REJECTED,
    entityType: 'EXPENSE_APPROVAL_REQUEST',
    entityId: notice.id,
    entityLabel: notice.summary,
    locationId: notice.locationId,
    actor: userActor(decider.id, decider.name),
    title: approved ? 'Expense approved' : 'Expense rejected',
    message: approved
      ? `${decider.name || 'Your approver'} approved your ${rupees(notice.amount)} expense (${notice.summary}) from ${notice.departmentName}. It is now recorded.`
      : `${decider.name || 'Your approver'} rejected your ${rupees(notice.amount)} expense (${notice.summary}) from ${notice.departmentName}.${note ? ` Note: ${note}` : ''}`,
    actionType: NotificationActionType.OPEN_ENTITY,
    actionValue: expenseRequestLink(notice.id),
    severity: approved ? NotificationSeverity.INFO : NotificationSeverity.CRITICAL,
    payload: { amount: notice.amount, departmentName: notice.departmentName, note: note ?? null },
    recipients: [{ recipientType: NotificationRecipientType.USER, recipientUserId: notice.requesterId }],
    createdBy: decider.id,
  })
}

/** A push or database hiccup must never undo or fail the request itself. */
export async function publishExpenseApprovalRequestedSafe(notice: ExpenseRequestNotice, recipientIds: string[]) {
  try {
    await publishExpenseApprovalRequested(notice, recipientIds)
  } catch (error) {
    console.error('Failed to publish expense approval request notification:', error)
  }
}

export async function publishExpenseDecisionSafe(
  notice: ExpenseRequestNotice,
  decision: 'Approved' | 'Rejected',
  decider: { id: string; name: string | null },
  note?: string | null,
) {
  try {
    await publishExpenseDecision(notice, decision, decider, note)
  } catch (error) {
    console.error('Failed to publish expense decision notification:', error)
  }
}
