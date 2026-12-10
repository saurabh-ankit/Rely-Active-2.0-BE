import type { Request, Response } from 'express'
import { describe, expect, it, vi } from 'vitest'
import { HttpError } from './error/http-error.js'
import { blockDeceasedWrites } from './blockDeceasedWrites.js'

vi.mock('../models/deceasedGuard.js', () => ({
  assertSubjectAlive: async () => {
    throw new HttpError(409, 'Death recorded')
  },
}))

const residentId = '11111111-1111-1111-1111-111111111111'

async function run(method: string, path: string, id = residentId) {
  const next = vi.fn()
  const status = vi.fn(() => ({ json: vi.fn() }))
  await blockDeceasedWrites(
    { method, path, params: { residentId: id } } as unknown as Request,
    { locals: {}, status } as unknown as Response,
    next,
  )
  return next.mock.calls.length ? 'allowed' : 'blocked'
}

describe('blockDeceasedWrites', () => {
  it('blocks adding, editing and deleting records', async () => {
    expect(await run('POST', '/vitals')).toBe('blocked')
    expect(await run('PUT', '/medications/x')).toBe('blocked')
    expect(await run('DELETE', '/allergies/x')).toBe('blocked')
    expect(await run('POST', '/documents')).toBe('blocked')
  })

  it('allows reading, the MCCD and the household record', async () => {
    expect(await run('GET', '/vitals')).toBe('allowed')
    expect(await run('PUT', '/life-record/document')).toBe('allowed')
    expect(await run('PUT', '/')).toBe('allowed')
    expect(await run('POST', '/x', 'billing')).toBe('allowed')
  })
})
