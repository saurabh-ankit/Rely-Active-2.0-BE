import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  request: {
    findOne: vi.fn(),
    findByPk: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    count: vi.fn(),
    findAndCountAll: vi.fn(),
  },
  departmentFindByPk: vi.fn(),
  departmentFindAll: vi.fn(),
  userCount: vi.fn(),
  userLocationFindOne: vi.fn(),
  locationManagerIds: vi.fn(),
  isUserSuperAdmin: vi.fn(),
  createEntry: vi.fn(),
  createVendorPayment: vi.fn(),
  publishRequested: vi.fn(),
  publishDecision: vi.fn(),
}))

vi.mock('../models/index.js', () => ({
  Department: { findByPk: mocks.departmentFindByPk, findAll: mocks.departmentFindAll },
  ExpenseApprovalRequest: mocks.request,
  User: { count: mocks.userCount },
  UserLocation: { findOne: mocks.userLocationFindOne },
}))
vi.mock('../utils/reportingAdmin.util.js', () => ({ locationManagerIds: mocks.locationManagerIds }))
vi.mock('./superAdmin.service.js', () => ({ isUserSuperAdmin: mocks.isUserSuperAdmin }))
vi.mock('./departmentBudget.service.js', async () => ({
  ...(await vi.importActual<typeof import('./departmentBudget.service.js')>('./departmentBudget.service.js')),
  loadUserNames: vi.fn(async () => new Map<string, string | null>()),
}))
vi.mock('./notifications/expenseNotification.service.js', () => ({
  publishExpenseApprovalRequestedSafe: mocks.publishRequested,
  publishExpenseDecisionSafe: mocks.publishDecision,
}))
vi.mock('./pettyCash.service.js', () => ({ createEntry: mocks.createEntry }))
vi.mock('./vendorPayment.service.js', () => ({
  createVendorPayment: mocks.createVendorPayment,
  resolveActor: vi.fn(async (id: string) => ({ id, name: 'Requester' })),
}))
vi.mock('./poPayment.service.js', () => ({ recordPoPayments: vi.fn() }))
vi.mock('./assetServicePayment.service.js', () => ({ recordServicePayments: vi.fn() }))
vi.mock('./vendorPaymentSync.service.js', () => ({ syncPettyCashEntryToVendorPayment: vi.fn() }))

import { HttpError } from '../middlewares/error/http-error.js'
import { ExpenseSourceType } from '../models/departmentBudgetTransaction.model.js'
import { ExpenseApprovalReason, ExpenseApprovalStatus } from '../models/expenseApprovalRequest.model.js'
import { ApprovalRequiredError, type ApprovalBypass } from './expenseBudgetGuard.service.js'
import { approveRequest, rejectRequest, resolveApprover, withApprovalGuard } from './expenseApproval.service.js'

const LOC = 'loc-1'
const REQUESTER = 'user-requester'
const APPROVER = 'user-approver'
const STRANGER = 'user-stranger'

/** A pending request as the database returns it. */
const pending = (over: Record<string, unknown> = {}) => ({
  id: 'req-1',
  locationId: LOC,
  departmentId: 'dept-1',
  sourceType: ExpenseSourceType.PETTY_CASH,
  amount: '16000.00',
  reasons: [ExpenseApprovalReason.LIMIT_EXCEEDED],
  limitSnapshot: '15000.00',
  availableSnapshot: '30000.00',
  summary: 'Petty cash: stage lights',
  requestedBy: REQUESTER,
  approverId: APPROVER,
  status: ExpenseApprovalStatus.PENDING,
  decidedBy: null,
  decidedAt: null,
  decisionNote: null,
  resultEntityType: null,
  resultEntityId: null,
  createdAt: new Date('2026-12-22T10:00:00Z'),
  payload: { input: { amount: 16000 }, receiptUrl: null, violations: [] },
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.isUserSuperAdmin.mockResolvedValue(false)
  mocks.locationManagerIds.mockResolvedValue([])
  mocks.departmentFindAll.mockResolvedValue([{ id: 'dept-1', name: 'Event' }])
  mocks.departmentFindByPk.mockResolvedValue({ name: 'Event' })
  mocks.request.update.mockResolvedValue([1])
})

describe('resolveApprover', () => {
  it('sends the request to the requester’s Reports to', async () => {
    mocks.userLocationFindOne.mockResolvedValue({ reportingToId: APPROVER })
    mocks.userCount.mockResolvedValue(1)
    expect(await resolveApprover(REQUESTER, LOC)).toEqual({ approverId: APPROVER, notifyIds: [APPROVER] })
  })

  it('falls back to the property’s admins and super admins when there is no Reports to', async () => {
    mocks.userLocationFindOne.mockResolvedValue(null)
    mocks.locationManagerIds.mockResolvedValue(['admin-1', 'super-1'])
    expect(await resolveApprover(REQUESTER, LOC)).toEqual({ approverId: null, notifyIds: ['admin-1', 'super-1'] })
    expect(mocks.locationManagerIds).toHaveBeenCalledWith(LOC, ['ADMIN', 'SUPER_ADMIN'], [REQUESTER])
  })

  it('falls back when the Reports to is no longer active', async () => {
    mocks.userLocationFindOne.mockResolvedValue({ reportingToId: APPROVER })
    mocks.userCount.mockResolvedValue(0)
    mocks.locationManagerIds.mockResolvedValue(['admin-1'])
    expect(await resolveApprover(REQUESTER, LOC)).toEqual({ approverId: null, notifyIds: ['admin-1'] })
  })
})

describe('withApprovalGuard', () => {
  const args = (run: () => Promise<unknown>) => ({
    locationId: LOC,
    userId: REQUESTER,
    sourceType: ExpenseSourceType.PETTY_CASH,
    amount: 35000,
    summary: 'Petty cash: stage lights',
    payload: { input: { amount: 35000 } as never, receiptUrl: null },
    run,
  })

  it('returns the result when the expense needs no approval', async () => {
    const outcome = await withApprovalGuard(args(async () => 'recorded'))
    expect(outcome).toEqual({ approvalRequired: false, result: 'recorded' })
    expect(mocks.request.create).not.toHaveBeenCalled()
  })

  it('does not swallow other errors', async () => {
    await expect(
      withApprovalGuard(
        args(async () => {
          throw new HttpError(400, 'Category is required')
        }),
      ),
    ).rejects.toThrow('Category is required')
  })

  it('holds the expense as one request naming both reasons, and asks the approver', async () => {
    mocks.request.findOne.mockResolvedValue(null)
    mocks.userLocationFindOne.mockResolvedValue({ reportingToId: APPROVER })
    mocks.userCount.mockResolvedValue(1)
    mocks.request.create.mockImplementation(async (values: Record<string, unknown>) =>
      pending({ ...values, id: 'req-new', createdAt: new Date() }),
    )
    const outcome = await withApprovalGuard(
      args(async () => {
        throw new ApprovalRequiredError([
          {
            departmentId: 'dept-1',
            departmentName: 'Event',
            amount: 35000,
            reasons: [ExpenseApprovalReason.LIMIT_EXCEEDED, ExpenseApprovalReason.BUDGET_EXCEEDED],
            limit: 15000,
            available: 30000,
          },
        ])
      }),
    )
    expect(outcome.approvalRequired).toBe(true)
    const created = mocks.request.create.mock.calls[0]![0]
    expect(created).toMatchObject({
      locationId: LOC,
      departmentId: 'dept-1',
      requestedBy: REQUESTER,
      approverId: APPROVER,
      reasons: [ExpenseApprovalReason.LIMIT_EXCEEDED, ExpenseApprovalReason.BUDGET_EXCEEDED],
    })
    expect(Number(created.amount)).toBe(35000)
    expect(mocks.publishRequested).toHaveBeenCalledWith(expect.objectContaining({ id: 'req-new' }), [APPROVER])
  })

  it('returns the request already raised when the same expense is submitted twice', async () => {
    mocks.request.findOne.mockResolvedValue(pending())
    const outcome = await withApprovalGuard(
      args(async () => {
        throw new ApprovalRequiredError([
          {
            departmentId: 'dept-1',
            departmentName: 'Event',
            amount: 35000,
            reasons: [ExpenseApprovalReason.BUDGET_EXCEEDED],
            limit: null,
            available: 100,
          },
        ])
      }),
    )
    expect(outcome.approvalRequired).toBe(true)
    expect(mocks.request.create).not.toHaveBeenCalled()
    expect(mocks.publishRequested).not.toHaveBeenCalled()
  })
})

describe('rejectRequest', () => {
  it('needs a note', async () => {
    await expect(rejectRequest(LOC, 'req-1', APPROVER, '   ')).rejects.toMatchObject({ status: 400 })
    expect(mocks.request.findOne).not.toHaveBeenCalled()
  })

  it('refuses a request that was already decided', async () => {
    mocks.request.findOne.mockResolvedValue(pending({ status: ExpenseApprovalStatus.APPROVED }))
    await expect(rejectRequest(LOC, 'req-1', APPROVER, 'No')).rejects.toMatchObject({ status: 409 })
  })

  it('refuses the requester and anyone it was not sent to', async () => {
    mocks.request.findOne.mockResolvedValue(pending())
    await expect(rejectRequest(LOC, 'req-1', REQUESTER, 'No')).rejects.toMatchObject({ status: 403 })
    await expect(rejectRequest(LOC, 'req-1', STRANGER, 'No')).rejects.toMatchObject({ status: 403 })
    expect(mocks.request.update).not.toHaveBeenCalled()
  })

  it('records the note and tells the requester when the approver rejects', async () => {
    mocks.request.findOne.mockResolvedValue(pending())
    mocks.request.findByPk.mockResolvedValue(
      pending({ status: ExpenseApprovalStatus.REJECTED, decisionNote: 'Over plan', decidedBy: APPROVER }),
    )
    const view = await rejectRequest(LOC, 'req-1', APPROVER, '  Over plan  ')
    expect(mocks.request.update.mock.calls[0]![0]).toMatchObject({
      status: ExpenseApprovalStatus.REJECTED,
      decisionNote: 'Over plan',
      decidedBy: APPROVER,
    })
    expect(mocks.publishDecision).toHaveBeenCalledWith(
      expect.objectContaining({ requesterId: REQUESTER }),
      'Rejected',
      { id: APPROVER, name: null },
      'Over plan',
    )
    expect(view.status).toBe(ExpenseApprovalStatus.REJECTED)
  })

  it('lets a Super Admin reject any request', async () => {
    mocks.isUserSuperAdmin.mockResolvedValue(true)
    mocks.request.findOne.mockResolvedValue(pending())
    mocks.request.findByPk.mockResolvedValue(pending({ status: ExpenseApprovalStatus.REJECTED }))
    await expect(rejectRequest(LOC, 'req-1', STRANGER, 'No')).resolves.toBeDefined()
  })

  it('lets a property admin decide a request that has no assigned approver', async () => {
    mocks.request.findOne.mockResolvedValue(pending({ approverId: null }))
    mocks.locationManagerIds.mockResolvedValue([STRANGER])
    mocks.request.findByPk.mockResolvedValue(pending({ approverId: null, status: ExpenseApprovalStatus.REJECTED }))
    await expect(rejectRequest(LOC, 'req-1', STRANGER, 'No')).resolves.toBeDefined()
  })

  it('loses cleanly when someone else decided first', async () => {
    mocks.request.findOne.mockResolvedValue(pending())
    mocks.request.update.mockResolvedValue([0])
    await expect(rejectRequest(LOC, 'req-1', APPROVER, 'No')).rejects.toMatchObject({ status: 409 })
    expect(mocks.publishDecision).not.toHaveBeenCalled()
  })
})

describe('approveRequest', () => {
  it('refuses a request that was already decided', async () => {
    mocks.request.findOne.mockResolvedValue(pending({ status: ExpenseApprovalStatus.REJECTED }))
    await expect(approveRequest(LOC, 'req-1', APPROVER)).rejects.toMatchObject({ status: 409 })
    expect(mocks.createEntry).not.toHaveBeenCalled()
  })

  it('refuses anyone it was not sent to, before recording anything', async () => {
    mocks.request.findOne.mockResolvedValue(pending())
    await expect(approveRequest(LOC, 'req-1', STRANGER)).rejects.toMatchObject({ status: 403 })
    expect(mocks.createEntry).not.toHaveBeenCalled()
  })

  it('records the expense as the requester, with the budget check skipped, and marks it approved', async () => {
    mocks.request.findOne.mockResolvedValue(pending())
    mocks.request.findByPk.mockResolvedValue(
      pending({ status: ExpenseApprovalStatus.APPROVED, decidedBy: APPROVER, resultEntityId: 'pc-1' }),
    )
    mocks.createEntry.mockImplementation(
      async (_loc: string, _input: unknown, _user: string, _receipt: unknown, bypass: ApprovalBypass) => {
        await bypass.onCreated({} as never, { entityType: 'PETTY_CASH', entityId: 'pc-1' })
        return { id: 'pc-1' }
      },
    )

    const view = await approveRequest(LOC, 'req-1', APPROVER)

    expect(mocks.createEntry).toHaveBeenCalledWith(
      LOC,
      { amount: 16000 },
      REQUESTER,
      null,
      expect.objectContaining({ requestId: 'req-1' }),
    )
    expect(mocks.request.update.mock.calls[0]![0]).toMatchObject({
      status: ExpenseApprovalStatus.APPROVED,
      decidedBy: APPROVER,
      resultEntityType: 'PETTY_CASH',
      resultEntityId: 'pc-1',
    })
    expect(mocks.publishDecision).toHaveBeenCalledWith(
      expect.objectContaining({ requesterId: REQUESTER }),
      'Approved',
      expect.objectContaining({ id: APPROVER }),
    )
    expect(view.status).toBe(ExpenseApprovalStatus.APPROVED)
  })

  it('keeps the request pending, with a clear message, when the expense can no longer be recorded', async () => {
    mocks.request.findOne.mockResolvedValue(pending())
    mocks.createEntry.mockRejectedValue(new HttpError(400, 'Selected category is invalid'))
    await expect(approveRequest(LOC, 'req-1', APPROVER)).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('Selected category is invalid'),
    })
    expect(mocks.request.update).not.toHaveBeenCalled()
    expect(mocks.publishDecision).not.toHaveBeenCalled()
  })

  it('replays a vendor payment with its stored documents', async () => {
    mocks.request.findOne.mockResolvedValue(
      pending({
        sourceType: ExpenseSourceType.VENDOR_PAYMENT,
        payload: { input: { particulars: 'Chairs' }, docs: [{ fileUrl: 'u' }], violations: [] },
      }),
    )
    mocks.request.findByPk.mockResolvedValue(pending({ status: ExpenseApprovalStatus.APPROVED }))
    mocks.createVendorPayment.mockImplementation(
      async (_l: string, _i: unknown, _d: unknown, _a: unknown, bypass: ApprovalBypass) => {
        await bypass.onCreated({} as never, { entityType: 'VENDOR_PAYMENT', entityId: 'vp-1' })
      },
    )
    await approveRequest(LOC, 'req-1', APPROVER)
    expect(mocks.createVendorPayment).toHaveBeenCalledWith(
      LOC,
      { particulars: 'Chairs' },
      [{ fileUrl: 'u' }],
      { id: REQUESTER, name: 'Requester' },
      expect.objectContaining({ requestId: 'req-1' }),
    )
  })
})
