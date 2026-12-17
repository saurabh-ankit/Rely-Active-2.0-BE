import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpError } from '../middlewares/error/http-error.js'
import {
  actionableFirst,
  isActionableGroup,
  partitionGroupedCareTasksByOverdue,
} from '../utils/careTaskOverdue.util.js'
import {
  appointmentAvailability,
  assertAvailable,
  assertNurseCanAct,
  careTaskAvailability,
  dueMoment,
  loadAvailability,
  medicationAvailability,
  nurseTaskAvailability,
  residentAvailability,
} from './residentAvailability.service.js'

const db = vi.hoisted(() => ({
  residents: [] as unknown[],
  admissions: [] as unknown[],
  pauses: [] as unknown[],
  members: [] as unknown[],
  exits: [] as unknown[],
  deceased: false,
}))

vi.mock('../models/deceasedGuard.js', () => ({
  assertSubjectAlive: async () => {
    if (db.deceased) throw Object.assign(new Error('Death recorded'), { status: 409 })
  },
}))

vi.mock('../models/index.js', () => ({
  Resident: { findAll: async () => db.residents },
  ResidentFamilyMember: { findAll: async () => db.members },
  ResidentHospitalization: { findAll: async () => db.admissions },
  ResidentServicePause: { findAll: async () => db.pauses },
  ResidentInOutLog: { findAll: async () => db.exits },
}))

const at = (value: string) => new Date(`${value}+05:30`)
const pause = (serviceType: string, sourceId: string, extra = {}) => ({
  residentId: 'r1',
  familyMemberId: null,
  serviceType,
  sourceId,
  pausedAt: at('2026-12-10T13:00:00'),
  reason: 'Travel',
  ...extra,
})
const hospitalize = (when = '2026-12-12T09:00:00') => {
  db.residents = [{ id: 'r1' }]
  db.admissions = [{ residentId: 'r1', submittedAt: at(when), reasonForHospitalization: 'Fever' }]
}
const med = { id: 'm1', residentId: 'r1', familyMemberId: null }
const load = () => loadAvailability(['r1'])

beforeEach(() => {
  db.residents = []
  db.admissions = []
  db.pauses = []
  db.exits = []
  db.members = []
  db.deceased = false
})

describe('resident who is out', () => {
  const markOut = () => (db.exits = [{ residentId: 'r1', outAt: at('2026-12-10T12:00:00'), outReason: 'Family visit' }])

  it('tags the resident but leaves unpaused services and family members alone', async () => {
    markOut()
    const ctx = await load()
    expect(residentAvailability(ctx, { residentId: 'r1' })).toMatchObject({ status: 'NOT_AVAILABLE', cause: 'OUT' })
    expect(residentAvailability(ctx, { residentId: 'r1', familyMemberId: 'f1' })).toBeNull()
    expect(medicationAvailability(ctx, 'MEDICATION', med)).toBeNull()
  })

  it('shows hospitalized over out', async () => {
    markOut()
    hospitalize()
    expect(residentAvailability(await load(), { residentId: 'r1' })?.status).toBe('HOSPITALIZED')
  })
})

describe('family member availability', () => {
  const member = { residentId: 'r1', familyMemberId: 'fm1' }

  it('tags a hospitalized family member and not the resident', async () => {
    db.members = [{ id: 'fm1', residentId: 'r1' }]
    db.admissions = [
      {
        residentId: 'r1',
        familyMemberId: 'fm1',
        submittedAt: at('2026-12-12T09:00:00'),
        reasonForHospitalization: 'Fall',
      },
    ]
    const ctx = await load()
    expect(residentAvailability(ctx, member)).toMatchObject({ status: 'HOSPITALIZED', reason: 'Fall' })
    expect(medicationAvailability(ctx, 'MEDICATION', { ...med, familyMemberId: 'fm1' })?.status).toBe('HOSPITALIZED')
    expect(residentAvailability(ctx, med)).toBeNull()
    expect(medicationAvailability(ctx, 'MEDICATION', med)).toBeNull()
  })

  it('tags a family member who is out, but not for a paused service', async () => {
    db.pauses = [pause('CARE_TASK', 't9', { familyMemberId: 'fm1' })]
    expect(residentAvailability(await load(), member)).toBeNull()
    db.exits = [{ residentId: 'r1', familyMemberId: 'fm1', outAt: at('2026-12-10T12:00:00'), outReason: 'Trip' }]
    const ctx = await load()
    expect(residentAvailability(ctx, member)?.cause).toBe('OUT')
    expect(residentAvailability(ctx, med)).toBeNull()
  })
})

describe('resident availability', () => {
  it('is available when nothing is paused (or the pause was resumed)', async () => {
    const ctx = await load()
    expect(medicationAvailability(ctx, 'MEDICATION', med)).toBeNull()
    expect(residentAvailability(ctx, med)).toBeNull()
  })

  it('marks only the paused medicine', async () => {
    db.pauses = [pause('MEDICATION', 'm1')]
    const ctx = await load()
    expect(medicationAvailability(ctx, 'MEDICATION', med)).toMatchObject({ status: 'NOT_AVAILABLE', reason: 'Travel' })
    expect(medicationAvailability(ctx, 'MEDICATION', { ...med, id: 'm2' })).toBeNull()
    expect(medicationAvailability(ctx, 'INSULIN', med)).toBeNull()
    expect(residentAvailability(ctx, med)).toBeNull()
  })

  it('pauses only the time of day that was chosen', async () => {
    db.pauses = [pause('MEDICATION', 'm1', { timeOfDay: 'morning' })]
    const ctx = await load()
    expect(medicationAvailability(ctx, 'MEDICATION', med, undefined, 'morning')).toMatchObject({
      status: 'NOT_AVAILABLE',
    })
    expect(medicationAvailability(ctx, 'MEDICATION', med, undefined, 'night')).toBeNull()
    // The medicine as a whole is only held once every one of its times is.
    expect(medicationAvailability(ctx, 'MEDICATION', med, undefined, ['morning', 'night'])).toBeNull()
    expect(medicationAvailability(ctx, 'MEDICATION', med)).toBeNull()
  })

  it('holds a medicine whose every time is paused, and one paused whole for any time', async () => {
    db.pauses = [pause('MEDICATION', 'm1', { timeOfDay: 'morning' }), pause('MEDICATION', 'm1', { timeOfDay: 'night' })]
    expect(medicationAvailability(await load(), 'MEDICATION', med, undefined, ['morning', 'night'])).not.toBeNull()
    db.pauses = [pause('MEDICATION', 'm1')]
    expect(medicationAvailability(await load(), 'MEDICATION', med, undefined, 'night')).not.toBeNull()
  })

  it('holds a paused appointment even when it was paused after the slot began', async () => {
    db.pauses = [pause('DOCTOR_APPOINTMENT', 'a1')]
    const ctx = await load()
    expect(appointmentAvailability(ctx, { id: 'a1', residentId: 'r1' }, at('2000-01-01T09:00:00'))).not.toBeNull()
    expect(appointmentAvailability(ctx, { id: 'a2', residentId: 'r1' })).toBeNull()
  })

  it('covers the tasks of a paused care package and a paused appointment', async () => {
    db.pauses = [pause('CARE_PACKAGE', 'sub1'), pause('DOCTOR_APPOINTMENT', 'a1')]
    const ctx = await load()
    expect(careTaskAvailability(ctx, { id: 't1', residentId: 'r1', packageSubscriptionId: 'sub1' })).not.toBeNull()
    expect(careTaskAvailability(ctx, { id: 't2', residentId: 'r1', packageSubscriptionId: null })).toBeNull()
    expect(appointmentAvailability(ctx, { id: 'a1', residentId: 'r1' })).not.toBeNull()
  })

  it('prefers "hospitalized", for that person only', async () => {
    db.pauses = [pause('MEDICATION', 'm1')]
    hospitalize()
    const ctx = await load()
    expect(medicationAvailability(ctx, 'MEDICATION', med)).toMatchObject({ status: 'HOSPITALIZED', reason: 'Fever' })
    expect(residentAvailability(ctx, med)?.status).toBe('HOSPITALIZED')
    expect(residentAvailability(ctx, { residentId: 'r1', familyMemberId: 'fm1' })).toBeNull()
    expect(medicationAvailability(ctx, 'MEDICATION', { ...med, id: 'm3', familyMemberId: 'fm1' })).toBeNull()
  })

  it('lets a dose due before the pause or admission be recorded late', async () => {
    db.pauses = [pause('MEDICATION', 'm1')]
    hospitalize()
    const ctx = await load()
    const due = (day: string, time: string) => medicationAvailability(ctx, 'MEDICATION', med, dueMoment(day, time))
    expect(due('2026-12-10', '08:00')).toBeNull()
    expect(due('2026-12-10', '8:00 PM')?.status).toBe('NOT_AVAILABLE')
    expect(due('2026-12-12', '10:00')?.status).toBe('HOSPITALIZED')
    expect(() => assertAvailable(due('2026-12-12', '10:00'), 'dose')).toThrow(HttpError)
    expect(() => assertAvailable(due('2026-12-09', '10:00'), 'dose')).not.toThrow()
  })

  it('never counts unavailable slots as overdue, and lists their groups last', () => {
    const late = new Date('2026-12-10T23:00:00+05:30')
    const groups = [
      { id: 'held', slots: [{ time: '08:00 AM', availability: { status: 'NOT_AVAILABLE' } }] },
      { id: 'due', slots: [{ time: '08:00 AM', availability: null }] },
      { id: 'later', slots: [{ time: '11:55 PM', availability: null }] },
    ]
    expect(partitionGroupedCareTasksByOverdue(groups, true, late).map((g) => g.id)).toEqual(['due'])
    const pending = actionableFirst(partitionGroupedCareTasksByOverdue(groups, false, late))
    expect(pending.map((g) => g.id)).toEqual(['later', 'held'])
    expect(pending.filter(isActionableGroup)).toHaveLength(1)
  })
})

describe('nurse', () => {
  it('is stopped on the paused service only', async () => {
    db.pauses = [pause('INSULIN', 'm1')]
    const ctx = await load()
    const tag = (kind: 'MEDICATION' | 'INSULIN') =>
      nurseTaskAvailability(ctx, med, medicationAvailability(ctx, kind, med))
    expect(tag('INSULIN')?.status).toBe('NOT_AVAILABLE')
    expect(tag('MEDICATION')).toBeNull()
    expect(residentAvailability(ctx, med)).toBeNull()
    await expect(assertNurseCanAct({ residentId: 'r1' })).resolves.toBeUndefined()
  })

  it('is stopped on everything for someone out or in hospital, and only for them', async () => {
    db.exits = [{ residentId: 'r1', outAt: at('2026-12-10T12:00:00'), outReason: 'Family visit' }]
    const out = await load()
    expect(nurseTaskAvailability(out, med, medicationAvailability(out, 'MEDICATION', med))?.cause).toBe('OUT')
    await expect(assertNurseCanAct({ residentId: 'r1' })).rejects.toMatchObject({ status: 409 })
    await expect(assertNurseCanAct({ residentId: 'r1', familyMemberId: 'fm1' })).resolves.toBeUndefined()
    hospitalize()
    await expect(assertNurseCanAct({ residentId: 'r1' })).rejects.toMatchObject({ status: 409 })
  })
})

describe('deceased person', () => {
  it('blocks every nursing action', async () => {
    db.deceased = true
    await expect(assertNurseCanAct({ residentId: 'r1' })).rejects.toMatchObject({ status: 409 })
  })
})
