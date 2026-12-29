import { isDeepStrictEqual } from 'node:util'
import { Op, type WhereOptions } from 'sequelize'
import { HttpError } from '../middlewares/error/http-error.js'
import {
  Department,
  ExpenseApprovalRequest,
  User,
  UserDetail,
  UserLocation,
  Ticket,
  TicketVendorSettlement,
} from '../models/index.js'
import {
  ExpenseSourceType,
  ExpenseApprovalReason,
  ExpenseApprovalStatus,
  type ExpenseApprovalRequestAttributes,
} from '../models/expenseApprovalRequest.model.js'
import type { CreatePettyCashInput } from '../validations/pettyCash.validation.js'
import type { CreateVendorPaymentInput } from '../validations/vendorPayment.validation.js'
import type { RecordBillPaymentInput, RecordPoPaymentInput } from '../validations/poPayment.validation.js'
import type { RecordServicePaymentInput } from '../validations/assetServicePayment.validation.js'
import { locationManagerIds } from '../utils/reportingAdmin.util.js'
import { loadUserNames, round2 } from './departmentBudget.service.js'
import { ApprovalRequiredError, type ApprovalBypass, type BudgetViolation } from './expenseBudgetGuard.service.js'
import {
  publishExpenseApprovalRequestedSafe,
  publishExpenseDecisionSafe,
  type ExpenseRequestNotice,
} from './notifications/expenseNotification.service.js'
import { createEntry } from './pettyCash.service.js'
import { recordPoPayments } from './poPayment.service.js'
import { recordBillPayments } from './billPayment.service.js'
import { recordServicePayments } from './assetServicePayment.service.js'
import { isUserSuperAdmin } from './superAdmin.service.js'
import { syncPettyCashEntryToVendorPayment } from './vendorPaymentSync.service.js'
import {
  type TicketPaymentPayload,
  payTicketVendor,
  pendingPaymentsOf,
  type SettlementParams,
} from './ticketSettlement.service.js'
import { settleVendor, type VendorParams } from './vendorLedger.service.js'
import { createVendorPayment, resolveActor, type UploadedDocument } from './vendorPayment.service.js'
import { ticketList } from '../utils/serviceBilling.util.js'
import type { PayTicketVendorInput, SettleVendorInput } from '../validations/serviceBilling.validation.js'

/**
 * Expense approvals. An expense over a department's per-expense limit or available budget is not
 * recorded: it becomes a request to the requester's Reports to (or, with none, the property's Admins and
 * Super Admins). Approving replays the original write, which records it and takes the money from the
 * department; rejecting (a note is required) records nothing and tells the requester.
 */

// ── What a request keeps so it can be replayed ───────────────────────────────

export interface PettyCashRequestPayload {
  input: CreatePettyCashInput
  receiptUrl: string | null
  violations: BudgetViolation[]
}

export interface VendorPaymentRequestPayload {
  input: CreateVendorPaymentInput
  docs: UploadedDocument[]
  violations: BudgetViolation[]
}

/** Paying bills already entered as expenses; asked for as a VENDOR_PAYMENT too, and told apart by its kind. */
export interface BillPaymentRequestPayload {
  kind: 'BILL_PAYMENT'
  input: RecordBillPaymentInput
  invoiceUrl: string | null
  violations: BudgetViolation[]
}

export interface PoPaymentRequestPayload {
  input: RecordPoPaymentInput
  invoiceUrl: string | null
  violations: BudgetViolation[]
}

export interface ServicePaymentRequestPayload {
  input: RecordServicePaymentInput
  invoiceUrl: string | null
  violations: BudgetViolation[]
}

export type TicketPaymentRequestPayload = TicketPaymentPayload & { violations: BudgetViolation[] }

export type ExpenseRequestPayload =
  | TicketPaymentRequestPayload
  | PettyCashRequestPayload
  | VendorPaymentRequestPayload
  | BillPaymentRequestPayload
  | PoPaymentRequestPayload
  | ServicePaymentRequestPayload

/** The payload as the controller builds it: the violations are added when the request is raised. */
export type NewExpenseRequestPayload =
  | TicketPaymentPayload
  | Omit<PettyCashRequestPayload, 'violations'>
  | Omit<VendorPaymentRequestPayload, 'violations'>
  | Omit<BillPaymentRequestPayload, 'violations'>
  | Omit<PoPaymentRequestPayload, 'violations'>
  | Omit<ServicePaymentRequestPayload, 'violations'>

// ── The view of a request ────────────────────────────────────────────────────

export interface ExpenseRequestView {
  id: string
  locationId: string
  status: ExpenseApprovalStatus
  sourceType: ExpenseSourceType
  amount: number
  reasons: ExpenseApprovalReason[]
  limitSnapshot: number | null
  availableSnapshot: number
  summary: string
  department: { id: string; name: string }
  requester: { id: string; name: string | null }
  approver: { id: string; name: string | null } | null
  decidedBy: { id: string; name: string | null } | null
  decidedAt: Date | null
  decisionNote: string | null
  resultEntityType: string | null
  resultEntityId: string | null
  createdAt: Date
  /** Can the person asking approve or reject it now? */
  canDecide: boolean
  /** The expense as it was entered; only on a single request, never on the list. */
  payload?: ExpenseRequestPayload
}

const toNumber = (value: unknown): number => {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

// ── Who approves ─────────────────────────────────────────────────────────────

export interface ApproverChoice {
  /** The requester's Reports to at the property; null = none (or no longer active). */
  approverId: string | null
  /** Who is asked: the approver, or else the property's Admins and Super Admins. */
  notifyIds: string[]
}

/**
 * The requester's Reports to at the property (user_locations.reportingToId; every role they hold there
 * carries the same one). Without one, or if that person is no longer active, the property's Admins and
 * Super Admins are asked instead and any of them can decide. The person being paid is never asked.
 */
export async function resolveApprover(
  requesterId: string,
  locationId: string,
  payeeId: string | null = null,
): Promise<ApproverChoice> {
  const row = await UserLocation.findOne({
    where: { userId: requesterId, locId: locationId, isDeleted: false, reportingToId: { [Op.ne]: null } },
    attributes: ['reportingToId'],
  })
  const reportsTo = row?.reportingToId ?? null
  if (reportsTo && reportsTo !== requesterId && reportsTo !== payeeId) {
    const active = await User.count({ where: { id: reportsTo, isDeleted: false, isActive: true } })
    if (active > 0) return { approverId: reportsTo, notifyIds: [reportsTo] }
  }
  const pool = await locationManagerIds(
    locationId,
    ['ADMIN', 'SUPER_ADMIN'],
    [requesterId, ...(payeeId ? [payeeId] : [])],
  )
  return { approverId: null, notifyIds: pool }
}

/** The outsourced person a held payment goes to. */
const payeeOf = (request: Pick<ExpenseApprovalRequestAttributes, 'sourceType' | 'payload'>): string | null =>
  request.sourceType === ExpenseSourceType.TICKET_PAYMENT
    ? (request.payload as unknown as TicketPaymentPayload).vendorUserId
    : null

/** Can this person decide the request? Not their own, nor money they are paid; the assigned approver; a Super Admin; or, with no approver, an Admin of the property. */
async function canDecide(
  request: Pick<
    ExpenseApprovalRequestAttributes,
    'requestedBy' | 'approverId' | 'locationId' | 'sourceType' | 'payload'
  >,
  userId: string,
): Promise<boolean> {
  if (request.requestedBy === userId || payeeOf(request) === userId) return false
  if (await isUserSuperAdmin(userId)) return true
  if (request.approverId) return request.approverId === userId
  return (await locationManagerIds(request.locationId, ['ADMIN'])).includes(userId)
}

async function assertCanDecide(request: ExpenseApprovalRequest, userId: string): Promise<void> {
  if (request.requestedBy === userId) throw new HttpError(403, 'You cannot approve or reject your own request.')
  if (payeeOf(request) === userId) {
    throw new HttpError(403, 'You are the one being paid, so someone else has to decide this.')
  }
  if (!(await canDecide(request, userId))) {
    throw new HttpError(403, 'Only the person this expense was sent to, or a Super Admin, can decide it.')
  }
}

// ── Raising a request ────────────────────────────────────────────────────────

export type GuardOutcome<T> =
  { approvalRequired: false; result: T } | { approvalRequired: true; request: ExpenseRequestView }

/** A repeated submit within this long, of the very same expense, returns the request already raised. */
const DUPLICATE_WINDOW_MS = 30_000

/** The expense itself: uploads get a new URL on every submit, so they cannot tell two submits apart. */
function expenseDetails(payload: unknown): Record<string, unknown> {
  // Through JSON, as the stored payload went: dates become text and undefined fields go away.
  const details = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>
  for (const key of ['violations', 'receiptUrl', 'invoiceUrl', 'billUrl', 'docs']) delete details[key]
  return details
}

async function toNotice(request: ExpenseApprovalRequest): Promise<ExpenseRequestNotice> {
  const [department, names] = await Promise.all([
    Department.findByPk(request.departmentId, { attributes: ['name'] }),
    loadUserNames([request.requestedBy]),
  ])
  return {
    id: request.id,
    locationId: request.locationId,
    amount: toNumber(request.amount),
    summary: request.summary,
    departmentName: department?.name ?? 'the department',
    reasons: request.reasons,
    requesterId: request.requestedBy,
    requesterName: names.get(request.requestedBy) ?? null,
  }
}

/**
 * Runs an expense write. If the write's budget check says the expense needs approval, it has already
 * rolled back; this stores the expense as a request to the approver and returns it instead.
 */
export async function withApprovalGuard<T>(args: {
  locationId: string
  userId: string
  sourceType: ExpenseSourceType
  /** The whole expense (what the person typed in), not one department's share. */
  amount: number
  summary: string
  /** The input to replay on approval, without the violations (they are added here). */
  payload: NewExpenseRequestPayload
  run: () => Promise<T>
}): Promise<GuardOutcome<T>> {
  try {
    return { approvalRequired: false, result: await args.run() }
  } catch (err) {
    if (!(err instanceof ApprovalRequiredError)) throw err
    const request = await raiseRequest(args, err.violations)
    return { approvalRequired: true, request }
  }
}

async function raiseRequest(
  args: Parameters<typeof withApprovalGuard>[0],
  violations: BudgetViolation[],
): Promise<ExpenseRequestView> {
  const first = violations[0]!
  const summary = args.summary.trim().slice(0, 500) || 'Expense'
  const amount = round2(args.amount)

  const recent = await ExpenseApprovalRequest.findAll({
    where: {
      requestedBy: args.userId,
      locationId: args.locationId,
      sourceType: args.sourceType,
      status: ExpenseApprovalStatus.PENDING,
      amount,
      summary,
      createdAt: { [Op.gt]: new Date(Date.now() - DUPLICATE_WINDOW_MS) },
    },
  })
  // Two purchase orders of the same amount are two expenses: only the same details make a repeated submit.
  const details = expenseDetails(args.payload)
  const repeat = recent.find((r) => isDeepStrictEqual(expenseDetails(r.payload), details))
  if (repeat) return (await viewOf([repeat], args.userId))[0]!

  const payload = { ...args.payload, violations } as unknown as Record<string, unknown>
  const payee = payeeOf({ sourceType: args.sourceType, payload })
  const approver = await resolveApprover(args.userId, args.locationId, payee)
  const reasons = [...new Set(violations.flatMap((v) => v.reasons))]
  const request = await ExpenseApprovalRequest.create({
    locationId: args.locationId,
    departmentId: first.departmentId,
    sourceType: args.sourceType,
    amount,
    reasons,
    limitSnapshot: first.limit,
    availableSnapshot: first.available,
    payload,
    summary,
    requestedBy: args.userId,
    approverId: approver.approverId,
    createdBy: args.userId,
    updatedBy: args.userId,
  })

  await publishExpenseApprovalRequestedSafe(await toNotice(request), approver.notifyIds)
  return (await viewOf([request], args.userId))[0]!
}

// ── Reading ──────────────────────────────────────────────────────────────────

async function viewOf(
  rows: ExpenseApprovalRequest[],
  viewerId: string,
  withPayload = false,
): Promise<ExpenseRequestView[]> {
  if (rows.length === 0) return []
  const [departments, names] = await Promise.all([
    Department.findAll({
      where: { id: { [Op.in]: [...new Set(rows.map((r) => r.departmentId))] } },
      attributes: ['id', 'name'],
    }),
    loadUserNames(rows.flatMap((r) => [r.requestedBy, r.approverId, r.decidedBy])),
  ])
  const departmentName = new Map(departments.map((d) => [d.id, d.name]))
  const person = (id: string) => ({ id, name: names.get(id) ?? null })

  return Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      locationId: r.locationId,
      status: r.status,
      sourceType: r.sourceType,
      amount: toNumber(r.amount),
      reasons: r.reasons,
      limitSnapshot: r.limitSnapshot == null ? null : toNumber(r.limitSnapshot),
      availableSnapshot: toNumber(r.availableSnapshot),
      summary: r.summary,
      department: { id: r.departmentId, name: departmentName.get(r.departmentId) ?? 'Department' },
      requester: person(r.requestedBy),
      approver: r.approverId ? person(r.approverId) : null,
      decidedBy: r.decidedBy ? person(r.decidedBy) : null,
      decidedAt: r.decidedAt,
      decisionNote: r.decisionNote,
      resultEntityType: r.resultEntityType,
      resultEntityId: r.resultEntityId,
      createdAt: r.createdAt,
      canDecide: r.status === ExpenseApprovalStatus.PENDING && (await canDecide(r, viewerId)),
      ...(withPayload && { payload: r.payload as unknown as ExpenseRequestPayload }),
    })),
  )
}

export type RequestScope = 'mine' | 'assigned' | 'all'

export interface RequestListQuery {
  scope: RequestScope
  status?: ExpenseApprovalStatus | undefined
  /** Matches the expense text, the department, or who requested it / who it was sent to. */
  search?: string | undefined
  /** Requested on or after / on or before this day (YYYY-MM-DD). */
  from?: string | undefined
  to?: string | undefined
  page: number
  limit: number
}

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`)

/** The search and date filters of the list, as a where to add to the scope's. */
async function filterWhere(query: RequestListQuery): Promise<WhereOptions<ExpenseApprovalRequestAttributes>> {
  const clauses: WhereOptions<ExpenseApprovalRequestAttributes>[] = []
  if (query.status) clauses.push({ status: query.status })

  const term = query.search?.trim()
  if (term) {
    const like = `%${escapeLike(term)}%`
    const [departments, users] = await Promise.all([
      Department.findAll({ where: { name: { [Op.like]: like } }, attributes: ['id'] }),
      User.findAll({
        attributes: ['id'],
        include: [{ model: UserDetail, as: 'profile', attributes: [], required: false }],
        where: {
          [Op.or]: [
            { username: { [Op.like]: like } },
            { '$profile.firstName$': { [Op.like]: like } },
            { '$profile.lastName$': { [Op.like]: like } },
          ],
        },
        subQuery: false,
      }),
    ])
    const userIds = users.map((u) => u.id)
    clauses.push({
      [Op.or]: [
        { summary: { [Op.like]: like } },
        ...(departments.length ? [{ departmentId: { [Op.in]: departments.map((d) => d.id) } }] : []),
        ...(userIds.length ? [{ requestedBy: { [Op.in]: userIds } }, { approverId: { [Op.in]: userIds } }] : []),
      ],
    } as WhereOptions<ExpenseApprovalRequestAttributes>)
  }

  const day = /^\d{4}-\d{2}-\d{2}$/
  const created: Record<symbol, Date> = {}
  if (query.from && day.test(query.from)) created[Op.gte] = new Date(`${query.from}T00:00:00`)
  if (query.to && day.test(query.to)) created[Op.lte] = new Date(`${query.to}T23:59:59.999`)
  if (Reflect.ownKeys(created).length)
    clauses.push({ createdAt: created } as WhereOptions<ExpenseApprovalRequestAttributes>)

  return clauses.length ? { [Op.and]: clauses } : {}
}

/** The where for each scope; `assigned` needs the viewer to be someone who can decide. */
async function scopeWhere(
  locationId: string,
  viewerId: string,
  scope: RequestScope,
): Promise<WhereOptions<ExpenseApprovalRequestAttributes> | null> {
  const base = { locationId }
  if (scope === 'mine') return { ...base, requestedBy: viewerId }
  const superAdmin = await isUserSuperAdmin(viewerId)
  if (scope === 'all') {
    if (!superAdmin) throw new HttpError(403, 'Only a Super Admin can see every request.')
    return base
  }
  const inPool = superAdmin || (await locationManagerIds(locationId, ['ADMIN'])).includes(viewerId)
  return {
    ...base,
    requestedBy: { [Op.ne]: viewerId },
    [Op.or]: [{ approverId: viewerId }, ...(inPool ? [{ approverId: null }] : [])],
  }
}

/** The requests of a property for the scope, newest first, with the pending counts for the tab pills. */
export async function listRequests(locationId: string, viewerId: string, query: RequestListQuery) {
  const where = await scopeWhere(locationId, viewerId, query.scope)
  const filtered = {
    [Op.and]: [where ?? {}, await filterWhere(query)],
  } as WhereOptions<ExpenseApprovalRequestAttributes>
  const { rows, count } = await ExpenseApprovalRequest.findAndCountAll({
    where: filtered,
    order: [
      ['createdAt', 'DESC'],
      ['id', 'DESC'],
    ],
    limit: query.limit,
    offset: (query.page - 1) * query.limit,
  })

  const pending = ExpenseApprovalStatus.PENDING
  const [minePending, assignedPending, allPending] = await Promise.all([
    ExpenseApprovalRequest.count({ where: { locationId, requestedBy: viewerId, status: pending } }),
    scopeWhere(locationId, viewerId, 'assigned').then((w) =>
      ExpenseApprovalRequest.count({
        where: { ...w, status: pending } as WhereOptions<ExpenseApprovalRequestAttributes>,
      }),
    ),
    // Only a Super Admin can see every request, so only they get this count.
    isUserSuperAdmin(viewerId).then((superAdmin) =>
      superAdmin ? ExpenseApprovalRequest.count({ where: { locationId, status: pending } }) : 0,
    ),
  ])

  const totalPages = Math.max(1, Math.ceil(count / query.limit))
  return {
    items: await viewOf(rows, viewerId),
    pagination: { total: count, page: query.page, limit: query.limit, totalPages, hasMore: query.page < totalPages },
    counts: { minePending, assignedPending, allPending },
  }
}

/** One request with the expense as entered. Only its requester and people who can decide it may open it. */
export async function getRequest(locationId: string, id: string, viewerId: string): Promise<ExpenseRequestView> {
  const row = await ExpenseApprovalRequest.findOne({ where: { id, locationId } })
  if (!row) throw new HttpError(404, 'Request not found')
  const superAdmin = await isUserSuperAdmin(viewerId)
  const allowed =
    row.requestedBy === viewerId ||
    row.approverId === viewerId ||
    superAdmin ||
    (!row.approverId && (await locationManagerIds(locationId, ['ADMIN'])).includes(viewerId))
  if (!allowed) throw new HttpError(403, 'You cannot open this request.')
  return (await viewOf([row], viewerId, true))[0]!
}

// ── Deciding ─────────────────────────────────────────────────────────────────

const decisionFailure = (message: string) =>
  new HttpError(
    409,
    `The expense could not be recorded: ${message}. Reject the request with a note, or ask the requester to enter it again.`,
  )

/**
 * Approves: the original expense is recorded (as if the requester had entered it) and its amount is
 * deducted from the department, in one transaction, together with marking the request approved. If it
 * can no longer be recorded (say the petty cash category has too little left) nothing changes and the
 * request stays pending.
 */
export async function approveRequest(locationId: string, id: string, deciderId: string): Promise<ExpenseRequestView> {
  const request = await ExpenseApprovalRequest.findOne({ where: { id, locationId } })
  if (!request) throw new HttpError(404, 'Request not found')
  if (request.status !== ExpenseApprovalStatus.PENDING) {
    throw new HttpError(409, `This request was already ${request.status.toLowerCase()}.`)
  }
  await assertCanDecide(request, deciderId)

  const bypass: ApprovalBypass = {
    requestId: request.id,
    onCreated: async (transaction, created) => {
      // Two approvers at once: only one of these updates finds the request still pending.
      const [changed] = await ExpenseApprovalRequest.update(
        {
          status: ExpenseApprovalStatus.APPROVED,
          decidedBy: deciderId,
          decidedAt: new Date(),
          resultEntityType: created.entityType,
          resultEntityId: created.entityId,
          updatedBy: deciderId,
        },
        { where: { id: request.id, status: ExpenseApprovalStatus.PENDING }, transaction },
      )
      if (changed !== 1) throw new HttpError(409, 'This request was already decided.')
    },
  }

  try {
    await replay(request, bypass)
  } catch (err) {
    if (err instanceof HttpError && err.status >= 400 && err.status < 500 && err.status !== 409) {
      throw decisionFailure(err.message)
    }
    throw err
  }

  const approved = await ExpenseApprovalRequest.findByPk(request.id)
  const decider = (await loadUserNames([deciderId])).get(deciderId) ?? null
  await publishExpenseDecisionSafe(await toNotice(approved ?? request), 'Approved', { id: deciderId, name: decider })
  return (await viewOf([approved ?? request], deciderId, true))[0]!
}

/**
 * Pays the outsourced person as it was requested. What they are owed may have changed since: any reason
 * it cannot be paid is told to the approver as one, unless the request itself was decided meanwhile.
 */
async function replayTicketPayment(
  { locationId, requestedBy: userId }: ExpenseApprovalRequest,
  payload: TicketPaymentPayload,
  bypass: ApprovalBypass,
): Promise<void> {
  let paid = false
  const pass: ApprovalBypass = {
    ...bypass,
    onCreated: (transaction, created) => {
      paid = true
      return bypass.onCreated(transaction, created)
    },
  }
  try {
    if (payload.kind === 'ONE_TICKET') {
      await payTicketVendor({ ticketId: payload.ticketId, locationId, userId }, payload.input, payload.billUrl, pass)
    } else {
      await settleVendor(
        { locationId, vendorUserId: payload.vendorUserId, userId },
        payload.input,
        payload.billUrl,
        pass,
      )
    }
  } catch (err) {
    if (paid || !(err instanceof HttpError)) throw err
    throw decisionFailure(err.message.replace(/ Refresh and try again\.$/, '').replace(/\.$/, ''))
  }
}

/** Records the stored expense again, as the requester, with the budget check skipped. */
async function replay(request: ExpenseApprovalRequest, bypass: ApprovalBypass): Promise<void> {
  const payload = request.payload as unknown as ExpenseRequestPayload
  const locationId = request.locationId

  switch (request.sourceType) {
    case ExpenseSourceType.PETTY_CASH: {
      const { input, receiptUrl } = payload as PettyCashRequestPayload
      const recorded = await createEntry(locationId, input, request.requestedBy, receiptUrl ?? null, bypass)
      const first = Array.isArray(recorded) ? recorded[0] : recorded
      // Manual petty cash entries are mirrored into the vendor register, as when the entry is made directly.
      if (first) {
        try {
          await syncPettyCashEntryToVendorPayment(locationId, first.id)
        } catch (error) {
          console.error('Petty cash → vendor payment sync error:', error)
        }
      }
      return
    }
    case ExpenseSourceType.VENDOR_PAYMENT: {
      const actor = await resolveActor(request.requestedBy)
      if ('kind' in payload && payload.kind === 'BILL_PAYMENT') {
        await recordBillPayments(locationId, payload.input, payload.invoiceUrl ?? null, actor, bypass)
        return
      }
      const { input, docs } = payload as VendorPaymentRequestPayload
      await createVendorPayment(locationId, input, docs ?? [], actor, bypass)
      return
    }
    case ExpenseSourceType.PO_PAYMENT: {
      const { input, invoiceUrl } = payload as PoPaymentRequestPayload
      await recordPoPayments(locationId, input, invoiceUrl ?? null, await resolveActor(request.requestedBy), bypass)
      return
    }
    case ExpenseSourceType.SERVICE_PAYMENT: {
      const { input, invoiceUrl } = payload as ServicePaymentRequestPayload
      await recordServicePayments(
        locationId,
        input,
        invoiceUrl ?? null,
        await resolveActor(request.requestedBy),
        bypass,
      )
      return
    }
    case ExpenseSourceType.TICKET_PAYMENT:
      return replayTicketPayment(request, payload as TicketPaymentRequestPayload, bypass)
    default:
      throw new HttpError(400, 'This kind of expense cannot be approved.')
  }
}

/** Rejects with a note: nothing is recorded and the requester is told why. */
export async function rejectRequest(
  locationId: string,
  id: string,
  deciderId: string,
  note: string,
): Promise<ExpenseRequestView> {
  const cleanNote = note.trim()
  if (!cleanNote) throw new HttpError(400, 'A note is required to reject an expense.')
  if (cleanNote.length > 1000) throw new HttpError(400, 'The note cannot exceed 1000 characters.')

  const request = await ExpenseApprovalRequest.findOne({ where: { id, locationId } })
  if (!request) throw new HttpError(404, 'Request not found')
  if (request.status !== ExpenseApprovalStatus.PENDING) {
    throw new HttpError(409, `This request was already ${request.status.toLowerCase()}.`)
  }
  await assertCanDecide(request, deciderId)

  const [changed] = await ExpenseApprovalRequest.update(
    {
      status: ExpenseApprovalStatus.REJECTED,
      decidedBy: deciderId,
      decidedAt: new Date(),
      decisionNote: cleanNote,
      updatedBy: deciderId,
    },
    { where: { id: request.id, status: ExpenseApprovalStatus.PENDING } },
  )
  if (changed !== 1) throw new HttpError(409, 'This request was already decided.')

  const rejected = (await ExpenseApprovalRequest.findByPk(request.id)) ?? request
  const decider = (await loadUserNames([deciderId])).get(deciderId) ?? null
  await publishExpenseDecisionSafe(await toNotice(rejected), 'Rejected', { id: deciderId, name: decider }, cleanNote)
  return (await viewOf([rejected], deciderId, true))[0]!
}

// ── The response a requester gets when the expense is held ───────────────────

const rupees = (value: number) => `₹${value.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`

/** What the requester is told (HTTP 202): nothing is recorded yet, and who it went to. */
export function approvalPendingResponse(request: ExpenseRequestView) {
  const why = [
    request.reasons.includes(ExpenseApprovalReason.LIMIT_EXCEEDED) &&
      `it is more than the ${request.limitSnapshot == null ? '' : `${rupees(request.limitSnapshot)} `}spending limit`,
    request.reasons.includes(ExpenseApprovalReason.BUDGET_EXCEEDED) &&
      `it is more than the ${rupees(request.availableSnapshot)} available`,
  ]
    .filter(Boolean)
    .join(' and ')
  const to = request.approver?.name ? `${request.approver.name} for approval` : "the property's admins for approval"
  return {
    success: true,
    message: `Not recorded yet: ${why} in ${request.department.name}. Sent to ${to}.`,
    data: { approvalRequired: true as const, request },
  }
}

// ── Paying outsourced staff ─────────────────────────────────────────────────
// Held when it is over the department's spending limit. The payment itself is in ticketSettlement.service
// (one ticket) and vendorLedger.service (many).

async function guardStaffPayment<T>(
  { locationId, userId, amount }: { locationId: string; userId: string; amount: number },
  payload: TicketPaymentPayload,
  pay: () => Promise<T>,
): Promise<GuardOutcome<T>> {
  const { tickets, vendorName } = payload
  return withApprovalGuard({
    locationId,
    userId,
    sourceType: ExpenseSourceType.TICKET_PAYMENT,
    amount,
    summary: `Payment to ${vendorName} for ${ticketList(tickets.map((t) => t.ticketNumber))}`,
    payload,
    run: async () => {
      try {
        return await pay()
      } catch (error) {
        if (error instanceof ApprovalRequiredError) {
          // Approving two requests for the same work would pay it twice, or fail on the second.
          const pending = await pendingPaymentsOf(
            locationId,
            tickets.map((t) => t.settlementId),
          )
          const waiting = tickets.filter((t) => pending.has(t.settlementId))
          if (waiting.length > 0) {
            throw new HttpError(
              409,
              `A payment is already waiting for approval for ${ticketList(waiting.map((t) => t.ticketNumber))}.`,
            )
          }
        }
        throw error
      }
    },
  })
}

export async function payTicketOrAsk(
  params: SettlementParams,
  input: PayTicketVendorInput,
  billUrl: string | null,
): Promise<GuardOutcome<void>> {
  const pay = () => payTicketVendor(params, input, billUrl)
  const [ticket, settlement] = await Promise.all([
    Ticket.findByPk(params.ticketId, { attributes: ['id', 'ticketNumber', 'locId'] }),
    TicketVendorSettlement.findOne({ where: { ticketId: params.ticketId }, attributes: ['id', 'vendorUserId'] }),
  ])
  // Nothing to pay here: paying says why.
  if (!ticket || !settlement) return { approvalRequired: false, result: await pay() }
  return guardStaffPayment(
    { locationId: ticket.locId, userId: params.userId, amount: input.amount },
    {
      kind: 'ONE_TICKET',
      ticketId: ticket.id,
      vendorUserId: settlement.vendorUserId,
      vendorName: (await resolveActor(settlement.vendorUserId)).name,
      tickets: [{ settlementId: settlement.id, ticketNumber: ticket.ticketNumber }],
      input,
      billUrl,
    },
    pay,
  )
}

export async function settleVendorOrAsk(params: VendorParams, input: SettleVendorInput, billUrl: string | null) {
  const { locationId, vendorUserId, userId } = params
  const settlements = (await TicketVendorSettlement.findAll({
    where: { id: input.settlementIds, locationId, vendorUserId },
    attributes: ['id'],
    include: [{ model: Ticket, as: 'ticket', attributes: ['ticketNumber'] }],
  })) as (TicketVendorSettlement & { ticket: Ticket })[]
  return guardStaffPayment(
    { locationId, userId, amount: input.total },
    {
      kind: 'MANY_TICKETS',
      vendorUserId,
      vendorName: (await resolveActor(vendorUserId)).name,
      tickets: settlements.map((s) => ({ settlementId: s.id, ticketNumber: s.ticket.ticketNumber })),
      input,
      billUrl,
    },
    () => settleVendor(params, input, billUrl),
  )
}
