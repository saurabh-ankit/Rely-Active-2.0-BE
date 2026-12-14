import { describe, expect, it } from 'vitest'
import { pickShiftRole, type RoleChoiceRow } from './shiftRole.util.js'

// Raj Dynamic at Green Valley Residency: Attendance (Operational Staff) and Event (Driver).
const ATT = 'dept-att'
const EVT = 'dept-evt'
const GATE = 'dept-gate'
const HK = 'dept-hk'
const attendance: RoleChoiceRow = { id: 'ul-att', departmentId: ATT, department: { code: 'ATT', name: 'Attendance' } }
const event: RoleChoiceRow = { id: 'ul-evt', departmentId: EVT, department: { code: 'EVT', name: 'Event' } }
const housekeeping: RoleChoiceRow = { id: 'ul-hk', departmentId: HK, department: { code: 'HK', name: 'Housekeeping' } }
const raj = [attendance, event]

describe('pickShiftRole: one role per roster', () => {
  it("takes the person's role in the roster's department", () => {
    expect(pickShiftRole(raj, { departmentId: ATT })).toEqual({ id: 'ul-att' })
    expect(pickShiftRole(raj, { departmentId: EVT })).toEqual({ id: 'ul-evt' })
  })

  it('rejects a department they hold only at other properties', () => {
    expect(pickShiftRole(raj, { departmentId: GATE })).toEqual({ problem: { kind: 'no-department-role' } })
  })

  it('rejects someone with no role at the property', () => {
    expect(pickShiftRole([], { departmentId: ATT })).toEqual({ problem: { kind: 'no-role-here' } })
    expect(pickShiftRole([], {})).toEqual({ problem: { kind: 'no-role-here' } })
  })

  it('accepts a chosen role only if it is theirs here and in the department', () => {
    expect(pickShiftRole(raj, { requested: 'ul-evt', departmentId: EVT })).toEqual({ id: 'ul-evt' })
    expect(pickShiftRole(raj, { requested: 'ul-elsewhere' })).toEqual({ problem: { kind: 'not-theirs' } })
    expect(pickShiftRole(raj, { requested: 'ul-evt', departmentId: ATT })).toEqual({
      problem: { kind: 'not-in-department' },
    })
  })

  it('never falls back to all roles when the choice is unclear', () => {
    expect(pickShiftRole(raj, {})).toEqual({ problem: { kind: 'ambiguous' } })
  })

  it('uses the only role when there is one', () => {
    expect(pickShiftRole([attendance], {})).toEqual({ id: 'ul-att' })
  })

  it('keeps the current role on edit while it is still valid, else re-picks', () => {
    expect(pickShiftRole(raj, { current: 'ul-evt' })).toEqual({ id: 'ul-evt' })
    expect(pickShiftRole([attendance], { current: 'ul-removed' })).toEqual({ id: 'ul-att' })
    expect(pickShiftRole(raj, { current: 'ul-removed' })).toEqual({ problem: { kind: 'ambiguous' } })
  })

  it('gives place work to Housekeeping when no role or department is given', () => {
    expect(pickShiftRole([event, housekeeping], { hasPlace: true })).toEqual({ id: 'ul-hk' })
    expect(pickShiftRole([event, housekeeping], { hasPlace: false })).toEqual({ problem: { kind: 'ambiguous' } })
  })
})
