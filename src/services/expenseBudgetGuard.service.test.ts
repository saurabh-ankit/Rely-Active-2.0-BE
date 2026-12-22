import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Transaction } from 'sequelize'

const mocks = vi.hoisted(() => ({
  findBudgetForUpdate: vi.fn(),
  debitExpense: vi.fn(),
  applyExpenseDelta: vi.fn(),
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
  debitExpense: mocks.debitExpense,
  applyExpenseDelta: mocks.applyExpenseDelta,
}))

import { ExpenseSourceType } from '../models/departmentBudgetTransaction.model.js'
import { ExpenseApprovalReason } from '../models/expenseApprovalRequest.model.js'
import { ApprovalRequiredError, debitItems, enforceBudget, reviseExpense } from './expenseBudgetGuard.service.js'

const tx = {} as Transaction
const LOC = 'loc-1'
const EVENT = 'dept-event'
const FNB = 'dept-fnb'

const budgets: Record<string, { expenseLimit: number | null; availableAmount: number; isActive: boolean }> = {
  [EVENT]: { expenseLimit: 15000, availableAmount: 30000, isActive: true },
  [FNB]: { expenseLimit: null, availableAmount: 5000, isActive: true },
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.isUserSuperAdmin.mockResolvedValue(false)
  mocks.departmentFindAll.mockResolvedValue([
    { id: EVENT, name: 'Event' },
    { id: FNB, name: 'Food & Beverage' },
  ])
  mocks.findBudgetForUpdate.mockImplementation(async (departmentId: string) => budgets[departmentId] ?? null)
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
    budgets['dept-off'] = { expenseLimit: 1, availableAmount: 0, isActive: false }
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

describe('debitItems', () => {
  it('deducts once per department, however many rows it was split into', async () => {
    await debitItems({
      locationId: LOC,
      items: [
        { departmentId: EVENT, amount: 4000 },
        { departmentId: EVENT, amount: 2500.5 },
        { departmentId: FNB, amount: 1000 },
        { departmentId: null, amount: 700 },
      ],
      source: { sourceType: ExpenseSourceType.VENDOR_PAYMENT, sourceId: 'vp-1' },
      requestId: 'req-1',
      userId: 'employee',
      transaction: tx,
    })
    expect(mocks.debitExpense).toHaveBeenCalledTimes(2)
    expect(mocks.debitExpense).toHaveBeenCalledWith(
      expect.objectContaining({ departmentId: EVENT, amount: 6500.5, requestId: 'req-1' }),
    )
    expect(mocks.debitExpense).toHaveBeenCalledWith(expect.objectContaining({ departmentId: FNB, amount: 1000 }))
  })
})

describe('reviseExpense', () => {
  const source = { sourceType: ExpenseSourceType.PETTY_CASH, sourceId: 'pc-1' }
  const revise = (previous: number, next: number, userId = 'employee') =>
    reviseExpense({
      locationId: LOC,
      userId,
      source,
      transaction: tx,
      previous: [{ departmentId: EVENT, amount: previous }],
      next: [{ departmentId: EVENT, amount: next }],
    })

  it('moves the budget by the difference', async () => {
    await revise(5000, 8000)
    expect(mocks.applyExpenseDelta).toHaveBeenCalledWith(
      expect.objectContaining({ departmentId: EVENT, delta: 3000, source }),
    )
  })

  it('gives money back when the amount goes down, without any check', async () => {
    await revise(20000, 4000)
    expect(mocks.applyExpenseDelta).toHaveBeenCalledWith(
      expect.objectContaining({ departmentId: EVENT, delta: -16000 }),
    )
  })

  it('refuses an increase that breaks the department rules and changes nothing', async () => {
    await expect(revise(5000, 25000)).rejects.toMatchObject({ status: 409 })
    expect(mocks.applyExpenseDelta).not.toHaveBeenCalled()
  })

  it('does nothing when the amount is unchanged', async () => {
    await revise(5000, 5000)
    expect(mocks.applyExpenseDelta).not.toHaveBeenCalled()
  })

  it('lets a Super Admin raise it past the limit', async () => {
    mocks.isUserSuperAdmin.mockResolvedValue(true)
    await revise(5000, 25000, 'boss')
    expect(mocks.applyExpenseDelta).toHaveBeenCalledWith(expect.objectContaining({ delta: 20000 }))
  })
})
