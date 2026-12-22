import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * Medical emergency tickets. Kept apart from `tickets` on purpose: ticket lists, dashboards,
 * reports, auto-assign and billing all read `tickets`, and none of them should see medical
 * emergencies.
 *
 * - medical_tickets: the request (who, flat, kind of emergency), who is assigned (doctor or nurse),
 *   each step's time, the closing notes and the resident's feedback.
 * - medical_ticket_logs: the timeline (created, assigned, seen, started, closed, cancelled, reminders).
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
  const tables = await tableNames(queryInterface)

  if (!tables.includes('medical_tickets')) {
    await queryInterface.createTable('medical_tickets', {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true, allowNull: false },
      ticketNumber: { type: DataTypes.STRING(20), allowNull: false },
      locId: { type: DataTypes.CHAR(36), allowNull: false },
      unitId: { type: DataTypes.CHAR(36), allowNull: true },
      residentId: { type: DataTypes.CHAR(36), allowNull: false },
      familyMemberId: { type: DataTypes.CHAR(36), allowNull: true },
      raisedByName: { type: DataTypes.STRING(160), allowNull: true },
      emergencyType: {
        type: DataTypes.ENUM('FALL', 'BREATHING', 'CHEST_PAIN', 'UNCONSCIOUS', 'BLEEDING', 'HIGH_FEVER', 'OTHER'),
        allowNull: false,
      },
      description: { type: DataTypes.TEXT, allowNull: true },
      attachments: { type: DataTypes.JSON, allowNull: true },
      status: {
        type: DataTypes.ENUM('OPEN', 'ASSIGNED', 'ACKNOWLEDGED', 'IN_PROGRESS', 'CLOSED', 'CANCELLED'),
        allowNull: false,
        defaultValue: 'OPEN',
      },
      assignedToUserId: { type: DataTypes.CHAR(36), allowNull: true },
      assignedRole: { type: DataTypes.ENUM('DOCTOR', 'NURSE'), allowNull: true },
      assignedAt: { type: DataTypes.DATE, allowNull: true },
      assignedByUserId: { type: DataTypes.CHAR(36), allowNull: true },
      acknowledgedAt: { type: DataTypes.DATE, allowNull: true },
      workStartedAt: { type: DataTypes.DATE, allowNull: true },
      closedAt: { type: DataTypes.DATE, allowNull: true },
      closedByUserId: { type: DataTypes.CHAR(36), allowNull: true },
      resolutionNotes: { type: DataTypes.TEXT, allowNull: true },
      cancelledAt: { type: DataTypes.DATE, allowNull: true },
      cancelledByUserId: { type: DataTypes.CHAR(36), allowNull: true },
      cancelledByName: { type: DataTypes.STRING(160), allowNull: true },
      cancelReason: { type: DataTypes.STRING(500), allowNull: true },
      lastReminderAt: { type: DataTypes.DATE, allowNull: true },
      feedbackRating: { type: DataTypes.ENUM('GOOD', 'AVERAGE', 'POOR'), allowNull: true },
      feedbackComment: { type: DataTypes.TEXT, allowNull: true },
      feedbackAt: { type: DataTypes.DATE, allowNull: true },
      ...auditColumns,
    })
    await queryInterface.addIndex('medical_tickets', ['ticketNumber'], {
      name: 'medical_tickets_number_unique',
      unique: true,
    })
    await queryInterface.addIndex('medical_tickets', ['locId', 'status', 'createdAt'], {
      name: 'medical_tickets_location_status_idx',
    })
    await queryInterface.addIndex('medical_tickets', ['residentId', 'createdAt'], {
      name: 'medical_tickets_resident_idx',
    })
    await queryInterface.addIndex('medical_tickets', ['assignedToUserId', 'status'], {
      name: 'medical_tickets_assignee_idx',
    })
  }

  if (!tables.includes('medical_ticket_logs')) {
    await queryInterface.createTable('medical_ticket_logs', {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true, allowNull: false },
      ticketId: { type: DataTypes.CHAR(36), allowNull: false },
      action: {
        type: DataTypes.ENUM(
          'CREATED',
          'ASSIGNED',
          'REASSIGNED',
          'ACKNOWLEDGED',
          'STARTED',
          'CLOSED',
          'CANCELLED',
          'FEEDBACK',
          'REMINDER',
        ),
        allowNull: false,
      },
      fromStatus: { type: DataTypes.STRING(20), allowNull: true },
      toStatus: { type: DataTypes.STRING(20), allowNull: true },
      performedByUserId: { type: DataTypes.CHAR(36), allowNull: true },
      performedByName: { type: DataTypes.STRING(160), allowNull: true },
      comment: { type: DataTypes.TEXT, allowNull: true },
      ...auditColumns,
    })
    await queryInterface.addIndex('medical_ticket_logs', ['ticketId', 'createdAt'], {
      name: 'medical_ticket_logs_ticket_idx',
    })
  }
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  const tables = await tableNames(queryInterface)
  if (tables.includes('medical_ticket_logs')) await queryInterface.dropTable('medical_ticket_logs')
  if (tables.includes('medical_tickets')) await queryInterface.dropTable('medical_tickets')
}
