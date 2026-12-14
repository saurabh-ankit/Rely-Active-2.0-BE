import { Op, QueryTypes } from 'sequelize'
import sequelize from '../config/db/index.js'
import { Consultant, DoctorAppointment, ResidentConditionLog, User, UserDetail } from '../models/index.js'
import { CareLevel, ResidentStatus } from '../enums/resident.enum.js'
import { DiagnosisCondition, DiagnosisStatus } from '../enums/diagnosis.enum.js'
import { subjectKey } from '../utils/clinicalSubject.util.js'

export type ResidentConditionSource = 'MANUAL' | 'DOCTOR'

export interface ResidentCurrentCondition {
  condition: DiagnosisCondition
  source: ResidentConditionSource
  note: string | null
  updatedAt: string
  updatedById: string | null
  updatedByName: string | null
}

export const userInclude = (as: string) => ({
  model: User,
  as,
  attributes: ['id', 'username'],
  required: false,
  include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'], required: false }],
})

export function userName(user: User | null | undefined): string | null {
  if (!user) return null
  const profile = user.profile
  const fullName = profile ? `${profile.firstName || ''} ${profile.lastName || ''}`.trim() : ''
  return fullName || user.username || null
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

/**
 * The resident's condition as of now: whichever is newer of the latest manual change
 * from the web and the latest completed doctor visit that recorded a condition.
 */
export async function getResidentCurrentCondition(
  residentId: string,
  familyMemberId: string | null = null,
): Promise<ResidentCurrentCondition | null> {
  const [log, consultant] = await Promise.all([
    ResidentConditionLog.findOne({
      where: { residentId, familyMemberId, isDeleted: false },
      include: [userInclude('creator')],
      order: [['createdAt', 'DESC']],
    }),
    Consultant.findOne({
      where: {
        residentId,
        isDeleted: false,
        status: DiagnosisStatus.COMPLETED,
        condition: { [Op.ne]: null },
      },
      include: [
        userInclude('doctor'),
        // A doctor visit's condition belongs to whoever the appointment was for.
        { model: DoctorAppointment, as: 'appointment', attributes: [], where: { familyMemberId }, required: true },
      ],
      order: [
        ['completedAt', 'DESC'],
        ['updatedAt', 'DESC'],
      ],
    }),
  ])

  const manual: ResidentCurrentCondition | null = log
    ? {
        condition: log.condition,
        source: 'MANUAL',
        note: log.note || null,
        updatedAt: toIso(log.createdAt),
        updatedById: log.createdBy || null,
        updatedByName: userName(log.creator),
      }
    : null

  const doctor: ResidentCurrentCondition | null =
    consultant && consultant.condition
      ? {
          condition: consultant.condition,
          source: 'DOCTOR',
          note: null,
          updatedAt: toIso(consultant.completedAt || consultant.updatedAt),
          updatedById: consultant.doctorId,
          updatedByName: userName(consultant.doctor),
        }
      : null

  if (!manual) return doctor
  if (!doctor) return manual
  return new Date(manual.updatedAt).getTime() >= new Date(doctor.updatedAt).getTime() ? manual : doctor
}

/** `getResidentCurrentCondition` for everyone in these households at once, keyed by `subjectKey`. */
export async function getCurrentConditions(residentIds: string[]): Promise<Map<string, DiagnosisCondition>> {
  if (!residentIds.length) return new Map()
  const [logs, consultants] = await Promise.all([
    ResidentConditionLog.findAll({
      where: { residentId: { [Op.in]: residentIds }, isDeleted: false },
      attributes: ['residentId', 'familyMemberId', 'condition', 'createdAt'],
    }),
    Consultant.findAll({
      where: {
        residentId: { [Op.in]: residentIds },
        isDeleted: false,
        status: DiagnosisStatus.COMPLETED,
        condition: { [Op.ne]: null },
      },
      include: [{ model: DoctorAppointment, as: 'appointment', attributes: ['familyMemberId'], required: true }],
    }),
  ])

  const latest = new Map<string, { condition: DiagnosisCondition; at: number }>()
  const keep = (key: string, condition: DiagnosisCondition, at: Date) => {
    const time = new Date(at).getTime()
    const current = latest.get(key)
    if (!current || time > current.at) latest.set(key, { condition, at: time })
  }
  // Manual changes go first, so they win a tie as they do for a single person.
  for (const log of logs) keep(subjectKey(log.residentId, log.familyMemberId), log.condition, log.createdAt!)
  for (const consultant of consultants as Array<Consultant & { appointment: DoctorAppointment }>) {
    keep(
      subjectKey(consultant.residentId, consultant.appointment.familyMemberId),
      consultant.condition!,
      consultant.completedAt || consultant.updatedAt!,
    )
  }
  return new Map([...latest].map(([key, value]) => [key, value.condition]))
}

/**
 * Active residents who need close attention on the dashboard.
 * Uses the same "current condition" as the resident detail screen
 * (newer of latest manual log vs latest completed doctor note).
 * Falls back to careLevel = CRITICAL when no condition has been recorded yet.
 */
export async function listCriticalResidentIds(options: {
  locationId?: string | null
  page: number
  limit: number
}): Promise<{ ids: string[]; total: number }> {
  const { locationId = null, page, limit } = options
  const locFilter = locationId ? 'r.locId = :locationId' : '1=1'
  const replacements: Record<string, unknown> = {
    locationId,
    careCritical: CareLevel.CRITICAL,
    conditionCritical: DiagnosisCondition.CRITICAL,
    activeStatus: ResidentStatus.ACTIVE,
    completed: DiagnosisStatus.COMPLETED,
    limit,
    offset: (page - 1) * limit,
  }

  const criticalFrom = `
    FROM residents r
    LEFT JOIN (
      SELECT residentId, \`condition\`, createdAt AS updatedAt
      FROM (
        SELECT residentId, \`condition\`, createdAt,
          ROW_NUMBER() OVER (PARTITION BY residentId ORDER BY createdAt DESC) AS rn
        FROM resident_condition_logs
        WHERE isDeleted = 0 AND familyMemberId IS NULL
      ) m
      WHERE m.rn = 1
    ) manual_log ON manual_log.residentId = r.id  -- not "manual": a reserved word in MySQL 8.4+
    LEFT JOIN (
      SELECT residentId, \`condition\`, updatedAt
      FROM (
        SELECT c.residentId, c.\`condition\`,
          COALESCE(c.completedAt, c.updatedAt) AS updatedAt,
          ROW_NUMBER() OVER (
            PARTITION BY c.residentId
            ORDER BY COALESCE(c.completedAt, c.updatedAt) DESC, c.updatedAt DESC
          ) AS rn
        FROM consultants c
        JOIN doctor_appointments da ON da.id = c.appointmentId AND da.familyMemberId IS NULL
        WHERE c.isDeleted = 0 AND c.status = :completed AND c.\`condition\` IS NOT NULL
      ) d
      WHERE d.rn = 1
    ) doctor ON doctor.residentId = r.id
    WHERE r.isDeleted = 0
      AND r.status = :activeStatus
      AND ${locFilter}
      AND (
        CASE
          WHEN manual_log.residentId IS NULL AND doctor.residentId IS NULL THEN r.careLevel = :careCritical
          WHEN manual_log.residentId IS NULL THEN doctor.\`condition\` = :conditionCritical
          WHEN doctor.residentId IS NULL THEN manual_log.\`condition\` = :conditionCritical
          WHEN manual_log.updatedAt >= doctor.updatedAt THEN manual_log.\`condition\` = :conditionCritical
          ELSE doctor.\`condition\` = :conditionCritical
        END
      )
  `

  const [countRow] = await sequelize.query<{ total: number }>(`SELECT COUNT(*) AS total ${criticalFrom}`, {
    replacements,
    type: QueryTypes.SELECT,
  })

  const rows = await sequelize.query<{ id: string }>(
    `
    SELECT r.id
    ${criticalFrom}
    ORDER BY r.updatedAt DESC
    LIMIT :limit OFFSET :offset
    `,
    { replacements, type: QueryTypes.SELECT },
  )

  return {
    ids: rows.map((row) => row.id),
    total: Number(countRow?.total ?? 0),
  }
}
