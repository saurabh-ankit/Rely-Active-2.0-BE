import { describe, expect, it } from 'vitest'
import { approvalState } from './taskApproval.util.js'

const done = (approvalStatus: string | null) => ({ status: 'DONE' as const, approvalStatus })

describe('approvalState', () => {
  it('waits while anything is not approved', () => {
    expect(approvalState([done('APPROVED'), done('PENDING')])).toBe('AWAITING_APPROVAL')
    expect(approvalState([done(null)])).toBe('AWAITING_APPROVAL')
  })

  it('completes when every done item is approved, skipped ones aside', () => {
    expect(approvalState([done('APPROVED'), { status: 'SKIPPED' }])).toBe('COMPLETED')
  })

  it('stays with staff while an item is still to be done', () => {
    expect(approvalState([done('APPROVED'), { status: 'PENDING', approvalStatus: 'REJECTED' }])).toBeNull()
    expect(approvalState([])).toBeNull()
  })
})
