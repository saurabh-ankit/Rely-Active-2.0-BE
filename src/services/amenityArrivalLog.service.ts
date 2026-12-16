import { QueryTypes } from 'sequelize'
import sequelize from '../config/db/index.js'

/**
 * Arrival log of one property for the web: residents Amenities Staff checked in, and refused
 * attempts (wrong amenity, cancelled, too early, …). Plain lookups (VERIFIED) are not listed.
 */

export interface ArrivalLogParams {
  locationId: string
  amenityId: string | null
  action: 'ARRIVED' | 'REFUSED' | null
  from: string
  to: string
  page: number
  pageSize: number
}

type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const fullName = (first?: string | null, last?: string | null) => [first, last].filter(Boolean).join(' ').trim()

/** Readable reasons for refused attempts. */
export const ARRIVAL_REFUSAL_LABELS: Record<string, string> = {
  NOT_FOUND: 'No booking with this code',
  INVALID_CODE: 'Not a booking code',
  CANCELLED: 'Booking cancelled',
  NOT_ASSIGNED: 'Amenity not assigned to this staff member',
  WRONG_AMENITY: 'Booking is for another amenity',
  ALREADY_ARRIVED: 'Already checked in',
  PAUSED: "Resident's services on hold",
  TOO_EARLY: 'Too early',
  ENDED: 'Booking had ended',
}

export async function getAmenityArrivalLog(params: ArrivalLogParams) {
  const conditions = [
    'l.locationId = :loc',
    "l.action IN ('ARRIVED','REFUSED')",
    'l.createdAt >= :fromTs AND l.createdAt < DATE_ADD(:toTs, INTERVAL 1 DAY)',
  ]
  if (params.action) conditions.push('l.action = :action')
  if (params.amenityId) conditions.push('pa.amenityId = :amenityId')
  const where = `WHERE ${conditions.join(' AND ')}`
  const from = `
    FROM amenity_arrival_logs l
    LEFT JOIN property_amenities pa ON pa.id = l.propertyAmenityId
    LEFT JOIN amenities a ON a.id = pa.amenityId
    LEFT JOIN amenity_slot_bookings b ON b.id = l.bookingId
    LEFT JOIN resident_family_members fm ON fm.id = b.familyMemberId
    LEFT JOIN residents r ON r.id = COALESCE(fm.residentId, b.residentId)
    LEFT JOIN property_units pu ON pu.id = r.unitId
    LEFT JOIN user_details sd ON sd.userId = l.staffUserId
    LEFT JOIN users su ON su.id = l.staffUserId`
  const replacements = {
    loc: params.locationId,
    action: params.action,
    amenityId: params.amenityId,
    fromTs: params.from,
    toTs: params.to,
    limit: params.pageSize,
    offset: (params.page - 1) * params.pageSize,
  }
  const select = (sql: string) => sequelize.query<Row>(sql, { replacements, type: QueryTypes.SELECT })

  const [counts, rows] = await Promise.all([
    select(
      `SELECT COUNT(*) AS total, SUM(l.action = 'ARRIVED') AS arrived, SUM(l.action = 'REFUSED') AS refused ${from} ${where}`,
    ),
    select(
      `SELECT l.id, l.action, l.method, l.reason, l.codeEntered, l.createdAt, l.bookingId,
              a.name AS amenityName, b.bookingRef, b.date AS bookingDate, b.familyMemberId,
              r.firstName AS rFirst, r.lastName AS rLast, fm.firstName AS fmFirst, fm.lastName AS fmLast,
              pu.unit_number AS unitNumber,
              sd.firstName AS sFirst, sd.lastName AS sLast, su.username AS sUsername
       ${from} ${where}
       ORDER BY l.createdAt DESC
       LIMIT :limit OFFSET :offset`,
    ),
  ])

  const c = counts[0] ?? {}
  return {
    rows: rows.map((r) => ({
      id: r.id,
      action: r.action as 'ARRIVED' | 'REFUSED',
      method: r.method as 'QR' | 'MANUAL',
      reason: r.reason || null,
      reasonLabel: r.reason ? ARRIVAL_REFUSAL_LABELS[r.reason] || r.reason : null,
      code: r.bookingRef || r.codeEntered || null,
      at: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt),
      amenityName: r.amenityName || null,
      bookingDate: r.bookingDate ? String(r.bookingDate).slice(0, 10) : null,
      personName: r.bookingId
        ? (r.familyMemberId ? fullName(r.fmFirst, r.fmLast) : fullName(r.rFirst, r.rLast)) || 'Resident'
        : null,
      unitNumber: r.unitNumber || null,
      staffName: fullName(r.sFirst, r.sLast) || r.sUsername || 'Staff',
    })),
    total: Number(c.total ?? 0),
    page: params.page,
    pageSize: params.pageSize,
    summary: { arrived: Number(c.arrived ?? 0), refused: Number(c.refused ?? 0) },
  }
}
