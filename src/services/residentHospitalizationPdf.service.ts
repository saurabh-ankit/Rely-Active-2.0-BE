import { subjectWhere } from '../utils/clinicalSubject.util.js'
import { Op } from 'sequelize'
import { HttpError } from '../middlewares/error/http-error.js'
import { uploadFileToS3 } from '../middlewares/s3/index.js'
import {
  Company,
  Resident,
  ResidentFamilyMember,
  ResidentHospitalization,
  ResidentHospitalizationCaregiver,
  Role,
  User,
  UserDetail,
  UserLocation,
} from '../models/index.js'
import type { ConsultantFileEntry } from '../models/consultant.model.js'
import { escapeHtml as esc, renderPdf } from '../utils/billing/pdf.js'
import { getResidentClinicalChart, listResidentLabReportsForResident } from './residentClinical.service.js'
import { userInclude, userName } from './residentCondition.service.js'

const LOGO = '__HOSPITALIZATION_LOGO__'
const DASH = '—'
const TIME_RANGE_DAYS: Record<string, number> = { '3d': 3, '7d': 7, '15d': 15, '1m': 30 }
const TIME_RANGE_LABEL: Record<string, string> = {
  '3d': 'Past 3 Days',
  '7d': 'Past 7 Days',
  '15d': 'Past 15 Days',
  '1m': 'Past 1 Month',
}

// ── Formatting ────────────────────────────────────────────────────────────────

const toDate = (value: unknown): Date | null => {
  if (!value) return null
  const date =
    value instanceof Date ? value : new Date(String(value).length === 10 ? `${value}T00:00:00Z` : String(value))
  return Number.isNaN(date.getTime()) ? null : date
}
const fmtDate = (value: unknown) =>
  toDate(value)?.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  }) ?? DASH
const fmtDateTime = (value: unknown) =>
  toDate(value)?.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  }) ?? DASH
const text = (value: unknown) => {
  const s = value === null || value === undefined ? '' : String(value).trim()
  return s ? esc(s) : DASH
}
const titleCase = (value: string | null | undefined) =>
  value ? value.charAt(0).toUpperCase() + value.slice(1).toLowerCase() : null

// ── Data ──────────────────────────────────────────────────────────────────────

interface NoteContext {
  row: ResidentHospitalization
  residentId: string
  familyMemberId: string | null
  /** The patient's own details: the resident, or the family member being hospitalized. */
  patient: Pick<Resident, 'dob' | 'gender' | 'phone'>
  company: Company | null
  caregivers: Array<{ name: string; phone: string | null; role: string | null }>
  patientName: string
  patientId: string
  emergencyName: string | null
  emergencyPhone: string | null
}

async function loadContext(
  residentId: string,
  requestId: string,
  familyMemberId?: string | null,
): Promise<NoteContext> {
  const row = await ResidentHospitalization.findOne({
    where: { id: requestId, ...subjectWhere(residentId, familyMemberId), isDeleted: false },
    include: [
      userInclude('creator'),
      {
        model: ResidentHospitalizationCaregiver,
        as: 'caregivers',
        required: false,
        include: [
          {
            model: User,
            as: 'user',
            attributes: ['id', 'username'],
            required: false,
            include: [
              { model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName', 'phone'], required: false },
              {
                model: UserLocation,
                as: 'userLocations',
                attributes: ['id', 'locId', 'isActive'],
                where: { isDeleted: false },
                required: false,
                include: [{ model: Role, as: 'role', attributes: ['id', 'name'], required: false }],
              },
            ],
          },
        ],
      },
    ],
  })
  if (!row) throw new HttpError(404, 'Hospitalization request not found')

  const [resident, company] = await Promise.all([
    Resident.findOne({
      where: { id: residentId, isDeleted: false },
      include: [{ model: ResidentFamilyMember, as: 'familyMembers', where: { isDeleted: false }, required: false }],
    }),
    Company.findOne({ where: { isDeleted: false } }),
  ])
  if (!resident) throw new HttpError(404, 'Resident not found')

  const caregivers = (row.caregivers ?? []).map((c) => {
    const user = c.user
    const locations = (user?.userLocations ?? []) as UserLocation[]
    const location = locations.find((l) => l.locId === row.locationId) ?? locations[0]
    return {
      name: userName(user) ?? 'Employee',
      phone: user?.profile?.phone ?? null,
      role: location?.role?.name ?? null,
    }
  })

  const nameOf = (person: { firstName: string; lastName?: string | null }) =>
    `${person.firstName} ${person.lastName ?? ''}`.trim()
  const members = resident.familyMembers ?? []
  const member = familyMemberId ? members.find((m) => m.id === familyMemberId) : undefined
  if (familyMemberId && !member) throw new HttpError(404, 'Family member not found in this household')
  const patient = member ?? resident
  // A family member's emergency contact is the resident of their household, and the other way round.
  const contact = member ? resident : members[0]
  return {
    row,
    residentId: resident.id,
    familyMemberId: member?.id ?? null,
    patient: {
      dob: patient.dob ?? null,
      gender: patient.gender ?? null,
      phone: patient.phone ?? null,
    } as NoteContext['patient'],
    company,
    caregivers,
    patientName: nameOf(patient),
    patientId: patient.username || patient.id.slice(0, 8).toUpperCase(),
    emergencyName: contact ? nameOf(contact) : null,
    emergencyPhone: contact?.phone ?? resident.emergencyContact ?? null,
  }
}

// ── HTML building blocks ──────────────────────────────────────────────────────

const STYLES = `
  @page { size: A4; margin: 15mm 20mm; }
  * { box-sizing: border-box; }
  body { font-family: 'Helvetica', Arial, sans-serif; font-size: 11px; line-height: 1.5; color: #222; margin: 0; }
  .header { display: flex; justify-content: space-between; align-items: center; border-bottom: 3px solid #334155; padding-bottom: 12px; margin-bottom: 20px; }
  .header-left h1 { margin: 0; font-size: 18px; color: #334155; }
  .header-left p { margin: 2px 0; font-size: 10px; color: #64748b; }
  .header-right { text-align: right; font-size: 10px; color: #64748b; }
  .patient-banner { background: #f1f5f9; border-left: 4px solid #3b82f6; padding: 10px 15px; border-radius: 4px; margin-bottom: 18px; display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8px; }
  .patient-banner .f { font-size: 10px; }
  .patient-banner .f strong { display: block; color: #64748b; font-size: 9px; text-transform: uppercase; margin-bottom: 2px; }
  .section { margin-bottom: 18px; page-break-inside: avoid; }
  .section-title { font-size: 12px; font-weight: bold; color: #334155; background: #f8fafc; border-left: 4px solid #3b82f6; padding: 5px 10px; margin-bottom: 10px; border-radius: 0 4px 4px 0; }
  .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .field { margin-bottom: 6px; }
  .field strong { display: block; font-size: 9px; color: #64748b; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 2px; }
  .field span { font-size: 11px; color: #111; white-space: pre-line; word-break: break-word; }
  .box { background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 4px; padding: 10px; }
  .full { grid-column: span 2; }
  table { width: 100%; border-collapse: collapse; font-size: 10px; }
  th { background: #f1f5f9; border: 1px solid #e5e7eb; padding: 5px 7px; text-align: left; font-weight: bold; color: #334155; }
  td { border: 1px solid #e5e7eb; padding: 5px 7px; vertical-align: top; word-break: break-word; }
  tr:nth-child(even) td { background: #fafafa; }
  .footer { margin-top: 40px; display: flex; justify-content: space-between; font-size: 10px; border-top: 1px solid #e5e7eb; padding-top: 10px; color: #6b7280; }
  .logo-img { max-width: 140px; max-height: 70px; height: auto; margin-bottom: 5px; display: block; }
  .doc-thumb { max-width: 100px; max-height: 100px; border: 1px solid #eee; border-radius: 2px; margin-top: 4px; }
`

const field = (label: string, value: unknown, full = false) =>
  `<div class="field${full ? ' full' : ''}"><strong>${esc(label)}</strong><span>${text(value)}</span></div>`

/** Long or multi-line values take the whole row. */
const autoField = ([label, value]: [string, unknown]) =>
  field(label, value, String(value ?? '').length > 40 || String(value ?? '').includes('\n'))

const section = (title: string, inner: string) =>
  `<div class="section"><div class="section-title">${esc(title)}</div>${inner}</div>`

const boxSection = (title: string, fields: string) =>
  section(title, `<div class="box"><div class="grid2">${fields}</div></div>`)

const tableSection = (title: string, head: string[], rows: string[][], empty: string) =>
  section(
    title,
    `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${
      rows.length > 0
        ? rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')
        : `<tr><td colspan="${head.length}" style="color:#6b7280;">${esc(empty)}</td></tr>`
    }</tbody></table>`,
  )

const isImage = (url: string) => /\.(jpe?g|png|gif|webp|svg|bmp|jfif)(\?|$)/i.test(url)

const documentsSection = (title: string, files: ConsultantFileEntry[]) =>
  tableSection(
    title,
    ['Document Name', 'URL'],
    files.map((f) => [
      `<div style="font-weight:bold;">${esc(f.name || 'Document')}</div>${
        isImage(f.url) ? `<img class="doc-thumb" src="${esc(f.url)}" alt="" onerror="this.remove()" />` : ''
      }`,
      `<a href="${esc(f.url)}" style="color:#3b82f6; text-decoration:none;">${esc(f.url)}</a>`,
    ]),
    'No documents attached.',
  )

interface Layout {
  headerLabel: string
  title: string
  subtitle: string
  preparedBy: string
  date: Date
  patientName: string
  banner: Array<[string, string]>
  body: string
  hasLogo: boolean
}

const layout = (l: Layout) => `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><style>${STYLES}</style></head>
<body>
  <div class="header">
    <div class="header-left">
      ${l.hasLogo ? `<img class="logo-img" src="${LOGO}" alt="" onerror="this.remove()">` : ''}
      <h1>${esc(l.title)}</h1>
      <p>${esc(l.subtitle)}</p>
    </div>
    <div class="header-right">
      <div style="font-size:12px; font-weight:bold; color:#334155;">${esc(l.headerLabel)}</div>
      <div>Date: ${fmtDateTime(l.date)}</div>
      <div>Prepared by: ${text(l.preparedBy)}</div>
    </div>
  </div>
  <div class="patient-banner">
    ${l.banner.map(([label, value]) => `<div class="f"><strong>${esc(label)}</strong>${text(value)}</div>`).join('')}
  </div>
  ${l.body}
  <div class="footer">
    <span>Generated by Rely Assist — Automated System</span>
    <span>Patient: ${esc(l.patientName)} | Generated: ${fmtDate(new Date())}</span>
  </div>
</body>
</html>`

// ── Hospitalization note ──────────────────────────────────────────────────────

async function clinicalSections(ctx: NoteContext): Promise<string> {
  const { row, residentId, familyMemberId } = ctx
  const wanted =
    row.includeVitals ||
    row.includeMedications ||
    row.includeDoctorNotes ||
    row.includeCriticalInfo ||
    row.includeMedicalReports
  const chart = wanted ? await getResidentClinicalChart(residentId, familyMemberId) : null
  const labReports = row.includeMedicalReports
    ? await listResidentLabReportsForResident(residentId, familyMemberId)
    : []
  const cutoff = Date.now() - (TIME_RANGE_DAYS[row.timeRange] ?? 7) * 24 * 60 * 60 * 1000
  const inRange = (value: unknown) => {
    const date = toDate(value)
    return !!date && date.getTime() >= cutoff
  }
  const range = TIME_RANGE_LABEL[row.timeRange] ?? 'Past 7 Days'
  const out: string[] = []

  if (row.includeVitals && chart) {
    const vitals = chart.vitals.filter((v) => inRange(v.recordedAt))
    out.push(
      tableSection(
        `Vital Signs (${range})`,
        ['Recorded At', 'Vital Sign', 'Value', 'Unit', 'Notes'],
        vitals.map((v) => [
          fmtDateTime(v.recordedAt),
          `<b>${text(v.name)}</b>`,
          `<b style="color:#336699;">${text(v.value)}</b>`,
          text(v.unit),
          text(v.note),
        ]),
        'No vital signs data available',
      ),
    )
  }

  if (row.includeMedications && chart) {
    const meds = chart.medications.filter((m) => m.isUntilDischarge || !m.endDate || inRange(m.endDate))
    out.push(
      tableSection(
        'Current Medications',
        ['Medication', 'Doses', 'Start Date', 'End Date'],
        meds.map((m) => [
          `<b>${text(m.medicineName)}</b>`,
          text(
            (m.timings as Array<{ selected?: boolean; timeOfDay?: string; dose?: number }>)
              .filter((t) => t.selected)
              .map((t) => `${titleCase(t.timeOfDay)}: ${t.dose}`)
              .join(', '),
          ),
          fmtDate(m.startDate),
          m.isUntilDischarge || !m.endDate ? 'Ongoing' : fmtDate(m.endDate),
        ]),
        'No medications data available',
      ),
    )
  }

  if (row.includeDoctorNotes && chart) {
    const notes = chart.doctorNotes.filter((n) => inRange(n.completedAt))
    out.push(
      tableSection(
        `Doctor's Notes (${range})`,
        ['Date', 'Doctor', 'Note'],
        notes.map((n) => [fmtDateTime(n.completedAt), text(n.doctorName), text(n.note ?? n.condition)]),
        'No doctor notes data available',
      ),
    )
  }

  if (row.includeCriticalInfo && chart) {
    const critical = chart.incidents.filter((i) => i.severity === 'high' || i.severity === 'critical')
    const allergies = chart.allergies.map((a) => a.name).join(', ')
    out.push(
      section(
        'Critical Information',
        `<div class="box"><div class="grid2">${field('Allergies', allergies || 'None recorded', true)}</div></div>
         <div style="height:8px"></div>${tableSection(
           'Critical Incidents',
           ['Date & Time', 'Type', 'Severity', 'Description'],
           critical.map((i) => [
             fmtDateTime(i.incidentAt),
             text(String(i.incidentType).replace(/_/g, ' ')),
             `<b>${text(String(i.severity).toUpperCase())}</b>`,
             text(i.notes),
           ]),
           'No critical incidents recorded',
         )}`,
      ),
    )
  }

  if (row.includeLastHospitalization) {
    const last = await ResidentHospitalization.findOne({
      where: {
        ...subjectWhere(residentId, familyMemberId),
        isDeleted: false,
        id: { [Op.ne]: row.id },
        submittedAt: { [Op.ne]: null },
      },
      order: [['submittedAt', 'DESC']],
    })
    out.push(
      boxSection(
        'Last Hospitalization',
        last
          ? [
              field('Hospital', last.hospitalName),
              field('Admitted', fmtDateTime(last.submittedAt)),
              field('Returned', fmtDateTime(last.returnedAt)),
              field('Reason', last.reasonForHospitalization, true),
            ].join('')
          : field('Last Hospitalization', 'No previous hospitalization', true),
      ),
    )
  }

  if (row.includeMedicalReports) {
    const reports = labReports.filter((r) => inRange((r as { reportDate?: unknown }).reportDate))
    out.push(
      tableSection(
        `Past Medical Reports (${range})`,
        ['Report Date', 'Test', 'Severity', 'Notes'],
        reports.map((r) => {
          const report = r as {
            reportDate?: unknown
            labTestName?: string | null
            severity?: string
            notes?: string | null
          }
          return [
            fmtDate(report.reportDate),
            text(report.labTestName),
            text(titleCase(report.severity)),
            text(report.notes),
          ]
        }),
        'No medical reports in this range',
      ),
    )
  }

  return out.join('\n')
}

const logoOf = (company: Company | null) => company?.document_path ?? null

/** Renders the hospitalization note PDF (same layout as the Rely Assist note) for a saved request. */
export async function buildHospitalizationNotePdf(
  residentId: string,
  requestId: string,
  preparedBy?: string | null,
  familyMemberId?: string | null,
): Promise<Buffer> {
  const ctx = await loadContext(residentId, requestId, familyMemberId)
  const { row, patient, company } = ctx
  const admittedAt = row.submittedAt ?? new Date()
  const caregiverFields = (ctx.caregivers.length > 0 ? ctx.caregivers : [{ name: '', phone: null, role: null }])
    .map((c) => field('Caregiver Name', c.name) + field('Phone', c.phone) + field('Role', c.role))
    .join('')

  const body = [
    boxSection(
      'Hospital Details',
      [
        field('Hospital Name', row.hospitalName),
        field('Hospital Contact', row.hospitalContact),
        field('Hospital Email', row.hospitalEmail),
        field('Hospital Website', row.hospitalWebsite),
        field('Hospital Address', row.hospitalAddress, true),
        row.doctorSuggestedHospital ? field('Doctor Suggested Hospital', row.doctorSuggestedHospital, true) : '',
      ].join(''),
    ),
    boxSection(
      'Ambulance Details',
      [
        field('Emergency Hotline', row.emergencyHotline),
        field('Direct Line', row.ambulanceDirectLine),
        field('Mobile Number', row.ambulanceMobile),
        field('Driver Name', row.ambulanceDriverName),
        field('Driver Phone (WhatsApp)', row.ambulanceDriverPhone),
        field('Pickup Address', row.ambulancePickupAddress, true),
        row.ambulanceNotes ? field('Ambulance Notes', row.ambulanceNotes, true) : '',
      ].join(''),
    ),
    section(
      'Reason for Hospitalization',
      `<div class="box">${field('Initiating Physician', row.initiatingPhysicianName)}<div style="height:8px"></div>${field('Reason', row.reasonForHospitalization)}${
        row.additionalNotes ? `<div style="height:8px"></div>${field('Additional Notes', row.additionalNotes)}` : ''
      }</div>`,
    ),
    boxSection('Assigned Caregiver', caregiverFields),
    boxSection('Emergency Contact', field('Name', ctx.emergencyName) + field('Phone', ctx.emergencyPhone)),
    documentsSection('Attached Documents', (row.documents as ConsultantFileEntry[] | null) ?? []),
    await clinicalSections(ctx),
  ].join('\n')

  const logo = logoOf(company)
  const html = layout({
    headerLabel: 'HOSPITALIZATION NOTE',
    title: 'Hospitalization Note',
    subtitle: company?.company_name || 'Rely Assist',
    preparedBy: preparedBy || row.initiatingPhysicianName || '',
    date: admittedAt,
    patientName: ctx.patientName,
    banner: [
      ['Patient Name', ctx.patientName],
      ['Patient ID', ctx.patientId],
      ['Date of Birth', patient.dob ? fmtDate(patient.dob) : ''],
      ['Gender', titleCase(patient.gender) ?? ''],
      ['Contact Phone', patient.phone ?? ''],
      ['Hospitalization Date', fmtDateTime(admittedAt)],
    ],
    body,
    hasLogo: !!logo,
  })
  return renderPdf(html, { [LOGO]: logo })
}

/** Builds the note PDF, stores it on S3 and saves its URL on the request. Never throws: the submit must not fail on it. */
export async function generateAndStoreNotePdf(
  residentId: string,
  requestId: string,
  preparedBy?: string | null,
  familyMemberId?: string | null,
): Promise<string | null> {
  try {
    const pdf = await buildHospitalizationNotePdf(residentId, requestId, preparedBy, familyMemberId)
    const uploaded = await uploadFileToS3(
      { buffer: pdf, mimetype: 'application/pdf', originalname: `hospitalization-note-${requestId}.pdf` },
      `resident-hospitalizations/${residentId}/notes`,
    )
    await ResidentHospitalization.update({ pdfUrl: uploaded.location }, { where: { id: requestId } })
    return uploaded.location
  } catch (err) {
    console.error('[hospitalization] could not generate the note PDF', err)
    return null
  }
}

// ── Complete details (history card) ───────────────────────────────────────────

/** Renders every detail of a hospitalization (request, note and discharge) as a PDF. */
export async function buildHospitalizationDetailsPdf(
  residentId: string,
  requestId: string,
  familyMemberId?: string | null,
): Promise<{ pdf: Buffer; fileName: string }> {
  const ctx = await loadContext(residentId, requestId, familyMemberId)
  const { row, patient, company } = ctx
  const returned = row.status === 'returned'
  const fields = (rows: Array<[string, unknown]>) =>
    rows.filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '')
  const part = (title: string, rows: Array<[string, unknown]>) => {
    const present = fields(rows)
    return present.length > 0 ? boxSection(title, present.map(autoField).join('')) : ''
  }

  const body = [
    part('Timeline', [
      ['Initiated By', userName(row.creator)],
      ['Created', fmtDateTime(row.createdAt)],
      ['Submitted', row.submittedAt ? fmtDateTime(row.submittedAt) : null],
      ['Returned', returned && row.returnedAt ? fmtDateTime(row.returnedAt) : null],
    ]),
    part('Hospitalization', [
      ['Reason', row.reasonForHospitalization],
      ['Doctor Suggested Hospital', row.doctorSuggestedHospital],
      ['Initiating Physician', row.initiatingPhysicianName],
      ['Caregivers / Nurses', ctx.caregivers.map((c) => c.name).join(', ')],
      ['Additional Notes', row.additionalNotes],
      ['Internal Notes', row.internalNotes],
    ]),
    part('Hospital Details', [
      ['Hospital Name', row.hospitalName],
      ['Phone', row.hospitalContact],
      ['Email', row.hospitalEmail],
      ['Website', row.hospitalWebsite],
      ['Address', row.hospitalAddress],
    ]),
    part('Emergency Ambulance', [
      ['Emergency Hotline', row.emergencyHotline],
      ['Direct Line', row.ambulanceDirectLine],
      ['Mobile', row.ambulanceMobile],
      ['Driver', row.ambulanceDriverName],
      ['Driver Phone', row.ambulanceDriverPhone],
      ['Pickup Address', row.ambulancePickupAddress],
      ['Notes', row.ambulanceNotes],
    ]),
    ...(returned
      ? [
          part('Discharge', [
            ['Discharge Date', row.dischargeDate ? fmtDate(row.dischargeDate) : null],
            ['Discharge Time', row.dischargeTime],
            ['Disposition', row.dischargeDisposition],
            ['Condition at Discharge', row.dischargeCondition],
            ['Notes', row.dischargeNotes],
          ]),
          part('Final Diagnosis & Procedures', [
            ['Primary Diagnosis', row.primaryDiagnosis],
            ['Secondary Diagnoses', row.secondaryDiagnoses],
            ['Procedures & Interventions', row.proceduresPerformed],
          ]),
          part('Discharge Medications & Follow-up', [
            ['Discharge Medications', row.dischargeMedications],
            ['Medication Changes', row.medicationChanges],
            ['Follow-up Doctor', row.followUpDoctor],
            ['Follow-up Date', row.followUpDate ? fmtDate(row.followUpDate) : null],
            ['Follow-up Instructions', row.followUpInstructions],
          ]),
          part('Activity, Diet & Education', [
            ['Activity Restrictions', row.activityRestrictions],
            ['Diet Instructions', row.dietInstructions],
            ['Hospital Course Summary', row.hospitalCourseSummary],
            ['Patient Education Provided', row.patientEducationProvided],
            ['Warning Signs to Watch For', row.warningSignsToWatchFor],
          ]),
          part('Discharging Physician', [
            ['Physician Name', row.dischargingPhysicianName],
            [
              'Signature Date',
              row.dischargingPhysicianSignatureDate ? fmtDate(row.dischargingPhysicianSignatureDate) : null,
            ],
          ]),
        ]
      : []),
  ].join('\n')

  const logo = logoOf(company)
  const status = titleCase(String(row.status).replace(/_/g, ' ')) ?? ''
  const html = layout({
    headerLabel: 'HOSPITALIZATION DETAILS',
    title: 'Hospitalization Details',
    subtitle: company?.company_name || 'Rely Assist',
    preparedBy: userName(row.creator) ?? row.initiatingPhysicianName ?? '',
    date: new Date(),
    patientName: ctx.patientName,
    banner: [
      ['Patient Name', ctx.patientName],
      ['Patient ID', ctx.patientId],
      ['Date of Birth', patient.dob ? fmtDate(patient.dob) : ''],
      ['Gender', titleCase(patient.gender) ?? ''],
      ['Contact Phone', patient.phone ?? ''],
      ['Status', status],
    ],
    body,
    hasLogo: !!logo,
  })
  return { pdf: await renderPdf(html, { [LOGO]: logo }), fileName: `hospitalization-details-${row.id}.pdf` }
}
