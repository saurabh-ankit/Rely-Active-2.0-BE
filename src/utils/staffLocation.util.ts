import { Property, Role, UserLocation } from '../models/index.js'
import { businessClock } from './roster.util.js'
import { addDaysYmd, businessNow, listStaffDuties, type StaffDuty } from './staffAvailability.util.js'

/**
 * Staff who work at several properties: the staff app shows one property at a time. The active
 * property is the one the app asked for (its switcher), else where they are on shift now, else
 * where their next shift (within a day) is, else their default.
 */

export interface StaffLocationInfo {
  locationId: string
  name: string
  roleCode: string | null
  onShiftNow: boolean
  nextShift: { shiftName: string; roleLabel: string | null; start: string; end: string } | null
}

const fmt = (d: Date) => d.toISOString().slice(0, 16).replace('T', ' ')

const ADMIN_CODES = ['ADMIN', 'SUPER_ADMIN']

/**
 * The staff member's active rows. A Doctor or Nurse who is also a Property Admin works in the
 * staff app only at their medical properties: admin-only rows are left out when they hold others.
 */
async function staffPostings(userId: string) {
  const rows = (await UserLocation.findAll({
    where: { userId, isDeleted: false, isActive: true },
    attributes: ['locId', 'createdAt'],
    include: [
      { model: Role, as: 'role', attributes: ['code'] },
      { model: Property, as: 'property', attributes: ['id', 'property_name'] },
    ],
    order: [['createdAt', 'ASC']],
  })) as Array<UserLocation & { role?: Role; property?: Property }>
  const isAdminRow = (r: { role?: Role }) => ADMIN_CODES.includes((r.role?.code || '').toUpperCase())
  return rows.some((r) => !isAdminRow(r)) ? rows.filter((r) => !isAdminRow(r)) : rows
}

async function dutiesAround(userId: string): Promise<{ now: Date; duties: StaffDuty[] }> {
  const clock = businessClock()
  const duties = await listStaffDuties(userId, addDaysYmd(clock.ymd, -1), addDaysYmd(clock.ymd, 1))
  return { now: businessNow(clock), duties }
}

/** The property a staff-app request should use (see file comment). */
export async function resolveStaffActiveLocation(
  userId: string,
  requested: string | null | undefined,
  fallback: string | null,
): Promise<string | null> {
  const postings = await staffPostings(userId)
  const locIds = [...new Set(postings.map((p) => p.locId))]
  if (locIds.length === 0) return requested || fallback
  if (requested && locIds.includes(requested)) return requested
  if (locIds.length === 1) return locIds[0]!

  const { now, duties } = await dutiesAround(userId)
  const mine = duties.filter((d) => locIds.includes(d.locationId))
  const current = mine.find((d) => d.start <= now && now < d.end)
  if (current) return current.locationId
  const next = mine.find((d) => d.start > now)
  if (next) return next.locationId
  return fallback && locIds.includes(fallback) ? fallback : locIds[0]!
}

/** Every property the staff member works at, with what's on now and next there. */
export async function describeStaffLocations(userId: string): Promise<StaffLocationInfo[]> {
  const postings = await staffPostings(userId)
  const { now, duties } = await dutiesAround(userId)
  const seen = new Set<string>()
  const out: StaffLocationInfo[] = []
  for (const p of postings) {
    if (seen.has(p.locId)) continue
    seen.add(p.locId)
    const here = duties.filter((d) => d.locationId === p.locId)
    const next = here.find((d) => d.start > now) || null
    out.push({
      locationId: p.locId,
      name: p.property?.property_name || 'Property',
      roleCode: p.role?.code || null,
      onShiftNow: here.some((d) => d.start <= now && now < d.end),
      nextShift: next
        ? { shiftName: next.shiftName, roleLabel: next.roleLabel, start: fmt(next.start), end: fmt(next.end) }
        : null,
    })
  }
  return out
}

/** Properties the staff member works at (active postings). */
export async function staffLocationIds(userId: string): Promise<string[]> {
  return [...new Set((await staffPostings(userId)).map((p) => p.locId))]
}

const PROPERTY_KEYS = ['locId', 'locationId', 'propertyId', 'loc_id', 'location_id', 'property_id']
const ANY_PROPERTY = new Set(['', 'all', 'global', '00000000-0000-0000-0000-000000000000'])

/**
 * Staff app: the active property is the only property. A property sent by a screen (query or body)
 * must be one of the employee's; it is then replaced with the active one, so every API answers for
 * the property chosen in the app's switcher. Returns an error message, or null when fine.
 */
export function scopeStaffRequestToProperty(
  req: { query: unknown; body?: unknown },
  staffLocIds: string[],
  activeLocationId: string | null,
): string | null {
  if (!activeLocationId || staffLocIds.length === 0) return null
  const scope = (src: Record<string, unknown> | null | undefined): Record<string, unknown> | null => {
    if (!src || typeof src !== 'object') return null
    let changed: Record<string, unknown> | null = null
    for (const key of PROPERTY_KEYS) {
      const value = src[key]
      if (typeof value !== 'string' || ANY_PROPERTY.has(value.trim())) continue
      if (!staffLocIds.includes(value.trim())) throw new Error('This property is not one of yours.')
      if (value.trim() !== activeLocationId) {
        changed = changed ?? { ...src }
        changed[key] = activeLocationId
      }
    }
    return changed
  }
  try {
    const query = scope(req.query as Record<string, unknown>)
    if (query) {
      Object.defineProperty(req, 'query', { value: query, writable: true, configurable: true, enumerable: true })
    }
    const body = req.body as Record<string, unknown> | undefined
    const scopedBody = body && !Array.isArray(body) ? scope(body) : null
    if (scopedBody && body) Object.assign(body, scopedBody)
    return null
  } catch (err) {
    return err instanceof Error ? err.message : 'Invalid property'
  }
}

/** The property a staff-app request works on (chosen in `authenticate`). */
export function activePropertyOf(req: {
  locationId?: string | null
  user?: { defaultLocationId?: string | null }
}): string | null {
  return req.locationId || req.user?.defaultLocationId || null
}
