import { randomUUID } from 'node:crypto'
import { Op, UniqueConstraintError } from 'sequelize'
import { HttpError } from '../middlewares/error/http-error.js'
import { uploadFileToS3 } from '../middlewares/s3/index.js'
import { PropertyUnit, Resident, ResidentFamilyMember, ResidentHandoffNote } from '../models/index.js'
import type { ConsultantFileEntry, ConsultantFileType } from '../models/consultant.model.js'
import { businessClock } from '../utils/roster.util.js'
import type { SaveResidentHandoffNoteInput } from '../validations/residentHandoffNote.validation.js'
import { getClinicalResident, subjectWhere } from './residentClinical.service.js'
import { userInclude, userName } from './residentCondition.service.js'

export const MAX_HANDOFF_PHOTOS = 3
export const MAX_HANDOFF_VOICE_NOTES = 1
/** A nurse can still write or change the handoff this long after the shift ends. */
export const HANDOFF_EDIT_GRACE_MS = 60 * 60 * 1000

const OFF_SHIFT_MESSAGE =
  "You're not on a shift right now. You can still add a handoff note, and edit it for 1 hour after saving."

/** A shift the nurse is rostered on for one day (as getEmployeeActiveShifts returns it). */
export interface HandoffShiftCandidate {
  shiftAssignmentId: string
  shiftId: string
  shiftName: string
  locationId: string
  startTime: string
  endTime: string
}

export interface HandoffShiftWindow {
  shiftAssignmentId: string
  shiftId: string
  shiftName: string
  /** Day the shift started (YYYY-MM-DD, Indian time). */
  shiftDate: string
  startAt: Date
  endAt: Date
  editableUntil: Date
}

/** Shifts the employee works on a given day (YYYY-MM-DD, Indian time). */
export type ShiftsForDay = (dateStr: string) => Promise<HandoffShiftCandidate[]>

const toMinutes = (value: string): number | null => {
  const [h, m] = value.split(':')
  const hours = Number(h)
  const minutes = Number(m || 0)
  if (Number.isNaN(hours) || Number.isNaN(minutes)) return null
  return hours * 60 + minutes
}

/** Midnight of `ymd` in Indian time as an instant. */
const istMidnight = (ymd: string): number => new Date(`${ymd}T00:00:00+05:30`).getTime()

const addDays = (ymd: string, days: number): string => {
  const d = new Date(`${ymd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** Notes written on `ymd` (Indian time): createdAt within that day. */
export const writtenOnWhere = (ymd?: string | null) =>
  ymd ? { createdAt: { [Op.gte]: new Date(istMidnight(ymd)), [Op.lt]: new Date(istMidnight(addDays(ymd, 1))) } } : {}

/** Start and end of a shift that starts on `ymd`; an end at or before the start means it ends the next day. */
export function shiftWindowOn(ymd: string, shift: HandoffShiftCandidate): HandoffShiftWindow | null {
  const start = toMinutes(shift.startTime)
  const end = toMinutes(shift.endTime)
  if (start === null || end === null) return null
  const base = istMidnight(ymd)
  const startAt = new Date(base + start * 60_000)
  const endAt = new Date(base + (end <= start ? end + 1440 : end) * 60_000)
  return {
    shiftAssignmentId: shift.shiftAssignmentId,
    shiftId: shift.shiftId,
    shiftName: shift.shiftName,
    shiftDate: ymd,
    startAt,
    endAt,
    editableUntil: new Date(endAt.getTime() + HANDOFF_EDIT_GRACE_MS),
  }
}

/**
 * The shift whose handoff the nurse can write right now: one that has started and ended less than an
 * hour ago. Yesterday's shifts count too (a night shift, or one that ended just before midnight).
 * When two overlap, the one still running wins, then the one that started last.
 */
export async function resolveHandoffShift(
  shiftsFor: ShiftsForDay,
  now = new Date(),
): Promise<HandoffShiftWindow | null> {
  const today = businessClock(now).ymd
  const yesterday = addDays(today, -1)
  const [todayShifts, yesterdayShifts] = await Promise.all([shiftsFor(today), shiftsFor(yesterday)])

  const t = now.getTime()
  const windows = [
    ...todayShifts.map((s) => shiftWindowOn(today, s)),
    ...yesterdayShifts.map((s) => shiftWindowOn(yesterday, s)),
  ].filter((w): w is HandoffShiftWindow => !!w && w.startAt.getTime() <= t && t <= w.editableUntil.getTime())

  windows.sort((a, b) => {
    const aRunning = t <= a.endAt.getTime() ? 1 : 0
    const bRunning = t <= b.endAt.getTime() ? 1 : 0
    if (aRunning !== bRunning) return bRunning - aRunning
    return b.startAt.getTime() - a.startAt.getTime()
  })
  return windows[0] ?? null
}

function fileList(value: unknown): ConsultantFileEntry[] {
  if (Array.isArray(value)) return value as ConsultantFileEntry[]
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value)
      return Array.isArray(parsed) ? (parsed as ConsultantFileEntry[]) : []
    } catch {
      return []
    }
  }
  return []
}

async function uploadHandoffFiles(
  files: Express.Multer.File[],
  folder: string,
  userId: string,
  fileType: ConsultantFileType,
): Promise<ConsultantFileEntry[]> {
  const uploaded: ConsultantFileEntry[] = []
  for (const file of files) {
    let result: Awaited<ReturnType<typeof uploadFileToS3>>
    try {
      result = await uploadFileToS3(file, folder)
    } catch (error) {
      console.error('[HANDOFF NOTE] upload failed:', error)
      throw new HttpError(502, 'The photo or voice note could not be uploaded. Check your connection and try again.')
    }
    uploaded.push({
      id: randomUUID(),
      url: result.location,
      key: result.key,
      name: file.originalname || result.key.split('/').pop() || 'file',
      contentType: result.contentType,
      size: result.size,
      fileType,
      uploadedAt: new Date().toISOString(),
      uploadedByUserId: userId,
    })
  }
  return uploaded
}

export function formatHandoffNote(row: ResidentHandoffNote, viewerId: string | null, now = new Date()) {
  const editableUntil = new Date(row.editableUntil)
  return {
    id: row.id,
    note: row.note,
    photos: fileList(row.photos),
    voiceNotes: fileList(row.voiceNotes),
    shiftName: row.shiftName ?? null,
    shiftDate: row.shiftDate,
    /** Null when the nurse wrote it outside a shift. */
    shiftStartAt: row.shiftStartAt ? new Date(row.shiftStartAt).toISOString() : null,
    shiftEndAt: row.shiftEndAt ? new Date(row.shiftEndAt).toISOString() : null,
    editableUntil: editableUntil.toISOString(),
    authorId: row.authorUserId,
    authorName: userName(row.author),
    canEdit: !!viewerId && row.authorUserId === viewerId && now.getTime() <= editableUntil.getTime(),
    createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : null,
    updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
  }
}

export type HandoffNoteView = ReturnType<typeof formatHandoffNote>

const formatShift = (shift: HandoffShiftWindow | null) =>
  shift
    ? {
        shiftName: shift.shiftName,
        shiftDate: shift.shiftDate,
        startAt: shift.startAt.toISOString(),
        endAt: shift.endAt.toISOString(),
        editableUntil: shift.editableUntil.toISOString(),
      }
    : null

/**
 * The caller's note they can still change: on a shift, the one for that shift; off shift, the latest
 * one written off shift that is still inside its hour.
 */
const findCurrentNote = (
  residentId: string,
  familyMemberId: string | null,
  authorUserId: string,
  shift: HandoffShiftWindow | null,
  withAuthor = false,
) =>
  ResidentHandoffNote.findOne({
    where: {
      ...subjectWhere(residentId, familyMemberId),
      authorUserId,
      isDeleted: false,
      ...(shift
        ? { shiftAssignmentId: shift.shiftAssignmentId, shiftDate: shift.shiftDate }
        : { shiftAssignmentId: null, editableUntil: { [Op.gte]: new Date() } }),
    },
    ...(withAuthor ? { include: [userInclude('author')] } : {}),
    order: [['createdAt', 'DESC']],
  })

/**
 * Handoff notes for one person: the caller's note for their current shift (if any), and every other
 * note, newest first. `shift` is null when the caller is not on a shift they can write for.
 */
export async function listResidentHandoffNotes(params: {
  residentId: string
  familyMemberId: string | null
  viewerId: string
  shift: HandoffShiftWindow | null
  canWrite: boolean
  /** Only notes written that day (YYYY-MM-DD, Indian time). */
  date?: string | null | undefined
  page: number
  limit: number
}) {
  const { residentId, familyMemberId, viewerId, shift, canWrite, date, page, limit } = params
  await getClinicalResident(residentId, familyMemberId)

  const current = canWrite ? await findCurrentNote(residentId, familyMemberId, viewerId, shift, true) : null

  const { rows, count } = await ResidentHandoffNote.findAndCountAll({
    where: {
      ...subjectWhere(residentId, familyMemberId),
      isDeleted: false,
      ...writtenOnWhere(date),
      ...(current ? { id: { [Op.ne]: current.id } } : {}),
    },
    include: [userInclude('author')],
    order: [['createdAt', 'DESC']],
    limit,
    offset: (page - 1) * limit,
    distinct: true,
  })

  const now = new Date()
  return {
    shift: formatShift(shift),
    canWrite,
    message: canWrite && !shift ? OFF_SHIFT_MESSAGE : null,
    current: current ? formatHandoffNote(current, viewerId, now) : null,
    previous: rows.map((row) => formatHandoffNote(row, viewerId, now)),
    pagination: { page, limit, total: count, totalPages: Math.ceil(count / limit) },
  }
}

/**
 * Creates or updates the caller's handoff note: on a shift, one note per shift (editable until an
 * hour after it ends); off shift, a note editable for an hour after it is written. The note text is replaced;
 * photos are kept unless listed in removePhotoIds, new photos are added (3 at most), and a new voice
 * note replaces the old one.
 */
export async function saveResidentHandoffNote(params: {
  residentId: string
  familyMemberId: string | null
  authorUserId: string
  shift: HandoffShiftWindow | null
  input: SaveResidentHandoffNoteInput
  files: { photos: Express.Multer.File[]; voiceNotes: Express.Multer.File[] }
}) {
  const { residentId, familyMemberId, authorUserId, shift, input, files } = params
  if (shift && Date.now() > shift.editableUntil.getTime()) {
    throw new HttpError(403, 'The time to change this handoff note is over (1 hour after the shift ends).')
  }
  const resident = await getClinicalResident(residentId, familyMemberId)

  const existing = await findCurrentNote(residentId, familyMemberId, authorUserId, shift)

  const removePhotoIds = new Set(input.removePhotoIds ?? [])
  const keptPhotos = fileList(existing?.photos).filter((photo) => !removePhotoIds.has(photo.id))
  if (keptPhotos.length + files.photos.length > MAX_HANDOFF_PHOTOS) {
    throw new HttpError(400, `A handoff note can have at most ${MAX_HANDOFF_PHOTOS} photos.`)
  }
  if (files.voiceNotes.length > MAX_HANDOFF_VOICE_NOTES) {
    throw new HttpError(400, 'A handoff note can have only one voice note.')
  }

  const folder = `resident-handoff-notes/${residentId}`
  const [newPhotos, newVoiceNotes] = await Promise.all([
    uploadHandoffFiles(files.photos, folder, authorUserId, 'IMAGE'),
    uploadHandoffFiles(files.voiceNotes, folder, authorUserId, 'AUDIO'),
  ])

  const photos = [...keptPhotos, ...newPhotos]
  const voiceNotes =
    newVoiceNotes.length > 0
      ? newVoiceNotes.slice(0, MAX_HANDOFF_VOICE_NOTES)
      : input.removeVoiceNote
        ? []
        : fileList(existing?.voiceNotes)

  let row: ResidentHandoffNote
  if (existing) {
    row = await existing.update({ note: input.note, photos, voiceNotes, updatedBy: authorUserId })
  } else {
    row = await ResidentHandoffNote.create({
      residentId,
      familyMemberId,
      subjectKey: familyMemberId ?? 'RESIDENT',
      locationId: resident.locId,
      authorUserId,
      // Off shift: no shift, dated today, and editable for an hour after it is written.
      shiftAssignmentId: shift?.shiftAssignmentId ?? null,
      shiftId: shift?.shiftId ?? null,
      shiftName: shift?.shiftName || null,
      shiftDate: shift?.shiftDate ?? businessClock().ymd,
      shiftStartAt: shift?.startAt ?? null,
      shiftEndAt: shift?.endAt ?? null,
      editableUntil: shift?.editableUntil ?? new Date(Date.now() + HANDOFF_EDIT_GRACE_MS),
      note: input.note,
      photos,
      voiceNotes,
      createdBy: authorUserId,
      updatedBy: authorUserId,
    }).catch((error: unknown) => {
      // Saved twice at once (double tap): the other request already created this shift's note.
      if (error instanceof UniqueConstraintError) {
        throw new HttpError(409, 'Your handoff note was just saved. Refresh to see it and edit it again.')
      }
      throw error
    })
  }

  const saved = await ResidentHandoffNote.findByPk(row.id, { include: [userInclude('author')] })
  return { created: !existing, note: formatHandoffNote(saved ?? row, authorUserId) }
}

const pageOf = (page: number, limit: number, total: number) => ({
  page,
  limit,
  total,
  totalPages: Math.ceil(total / limit),
})

/** Every handoff note of one person (web resident details), newest first, optionally one day only. */
export async function listSubjectHandoffNotes(params: {
  residentId: string
  familyMemberId: string | null
  viewerId: string | null
  date?: string | null | undefined
  page: number
  limit: number
}) {
  const { residentId, familyMemberId, viewerId, date, page, limit } = params
  await getClinicalResident(residentId, familyMemberId)
  const { rows, count } = await ResidentHandoffNote.findAndCountAll({
    where: { ...subjectWhere(residentId, familyMemberId), isDeleted: false, ...writtenOnWhere(date) },
    include: [userInclude('author')],
    order: [
      ['createdAt', 'DESC'],
      ['shiftStartAt', 'DESC'],
    ],
    limit,
    offset: (page - 1) * limit,
    distinct: true,
  })
  const now = new Date()
  return { notes: rows.map((row) => formatHandoffNote(row, viewerId, now)), pagination: pageOf(page, limit, count) }
}

const personName = (p?: { firstName?: string | null; lastName?: string | null } | null) =>
  p ? `${p.firstName || ''} ${p.lastName || ''}`.trim() || null : null

/**
 * Handoff notes about any of `subjects` (a nurse's care team) written on `date`, newest first, with
 * who each note is about. Used by the staff app's dashboard ("today's handoffs").
 */
export async function listCareTeamHandoffNotes(params: {
  subjects: Array<{ residentId: string; familyMemberId: string | null }>
  viewerId: string
  date: string
  page: number
  limit: number
}) {
  const { subjects, viewerId, date, page, limit } = params
  if (subjects.length === 0) return { date, notes: [], pagination: pageOf(page, limit, 0) }

  const { rows, count } = await ResidentHandoffNote.findAndCountAll({
    where: {
      isDeleted: false,
      ...writtenOnWhere(date),
      [Op.or]: subjects.map((s) => ({ residentId: s.residentId, subjectKey: s.familyMemberId ?? 'RESIDENT' })),
    },
    include: [
      userInclude('author'),
      {
        model: Resident,
        as: 'resident',
        attributes: ['id', 'firstName', 'lastName', 'photoUrl', 'unitId'],
        required: false,
        include: [{ model: PropertyUnit, as: 'unit', attributes: ['id', 'unit_number'], required: false }],
      },
      {
        model: ResidentFamilyMember,
        as: 'familyMember',
        attributes: ['id', 'firstName', 'lastName', 'relation', 'photoUrl'],
        required: false,
      },
    ],
    order: [['createdAt', 'DESC']],
    limit,
    offset: (page - 1) * limit,
    distinct: true,
  })

  const now = new Date()
  const notes = rows.map((row) => {
    const json = row as unknown as {
      resident?: {
        firstName?: string
        lastName?: string | null
        photoUrl?: string | null
        unit?: { unit_number?: string }
      }
      familyMember?: {
        firstName?: string
        lastName?: string | null
        relation?: string | null
        photoUrl?: string | null
      }
    }
    const member = row.familyMemberId ? json.familyMember : null
    return {
      ...formatHandoffNote(row, viewerId, now),
      residentId: row.residentId,
      familyMemberId: row.familyMemberId ?? null,
      personName: personName(member ?? json.resident) || 'Resident',
      relation: member?.relation ?? null,
      householdName: member ? personName(json.resident) : null,
      photoUrl: (member ?? json.resident)?.photoUrl ?? null,
      unitNumber: json.resident?.unit?.unit_number ?? null,
    }
  })
  return { date, notes, pagination: pageOf(page, limit, count) }
}
