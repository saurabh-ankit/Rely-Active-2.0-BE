import { TaskItemStatus, TaskOccurrenceStatus } from '../enums/taskChecklist.enum.js'

export interface ReviewableItem {
  status: TaskItemStatus | `${TaskItemStatus}`
  /** Null on an item that is not done, and on one done before approvals existed (still to be approved). */
  approvalStatus?: string | null
}

/**
 * Where a task stands once nothing is left for staff to do: completed when every done item is approved,
 * otherwise waiting for approval. Null while an item is still to be done.
 */
export function approvalState(
  items: ReviewableItem[],
): TaskOccurrenceStatus.COMPLETED | TaskOccurrenceStatus.AWAITING_APPROVAL | null {
  if (items.length === 0 || items.some((i) => i.status === TaskItemStatus.PENDING)) return null
  return items.every((i) => i.status !== TaskItemStatus.DONE || i.approvalStatus === 'APPROVED')
    ? TaskOccurrenceStatus.COMPLETED
    : TaskOccurrenceStatus.AWAITING_APPROVAL
}
