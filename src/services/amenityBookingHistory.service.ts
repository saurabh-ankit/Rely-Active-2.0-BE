import { QueryTypes } from 'sequelize'
import sequelize from '../config/db/index.js'
import type { AmenitySlotConfig } from '../models/amenitySlotConfig.model.js'
import { AmenityBookingUnit, type AmenityBookingUnitType } from '../models/amenitySlotConfig.model.js'
import { AmenityKind } from '../models/amenity.model.js'
import { qrPayloadOf } from '../utils/amenityBookingCode.util.js'
import { todayYmdLocal } from '../utils/roster.util.js'
import {
  RideStatus,
  bookingRangeView,
  formatTimeLabel,
  rideStatusOf,
  type RideStatusType,
} from './amenityBooking.service.js'

/**
 * Amenity booking history for one property: every slot booking across dates, for all
 * amenities or one. Filtering, counting and paging happen in SQL.
 *
 * Status shown = stored status + date + ride markers.
 */

export const HISTORY_STATUSES = ['UPCOMING', 'IN_RIDE', 'COMPLETED', 'CANCELLED'] as const
export type HistoryStatus = (typeof HISTORY_STATUSES)[number]

export interface BookingHistoryParams {
  locationId: string
  amenityId: string | null
  from: string
  to: string
  status: HistoryStatus | null
  search: string | null
  page: number
  pageSize: number
}

export interface BookingHistoryRow {
  id: string
  amenityId: string
  amenityName: string
  amenityKind: 'STANDARD' | 'TRANSPORTATION'
  bookingUnit: AmenityBookingUnitType
  date: string
  /** Last day booked (inclusive); equals date for single-day bookings. */
  lastDate: string
  /** Overnight stays: the morning the guest leaves. */
  checkOutDate: string | null
  /** e.g. "10:00 AM – 11:00 AM", "All day", "Check-in 11:00 AM". */
  timeLabel: string
  unitCount: number
  unitPrice: number | null
  chargeAmount: number | null
  /** Who the booking is for. */
  personName: string
  relation: string | null
  /** The household's resident when booked for a family member. */
  householdName: string | null
  unitNumber: string | null
  vehicleId: string | null
  vehicleName: string | null
  vehicleNumber: string | null
  driverUserId: string | null
  driverName: string | null
  blockName: string | null
  floorName: string | null
  /** Staff name, or "Resident app" for bookings made by residents themselves. */
  bookedBy: string
  notes: string | null
  status: HistoryStatus
  rideStatus: RideStatusType | null
  rideStartedAt: string | null
  rideCompletedAt: string | null
  rideCompletedBy: string | null
  createdAt: string
  cancelledAt: string | null
  cancelledBy: string | null
  /** Number the resident reads out at the amenity. */
  bookingRef: string | null
  /** Text encoded in the booking's QR code. */
  qrCode: string | null
  /** Checked in by Amenities Staff. */
  arrivedAt: string | null
  arrivedBy: string | null
  arrivalMethod: 'QR' | 'MANUAL' | null
}

export interface BookingHistoryResult {
  rows: BookingHistoryRow[]
  total: number
  page: number
  pageSize: number
  /** Counts for the date range, amenity and search (the status filter left out). */
  summary: {
    total: number
    upcoming: number
    arrived: number
    completed: number
    cancelled: number
    charges: number
  }
}

type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const LAST_DAY = 'COALESCE(b.endDate, b.date)'

const STATUS_SQL: Record<HistoryStatus, string> = {
  UPCOMING: `b.status = 'BOOKED' AND b.arrivedAt IS NULL AND ${LAST_DAY} >= :today`,
  IN_RIDE: `b.status = 'BOOKED' AND b.arrivedAt IS NOT NULL AND b.rideCompletedAt IS NULL`,
  COMPLETED: `b.status = 'BOOKED' AND (b.rideCompletedAt IS NOT NULL OR (b.arrivedAt IS NULL AND ${LAST_DAY} < :today))`,
  CANCELLED: `b.status = 'CANCELLED'`,
}

const FROM_SQL = `
  FROM amenity_slot_bookings b
  JOIN amenity_slot_configs c ON c.id = b.slotConfigId
  JOIN property_amenities pa ON pa.id = c.propertyAmenityId
  JOIN amenities a ON a.id = pa.amenityId
  LEFT JOIN amenity_vehicles v ON v.id = b.vehicleId AND v.isDeleted = 0
  LEFT JOIN resident_family_members fm ON fm.id = b.familyMemberId
  LEFT JOIN residents r ON r.id = COALESCE(fm.residentId, b.residentId)
  LEFT JOIN property_units pu ON pu.id = r.unitId
  LEFT JOIN property_floors pf ON pf.id = pu.floorId
  LEFT JOIN property_blocks pb ON pb.id = pf.blockId`

const fullName = (first?: string | null, last?: string | null) => [first, last].filter(Boolean).join(' ').trim()

const ymd = (v: unknown): string => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '').slice(0, 10))

const timeLabelOf = (r: Row, unit: AmenityBookingUnitType): string => {
  if (unit === AmenityBookingUnit.FULL_DAY) return 'All day'
  const start = formatTimeLabel(Number(r.startMinutes))
  if (unit === AmenityBookingUnit.NIGHT) {
    const out = r.checkOutMinutes != null ? `, check-out ${formatTimeLabel(Number(r.checkOutMinutes))}` : ''
    return `Check-in ${start}${out}`
  }
  const end = r.endMinutes ?? (r.durationMin != null ? Number(r.startMinutes) + Number(r.durationMin) : null)
  return end != null ? `${start} – ${formatTimeLabel(Number(end))}` : start
}

const statusOf = (r: Row, today: string): HistoryStatus => {
  const ride = rideStatusOf({
    amenityKind: r.amenityKind,
    status: r.status,
    arrivedAt: r.arrivedAt,
    rideCompletedAt: r.rideCompletedAt,
  })
  if (ride === RideStatus.CANCELLED) return 'CANCELLED'
  if (ride === RideStatus.IN_RIDE) return 'IN_RIDE'
  if (ride === RideStatus.COMPLETED) return 'COMPLETED'
  return ymd(r.lastDate) < today ? 'COMPLETED' : 'UPCOMING'
}

export async function getAmenityBookingHistory(params: BookingHistoryParams): Promise<BookingHistoryResult> {
  const today = todayYmdLocal()
  const conditions = [
    'b.isDeleted = 0',
    'pa.propertyId = :loc',
    // Overlaps the range (stays and full-day bookings can span several days)
    `b.date <= :to AND ${LAST_DAY} >= :from`,
  ]
  if (params.amenityId) conditions.push('pa.amenityId = :amenityId')
  const search = params.search?.trim()
  if (search) {
    conditions.push(`(
      CONCAT_WS(' ', r.firstName, r.lastName) LIKE :search
      OR CONCAT_WS(' ', fm.firstName, fm.lastName) LIKE :search
      OR pu.unit_number LIKE :search
      OR b.bookingRef LIKE :search
    )`)
  }
  const where = `WHERE ${conditions.join(' AND ')}`
  const statusWhere = params.status ? ` AND ${STATUS_SQL[params.status]}` : ''

  const replacements = {
    loc: params.locationId,
    amenityId: params.amenityId,
    from: params.from,
    to: params.to,
    today,
    search: `%${search ?? ''}%`,
    limit: params.pageSize,
    offset: (params.page - 1) * params.pageSize,
  }
  const select = (sql: string) => sequelize.query<Row>(sql, { replacements, type: QueryTypes.SELECT })

  const [summaryRows, countRows, rows] = await Promise.all([
    select(
      `SELECT COUNT(*) AS total,
              SUM(${STATUS_SQL.UPCOMING}) AS upcoming,
               SUM(${STATUS_SQL.IN_RIDE}) AS inRide,
               SUM(${STATUS_SQL.COMPLETED}) AS completed,
               SUM(${STATUS_SQL.CANCELLED}) AS cancelled,
              COALESCE(SUM(CASE WHEN b.status = 'BOOKED' THEN b.chargeAmount END), 0) AS charges
       ${FROM_SQL} ${where}`,
    ),
    select(`SELECT COUNT(*) AS total ${FROM_SQL} ${where}${statusWhere}`),
    select(
      `SELECT b.id, b.date, b.endDate, ${LAST_DAY} AS lastDate, b.startMinutes, b.endMinutes, b.unitCount,
              b.unitPrice, b.chargeAmount, b.notes, b.status, b.createdAt, b.updatedAt, b.createdBy, b.updatedBy,
              b.familyMemberId, b.bookingRef, b.qrToken, b.arrivedAt, b.arrivalMethod,
              b.rideCompletedAt, b.rideCompletedBy, b.vehicleId, b.driverUserId,
              v.name AS vehicleName, v.vehicleNumber,
              c.bookingUnit, c.durationMin, c.checkOutMinutes,
              a.id AS amenityId, a.name AS amenityName, a.amenityKind,
              r.firstName AS rFirst, r.lastName AS rLast,
              fm.firstName AS fmFirst, fm.lastName AS fmLast, fm.relation,
              pu.unit_number AS unitNumber, pb.block_name AS blockName, pb.is_virtual AS blockVirtual,
              pf.floor_name AS floorName, pf.floor_number AS floorNumber, pf.is_virtual AS floorVirtual,
              du.firstName AS dFirst, du.lastName AS dLast, duu.username AS dUsername,
              cu.firstName AS byFirst, cu.lastName AS byLast, cuu.username AS byUsername,
              xu.firstName AS xFirst, xu.lastName AS xLast, xuu.username AS xUsername,
              au.firstName AS aFirst, au.lastName AS aLast, auu.username AS aUsername,
              ku.firstName AS kFirst, ku.lastName AS kLast, kuu.username AS kUsername
       ${FROM_SQL}
       LEFT JOIN user_details du ON du.userId = b.driverUserId
       LEFT JOIN users duu ON duu.id = b.driverUserId
       LEFT JOIN user_details cu ON cu.userId = b.createdBy
       LEFT JOIN users cuu ON cuu.id = b.createdBy
       LEFT JOIN user_details xu ON xu.userId = b.updatedBy
       LEFT JOIN users xuu ON xuu.id = b.updatedBy
        LEFT JOIN user_details au ON au.userId = b.arrivedBy
        LEFT JOIN users auu ON auu.id = b.arrivedBy
        LEFT JOIN user_details ku ON ku.userId = b.rideCompletedBy
        LEFT JOIN users kuu ON kuu.id = b.rideCompletedBy
        ${where}${statusWhere}
       ORDER BY b.date DESC, b.startMinutes DESC, b.createdAt DESC
       LIMIT :limit OFFSET :offset`,
    ),
  ])

  const s = summaryRows[0] ?? {}
  return {
    rows: rows.map((r) => {
      const unit = (r.bookingUnit as AmenityBookingUnitType) || AmenityBookingUnit.SLOT
      const range = bookingRangeView(
        {
          date: ymd(r.date),
          endDate: r.endDate ? ymd(r.endDate) : null,
          startMinutes: Number(r.startMinutes),
          endMinutes: r.endMinutes,
          unitCount: r.unitCount,
          unitPrice: r.unitPrice,
          chargeAmount: r.chargeAmount,
        },
        { bookingUnit: unit } as AmenitySlotConfig,
      )
      const resident = fullName(r.rFirst, r.rLast) || null
      const isFamily = !!r.familyMemberId
      const status = statusOf(r, today)
      const staff = (first: unknown, last: unknown, username: unknown) =>
        fullName(first as string, last as string) || (username as string) || null
      return {
        id: r.id,
        amenityId: r.amenityId,
        amenityName: r.amenityName,
        amenityKind: r.amenityKind === AmenityKind.TRANSPORTATION ? AmenityKind.TRANSPORTATION : AmenityKind.STANDARD,
        bookingUnit: unit,
        date: ymd(r.date),
        lastDate: ymd(r.lastDate),
        checkOutDate: range.checkOutDate,
        timeLabel: timeLabelOf(r, unit),
        unitCount: range.unitCount,
        unitPrice: range.unitPrice,
        chargeAmount: range.chargeAmount,
        personName: (isFamily ? fullName(r.fmFirst, r.fmLast) : resident) || (isFamily ? 'Family member' : 'Resident'),
        relation: isFamily ? r.relation || null : null,
        householdName: isFamily ? resident : null,
        unitNumber: r.unitNumber || null,
        vehicleId: r.vehicleId || null,
        vehicleName: r.vehicleName || null,
        vehicleNumber: r.vehicleNumber || null,
        driverUserId: r.driverUserId || null,
        driverName: r.driverUserId ? staff(r.dFirst, r.dLast, r.dUsername) || 'Staff' : null,
        blockName: Number(r.blockVirtual) ? null : r.blockName || null,
        floorName: Number(r.floorVirtual)
          ? null
          : r.floorName || (r.floorNumber != null ? `Floor ${r.floorNumber}` : null),
        // Resident-app bookings are saved without a staff user
        bookedBy: r.createdBy ? staff(r.byFirst, r.byLast, r.byUsername) || 'Staff' : 'Resident app',
        notes: r.notes || null,
        status,
        rideStatus: rideStatusOf({
          amenityKind: r.amenityKind,
          status: r.status,
          arrivedAt: r.arrivedAt,
          rideCompletedAt: r.rideCompletedAt,
        }),
        rideStartedAt: r.arrivedAt
          ? r.arrivedAt instanceof Date
            ? r.arrivedAt.toISOString()
            : String(r.arrivedAt)
          : null,
        rideCompletedAt: r.rideCompletedAt
          ? r.rideCompletedAt instanceof Date
            ? r.rideCompletedAt.toISOString()
            : String(r.rideCompletedAt)
          : null,
        rideCompletedBy: r.rideCompletedAt ? staff(r.kFirst, r.kLast, r.kUsername) || 'Staff' : null,
        createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt),
        cancelledAt:
          status === 'CANCELLED'
            ? r.updatedAt instanceof Date
              ? r.updatedAt.toISOString()
              : String(r.updatedAt)
            : null,
        cancelledBy:
          status === 'CANCELLED'
            ? r.updatedBy
              ? staff(r.xFirst, r.xLast, r.xUsername) || 'Staff'
              : 'Resident app'
            : null,
        bookingRef: r.bookingRef || null,
        qrCode: qrPayloadOf(r.qrToken || null),
        arrivedAt: r.arrivedAt ? (r.arrivedAt instanceof Date ? r.arrivedAt.toISOString() : String(r.arrivedAt)) : null,
        arrivedBy: r.arrivedAt ? staff(r.aFirst, r.aLast, r.aUsername) || 'Staff' : null,
        arrivalMethod: r.arrivalMethod || null,
      }
    }),
    total: Number(countRows[0]?.total ?? 0),
    page: params.page,
    pageSize: params.pageSize,
    summary: {
      total: Number(s.total ?? 0),
      upcoming: Number(s.upcoming ?? 0),
      arrived: Number(s.inRide ?? 0),
      completed: Number(s.completed ?? 0),
      cancelled: Number(s.cancelled ?? 0),
      charges: Number(s.charges ?? 0),
    },
  }
}
