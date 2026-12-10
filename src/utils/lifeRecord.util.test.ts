import { describe, expect, it } from 'vitest'
import { assertValidDeathMoment, momentOfDeath } from './lifeRecord.util.js'

const incident = momentOfDeath('2026-12-08', '17:12')
const now = momentOfDeath('2026-12-08', '18:00')

describe('momentOfDeath', () => {
  it('reads the date and time as Indian time', () => {
    expect(incident.toISOString()).toBe('2026-12-08T11:42:00.000Z')
    expect(momentOfDeath('2026-12-08', '00:10').toISOString()).toBe('2026-12-07T18:40:00.000Z')
  })
})

describe('assertValidDeathMoment', () => {
  it('accepts the incident minute through the current minute', () => {
    expect(() => assertValidDeathMoment(incident, now, incident)).not.toThrow()
    expect(() => assertValidDeathMoment(now, now, incident)).not.toThrow()
  })

  it('rejects a future time', () => {
    expect(() => assertValidDeathMoment(momentOfDeath('2026-12-08', '18:01'), now)).toThrow(/future/)
  })

  it('rejects a time before the incident', () => {
    expect(() => assertValidDeathMoment(momentOfDeath('2026-12-08', '17:11'), now, incident)).toThrow(/before/)
  })
})
