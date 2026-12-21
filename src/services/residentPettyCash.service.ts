import { Op, type WhereOptions } from 'sequelize'
import { ServiceType } from '../enums/billing.enum.js'
import { HttpError } from '../middlewares/error/http-error.js'
import { Company, Property, Resident, ResidentPettyCash, User, UserDetail } from '../models/index.js'
import { PettyCashType } from '../models/pettyCash.model.js'
import type { ResidentPettyCashAttributes } from '../models/residentPettyCash.model.js'
import { invoicedSourceIds } from './billing/invoicedSources.js'
import { escapeHtml as esc, formatInr, renderPdf } from '../utils/billing/pdf.js'
import type {
  CreateResidentPettyCashInput,
  ResidentPettyCashListQuery,
  UpdateResidentPettyCashInput,
} from '../validations/residentPettyCash.validation.js'

const round2 = (value: number) => Math.round(value * 100) / 100
const num = (value: unknown) => {
  const parsed = parseFloat(String(value))
  return Number.isFinite(parsed) ? parsed : 0
}

/** The resident, if they are at the property the request acts on (permissions are checked per property). */
export async function assertResidentAtProperty(residentId: string, locationId: string | null): Promise<Resident> {
  const resident = await Resident.findOne({ where: { id: residentId, isDeleted: false } })
  if (!resident || (locationId && resident.locId !== locationId)) throw new HttpError(404, 'Resident not found')
  return resident
}

const userInclude = (as: 'createdByUser' | 'deletedByUser') => ({
  model: User,
  as,
  attributes: ['id', 'email', 'username'],
  required: false,
  include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'], required: false }],
})
const entryInclude = [userInclude('createdByUser'), userInclude('deletedByUser')]

function buildWhere(
  residentId: string,
  query: Partial<ResidentPettyCashListQuery>,
): WhereOptions<ResidentPettyCashAttributes> {
  const filters: WhereOptions<ResidentPettyCashAttributes>[] = [{ residentId }]
  filters.push({ isDeleted: query.isDeleted === 'true' })
  if (query.type) filters.push({ type: query.type })
  if (query.category) filters.push({ category: query.category })
  if (query.startDate) filters.push({ date: { [Op.gte]: query.startDate.slice(0, 10) } })
  if (query.endDate) filters.push({ date: { [Op.lte]: query.endDate.slice(0, 10) } })
  if (query.search) {
    const like = `%${query.search}%`
    filters.push({ [Op.or]: [{ description: { [Op.like]: like } }, { category: { [Op.like]: like } }] })
  }
  return { [Op.and]: filters }
}

/** Entries added, entries spent, and what is left: every live entry counts, whatever its mode. */
export async function getSummary(residentId: string) {
  const rows = await ResidentPettyCash.findAll({
    where: { residentId, isDeleted: false },
    attributes: ['type', 'amount'],
    raw: true,
  })
  let totalAdded = 0
  let totalDeducted = 0
  for (const row of rows) {
    if (row.type === PettyCashType.ADD) totalAdded += num(row.amount)
    else totalDeducted += num(row.amount)
  }
  return {
    totalEntries: rows.length,
    totalAdded: round2(totalAdded),
    totalDeducted: round2(totalDeducted),
    balance: round2(totalAdded - totalDeducted),
  }
}

export async function listEntries(residentId: string, query: ResidentPettyCashListQuery) {
  const { page, limit } = query
  const { count, rows } = await ResidentPettyCash.findAndCountAll({
    where: buildWhere(residentId, query),
    include: entryInclude,
    order: [
      ['date', 'DESC'],
      ['createdAt', 'DESC'],
    ],
    limit,
    offset: (page - 1) * limit,
    distinct: true,
  })
  // Money added is billed to the flat; once it is on an invoice the entry is locked.
  const invoiced = await invoicedSourceIds(
    ServiceType.RESIDENT_PETTY_CASH,
    rows.filter((r) => r.type === PettyCashType.ADD).map((r) => r.id),
  )
  const entries = rows.map((row) => Object.assign(row.toJSON(), { invoiced: invoiced.has(row.id) }))
  return { entries, pagination: { total: count, page, limit, totalPages: Math.max(1, Math.ceil(count / limit)) } }
}

export async function getEntry(residentId: string, id: string) {
  const entry = await ResidentPettyCash.findOne({ where: { id, residentId }, include: entryInclude })
  if (!entry) throw new HttpError(404, 'Petty cash entry not found')
  const invoiced = entry.type === PettyCashType.ADD && (await isInvoiced(entry.id))
  return Object.assign(entry.toJSON(), { invoiced })
}

const isInvoiced = async (id: string) => (await invoicedSourceIds(ServiceType.RESIDENT_PETTY_CASH, [id])).size > 0

/** Money added is billed to the flat; an entry on an invoice is locked so the invoice keeps matching it. */
async function assertNotInvoiced(entry: ResidentPettyCash): Promise<void> {
  if (entry.type === PettyCashType.ADD && (await isInvoiced(entry.id))) {
    throw new HttpError(409, 'This entry is already on an invoice and can no longer be changed')
  }
}

export async function createEntry(
  resident: Resident,
  input: CreateResidentPettyCashInput,
  userId: string,
  proofUrl: string | null,
) {
  const entry = await ResidentPettyCash.create({
    residentId: resident.id,
    locationId: resident.locId,
    date: input.date.slice(0, 10),
    amount: input.amount,
    type: input.type,
    category: input.category,
    description: input.description,
    proofUrl,
    createdBy: userId,
    updatedBy: userId,
  })
  return getEntry(resident.id, entry.id)
}

export async function updateEntry(
  residentId: string,
  id: string,
  input: UpdateResidentPettyCashInput,
  userId: string,
  proofUrl: string | null,
) {
  const entry = await ResidentPettyCash.findOne({ where: { id, residentId, isDeleted: false } })
  if (!entry) throw new HttpError(404, 'Petty cash entry not found')
  await assertNotInvoiced(entry)

  // Taking money out cannot be edited into an overdraft; the balance would go below zero.
  const nextType = input.type ?? entry.type
  const nextAmount = input.amount ?? num(entry.amount)
  const summary = await getSummary(residentId)
  const effect = (type: PettyCashType, amount: number) => (type === PettyCashType.ADD ? amount : -amount)
  const nextBalance = round2(summary.balance - effect(entry.type, num(entry.amount)) + effect(nextType, nextAmount))
  if (nextBalance < 0 && nextBalance < summary.balance) {
    throw new HttpError(400, `This change would leave the resident's balance at ${formatInr(nextBalance)}`)
  }

  await entry.update({
    ...(input.date && { date: input.date.slice(0, 10) }),
    ...(input.amount !== undefined && { amount: input.amount }),
    ...(input.type && { type: input.type }),
    ...(input.category && { category: input.category }),
    ...(input.description && { description: input.description }),
    ...(proofUrl && { proofUrl }),
    updatedBy: userId,
  })
  return getEntry(residentId, id)
}

export async function deleteEntry(residentId: string, id: string, reason: string, userId: string) {
  const entry = await ResidentPettyCash.findOne({ where: { id, residentId, isDeleted: false } })
  if (!entry) throw new HttpError(404, 'Petty cash entry not found')
  await assertNotInvoiced(entry)

  // Removing money that was added would leave later spending uncovered.
  if (entry.type === PettyCashType.ADD) {
    const summary = await getSummary(residentId)
    const after = round2(summary.balance - num(entry.amount))
    if (after < 0) {
      throw new HttpError(400, `Deleting this entry would leave the resident's balance at ${formatInr(after)}`)
    }
  }
  await entry.update({ isDeleted: true, deletedBy: userId, deletionReason: reason, updatedBy: userId })
  return getEntry(residentId, id)
}

// ── Statement PDF ─────────────────────────────────────────────────────────────

const fmtDate = (value: string) => {
  const d = new Date(`${value.slice(0, 10)}T00:00:00Z`)
  return Number.isNaN(d.getTime())
    ? '—'
    : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

/** A statement of the resident's petty cash, oldest first, with a running balance. */
export async function buildStatementPdf(resident: Resident, query: Partial<ResidentPettyCashListQuery>) {
  const [property, company, entries] = await Promise.all([
    Property.findByPk(resident.locId, { attributes: ['id', 'property_name'] }),
    Company.findOne({ where: { isActive: true, isDeleted: false }, attributes: ['company_name'] }),
    ResidentPettyCash.findAll({
      where: buildWhere(resident.id, { ...query, isDeleted: 'false' }),
      order: [
        ['date', 'ASC'],
        ['createdAt', 'ASC'],
      ],
    }),
  ])

  let balance = 0
  let added = 0
  let spent = 0
  const rows = entries.map((e) => {
    const amount = num(e.amount)
    if (e.type === PettyCashType.ADD) {
      balance += amount
      added += amount
    } else {
      balance -= amount
      spent += amount
    }
    return `<tr>
      <td>${esc(fmtDate(e.date))}</td>
      <td>${e.type === PettyCashType.ADD ? 'Added' : 'Spent'}</td>
      <td>${esc(e.category)}</td>
      <td>${esc(e.description)}</td>
      <td class="r ${e.type === PettyCashType.ADD ? 'in' : 'out'}">${e.type === PettyCashType.ADD ? '+' : '−'}${esc(formatInr(amount))}</td>
      <td class="r">${esc(formatInr(round2(balance)))}</td>
    </tr>`
  })

  const name = `${resident.firstName} ${resident.lastName ?? ''}`.trim()
  const period =
    query.startDate || query.endDate
      ? `${query.startDate ? fmtDate(query.startDate) : 'Start'} – ${query.endDate ? fmtDate(query.endDate) : 'Today'}`
      : 'All entries'
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    @page { size: A4; margin: 16mm 12mm; }
    body { font-family: Arial, Helvetica, sans-serif; font-size: 11px; color: #1f2937; }
    h1 { font-size: 18px; margin: 0 0 2px; } .muted { color: #6b7280; }
    .head { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #2a517c; padding-bottom: 8px; margin-bottom: 12px; }
    .cards { display: flex; gap: 8px; margin-bottom: 12px; }
    .card { flex: 1; border: 1px solid #e5e7eb; border-radius: 6px; padding: 8px; } .card b { display: block; font-size: 14px; margin-top: 2px; }
    table { width: 100%; border-collapse: collapse; } th { background: #f3f4f6; text-align: left; }
    th, td { padding: 5px 6px; border-bottom: 1px solid #e5e7eb; vertical-align: top; } .r { text-align: right; white-space: nowrap; }
    .in { color: #047857; } .out { color: #be123c; }
  </style></head><body>
    <div class="head"><div><h1>Petty Cash Statement</h1><div>${esc(name)}</div>
      <div class="muted">${esc(property?.property_name ?? '')}${company?.company_name ? ` · ${esc(company.company_name)}` : ''}</div></div>
      <div class="muted">${esc(period)}<br>Generated ${esc(fmtDate(new Date().toISOString()))}</div></div>
    <div class="cards">
      <div class="card">Entries<b>${entries.length}</b></div>
      <div class="card">Total added<b>${esc(formatInr(round2(added)))}</b></div>
      <div class="card">Total spent<b>${esc(formatInr(round2(spent)))}</b></div>
      <div class="card">Balance<b>${esc(formatInr(round2(balance)))}</b></div>
    </div>
    <table><thead><tr><th>Date</th><th>Type</th><th>Category</th><th>Description</th><th class="r">Amount</th><th class="r">Balance</th></tr></thead>
    <tbody>${rows.join('') || '<tr><td colspan="6" class="muted">No entries.</td></tr>'}</tbody></table>
  </body></html>`
  return renderPdf(html)
}
