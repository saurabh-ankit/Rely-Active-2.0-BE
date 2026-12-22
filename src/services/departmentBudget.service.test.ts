import { describe, expect, it } from 'vitest'
import { ExpenseApprovalReason } from '../models/expenseApprovalRequest.model.js'
import { evaluateBudgetRules } from './departmentBudget.service.js'

const { LIMIT_EXCEEDED, BUDGET_EXCEEDED } = ExpenseApprovalReason

// The Event department from the brief: ₹30,000 available, ₹15,000 per expense.
const event = { expenseLimit: 15000, availableAmount: 30000, isActive: true }

describe('evaluateBudgetRules', () => {
  it('lets an expense within the limit and the available amount straight through', () => {
    expect(evaluateBudgetRules(event, 10000)).toEqual([])
    expect(evaluateBudgetRules(event, 15000)).toEqual([])
  })

  it('asks for approval when the expense is more than the per-expense limit', () => {
    expect(evaluateBudgetRules(event, 15000.01)).toEqual([LIMIT_EXCEEDED])
    expect(evaluateBudgetRules(event, 20000)).toEqual([LIMIT_EXCEEDED])
  })

  it('asks for approval when the expense is more than the available amount', () => {
    expect(evaluateBudgetRules({ ...event, availableAmount: 8000 }, 10000)).toEqual([BUDGET_EXCEEDED])
  })

  it('names both reasons when both rules are broken', () => {
    expect(evaluateBudgetRules(event, 35000)).toEqual([LIMIT_EXCEEDED, BUDGET_EXCEEDED])
  })

  it('has no limit rule when no per-expense limit is set', () => {
    const noLimit = { expenseLimit: null, availableAmount: 30000, isActive: true }
    expect(evaluateBudgetRules(noLimit, 29999)).toEqual([])
    expect(evaluateBudgetRules(noLimit, 30001)).toEqual([BUDGET_EXCEEDED])
  })

  it('asks for approval on any spend once the available amount is zero or below', () => {
    expect(evaluateBudgetRules({ ...event, availableAmount: 0 }, 1)).toEqual([BUDGET_EXCEEDED])
    expect(evaluateBudgetRules({ ...event, availableAmount: -500 }, 100)).toEqual([BUDGET_EXCEEDED])
  })

  it('does not check a department without a budget, or one switched off', () => {
    expect(evaluateBudgetRules(null, 1_000_000)).toEqual([])
    expect(evaluateBudgetRules({ ...event, isActive: false }, 1_000_000)).toEqual([])
  })

  it('ignores a zero or negative amount', () => {
    expect(evaluateBudgetRules(event, 0)).toEqual([])
    expect(evaluateBudgetRules(event, -5)).toEqual([])
  })
})
