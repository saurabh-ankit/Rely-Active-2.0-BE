import { subjectWhere } from '../utils/clinicalSubject.util.js'
import { Op, type WhereOptions } from 'sequelize'
import {
  CareTask,
  CareTaskAssignment,
  Consultant,
  DoctorAppointment,
  LabTestSetting,
  ResidentAllergy,
  ResidentCareTaskCompletion,
  ResidentConditionLog,
  ResidentFluidBalance,
  ResidentHospitalization,
  ResidentInOutLog,
  ResidentLifeRecord,
  ResidentServicePause,
  ResidentIncident,
  ResidentInsulin,
  ResidentLabReport,
  ResidentMedication,
  ResidentMedicationAdministration,
  ResidentVital,
  User,
  UserDetail,
} from '../models/index.js'
import { AppointmentStatus } from '../enums/appointment.enum.js'
import { DiagnosisStatus } from '../enums/diagnosis.enum.js'
import { FluidBalanceCategory } from '../enums/fluidBalance.enum.js'
import {
  MedicationAdministrationStatus,
  MedicationKind,
  MedicationMealTiming,
  MedicationRoute,
} from '../enums/medication.enum.js'
import type { ResidentTimelineQuery } from '../validations/residentTimeline.validation.js'
import { RESIDENT_TIMELINE_EVENT_TYPES } from '../validations/residentTimeline.validation.js'

export type ResidentTimelineEventType = (typeof RESIDENT_TIMELINE_EVENT_TYPES)[number]

export interface ResidentTimelineUser {
  id: string
  name: string
}

export interface ResidentTimelineEvent {
  id: string
  type: ResidentTimelineEventType
  title: string
  description: string
  at: string
  createdAt: string
  createdBy: ResidentTimelineUser | null
  fileUrl?: string | null
  meta: Record<string, unknown>
}

export interface ResidentTimelinePagination {
  total: number
  page: number
  limit: number
  totalPages: number
  hasNext: boolean
  hasPrevious: boolean
}

export interface ResidentTimelineResult {
  events: ResidentTimelineEvent[]
  pagination: ResidentTimelinePagination
}

/** Upper bound of rows read per source before merging; the timeline is paged in memory. */
const SOURCE_ROW_LIMIT = 1000

interface PendingEvent extends Omit<ResidentTimelineEvent, 'createdBy'> {
  userId: string | null
}

interface DateRange {
  from: Date | null
  to: Date | null
}

function toDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null
  const d = value instanceof Date ? value : new Date(value)
  return Number.isNaN(d.getTime()) ? null : d
}

function toIso(value: Date | string | null | undefined): string {
  return toDate(value)?.toISOString() ?? ''
}

function buildRange(startDate?: string, endDate?: string): DateRange {
  return {
    from: startDate ? new Date(`${startDate}T00:00:00`) : null,
    to: endDate ? new Date(`${endDate}T23:59:59.999`) : null,
  }
}

function rangeCondition(range: DateRange): Record<symbol, Date> | null {
  if (range.from && range.to) return { [Op.between]: [range.from, range.to] } as unknown as Record<symbol, Date>
  if (range.from) return { [Op.gte]: range.from }
  if (range.to) return { [Op.lte]: range.to }
  return null
}

/** Matches rows where any of the given columns falls inside the range. */
function anyColumnInRange(columns: string[], range: DateRange): WhereOptions {
  const cond = rangeCondition(range)
  if (!cond) return {}
  return { [Op.or]: columns.map((col) => ({ [col]: cond })) }
}

function isInRange(at: string, range: DateRange): boolean {
  const d = toDate(at)
  if (!d) return false
  if (range.from && d < range.from) return false
  if (range.to && d > range.to) return false
  return true
}

function joinParts(...parts: Array<string | null | undefined>): string {
  return parts
    .map((p) => (p ? String(p).trim() : ''))
    .filter(Boolean)
    .join(' - ')
}

function humanize(value: string | null | undefined): string {
  if (!value) return ''
  const lower = value.replace(/_/g, ' ').toLowerCase()
  return lower.charAt(0).toUpperCase() + lower.slice(1)
}

const ROUTE_LABELS: Record<MedicationRoute, string> = {
  [MedicationRoute.ORAL]: 'Oral',
  [MedicationRoute.IV]: 'IV',
  [MedicationRoute.IM]: 'IM',
  [MedicationRoute.SC]: 'SC',
  [MedicationRoute.TOPICAL]: 'Topical',
  [MedicationRoute.INHALATION]: 'Inhalation',
  [MedicationRoute.RECTAL]: 'Rectal',
  [MedicationRoute.OTHER]: 'Other',
}

const MEAL_TIMING_LABELS: Record<MedicationMealTiming, string> = {
  [MedicationMealTiming.BEFORE_FOOD]: 'Before food',
  [MedicationMealTiming.AFTER_FOOD]: 'After food',
  [MedicationMealTiming.WITH_FOOD]: 'With food',
  [MedicationMealTiming.NONE]: '',
}

/** "20:30" -> "8:30 PM" */
function formatTime12h(time: string | null | undefined): string {
  const match = /^(\d{1,2}):(\d{2})/.exec(time || '')
  if (!match) return time || '-'
  const hours = Number(match[1])
  return `${hours % 12 || 12}:${match[2]} ${hours >= 12 ? 'PM' : 'AM'}`
}

function userName(user: User | null | undefined): string | null {
  if (!user) return null
  const profile = user.profile
  const full = profile ? `${profile.firstName || ''} ${profile.lastName || ''}`.trim() : ''
  return full || user.username || user.email || null
}

/** `reportDate` is DATEONLY; use the upload time when it was added the same day, otherwise start of that day. */
function labReportTime(reportDate: string | null | undefined, createdAt: Date | string): string {
  const created = toDate(createdAt)
  if (!reportDate) return toIso(created)
  const reportDay = new Date(`${reportDate}T00:00:00`)
  if (created && created.toDateString() === reportDay.toDateString()) return created.toISOString()
  return reportDay.toISOString()
}

/** Whose timeline: the resident (familyMemberId null) or one family member of the household. */
interface TimelineSubject {
  residentId: string
  familyMemberId: string | null
}

async function loadAllergies(who: TimelineSubject, range: DateRange): Promise<PendingEvent[]> {
  const rows = await ResidentAllergy.findAll({
    where: { ...who, isDeleted: false, ...anyColumnInRange(['recordedAt'], range) },
    order: [['recordedAt', 'DESC']],
    limit: SOURCE_ROW_LIMIT,
  })
  return rows.map((row) => ({
    id: `allergy:${row.id}:recorded`,
    type: 'allergy',
    title: 'Allergy Recorded',
    description: joinParts(row.name, row.note),
    at: toIso(row.recordedAt),
    createdAt: toIso(row.createdAt),
    userId: row.createdBy || null,
    meta: { sourceId: row.id, appointmentId: row.appointmentId || null },
  }))
}

async function loadConditionChanges(who: TimelineSubject, range: DateRange): Promise<PendingEvent[]> {
  const rows = await ResidentConditionLog.findAll({
    where: { ...who, isDeleted: false, ...anyColumnInRange(['createdAt'], range) },
    order: [['createdAt', 'DESC']],
    limit: SOURCE_ROW_LIMIT,
  })
  return rows.map((row) => ({
    id: `condition:${row.id}:updated`,
    type: 'condition',
    title: 'Condition Updated',
    description: joinParts(`Condition: ${humanize(row.condition)}`, row.note),
    at: toIso(row.createdAt),
    createdAt: toIso(row.createdAt),
    userId: row.createdBy || null,
    meta: { sourceId: row.id, condition: row.condition },
  }))
}

async function loadIncidents(who: TimelineSubject, range: DateRange): Promise<PendingEvent[]> {
  const rows = await ResidentIncident.findAll({
    where: { ...who, isDeleted: false, ...anyColumnInRange(['incidentAt'], range) },
    order: [['incidentAt', 'DESC']],
    limit: SOURCE_ROW_LIMIT,
  })
  return rows.map((row) => ({
    id: `incident:${row.id}:reported`,
    type: 'incident',
    title: 'Incident Reported',
    description: joinParts(`Type: ${humanize(row.incidentType)}`, `Severity: ${humanize(row.severity)}`, row.notes),
    at: toIso(row.incidentAt),
    createdAt: toIso(row.createdAt),
    userId: row.createdBy || null,
    meta: { sourceId: row.id, incidentType: row.incidentType, severity: row.severity },
  }))
}

/** Services paused and resumed from the resident screen (the resident's own and their family members'). */
async function loadServicePauses(who: TimelineSubject, range: DateRange): Promise<PendingEvent[]> {
  const rows = await ResidentServicePause.findAll({
    where: {
      residentId: who.residentId,
      familyMemberId: who.familyMemberId ?? null,
      ...anyColumnInRange(['pausedAt', 'resumedAt'], range),
    },
    order: [['pausedAt', 'DESC']],
    limit: SOURCE_ROW_LIMIT,
  })
  const events: PendingEvent[] = []
  for (const row of rows) {
    events.push({
      id: `service_pause:${row.id}:paused`,
      type: 'service_pause',
      title: `${row.sourceLabel} paused`,
      description: joinParts(
        row.reason ? `Reason: ${row.reason}` : null,
        row.expectedResumeDate ? `Expected to resume: ${row.expectedResumeDate}` : null,
      ),
      at: toIso(row.pausedAt),
      createdAt: toIso(row.pausedAt),
      userId: row.pausedBy || null,
      meta: { sourceId: row.sourceId, serviceType: row.serviceType, stage: 'paused' },
    })
    if (row.resumedAt) {
      events.push({
        id: `service_pause:${row.id}:resumed`,
        type: 'service_pause',
        title: `${row.sourceLabel} resumed`,
        description: 'Service resumed',
        at: toIso(row.resumedAt),
        createdAt: toIso(row.resumedAt),
        userId: row.resumedBy || null,
        meta: { sourceId: row.sourceId, serviceType: row.serviceType, stage: 'resumed' },
      })
    }
  }
  return events
}

/** "03 Dec 2026, 05:36 PM" in Indian time. */
const formatMoment = (value: Date) =>
  value
    .toLocaleString('en-GB', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    })
    .replace(/\b(am|pm)\b/, (m) => m.toUpperCase())

/** "2 days 3 hr", "1 hr 5 min" or "5 min" between two moments. */
function formatAway(from: Date, to: Date): string {
  const total = Math.max(0, Math.floor((to.getTime() - from.getTime()) / 60_000))
  const days = Math.floor(total / 1440)
  const hours = Math.floor((total % 1440) / 60)
  const minutes = total % 60
  if (days) return [`${days} ${days === 1 ? 'day' : 'days'}`, hours ? `${hours} hr` : ''].filter(Boolean).join(' ')
  if (hours) return [`${hours} hr`, minutes ? `${minutes} min` : ''].filter(Boolean).join(' ')
  return minutes ? `${minutes} min` : 'less than a minute'
}

/** The first line of both entries of an exit: when the resident left and when they came back. */
const exitTimes = (outAt: Date, inAt: Date | null) =>
  inAt
    ? `OUT: ${formatMoment(outAt)}  |  IN: ${formatMoment(inAt)}  |  Away: ${formatAway(outAt, inAt)}`
    : `OUT: ${formatMoment(outAt)}  |  IN: not yet returned`

async function loadLifeRecords(who: TimelineSubject, range: DateRange): Promise<PendingEvent[]> {
  const rows = await ResidentLifeRecord.findAll({
    where: {
      ...subjectWhere(who.residentId, who.familyMemberId),
      ...anyColumnInRange(['createdAt', 'confirmedAt', 'rejectedAt', 'documentSavedAt'], range),
    },
    order: [['createdAt', 'DESC']],
    limit: SOURCE_ROW_LIMIT,
  })
  const events: PendingEvent[] = []
  for (const row of rows) {
    const add = (stage: string, title: string, description: string, at: Date, userId: string | null) =>
      events.push({
        id: `life_record:${row.id}:${stage}`,
        type: 'life_record',
        title,
        description,
        at: toIso(at),
        createdAt: toIso(at),
        userId,
        meta: { lifeRecordId: row.id, stage },
      })
    add('initiated', 'MCCD Initiated', `Incident: ${formatMoment(row.incidentAt)}`, row.createdAt!, row.initiatedBy)
    if (row.confirmedAt && row.confirmedDeathAt) {
      const stopped = (row.stoppedServices ?? []).map((s) => s.label).join(', ')
      add(
        'confirmed',
        'Death Recorded',
        joinParts(
          `${row.confirmedBy ? 'MCCD confirmed' : 'Recorded from the hospital MCCD'}: ${formatMoment(row.confirmedDeathAt)}`,
          stopped ? `Services stopped: ${stopped}` : 'No services were running',
        ),
        row.confirmedAt,
        row.confirmedBy,
      )
    }
    if (row.documentSavedAt) {
      add(
        'completed',
        'MCCD Completed',
        joinParts(
          'Death certificate details saved',
          row.certificateNumber ? `Certificate no: ${row.certificateNumber}` : null,
        ),
        row.documentSavedAt,
        row.documentSavedBy,
      )
    }
    if (row.rejectedAt)
      add('rejected', 'MCCD Rejected', 'The MCCD request was rejected', row.rejectedAt, row.rejectedBy)
  }
  return events
}

async function loadInOut(who: TimelineSubject, range: DateRange): Promise<PendingEvent[]> {
  const rows = await ResidentInOutLog.findAll({
    where: { ...subjectWhere(who.residentId, who.familyMemberId), ...anyColumnInRange(['outAt', 'inAt'], range) },
    order: [['outAt', 'DESC']],
    limit: SOURCE_ROW_LIMIT,
  })
  if (!rows.length) return []
  const pauses = await ResidentServicePause.findAll({ where: { inOutId: { [Op.in]: rows.map((r) => r.id) } } })
  const labels = (list: ResidentServicePause[]) => list.map((p) => p.sourceLabel).join(', ')
  const events: PendingEvent[] = []
  for (const row of rows) {
    const own = pauses.filter((p) => p.inOutId === row.id)
    events.push({
      id: `in_out:${row.id}:out`,
      type: 'in_out',
      title: 'Marked Out',
      description: [
        exitTimes(row.outAt, row.inAt),
        joinParts(
          row.outReason ? `Reason: ${row.outReason}` : null,
          row.expectedReturnDate ? `Expected return: ${row.expectedReturnDate}` : null,
          own.length ? `Services paused: ${labels(own)}` : 'No services paused',
        ),
      ].join('\n'),
      at: toIso(row.outAt),
      createdAt: toIso(row.outAt),
      userId: row.outBy || null,
      meta: { inOutId: row.id, stage: 'out' },
    })
    if (row.inAt) {
      const inAt = row.inAt.getTime()
      const resumed = own.filter((p) => p.resumedAt?.getTime() === inAt)
      const stillPaused = own.filter((p) => !p.resumedAt || p.resumedAt.getTime() > inAt)
      events.push({
        id: `in_out:${row.id}:in`,
        type: 'in_out',
        title: 'Marked In',
        description: [
          exitTimes(row.outAt, row.inAt),
          joinParts(
            row.inNote ? `Note: ${row.inNote}` : null,
            resumed.length ? `Services resumed: ${labels(resumed)}` : null,
            stillPaused.length ? `Left paused: ${labels(stillPaused)}` : null,
          ),
        ]
          .filter(Boolean)
          .join('\n'),
        at: toIso(row.inAt),
        createdAt: toIso(row.inAt),
        userId: row.inBy || null,
        meta: { inOutId: row.id, stage: 'in' },
      })
    }
  }
  return events
}

async function loadHospitalizations(who: TimelineSubject, range: DateRange): Promise<PendingEvent[]> {
  const rows = await ResidentHospitalization.findAll({
    where: {
      ...subjectWhere(who.residentId, who.familyMemberId),
      isDeleted: false,
      ...anyColumnInRange(['createdAt', 'acknowledgedAt', 'submittedAt', 'returnedAt'], range),
    },
    order: [['createdAt', 'DESC']],
    limit: SOURCE_ROW_LIMIT,
  })
  const events: PendingEvent[] = []
  for (const row of rows) {
    events.push({
      id: `hospitalization:${row.id}:requested`,
      type: 'hospitalization',
      title: 'Hospitalization Requested',
      description: joinParts(
        row.reasonForHospitalization ? `Reason: ${row.reasonForHospitalization}` : null,
        row.doctorSuggestedHospital ? `Suggested hospital: ${row.doctorSuggestedHospital}` : null,
        row.isDoctorApprovalNeeded ? 'Doctor approval required' : null,
      ),
      at: toIso(row.createdAt),
      createdAt: toIso(row.createdAt),
      userId: row.createdBy || null,
      meta: { sourceId: row.id, status: row.status, stage: 'requested' },
    })
    if (row.acknowledgedAt) {
      events.push({
        id: `hospitalization:${row.id}:acknowledged`,
        type: 'hospitalization',
        title: 'Hospitalization Approved by Doctor',
        description: row.initiatingPhysicianName
          ? `Approved by ${row.initiatingPhysicianName}`
          : 'Approved by a doctor',
        at: toIso(row.acknowledgedAt),
        createdAt: toIso(row.acknowledgedAt),
        userId: row.acknowledgedBy || null,
        meta: { sourceId: row.id, status: row.status, stage: 'acknowledged' },
      })
    }
    if (row.submittedAt) {
      events.push({
        id: `hospitalization:${row.id}:hospitalized`,
        type: 'hospitalization',
        title: who.familyMemberId ? 'Family Member Hospitalized' : 'Resident Hospitalized',
        description: joinParts(
          row.hospitalName ? `Hospital: ${row.hospitalName}` : null,
          row.reasonForHospitalization ? `Reason: ${row.reasonForHospitalization}` : null,
          row.initiatingPhysicianName ? `Doctor: ${row.initiatingPhysicianName}` : null,
        ),
        at: toIso(row.submittedAt),
        createdAt: toIso(row.submittedAt),
        userId: row.submittedBy || row.createdBy || null,
        fileUrl: row.pdfUrl ?? null,
        meta: { sourceId: row.id, status: row.status, stage: 'hospitalized' },
      })
    }
    if (row.returnedAt) {
      events.push({
        id: `hospitalization:${row.id}:returned`,
        type: 'hospitalization',
        title: who.familyMemberId ? 'Family Member Returned from Hospital' : 'Resident Returned from Hospital',
        description: joinParts(
          row.dischargeDisposition ? `Disposition: ${row.dischargeDisposition}` : null,
          row.dischargeCondition ? `Condition: ${row.dischargeCondition}` : null,
          row.primaryDiagnosis ? `Diagnosis: ${row.primaryDiagnosis}` : null,
        ),
        at: toIso(row.returnedAt),
        createdAt: toIso(row.returnedAt),
        userId: row.updatedBy || null,
        meta: { sourceId: row.id, status: row.status, stage: 'returned' },
      })
    }
  }
  return events
}

async function loadFluidBalances(who: TimelineSubject, range: DateRange): Promise<PendingEvent[]> {
  const rows = await ResidentFluidBalance.findAll({
    where: { ...who, isDeleted: false, ...anyColumnInRange(['recordedAt'], range) },
    order: [['recordedAt', 'DESC']],
    limit: SOURCE_ROW_LIMIT,
  })

  const batches = new Map<
    string,
    {
      recordedAt: Date | string
      createdAt: Date | string
      userId: string | null
      intakeMl: number
      outputMl: number
      bowelCount: number
      entryCount: number
      categories: Set<string>
      notes: string[]
    }
  >()

  for (const row of rows) {
    const batch = batches.get(row.batchId) ?? {
      recordedAt: row.recordedAt,
      createdAt: row.createdAt,
      userId: row.createdBy || null,
      intakeMl: 0,
      outputMl: 0,
      bowelCount: 0,
      entryCount: 0,
      categories: new Set<string>(),
      notes: [],
    }
    batch.entryCount += 1
    batch.categories.add(row.category)
    const ml = row.quantityMl != null ? Number(row.quantityMl) : 0
    if (row.category === FluidBalanceCategory.INTAKE) batch.intakeMl += Number.isFinite(ml) ? ml : 0
    else if (row.category === FluidBalanceCategory.OUTPUT) batch.outputMl += Number.isFinite(ml) ? ml : 0
    else if (row.category === FluidBalanceCategory.BOWEL) {
      batch.bowelCount += 1
      if (row.note) batch.notes.push(row.note)
    }
    batches.set(row.batchId, batch)
  }

  const round = (n: number) => Math.round(n * 100) / 100
  return Array.from(batches.entries()).map(([batchId, batch]) => {
    const parts: string[] = []
    if (batch.intakeMl > 0) parts.push(`Intake: ${round(batch.intakeMl)} ml`)
    if (batch.outputMl > 0) parts.push(`Output: ${round(batch.outputMl)} ml`)
    if (batch.bowelCount > 0) parts.push(`Bowel: ${batch.bowelCount}`)
    const firstNote = batch.notes[0]
    if (firstNote) parts.push(firstNote)
    return {
      id: `fluid_balance:${batchId}:recorded`,
      type: 'fluid_balance' as const,
      title: 'Fluid Balance Recorded',
      description: joinParts(...parts),
      at: toIso(batch.recordedAt),
      createdAt: toIso(batch.createdAt),
      userId: batch.userId,
      meta: {
        batchId,
        entryCount: batch.entryCount,
        categories: Array.from(batch.categories),
        intakeMl: round(batch.intakeMl),
        outputMl: round(batch.outputMl),
        bowelCount: batch.bowelCount,
      },
    }
  })
}

async function loadVitals(who: TimelineSubject, range: DateRange): Promise<PendingEvent[]> {
  const rows = await ResidentVital.findAll({
    where: { ...who, isDeleted: false, ...anyColumnInRange(['recordedAt'], range) },
    order: [['recordedAt', 'DESC']],
    limit: SOURCE_ROW_LIMIT,
  })
  return rows.map((row) => {
    const reading = `${row.name}: ${row.value || '-'}${row.unit ? ` ${row.unit}` : ''}`
    return {
      id: `vital:${row.id}:recorded`,
      type: 'vital',
      title: 'Vital Recorded',
      description: joinParts(reading, row.note),
      at: toIso(row.recordedAt),
      createdAt: toIso(row.createdAt),
      userId: row.createdBy || null,
      meta: {
        sourceId: row.id,
        vitalSettingId: row.vitalSettingId || null,
        name: row.name,
        value: row.value,
        unit: row.unit,
        appointmentId: row.appointmentId || null,
      },
    }
  })
}

async function loadMedications(
  who: TimelineSubject,
  range: DateRange,
  kind: 'medication' | 'insulin',
): Promise<PendingEvent[]> {
  const model = kind === 'medication' ? ResidentMedication : ResidentInsulin
  const rows: Array<ResidentMedication | ResidentInsulin> = await (model as typeof ResidentMedication).findAll({
    where: { ...who, isDeleted: false, ...anyColumnInRange(['createdAt'], range) },
    order: [['createdAt', 'DESC']],
    limit: SOURCE_ROW_LIMIT,
  })
  const label = kind === 'medication' ? 'Medication' : 'Insulin'
  return rows.flatMap((row) => {
    const until = row.isUntilDischarge ? 'until discharge' : row.endDate || 'ongoing'
    const period = `From ${row.startDate} to ${until}`
    const base = {
      type: kind,
      at: toIso(row.createdAt),
      createdAt: toIso(row.createdAt),
      userId: row.createdBy || null,
    }
    const meta = {
      sourceId: row.id,
      medicineName: row.medicineName,
      startDate: row.startDate,
      endDate: row.endDate || null,
      isUntilDischarge: Boolean(row.isUntilDischarge),
      appointmentId: row.appointmentId || null,
    }

    const timings = (Array.isArray(row.timings) ? row.timings : []).filter((t) => t.selected)
    if (timings.length === 0) {
      return [
        {
          ...base,
          id: `${kind}:${row.id}:assigned`,
          title: `${label} Assigned: ${row.medicineName}`,
          description: joinParts(period, row.note),
          meta,
        },
      ]
    }

    return timings.map<PendingEvent>((timing) => {
      const timeOfDay = humanize(timing.timeOfDay)
      const mealTiming = MEAL_TIMING_LABELS[timing.mealTiming] || ''
      const details = [
        `Dose: ${timing.dose}${kind === 'insulin' ? ' units' : ''}`,
        `Route: ${ROUTE_LABELS[timing.route] || humanize(timing.route)}`,
        `Time: ${formatTime12h(timing.time)}`,
        mealTiming ? `Meal Timing: ${mealTiming}` : null,
        period,
      ]
        .filter(Boolean)
        .join(', ')
      return {
        ...base,
        id: `${kind}:${row.id}:assigned:${timing.timeOfDay}`,
        title: `${label} Assigned: ${row.medicineName} (${timeOfDay})`,
        description: joinParts(details, row.note),
        meta: { ...meta, timeOfDay: timing.timeOfDay, time: timing.time, dose: timing.dose },
      }
    })
  })
}

/** Doses given or cancelled by nurses; a cancelled dose given later yields both events. */
async function loadMedicationAdministrations(
  who: TimelineSubject,
  range: DateRange,
  kind: 'medication' | 'insulin',
): Promise<PendingEvent[]> {
  const rows = await ResidentMedicationAdministration.findAll({
    where: {
      ...who,
      kind: kind === 'medication' ? MedicationKind.MEDICATION : MedicationKind.INSULIN,
      isDeleted: false,
      ...anyColumnInRange(['completedAt', 'cancelledAt'], range),
    },
    order: [
      ['scheduledDate', 'DESC'],
      ['updatedAt', 'DESC'],
    ],
    limit: SOURCE_ROW_LIMIT,
  })
  const label = kind === 'medication' ? 'Medication' : 'Insulin'

  const events: PendingEvent[] = []
  for (const row of rows) {
    const timeOfDay = humanize(row.timeOfDay)
    const mealTiming = MEAL_TIMING_LABELS[row.mealTiming] || ''
    const details = [
      `Dose: ${row.dose}${kind === 'insulin' ? ' units' : ''}`,
      `Route: ${ROUTE_LABELS[row.route] || humanize(row.route)}`,
      `Scheduled: ${row.scheduledDate} ${formatTime12h(row.scheduledTime)}`,
      mealTiming ? `Meal Timing: ${mealTiming}` : null,
    ]
      .filter(Boolean)
      .join(', ')
    const meta = {
      sourceId: row.id,
      medicationId: row.medicationId,
      medicineName: row.medicineName,
      timeOfDay: row.timeOfDay,
      scheduledDate: row.scheduledDate,
      scheduledTime: row.scheduledTime,
      dose: row.dose,
      route: row.route,
      status: row.status,
      attachments: row.attachments || [],
      voiceNotes: row.voiceNotes || [],
    }

    if (row.status === MedicationAdministrationStatus.COMPLETED && row.completedAt) {
      events.push({
        id: `${kind}:${row.id}:administered`,
        type: kind,
        title: `${label} Given: ${row.medicineName} (${timeOfDay})`,
        description: joinParts(details, row.notes),
        at: toIso(row.completedAt),
        createdAt: toIso(row.completedAt),
        userId: row.completedBy || null,
        meta,
      })
    }

    if (row.cancelledAt) {
      events.push({
        id: `${kind}:${row.id}:administration_cancelled`,
        type: kind,
        title: `${label} Dose Cancelled: ${row.medicineName} (${timeOfDay})`,
        description: joinParts(details, row.cancelReason),
        at: toIso(row.cancelledAt),
        createdAt: toIso(row.cancelledAt),
        userId: row.cancelledBy || null,
        meta,
      })
    }
  }
  return events
}

async function loadLabReports(who: TimelineSubject, range: DateRange, startDate?: string, endDate?: string) {
  const reportDateCond: Record<symbol, string> = {}
  if (startDate) reportDateCond[Op.gte] = startDate
  if (endDate) reportDateCond[Op.lte] = endDate
  const createdCond = rangeCondition(range)
  const rangeWhere: WhereOptions = createdCond
    ? { [Op.or]: [{ reportDate: reportDateCond }, { createdAt: createdCond }] }
    : {}

  const rows = await ResidentLabReport.findAll({
    where: { ...who, isDeleted: false, ...rangeWhere },
    include: [{ model: LabTestSetting, as: 'labTestSetting', attributes: ['id', 'name'], required: false }],
    order: [
      ['reportDate', 'DESC'],
      ['createdAt', 'DESC'],
    ],
    limit: SOURCE_ROW_LIMIT,
  })
  return rows.map<PendingEvent>((row) => {
    const name = row.labTestSetting?.name || 'Lab Test'
    return {
      id: `lab:${row.id}:added`,
      type: 'lab',
      title: 'Lab Report Added',
      description: joinParts(`${name} (${humanize(row.severity)})`, row.notes),
      at: labReportTime(row.reportDate, row.createdAt),
      createdAt: toIso(row.createdAt),
      userId: row.createdBy || null,
      fileUrl: row.reportFileUrl || null,
      meta: {
        sourceId: row.id,
        labTestName: name,
        severity: row.severity,
        reportDate: row.reportDate,
        receiptFileUrl: row.receiptFileUrl || null,
        appointmentId: row.appointmentId || null,
      },
    }
  })
}

async function loadAppointments(who: TimelineSubject, range: DateRange): Promise<PendingEvent[]> {
  const rows = await DoctorAppointment.findAll({
    where: {
      ...who,
      isDeleted: false,
      ...anyColumnInRange(['bookedAt', 'cancelledAt', 'attendedAt', 'updatedAt'], range),
    },
    include: [
      {
        model: Consultant,
        as: 'consultant',
        attributes: ['id', 'note', 'condition', 'status', 'completedAt'],
        where: { status: DiagnosisStatus.COMPLETED, isDeleted: false },
        required: false,
      },
    ],
    order: [['bookedAt', 'DESC']],
    limit: SOURCE_ROW_LIMIT,
  })

  const events: PendingEvent[] = []
  for (const row of rows) {
    const slot = `${row.appointmentDate}${row.slotTimeRange ? ` (${row.slotTimeRange})` : ''}`
    const baseMeta = {
      sourceId: row.id,
      appointmentDate: row.appointmentDate,
      slotTimeRange: row.slotTimeRange,
      status: row.status,
      doctorId: row.doctorId,
    }

    events.push({
      id: `appointment:${row.id}:booked`,
      type: 'appointment',
      title: 'Appointment Booked',
      description: joinParts(`Doctor visit scheduled for ${slot}`, row.notes),
      at: toIso(row.bookedAt || row.createdAt),
      createdAt: toIso(row.createdAt),
      userId: row.createdBy || null,
      meta: baseMeta,
    })

    if (row.status === AppointmentStatus.CANCELLED && row.cancelledAt) {
      events.push({
        id: `appointment:${row.id}:cancelled`,
        type: 'appointment',
        title: 'Appointment Cancelled',
        description: joinParts(`Doctor visit for ${slot} was cancelled`, row.cancellationReason),
        at: toIso(row.cancelledAt),
        createdAt: toIso(row.cancelledAt),
        userId: row.updatedBy || null,
        meta: baseMeta,
      })
    }

    if (row.status === AppointmentStatus.NO_SHOW) {
      events.push({
        id: `appointment:${row.id}:no_show`,
        type: 'appointment',
        title: 'Appointment Missed',
        description: `Resident did not attend the doctor visit for ${slot}`,
        at: toIso(row.updatedAt),
        createdAt: toIso(row.updatedAt),
        userId: row.updatedBy || null,
        meta: baseMeta,
      })
    }

    const consultant = (row as DoctorAppointment & { consultant?: Consultant | null }).consultant
    const completedAt = row.attendedAt || consultant?.completedAt
    if (row.status === AppointmentStatus.ATTENDED && completedAt) {
      const condition = consultant?.condition ? `Condition: ${humanize(consultant.condition)}` : null
      events.push({
        id: `appointment:${row.id}:attended`,
        type: 'appointment',
        title: 'Doctor Visit Completed',
        description: joinParts(condition, consultant?.note) || `Doctor visit for ${slot} completed`,
        at: toIso(completedAt),
        createdAt: toIso(completedAt),
        userId: row.doctorId,
        meta: { ...baseMeta, consultantId: consultant?.id || null, condition: consultant?.condition || null },
      })
    }
  }
  return events
}

async function loadCareTasks(who: TimelineSubject, range: DateRange): Promise<PendingEvent[]> {
  const taskInclude = { model: CareTask, as: 'task', attributes: ['id', 'careTaskName'], required: false }
  const [assignments, completions] = await Promise.all([
    CareTaskAssignment.findAll({
      where: { ...who, isDeleted: false, ...anyColumnInRange(['createdAt', 'stoppedAt'], range) },
      include: [taskInclude],
      order: [['createdAt', 'DESC']],
      limit: SOURCE_ROW_LIMIT,
    }),
    ResidentCareTaskCompletion.findAll({
      where: { ...who, isDeleted: false, ...anyColumnInRange(['completedAt'], range) },
      include: [taskInclude],
      order: [['completedAt', 'DESC']],
      limit: SOURCE_ROW_LIMIT,
    }),
  ])

  const events: PendingEvent[] = []
  for (const row of assignments) {
    const taskName = row.task?.careTaskName || 'Care task'
    const meta = { sourceId: row.id, taskId: row.taskId, status: row.status, source: row.source }
    events.push({
      id: `care_task:${row.id}:assigned`,
      type: 'care_task',
      title: 'Care Task Assigned',
      description: joinParts(taskName, row.customInstructions),
      at: toIso(row.createdAt),
      createdAt: toIso(row.createdAt),
      userId: row.createdBy || null,
      meta,
    })
    if ((row.status === 'STOPPED' || row.status === 'CANCELLED') && row.stoppedAt) {
      events.push({
        id: `care_task:${row.id}:stopped`,
        type: 'care_task',
        title: row.status === 'CANCELLED' ? 'Care Task Cancelled' : 'Care Task Stopped',
        description: taskName,
        at: toIso(row.stoppedAt),
        createdAt: toIso(row.stoppedAt),
        userId: row.stoppedBy || row.updatedBy || null,
        meta,
      })
    }
  }

  for (const row of completions) {
    const taskName = row.task?.careTaskName || 'Care task'
    const isCancelled = row.status === 'CANCELLED'
    events.push({
      id: `care_task:${row.id}:${isCancelled ? 'completion_cancelled' : 'completed'}`,
      type: 'care_task',
      title: isCancelled ? 'Care Task Cancelled' : 'Care Task Completed',
      description: joinParts(taskName, row.remarks || row.description),
      at: toIso(row.completedAt),
      createdAt: toIso(row.createdAt),
      userId: row.completedBy || row.createdBy || null,
      meta: {
        sourceId: row.id,
        assignmentId: row.residentCareTaskAssignmentId,
        taskId: row.taskId,
        status: row.status,
      },
    })
  }
  return events
}

async function loadUsers(ids: Iterable<string>): Promise<Map<string, ResidentTimelineUser>> {
  const unique = Array.from(new Set(Array.from(ids).filter(Boolean)))
  const map = new Map<string, ResidentTimelineUser>()
  if (unique.length === 0) return map

  const users = await User.findAll({
    where: { id: unique },
    attributes: ['id', 'username', 'email'],
    include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'], required: false }],
  })
  for (const user of users) {
    const name = userName(user)
    if (name) map.set(user.id, { id: user.id, name })
  }
  return map
}

/**
 * Builds a resident's timeline from the clinical and care tables, newest event first.
 * Each source is read with the date range applied, then merged and paged in memory.
 */
export async function getResidentTimeline(
  residentId: string,
  query: ResidentTimelineQuery,
  familyMemberId: string | null = null,
): Promise<ResidentTimelineResult> {
  const who: TimelineSubject = { residentId, familyMemberId }
  const { startDate, endDate, type, types } = query
  const page = query.page ?? 1
  const limit = query.limit ?? 10
  const range = buildRange(startDate, endDate)
  const selected = new Set<ResidentTimelineEventType>([...(types ?? []), ...(type ? [type] : [])])
  const wants = (t: ResidentTimelineEventType) => selected.size === 0 || selected.has(t)

  const [
    allergies,
    vitals,
    medications,
    insulin,
    medicationDoses,
    insulinDoses,
    labs,
    appointments,
    careTasks,
    conditions,
    incidents,
    fluidBalances,
    hospitalizations,
    servicePauses,
    inOut,
    lifeRecords,
  ] = await Promise.all([
    wants('allergy') ? loadAllergies(who, range) : [],
    wants('vital') ? loadVitals(who, range) : [],
    wants('medication') ? loadMedications(who, range, 'medication') : [],
    wants('insulin') ? loadMedications(who, range, 'insulin') : [],
    wants('medication') ? loadMedicationAdministrations(who, range, 'medication') : [],
    wants('insulin') ? loadMedicationAdministrations(who, range, 'insulin') : [],
    wants('lab') ? loadLabReports(who, range, startDate, endDate) : [],
    wants('appointment') ? loadAppointments(who, range) : [],
    wants('care_task') ? loadCareTasks(who, range) : [],
    wants('condition') ? loadConditionChanges(who, range) : [],
    wants('incident') ? loadIncidents(who, range) : [],
    wants('fluid_balance') ? loadFluidBalances(who, range) : [],
    wants('hospitalization') ? loadHospitalizations(who, range) : [],
    wants('service_pause') ? loadServicePauses(who, range) : [],
    wants('in_out') ? loadInOut(who, range) : [],
    wants('life_record') ? loadLifeRecords(who, range) : [],
  ])

  const pending = [
    ...allergies,
    ...vitals,
    ...medications,
    ...insulin,
    ...medicationDoses,
    ...insulinDoses,
    ...labs,
    ...appointments,
    ...careTasks,
    ...conditions,
    ...incidents,
    ...fluidBalances,
    ...hospitalizations,
    ...lifeRecords,
    // Ahead of the per-service entries, so the summary leads when they share a moment.
    ...inOut,
    ...servicePauses,
  ].filter((e) => e.at && isInRange(e.at, range))

  pending.sort((a, b) => {
    const diff = new Date(b.at).getTime() - new Date(a.at).getTime()
    if (diff !== 0) return diff
    return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
  })

  const total = pending.length
  const totalPages = Math.max(1, Math.ceil(total / limit))
  const offset = (page - 1) * limit
  const pageItems = pending.slice(offset, offset + limit)

  const users = await loadUsers(pageItems.map((e) => e.userId).filter((id): id is string => Boolean(id)))
  const events: ResidentTimelineEvent[] = pageItems.map(({ userId, ...rest }) => ({
    ...rest,
    createdBy: userId ? (users.get(userId) ?? null) : null,
  }))

  return {
    events,
    pagination: {
      total,
      page,
      limit,
      totalPages,
      hasNext: offset + limit < total,
      hasPrevious: page > 1,
    },
  }
}
