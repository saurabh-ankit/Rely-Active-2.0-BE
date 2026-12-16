import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize'
import { newBookingRef, newQrToken } from '../utils/amenityBookingCode.util.js'

/**
 * Amenities Staff (department flow AMN): staff verify residents' amenity bookings and mark them arrived.
 *
 * - amenity_slot_bookings: bookingRef (the number residents read out), qrToken (the secret in their QR code),
 *   and the arrival: arrivedAt / arrivedBy / arrivalMethod. Status stays BOOKED after arrival, so capacity
 *   and cancellation rules are unchanged. Existing bookings get a bookingRef and qrToken here.
 * - staff_amenity_assignments: the amenities one role (a user_locations row) looks after at its property.
 * - amenity_arrival_logs: every arrival check (accepted or refused) for the audit trail.
 *
 * The Amenities department itself is created by GET /departments (standard departments) and the seeder.
 */

async function tableNames(queryInterface: QueryInterface): Promise<string[]> {
  const tables = await queryInterface.showAllTables()
  return tables.map((t) => (typeof t === 'string' ? t : (t as { tableName?: string }).tableName || String(t)))
}

const auditColumns = {
  createdBy: { type: DataTypes.CHAR(36), allowNull: true },
  updatedBy: { type: DataTypes.CHAR(36), allowNull: true },
  createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
}

export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const sequelize = queryInterface.sequelize

  // ── Bookings: number, QR token, arrival ─────────────────────────────────────
  const bookingCols = await queryInterface.describeTable('amenity_slot_bookings')
  if (!bookingCols.bookingRef) {
    await queryInterface.addColumn('amenity_slot_bookings', 'bookingRef', {
      type: DataTypes.STRING(20),
      allowNull: true,
    })
  }
  if (!bookingCols.qrToken) {
    await queryInterface.addColumn('amenity_slot_bookings', 'qrToken', { type: DataTypes.STRING(64), allowNull: true })
  }
  if (!bookingCols.arrivedAt) {
    await queryInterface.addColumn('amenity_slot_bookings', 'arrivedAt', { type: DataTypes.DATE, allowNull: true })
  }
  if (!bookingCols.arrivedBy) {
    await queryInterface.addColumn('amenity_slot_bookings', 'arrivedBy', { type: DataTypes.CHAR(36), allowNull: true })
  }
  if (!bookingCols.arrivalMethod) {
    await queryInterface.addColumn('amenity_slot_bookings', 'arrivalMethod', {
      type: DataTypes.ENUM('QR', 'MANUAL'),
      allowNull: true,
    })
  }

  // Existing bookings get a number and a QR token (the number uses the day the booking was made).
  const missing = await sequelize.query<{ id: string; createdAt: Date }>(
    'SELECT id, createdAt FROM amenity_slot_bookings WHERE bookingRef IS NULL OR qrToken IS NULL',
    { type: QueryTypes.SELECT },
  )
  const usedRefs = new Set(
    (
      await sequelize.query<{ bookingRef: string }>(
        'SELECT bookingRef FROM amenity_slot_bookings WHERE bookingRef IS NOT NULL',
        { type: QueryTypes.SELECT },
      )
    ).map((r) => r.bookingRef),
  )
  for (const row of missing) {
    let ref = newBookingRef(new Date(row.createdAt))
    while (usedRefs.has(ref)) ref = newBookingRef(new Date(row.createdAt))
    usedRefs.add(ref)
    await sequelize.query(
      'UPDATE amenity_slot_bookings SET bookingRef = COALESCE(bookingRef, :ref), qrToken = COALESCE(qrToken, :token) WHERE id = :id',
      { replacements: { ref, token: newQrToken(), id: row.id } },
    )
  }

  const indexes = (await queryInterface.showIndex('amenity_slot_bookings')) as Array<{ name: string }>
  const hasIndex = (name: string) => indexes.some((i) => i.name === name)
  if (!hasIndex('amenity_slot_bookings_booking_ref_unique')) {
    await queryInterface.addIndex('amenity_slot_bookings', ['bookingRef'], {
      name: 'amenity_slot_bookings_booking_ref_unique',
      unique: true,
    })
  }
  if (!hasIndex('amenity_slot_bookings_qr_token_unique')) {
    await queryInterface.addIndex('amenity_slot_bookings', ['qrToken'], {
      name: 'amenity_slot_bookings_qr_token_unique',
      unique: true,
    })
  }

  const tables = await tableNames(queryInterface)

  // ── Which amenities a role looks after ──────────────────────────────────────
  if (!tables.includes('staff_amenity_assignments')) {
    await queryInterface.createTable('staff_amenity_assignments', {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true, allowNull: false },
      userId: { type: DataTypes.CHAR(36), allowNull: false },
      /** The role at one property (user_locations row). */
      userLocationId: { type: DataTypes.CHAR(36), allowNull: false },
      /** That property (user_locations.locId), for property-scoped reads. */
      locationId: { type: DataTypes.CHAR(36), allowNull: false },
      propertyAmenityId: {
        type: DataTypes.UUID,
        allowNull: false,
        references: { model: 'property_amenities', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      ...auditColumns,
    })
    await queryInterface.addIndex('staff_amenity_assignments', ['userLocationId', 'propertyAmenityId'], {
      name: 'staff_amenity_assignments_role_amenity_unique',
      unique: true,
    })
    await queryInterface.addIndex('staff_amenity_assignments', ['userId', 'locationId'], {
      name: 'staff_amenity_assignments_user_location_idx',
    })
    await queryInterface.addIndex('staff_amenity_assignments', ['propertyAmenityId'], {
      name: 'staff_amenity_assignments_amenity_idx',
    })
  }

  // ── Arrival audit trail ─────────────────────────────────────────────────────
  if (!tables.includes('amenity_arrival_logs')) {
    await queryInterface.createTable('amenity_arrival_logs', {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true, allowNull: false },
      /** Null when the code matched no booking. */
      bookingId: { type: DataTypes.CHAR(36), allowNull: true },
      propertyAmenityId: { type: DataTypes.CHAR(36), allowNull: true },
      locationId: { type: DataTypes.CHAR(36), allowNull: true },
      staffUserId: { type: DataTypes.CHAR(36), allowNull: false },
      action: { type: DataTypes.ENUM('VERIFIED', 'ARRIVED', 'REFUSED'), allowNull: false },
      method: { type: DataTypes.ENUM('QR', 'MANUAL'), allowNull: false },
      /** What was scanned or typed (QR tokens are cut short). */
      codeEntered: { type: DataTypes.STRING(80), allowNull: true },
      /** Why a check was refused (NOT_FOUND, CANCELLED, NOT_ASSIGNED, WRONG_AMENITY, TOO_EARLY, …). */
      reason: { type: DataTypes.STRING(40), allowNull: true },
      ...auditColumns,
    })
    await queryInterface.addIndex('amenity_arrival_logs', ['bookingId'], { name: 'amenity_arrival_logs_booking_idx' })
    await queryInterface.addIndex('amenity_arrival_logs', ['locationId', 'createdAt'], {
      name: 'amenity_arrival_logs_location_idx',
    })
    await queryInterface.addIndex('amenity_arrival_logs', ['staffUserId', 'createdAt'], {
      name: 'amenity_arrival_logs_staff_idx',
    })
  }
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const tables = await tableNames(queryInterface)
  if (tables.includes('amenity_arrival_logs')) await queryInterface.dropTable('amenity_arrival_logs')
  if (tables.includes('staff_amenity_assignments')) await queryInterface.dropTable('staff_amenity_assignments')

  const indexes = (await queryInterface.showIndex('amenity_slot_bookings')) as Array<{ name: string }>
  for (const name of ['amenity_slot_bookings_booking_ref_unique', 'amenity_slot_bookings_qr_token_unique']) {
    if (indexes.some((i) => i.name === name)) await queryInterface.removeIndex('amenity_slot_bookings', name)
  }
  const cols = await queryInterface.describeTable('amenity_slot_bookings')
  for (const col of ['arrivalMethod', 'arrivedBy', 'arrivedAt', 'qrToken', 'bookingRef']) {
    if (cols[col]) await queryInterface.removeColumn('amenity_slot_bookings', col)
  }
}
