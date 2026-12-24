import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Transaction } from 'sequelize'

const mocks = vi.hoisted(() => ({
  findBudgetForUpdate: vi.fn(),
  getDepartmentAvailable: vi.fn(),
  isUserSuperAdmin: vi.fn(),
  departmentFindAll: vi.fn(),
}))

vi.mock('../models/index.js', () => ({
  Department: { findAll: mocks.departmentFindAll },
  PettyCashCategory: { findAll: vi.fn() },
}))
vi.mock('./superAdmin.service.js', () => ({ isUserSuperAdmin: mocks.isUserSuperAdmin }))
vi.mock('./departmentBudget.service.js', async () => ({
  ...(await vi.importActual<typeof import('./departmentBudget.service.js')>('./departmentBudget.service.js')),
  findBudgetForUpdate: mocks.findBudgetForUpdate,
  getDepartmentAvailable: mocks.getDepartmentAvailable,
}))

import { ExpenseApprovalReason } from '../models/expenseApprovalRequest.model.js'
import { ApprovalRequiredError, enforceBudget, enforceEdit } from './expenseBudgetGuard.service.js'

const tx = {} as Transaction
const LOC = 'loc-1'
const EVENT = 'dept-event'
const FNB = 'dept-fnb'

const budgets: Record<string, { expenseLimit: number | null; isActive: boolean }> = {
  [EVENT]: { expenseLimit: 15000, isActive: true },
  [FNB]: { expenseLimit: null, isActive: true },
}
// What each department has available: its petty cash balance.
const available: Record<string, number> = { [EVENT]: 30000, [FNB]: 5000 }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.isUserSuperAdmin.mockResolvedValue(false)
  mocks.departmentFindAll.mockResolvedValue([
    { id: EVENT, name: 'Event' },
    { id: FNB, name: 'Food & Beverage' },
  ])
  mocks.findBudgetForUpdate.mockImplementation(async (departmentId: string) => budgets[departmentId] ?? null)
  mocks.getDepartmentAvailable.mockImplementation(async (departmentId: string) => available[departmentId] ?? 0)
})

const check = (items: Array<{ departmentId: string | null; amount: number }>, over: Record<string, unknown> = {}) =>
  enforceBudget({ locationId: LOC, userId: 'employee', items, transaction: tx, ...over })

describe('enforceBudget', () => {
  it('lets an expense inside the limit and the available amount through', async () => {
    await expect(check([{ departmentId: EVENT, amount: 10000 }])).resolves.toBeUndefined()
  })

  it('holds an expense over the per-expense limit', async () => {
    const error = await check([{ departmentId: EVENT, amount: 16000 }]).catch((e) => e)
    expect(error).toBeInstanceOf(ApprovalRequiredError)
    expect(error.violations).toEqual([
      expect.objectContaining({
        departmentId: EVENT,
        departmentName: 'Event',
        amount: 16000,
        reasons: [ExpenseApprovalReason.LIMIT_EXCEEDED],
        limit: 15000,
        available: 30000,
      }),
    ])
  })

  it('holds an expense over the available budget, even without a limit', async () => {
    const error = await check([{ departmentId: FNB, amount: 6000 }]).catch((e) => e)
    expect(error.violations[0].reasons).toEqual([ExpenseApprovalReason.BUDGET_EXCEEDED])
  })

  it('judges a department by its whole share when an expense is split into several rows', async () => {
    // Two 9,000 rows in Event are 18,000 together: over the 15,000 limit.
    const error = await check([
      { departmentId: EVENT, amount: 9000 },
      { departmentId: EVENT, amount: 9000 },
    ]).catch((e) => e)
    expect(error.violations[0]).toMatchObject({ departmentId: EVENT, amount: 18000 })
  })

  it('reports every department that breaks its rules', async () => {
    const error = await check([
      { departmentId: EVENT, amount: 20000 },
      { departmentId: FNB, amount: 9000 },
    ]).catch((e) => e)
    expect(error.violations.map((v: { departmentId: string }) => v.departmentId).sort()).toEqual([EVENT, FNB].sort())
  })

  it('does not check General, a department without a budget, or a switched-off budget', async () => {
    budgets['dept-off'] = { expenseLimit: 1, isActive: false }
    await expect(check([{ departmentId: null, amount: 1_000_000 }])).resolves.toBeUndefined()
    await expect(check([{ departmentId: 'dept-none', amount: 1_000_000 }])).resolves.toBeUndefined()
    await expect(check([{ departmentId: 'dept-off', amount: 1_000_000 }])).resolves.toBeUndefined()
    delete budgets['dept-off']
  })

  it('never holds a Super Admin', async () => {
    mocks.isUserSuperAdmin.mockResolvedValue(true)
    await expect(check([{ departmentId: EVENT, amount: 99999 }])).resolves.toBeUndefined()
    expect(mocks.findBudgetForUpdate).not.toHaveBeenCalled()
  })

  it('skips the check for an approved request being recorded', async () => {
    const bypass = { requestId: 'req-1', onCreated: vi.fn() }
    await expect(check([{ departmentId: EVENT, amount: 99999 }], { bypass })).resolves.toBeUndefined()
    expect(mocks.findBudgetForUpdate).not.toHaveBeenCalled()
  })
})

describe('enforceEdit', () => {
  const edit = (previous: number, next: number, userId = 'employee') =>
    enforceEdit({
      locationId: LOC,
      userId,
      transaction: tx,
      previous: [{ departmentId: EVENT, amount: previous }],
      next: [{ departmentId: EVENT, amount: next }],
    })

  it('lets an increase through when the extra amount is within the rules', async () => {
    await expect(edit(5000, 8000)).resolves.toBeUndefined()
  })

  it('checks only the extra amount, against what the department has available now', async () => {
    available[EVENT] = 2000
    await expect(edit(5000, 8000)).rejects.toMatchObject({ status: 409 })
    await expect(edit(5000, 6000)).resolves.toBeUndefined()
    available[EVENT] = 30000
  })

  it('refuses an increase that breaks the department rules', async () => {
    await expect(edit(5000, 25000)).rejects.toMatchObject({ status: 409 })
  })

  it('needs no check when the amount stays the same or goes down', async () => {
    await edit(20000, 4000)
    await edit(5000, 5000)
    expect(mocks.findBudgetForUpdate).not.toHaveBeenCalled()
  })

  it('lets a Super Admin raise it past the limit', async () => {
    mocks.isUserSuperAdmin.mockResolvedValue(true)
    await expect(edit(5000, 25000, 'boss')).resolves.toBeUndefined()
  })
})
