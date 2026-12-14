// Read-only dose schedule for the resident app: today's (or any day's) doses, and doses that were
// due but never recorded. A dose is one selected timing of an active medication / insulin course.
import { Op } from 'sequelize'
import { LifeRecordStatus } from '../enums/lifeRecord.enum.js'
import { MedicationKind } from '../enums/medication.enum.js'
import { ResidentInsulin, ResidentMedication, ResidentMedicationAdministration } from '../models/index.js'
import type { MedicationTimeOfDay, MedicationTiming } from '../models/residentMedication.model.js'
import { subjectKey, subjectWhere } from '../utils/clinicalSubject.util.js'
import { todayYmdLocal } from '../utils/roster.util.js'
import { dueMoment, loadAvailability, medicationAvailability } from './residentAvailability.service.js'
import { getLifeRecordStatuses } from './residentLifeRecord.service.js'

const TIME_OF_DAY_ORDER: MedicationTimeOfDay[] = ['morning', 'afternoon', 'evening', 'night']

/** How far back overdue doses are looked for, to keep the query bounded. */
export const OVERDUE_LOOKBACK_DAYS = 30

export type ResidentDoseTab = 'current' | 'overdue'
export type ResidentDoseStatus = 'PENDING' | 'COMPLETED' | 'CANCELLED'
export type ResidentDoseAvailability = 'HOSPITALIZED' | 'PAUSED'

export interface ResidentDose {
  id: string
  kind: MedicationKind
  medicationId: string
  medicineName: string
  timeOfDay: MedicationTimeOfDay
  scheduledDate: string
  scheduledTime: string
  dose: number
  route: string
  mealTiming: string
  status: ResidentDoseStatus
  /** Set when the service is paused or the person is in hospital for this dose. */
  availability: ResidentDoseAvailability | null
  note: string | null
}

/** One medicine / insulin course with its doses for the day (current) or its overdue doses (overdue). */
export interface ResidentMedicationGroup {
  medicationId: string
  kind: MedicationKind
  medicineName: string
  startDate: string
  endDate: string | null
  isUntilDischarge: boolean
  note: string | null
  /** Whole medicine held (every time paused, or paused as a whole), or in hospital. */
  availability: ResidentDoseAvailability | null
  doses: ResidentDose[]
}

export interface ResidentDoseSubject {
  residentId: string
  familyMemberId: string | null
}

type MedicationRow = ResidentMedication | ResidentInsulin

const ymdOf = (value: string | Date): string => String(value).slice(0, 10)

const addDays = (ymd: string, days: number): string => {
  const date = new Date(`${ymd}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

const isActiveOn = (row: MedicationRow, ymd: string): boolean =>
  ymdOf(row.startDate) <= ymd && (row.isUntilDischarge || !row.endDate || ymdOf(row.endDate) >= ymd)

const selectedTimings = (row: MedicationRow): MedicationTiming[] =>
  (Array.isArray(row.timings) ? row.timings : [])
    .filter((t) => t?.selected)
    .sort((a, b) => TIME_OF_DAY_ORDER.indexOf(a.timeOfDay) - TIME_OF_DAY_ORDER.indexOf(b.timeOfDay))

const slotKey = (kind: string, medicationId: string, timeOfDay: string, date: string) =>
  `${kind}:${medicationId}:${timeOfDay}:${date}`

async function loadCourses(subject: ResidentDoseSubject, from: string, to: string) {
  const where = {
    ...subjectWhere(subject.residentId, subject.familyMemberId),
    isDeleted: false,
    isActive: true,
    startDate: { [Op.lte]: to },
    [Op.or]: [{ isUntilDischarge: true }, { endDate: null }, { endDate: { [Op.gte]: from } }],
  }
  const [medications, insulin] = await Promise.all([
    ResidentMedication.findAll({ where, order: [['createdAt', 'ASC']] }),
    ResidentInsulin.findAll({ where, order: [['createdAt', 'ASC']] }),
  ])
  return [
    ...medications.map((row) => ({ kind: MedicationKind.MEDICATION, row: row as MedicationRow })),
    ...insulin.map((row) => ({ kind: MedicationKind.INSULIN, row: row as MedicationRow })),
  ]
}

const paginate = <T>(items: T[], page: number, limit: number) => {
  const totalItems = items.length
  const totalPages = Math.max(1, Math.ceil(totalItems / limit))
  const current = Math.min(page, totalPages)
  return {
    records: items.slice((current - 1) * limit, current * limit),
    pagination: { page: current, limit, totalItems, totalPages },
  }
}

/** The person's own status tags: in hospital, and MCCD confirmed (a doctor has recorded the death). */
async function loadSubjectStatus(subject: ResidentDoseSubject, hospitalized: boolean) {
  const lifeRecords = await getLifeRecordStatuses([subject.residentId])
  const life = lifeRecords.get(subjectKey(subject.residentId, subject.familyMemberId))
  const mccdConfirmed = life === LifeRecordStatus.DEATH_RECORDED || life === LifeRecordStatus.MCCD_COMPLETED
  return { isHospitalized: hospitalized, mccdConfirmed, isDeceased: mccdConfirmed }
}

export async function listResidentMedicationDoses(params: {
  subject: ResidentDoseSubject
  tab: ResidentDoseTab
  /** Day to show; defaults to today. For `overdue` it narrows the list to that day. */
  date?: string | undefined
  page: number
  limit: number
}) {
  const { subject, tab, page, limit } = params
  const now = new Date()
  const today = todayYmdLocal(now)
  const date = params.date ?? today

  // Current shows one day. Overdue looks back from today, or sits on the picked day.
  const from = tab === 'overdue' ? (params.date ?? addDays(today, -OVERDUE_LOOKBACK_DAYS)) : date
  const to = tab === 'overdue' ? (params.date ?? today) : date

  const [courses, availability] = await Promise.all([
    loadCourses(subject, from, to),
    loadAvailability([subject.residentId]),
  ])

  const medicationIds = courses.map((c) => c.row.id)
  const administrations = medicationIds.length
    ? await ResidentMedicationAdministration.findAll({
        where: {
          isDeleted: false,
          medicationId: { [Op.in]: medicationIds },
          scheduledDate: { [Op.between]: [from, to] },
        },
        attributes: ['kind', 'medicationId', 'timeOfDay', 'scheduledDate', 'status'],
      })
    : []
  const administrationStatus = new Map(
    administrations.map((a) => [slotKey(a.kind, a.medicationId, a.timeOfDay, ymdOf(a.scheduledDate)), a.status]),
  )

  const doses: ResidentDose[] = []
  for (let day = from; day <= to; day = addDays(day, 1)) {
    for (const { kind, row } of courses) {
      if (!isActiveOn(row, day)) continue
      for (const timing of selectedTimings(row)) {
        const recorded = administrationStatus.get(slotKey(kind, row.id, timing.timeOfDay, day))
        const status: ResidentDoseStatus = recorded ?? 'PENDING'
        const dueAt = dueMoment(day, timing.time)
        const held = medicationAvailability(availability, kind, { ...row.get(), id: row.id }, dueAt, timing.timeOfDay)

        if (tab === 'overdue' && (status !== 'PENDING' || held || dueAt >= now)) continue

        doses.push({
          id: slotKey(kind, row.id, timing.timeOfDay, day),
          kind,
          medicationId: row.id,
          medicineName: row.medicineName,
          timeOfDay: timing.timeOfDay,
          scheduledDate: day,
          scheduledTime: timing.time,
          dose: Number(timing.dose) || 0,
          route: timing.route,
          mealTiming: timing.mealTiming,
          status,
          // Held only from the moment the pause (or admission) began: a dose that was already due stays as it was.
          availability: held ? (held.status === 'HOSPITALIZED' ? 'HOSPITALIZED' : 'PAUSED') : null,
          note: row.note || null,
        })
      }
    }
  }

  // Current: earliest dose first. Overdue: longest overdue first.
  doses.sort((a, b) => `${a.scheduledDate} ${a.scheduledTime}`.localeCompare(`${b.scheduledDate} ${b.scheduledTime}`))

  // One card per medicine, ordered by its earliest dose; paging is over medicines, not doses.
  const groups = new Map<string, ResidentMedicationGroup>()
  for (const dose of doses) {
    const key = `${dose.kind}:${dose.medicationId}`
    let group = groups.get(key)
    if (!group) {
      const course = courses.find((c) => c.kind === dose.kind && c.row.id === dose.medicationId)!.row
      group = {
        medicationId: dose.medicationId,
        kind: dose.kind,
        medicineName: dose.medicineName,
        startDate: ymdOf(course.startDate),
        endDate: course.endDate ? ymdOf(course.endDate) : null,
        isUntilDischarge: Boolean(course.isUntilDischarge),
        note: course.note || null,
        availability: null,
        doses: [],
      }
      groups.set(key, group)
    }
    group.doses.push(dose)
  }
  // The whole card is held only when every one of its doses is.
  for (const group of groups.values()) {
    const first = group.doses[0]?.availability ?? null
    group.availability = first && group.doses.every((d) => d.availability === first) ? first : null
  }

  const status = await loadSubjectStatus(
    subject,
    availability.hospitalized.has(subjectKey(subject.residentId, subject.familyMemberId)),
  )

  return { tab, date, ...paginate([...groups.values()], page, limit), status }
}
