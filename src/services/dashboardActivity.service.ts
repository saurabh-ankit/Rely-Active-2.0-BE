import { ResidentStatus } from '../enums/resident.enum.js'
import { OFFSET_MIN, type Row } from './dashboardQuery.service.js'

/**
 * The dashboard's "Recent activity" feed: the latest things done at a property, across every module the
 * viewer can open. There is no shared audit table, so each kind of activity is read from its own table
 * and the newest rows are merged.
 */

export const RECENT_ACTIVITY_LIMIT = 10

export type ActivityModule =
  'TICKETS' | 'GNS' | 'BILLING' | 'RESIDENT' | 'MEDICAL' | 'FNB' | 'EVENTS' | 'INVENTORY' | 'ASSET'

export interface ActivityItem {
  type: string
  module: ActivityModule
  title: string
  detail: string | null
  /** Who did it (staff or resident), when recorded. */
  actor: string | null
  /** Where the item opens in the web app. */
  href: string | null
  at: string
}

type Query = <T extends Row = Row>(sql: string, extra?: Record<string, unknown>) => Promise<T[]>

/** A staff user's name, else a resident's, for an id column. */
const actor = (col: string) => `COALESCE(
  (SELECT NULLIF(TRIM(CONCAT(ud.firstName, ' ', COALESCE(ud.lastName, ''))), '') FROM user_details ud WHERE ud.userId = ${col} LIMIT 1),
  (SELECT NULLIF(TRIM(CONCAT(ar.firstName, ' ', COALESCE(ar.lastName, ''))), '') FROM residents ar WHERE ar.id = ${col} LIMIT 1)
)`

/** The family member's name when the row is theirs, else the resident's. */
const personName = (r: string, fm?: string) => {
  const resident = `TRIM(CONCAT(COALESCE(${r}.firstName, ''), ' ', COALESCE(${r}.lastName, '')))`
  return fm ? `COALESCE(TRIM(CONCAT(${fm}.firstName, ' ', COALESCE(${fm}.lastName, ''))), ${resident})` : resident
}

const familyJoin = (alias: string, table: string) =>
  `LEFT JOIN resident_family_members ${alias} ON ${alias}.id = ${table}.familyMemberId`

/** Joins the non-empty parts with ' · ', so missing details simply drop out. */
const parts = (...cols: string[]) =>
  `NULLIF(CONCAT_WS(' · ', ${cols.map((c) => `NULLIF(TRIM(${c}), '')`).join(', ')}), '')`

const rupees = (col: string) => `CONCAT('₹', FORMAT(${col}, 0))`
const flat = (col: string) => `CONCAT('Flat ', ${col})`
const residentHref = (col: string) => `CONCAT('/admin/residents/details/', ${col})`

/** A DATE column (local day) as a UTC DATETIME, so it sorts with the other timestamps. */
const localDay = (col: string) => `DATE_SUB(CAST(${col} AS DATETIME), INTERVAL ${OFFSET_MIN} MINUTE)`

interface Source {
  module: ActivityModule
  /** SELECT … returning type, title, detail, actor, href, at; ordered and limited by the builder. */
  sql: (at: (col: string) => string) => string
}

const SOURCES: Source[] = [
  // ── Tickets ────────────────────────────────────────────────────────────────
  {
    module: 'TICKETS',
    sql: (at) => `SELECT 'ticket' AS type, CONCAT('Ticket ', t.ticketNumber, ' raised') AS title, t.title AS detail,
        ${actor('COALESCE(t.raisedByUserId, t.createdBy)')} AS actor,
        CONCAT('/admin/tickets?ticketId=', t.id) AS href, t.createdAt AS at
      FROM tickets t WHERE ${at('t.locId')}`,
  },
  {
    module: 'TICKETS',
    sql: (at) => `SELECT 'ticket_assigned', CONCAT('Ticket ', t.ticketNumber, ' assigned'), t.title,
        COALESCE(${actor('l.performedByUserId')}, l.performedByName),
        CONCAT('/admin/tickets?ticketId=', t.id), l.createdAt
      FROM ticket_activity_logs l JOIN tickets t ON t.id = l.ticketId AND ${at('t.locId')}
      WHERE l.activityType = 'ASSIGNED'`,
  },
  {
    module: 'TICKETS',
    sql: (at) => `SELECT 'ticket_escalated', CONCAT('Ticket ', t.ticketNumber, ' escalated'),
        ${parts('t.title', 't.escalationReason')}, COALESCE(t.escalatedByName, ${actor('t.escalatedByUserId')}),
        CONCAT('/admin/tickets?ticketId=', t.id), t.escalatedAt
      FROM tickets t WHERE ${at('t.locId')} AND t.escalatedAt IS NOT NULL`,
  },
  {
    module: 'TICKETS',
    sql: (at) => `SELECT 'ticket_resolved', CONCAT('Ticket ', t.ticketNumber, ' resolved'), t.title,
        ${actor('COALESCE(t.completedByUserId, t.closedByUserId)')},
        CONCAT('/admin/tickets?ticketId=', t.id), COALESCE(t.resolvedAt, t.closedAt)
      FROM tickets t WHERE ${at('t.locId')} AND COALESCE(t.resolvedAt, t.closedAt) IS NOT NULL`,
  },

  // ── Gate & security: check-ins ─────────────────────────────────────────────
  {
    module: 'GNS',
    sql: (at) => `SELECT 'visitor', CONCAT(g.visitorType, ' checked in'),
        ${parts(
          'g.visitorName',
          `IF(g.numberOfPeople > 1, CONCAT(g.numberOfPeople, ' people'), NULL)`,
          `IF(u.unit_number IS NULL, NULL, ${flat('u.unit_number')})`,
          'g.vehicleNumber',
        )},
        ${actor('g.clockedInBy')}, '/admin/visitor-history', g.clockedInAt
      FROM gate_entries g LEFT JOIN property_units u ON u.id = g.unitId
      WHERE ${at('g.locId')} AND g.clockedInAt IS NOT NULL`,
  },

  // ── Billing ────────────────────────────────────────────────────────────────
  {
    module: 'BILLING',
    sql: (at) => `SELECT 'payment', CONCAT('Payment ', rc.receiptNumber, ' received'),
        ${parts(rupees('rc.paidAmount'), flat(`COALESCE(i.billToUnitNumber, '-')`), 'rc.paymentMethod')},
        ${actor('rc.createdBy')},
        CONCAT('/admin/billing-management/invoice/', i.unitId, '?tab=invoices'), rc.createdAt
      FROM receipts rc JOIN invoices i ON i.id = rc.invoiceId AND ${at('i.propertyId')}
      WHERE rc.isDeleted = 0`,
  },
  {
    module: 'BILLING',
    sql: (at) => `SELECT 'invoice', CONCAT('Invoice ', i.invoiceNumber, ' generated'),
        ${parts(rupees('i.discountedAmount'), flat(`COALESCE(i.billToUnitNumber, '-')`), 'i.billToName')},
        ${actor('i.createdBy')},
        CONCAT('/admin/billing-management/invoice/', i.unitId, '?tab=invoices'), i.createdAt
      FROM invoices i WHERE i.isDeleted = 0 AND ${at('i.propertyId')}`,
  },

  // ── Residents ──────────────────────────────────────────────────────────────
  {
    module: 'RESIDENT',
    sql: (at) => `SELECT 'resident', 'Resident onboarded',
        ${parts(personName('r'), `IF(u.unit_number IS NULL, NULL, ${flat('u.unit_number')})`)},
        ${actor('r.createdBy')}, ${residentHref('r.id')}, r.createdAt
      FROM residents r LEFT JOIN property_units u ON u.id = r.unitId
      WHERE r.isDeleted = 0 AND ${at('r.locId')}`,
  },
  {
    module: 'RESIDENT',
    sql: (at) => `SELECT 'resident_moved', 'Resident moved flat',
        ${parts(personName('r'), `CONCAT(COALESCE(fu.unit_number, '-'), ' → ', COALESCE(tu.unit_number, '-'))`)},
        ${actor('m.createdBy')}, ${residentHref('r.id')}, m.createdAt
      FROM resident_unit_moves m JOIN residents r ON r.id = m.residentId AND ${at('r.locId')}
      LEFT JOIN property_units fu ON fu.id = m.fromUnitId
      LEFT JOIN property_units tu ON tu.id = m.toUnitId
      WHERE m.isDeleted = 0`,
  },
  {
    module: 'RESIDENT',
    sql: (at) => `SELECT 'resident_moved_out', 'Resident moved out',
        ${parts(personName('r'), `IF(u.unit_number IS NULL, NULL, ${flat('u.unit_number')})`)},
        ${actor('r.updatedBy')}, ${residentHref('r.id')}, ${localDay('r.moveOutDate')}
      FROM residents r LEFT JOIN property_units u ON u.id = r.unitId
      WHERE r.isDeleted = 0 AND ${at('r.locId')} AND r.status = '${ResidentStatus.MOVED_OUT}'
        AND r.moveOutDate IS NOT NULL AND r.moveOutDate <= CURDATE()`,
  },
  {
    module: 'RESIDENT',
    sql: (at) => `SELECT 'document', 'Document uploaded', ${parts('d.name', personName('r'))},
        ${actor('d.createdBy')}, ${residentHref('r.id')}, d.createdAt
      FROM resident_documents d JOIN residents r ON r.id = d.residentId
      WHERE d.isDeleted = 0 AND ${at('d.locationId')}`,
  },
  {
    // Amenity bookings are resident data: shown with the Resident module.
    module: 'RESIDENT',
    sql: (at) => `SELECT 'amenity', CONCAT(a.name, ' booked'),
        ${parts(personName('r', 'fm'), `DATE_FORMAT(b.date, '%d %b')`, `IF(b.chargeAmount > 0, ${rupees('b.chargeAmount')}, NULL)`)},
        ${actor('b.createdBy')}, '/admin/amenities', b.createdAt
      FROM amenity_slot_bookings b
      JOIN amenity_slot_configs c ON c.id = b.slotConfigId
      JOIN property_amenities pa ON pa.id = c.propertyAmenityId AND ${at('pa.propertyId')}
      JOIN amenities a ON a.id = pa.amenityId
      LEFT JOIN residents r ON r.id = b.residentId ${familyJoin('fm', 'b')}
      WHERE b.isDeleted = 0 AND b.status <> 'CANCELLED'`,
  },

  // ── Medical ────────────────────────────────────────────────────────────────
  {
    module: 'MEDICAL',
    sql: (at) => `SELECT 'appointment', 'Appointment attended', ${parts(personName('r', 'fm'), 'da.slotTimeRange')},
        ${actor('da.updatedBy')}, ${residentHref('da.residentId')}, da.attendedAt
      FROM doctor_appointments da LEFT JOIN residents r ON r.id = da.residentId ${familyJoin('fm', 'da')}
      WHERE da.isDeleted = 0 AND ${at('da.locationId')} AND da.status = 'ATTENDED' AND da.attendedAt IS NOT NULL`,
  },
  {
    module: 'MEDICAL',
    sql: (at) => `SELECT 'appointment_cancelled', 'Appointment cancelled',
        ${parts(personName('r', 'fm'), 'da.cancellationReason')},
        ${actor('da.updatedBy')}, ${residentHref('da.residentId')}, da.cancelledAt
      FROM doctor_appointments da LEFT JOIN residents r ON r.id = da.residentId ${familyJoin('fm', 'da')}
      WHERE da.isDeleted = 0 AND ${at('da.locationId')} AND da.status = 'CANCELLED' AND da.cancelledAt IS NOT NULL`,
  },
  {
    module: 'MEDICAL',
    sql: (at) => `SELECT 'incident', CONCAT('Incident: ', REPLACE(ri.incidentType, '_', ' ')),
        ${parts(personName('r'), `CONCAT(ri.severity, ' severity')`)},
        ${actor('ri.createdBy')}, ${residentHref('ri.residentId')}, ri.incidentAt
      FROM resident_incidents ri JOIN residents r ON r.id = ri.residentId
      WHERE ri.isDeleted = 0 AND ${at('ri.locationId')}`,
  },
  {
    module: 'MEDICAL',
    sql: (at) => `SELECT 'care_task', CONCAT(COALESCE(ct.careTaskName, 'Care task'), ' done'), ${personName('r', 'fm')},
        ${actor('cc.completedBy')}, ${residentHref('cc.residentId')}, cc.completedAt
      FROM resident_care_task_completions cc
      LEFT JOIN care_tasks ct ON ct.id = cc.taskId
      LEFT JOIN residents r ON r.id = cc.residentId ${familyJoin('fm', 'cc')}
      WHERE cc.isDeleted = 0 AND ${at('cc.propertyId')} AND cc.status = 'COMPLETED' AND cc.completedAt IS NOT NULL`,
  },
  {
    module: 'MEDICAL',
    sql: (at) => `SELECT 'medication', CONCAT(IF(ma.kind = 'INSULIN', 'Insulin', 'Medication'), ' given'),
        ${parts(personName('r'), 'ma.medicineName', 'ma.dose')},
        ${actor('ma.completedBy')}, ${residentHref('ma.residentId')}, ma.completedAt
      FROM resident_medication_administrations ma JOIN residents r ON r.id = ma.residentId
      WHERE ma.isDeleted = 0 AND ${at('ma.locationId')} AND ma.status = 'COMPLETED' AND ma.completedAt IS NOT NULL`,
  },
  {
    module: 'MEDICAL',
    sql: (at) => `SELECT 'lab_report', 'Lab report added', ${parts(personName('r'), 'lr.severity')},
        ${actor('lr.createdBy')}, ${residentHref('lr.residentId')}, lr.createdAt
      FROM resident_lab_reports lr JOIN residents r ON r.id = lr.residentId
      WHERE lr.isDeleted = 0 AND ${at('lr.locationId')}`,
  },

  // ── Food & beverage ────────────────────────────────────────────────────────
  {
    module: 'FNB',
    sql: (at) => `SELECT 'food_order',
        IF(o.serviceType = 'room_service', 'Room-service order delivered', 'Dine-in order served'),
        ${parts(personName('r', 'fm'), `IF(u.unit_number IS NULL, NULL, ${flat('u.unit_number')})`, `IF(o.totalAmount > 0, ${rupees('o.totalAmount')}, NULL)`)},
        ${actor('o.assignedEmployeeId')}, '/admin/fnb-history', COALESCE(o.deliveredAt, o.updatedAt)
      FROM fnb_resident_orders o
      LEFT JOIN residents r ON r.id = o.residentId ${familyJoin('fm', 'o')}
      LEFT JOIN property_units u ON u.id = o.unitId
      WHERE ${at('o.locId')} AND o.orderStatus IN ('delivered', 'completed')`,
  },

  // ── Events ─────────────────────────────────────────────────────────────────
  {
    module: 'EVENTS',
    sql: (at) => `SELECT 'event_registration', CONCAT('Registered for ', COALESCE(e.title, 'an event')),
        ${parts(personName('r', 'fm'), `IF(er.seatCount > 1, CONCAT(er.seatCount, ' seats'), NULL)`)},
        ${actor('er.createdBy')}, CONCAT('/admin/events/', er.eventId, '/registrations'),
        COALESCE(er.registeredAt, er.createdAt)
      FROM event_registrations er
      LEFT JOIN events e ON e.id = er.eventId
      LEFT JOIN residents r ON r.id = er.residentId ${familyJoin('fm', 'er')}
      WHERE er.isDeleted = 0 AND ${at('er.locationId')}`,
  },
  {
    module: 'EVENTS',
    sql: (at) => `SELECT 'event_attended', CONCAT('Attended ', COALESCE(e.title, 'an event')), ${personName('r', 'fm')},
        ${actor('er.attendanceMarkedBy')}, CONCAT('/admin/events/', er.eventId, '/registrations'), er.attendedAt
      FROM event_registrations er
      LEFT JOIN events e ON e.id = er.eventId
      LEFT JOIN residents r ON r.id = er.residentId ${familyJoin('fm', 'er')}
      WHERE er.isDeleted = 0 AND ${at('er.locationId')} AND er.attendedAt IS NOT NULL`,
  },
  {
    module: 'EVENTS',
    sql: (at) => `SELECT 'event_request', CONCAT('Event request ', COALESCE(eq.requestNumber, ''), ' raised'),
        ${parts('eq.title', personName('r'))},
        ${actor('eq.createdBy')}, '/admin/events', eq.createdAt
      FROM event_requests eq LEFT JOIN residents r ON r.id = eq.residentId
      WHERE eq.isDeleted = 0 AND ${at('eq.locationId')}`,
  },

  // ── Inventory ──────────────────────────────────────────────────────────────
  {
    module: 'INVENTORY',
    sql: (at) => `SELECT 'stock', CONCAT('Stock ',
          CASE st.transactionType WHEN 'purchase' THEN 'received' WHEN 'receipt' THEN 'received' WHEN 'grn' THEN 'received'
            WHEN 'issue' THEN 'issued' ELSE REPLACE(st.transactionType, '_', ' ') END,
          ' · ', st.transactionNumber),
        ${parts('st.recipientName', 'st.notes')},
        ${actor('st.createdBy')}, '/admin/inventory/home', st.createdAt
      FROM inventory_stock_transactions st WHERE ${at('st.locationId')}`,
  },
  {
    module: 'INVENTORY',
    sql: (at) => `SELECT 'purchase_order', CONCAT('Purchase order ', po.poNumber, ' raised'),
        ${parts('v.name', `CONCAT('Status: ', po.status)`)},
        ${actor('po.createdBy')}, '/admin/inventory/home', po.createdAt
      FROM inventory_purchase_orders po LEFT JOIN inventory_vendors v ON v.id = po.supplierId
      WHERE ${at('po.locationId')}`,
  },

  // ── Assets ─────────────────────────────────────────────────────────────────
  {
    module: 'ASSET',
    sql: (at) => `SELECT 'asset_status',
        CONCAT(COALESCE(ai.name, 'Asset'), ' → ', REPLACE(LOWER(sl.toStatus), '_', ' ')),
        ${parts('a.assetTag', 'sl.note')},
        ${actor('sl.createdBy')}, '/admin/asset-management', sl.createdAt
      FROM asset_status_logs sl
      JOIN assets a ON a.id = sl.assetId AND ${at('a.locationId')}
      LEFT JOIN asset_items ai ON ai.id = a.itemId`,
  },
]

/**
 * The newest activity across the modules `canView` allows. Each source contributes its own newest rows,
 * then everything is merged and cut to the limit.
 */
export async function getRecentActivity(
  q: Query,
  at: (col: string) => string,
  canView: (module: ActivityModule) => boolean,
): Promise<ActivityItem[]> {
  const sources = SOURCES.filter((s) => canView(s.module))
  if (!sources.length) return []
  const n = RECENT_ACTIVITY_LIMIT
  const sql = sources
    // The column list gives every source the same names, whatever its SELECT expressions are.
    .map(
      (s) =>
        `(SELECT x.*, '${s.module}' AS module FROM (${s.sql(at)} ORDER BY 6 DESC LIMIT ${n}) x (type, title, detail, actor, href, at) WHERE x.at IS NOT NULL)`,
    )
    .join('\nUNION ALL\n')
  const rows = await q<Row>(`SELECT * FROM (${sql}) feed ORDER BY feed.at DESC LIMIT ${n}`)
  return rows.map((r) => ({
    type: String(r.type),
    module: r.module as ActivityModule,
    title: String(r.title),
    detail: r.detail ? String(r.detail) : null,
    actor: r.actor ? String(r.actor) : null,
    href: r.href ? String(r.href) : null,
    at: r.at as string,
  }))
}
