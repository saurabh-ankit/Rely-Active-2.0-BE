import { describe, expect, it } from 'vitest'
import { saveResidentHandoffNoteSchema } from '../validations/residentHandoffNote.validation.js'
import { resolveHandoffShift, shiftWindowOn, type HandoffShiftCandidate } from './residentHandoffNote.service.js'

const shift = (name: string, startTime: string, endTime: string): HandoffShiftCandidate => ({
  shiftAssignmentId: `sa-${name}`,
  shiftId: `s-${name}`,
  shiftName: name,
  locationId: 'loc',
  startTime,
  endTime,
})
const day = shift('Day', '08:00', '20:00')
const night = shift('Night', '20:00', '08:00')
const ist = (value: string) => new Date(`${value}+05:30`)

describe('shiftWindowOn', () => {
  it('ends a night shift the next morning, editable for one more hour', () => {
    const w = shiftWindowOn('2026-12-28', night)!
    expect(w.startAt).toEqual(ist('2026-12-28T20:00:00'))
    expect(w.endAt).toEqual(ist('2026-12-29T08:00:00'))
    expect(w.editableUntil).toEqual(ist('2026-12-29T09:00:00'))
  })
})

describe('resolveHandoffShift', () => {
  const rostered = (byDay: Record<string, HandoffShiftCandidate[]>) => async (d: string) => byDay[d] ?? []

  it('uses the running shift', async () => {
    const w = await resolveHandoffShift(rostered({ '2026-12-28': [day] }), ist('2026-12-28T12:00:00'))
    expect(w?.shiftName).toBe('Day')
    expect(w?.shiftDate).toBe('2026-12-28')
  })

  it('allows up to an hour after the shift ends, then closes', async () => {
    const byDay = rostered({ '2026-12-28': [day] })
    expect(await resolveHandoffShift(byDay, ist('2026-12-28T20:59:00'))).not.toBeNull()
    expect(await resolveHandoffShift(byDay, ist('2026-12-28T21:01:00'))).toBeNull()
  })

  it("keeps yesterday's night shift after midnight", async () => {
    const w = await resolveHandoffShift(rostered({ '2026-12-27': [night] }), ist('2026-12-28T08:30:00'))
    expect(w?.shiftDate).toBe('2026-12-27')
  })

  it('prefers the shift still running over one in its grace hour', async () => {
    const w = await resolveHandoffShift(
      rostered({ '2026-12-27': [night], '2026-12-28': [day] }),
      ist('2026-12-28T08:30:00'),
    )
    expect(w?.shiftName).toBe('Day')
  })

  it('is closed before the shift starts', async () => {
    expect(await resolveHandoffShift(rostered({ '2026-12-28': [day] }), ist('2026-12-28T07:00:00'))).toBeNull()
  })
})

describe('saveResidentHandoffNoteSchema', () => {
  it('needs at least 5 characters and parses multipart fields', () => {
    expect(saveResidentHandoffNoteSchema.safeParse({ note: ' ok ' }).success).toBe(false)
    const parsed = saveResidentHandoffNoteSchema.parse({
      note: 'BP stable, watch fluids',
      removeVoiceNote: 'true',
      removePhotoIds: '3f1c2a4e-0b7d-4c1e-9a55-2d6f8e1b7c90',
    })
    expect(parsed.removeVoiceNote).toBe(true)
    expect(parsed.removePhotoIds).toHaveLength(1)
  })
})
