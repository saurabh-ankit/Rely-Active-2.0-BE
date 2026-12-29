import { randomUUID } from 'node:crypto'
import { UniqueConstraintError, col, fn, literal, type Transaction, Op } from 'sequelize'
import sequelize from '../config/db/index.js'
import { ServiceBillingAuditAction, ServiceBillingAuditEntity } from '../enums/serviceBilling.enum.js'
import { HttpError } from '../middlewares/error/http-error.js'
import {
  Department,
  JobCategory,
  ServiceBillingAuditLog,
  ServiceBillingRule,
  OutsourcedVendor,
  User,
  UserDetail,
  UserLocation,
} from '../models/index.js'
import type { ServiceBillingTerms } from '../models/serviceBillingRule.model.js'
import type { OutsourcedDetails } from '../models/outsourcedVendor.model.js'
import { TICKET_FLOWS, flowOf } from '../utils/departmentFlow.util.js'
import {
  COMMISSION_FIELDS,
  DEFAULT_SCOPE,
  FALLBACK_TERMS,
  TERM_FIELDS,
  diffTerms,
  normalizeTerms,
  pickRule,
  scopeKeyOf,
  termsOf,
  OUTSOURCED_FIELDS,
  commissionChanged,
  diffOutsourced,
  mergeOutsourced,
  outsourcedDetailsOf,
  outsourcedProblem,
} from '../utils/serviceBilling.util.js'
import type {
  SaveServiceBillingRuleInput,
  ServiceBillingAuditQuery,
  OutsourcedInput,
} from '../validations/serviceBilling.validation.js'
import { resolveActor, type Actor } from './vendorPayment.service.js'

const DEFAULT_LABEL = 'Property default'

/** Order in which a save's fields are listed. */
const HISTORY_FIELDS: string[] = [...TERM_FIELDS, 'employmentType', ...OUTSOURCED_FIELDS]

interface ServiceCategory {
  id: string
  name: string
  departmentId: string
  departmentName: string
}

/** The job categories tickets are raised in: those of the standard R&M and Concierge departments. */
async function ticketJobCategories(): Promise<ServiceCategory[]> {
  // Custom departments use the job categories of the standard department of their workflow.
  const departments = await Department.findAll({
    where: { code: [...TICKET_FLOWS], isActive: true },
    attributes: ['id', 'name', 'code'],
  })
  const names = new Map(departments.map((d) => [d.id, d.name]))
  const categories = await JobCategory.findAll({
    where: { departmentId: [...names.keys()], isActive: true },
    attributes: ['id', 'name', 'departmentId'],
    order: [['name', 'ASC']],
  })
  return categories
    .map((c) => ({
      id: c.id,
      name: c.name,
      departmentId: c.departmentId,
      departmentName: names.get(c.departmentId) ?? '',
    }))
    .sort((a, b) => a.departmentName.localeCompare(b.departmentName) || a.name.localeCompare(b.name))
}

const serializeRule = (rule: ServiceBillingRule) => ({
  id: rule.id,
  jobCategoryId: rule.jobCategoryId,
  ...termsOf(rule),
  updatedAt: rule.updatedAt,
})

/** Everything the settings screen needs: the default, the overrides and what can be chosen. */
export async function getServiceBillingSettings(locationId: string) {
  const [rules, jobCategories] = await Promise.all([
    ServiceBillingRule.findAll({ where: { locationId } }),
    ticketJobCategories(),
  ])
  const defaultRule = rules.find((rule) => rule.scopeKey === DEFAULT_SCOPE)
  return {
    defaultRule: defaultRule ? serializeRule(defaultRule) : null,
    /** What applies while the property has no default rule. */
    fallback: FALLBACK_TERMS,
    overrides: rules.filter((rule) => rule.scopeKey !== DEFAULT_SCOPE).map(serializeRule),
    jobCategories,
  }
}

/** The terms a ticket of this job category is billed under right now. */
export async function resolveServiceBillingTerms(
  locationId: string,
  jobCategoryId: string | null,
  transaction?: Transaction,
): Promise<{ ruleId: string | null; terms: ServiceBillingTerms }> {
  const rules = await ServiceBillingRule.findAll({
    where: { locationId, scopeKey: [DEFAULT_SCOPE, scopeKeyOf(jobCategoryId)] },
    transaction: transaction ?? null,
  })
  const rule = pickRule(rules, jobCategoryId)
  return rule ? { ruleId: rule.id, terms: termsOf(rule) } : { ruleId: null, terms: { ...FALLBACK_TERMS } }
}

export interface AuditInput {
  locationId: string
  entityType: ServiceBillingAuditEntity
  entityId: string
  entityLabel: string
  ticketId?: string | null
  action: ServiceBillingAuditAction
  changes: { field: string; oldValue: string | null; newValue: string | null }[]
  reason?: string | null
  actor: Actor
}

/** Records one save, a row per changed field. Always in the transaction of the change itself. */
export async function writeServiceBillingAudit(input: AuditInput, transaction: Transaction): Promise<void> {
  const changeId = randomUUID()
  await ServiceBillingAuditLog.bulkCreate(
    input.changes.map((change) => ({
      locationId: input.locationId,
      changeId,
      entityType: input.entityType,
      entityId: input.entityId,
      entityLabel: input.entityLabel,
      ticketId: input.ticketId ?? null,
      action: input.action,
      ...change,
      reason: input.reason || null,
      performedByName: input.actor.name,
      createdBy: input.actor.id,
    })),
    { transaction },
  )
}

/** Creates or updates the property default (jobCategoryId null) or one job category's override. */
export async function saveServiceBillingRule(locationId: string, input: SaveServiceBillingRuleInput, userId: string) {
  const { jobCategoryId, reason, ...entered } = input
  const terms = normalizeTerms(entered)
  const [jobCategories, actor] = await Promise.all([ticketJobCategories(), resolveActor(userId)])

  const jobCategory = jobCategoryId ? jobCategories.find((c) => c.id === jobCategoryId) : null
  if (jobCategoryId && !jobCategory) {
    throw new HttpError(400, 'Choose a Repair & Maintenance or Concierge job category')
  }
  const label = jobCategory ? `${jobCategory.departmentName} – ${jobCategory.name}` : DEFAULT_LABEL

  try {
    return await sequelize.transaction(async (transaction) => {
      const existing = await ServiceBillingRule.findOne({
        where: { locationId, scopeKey: scopeKeyOf(jobCategoryId) },
        transaction,
        lock: transaction.LOCK.UPDATE,
      })
      const changes = diffTerms(existing ? termsOf(existing) : null, terms)
      if (existing && changes.length === 0) return serializeRule(existing)
      if (existing && !reason && changes.some((c) => COMMISSION_FIELDS.includes(c.field))) {
        throw new HttpError(400, 'Enter a reason for changing the commission')
      }

      const rule = existing
        ? await existing.update({ ...terms, updatedBy: userId }, { transaction })
        : await ServiceBillingRule.create(
            { locationId, jobCategoryId, scopeKey: scopeKeyOf(jobCategoryId), ...terms, createdBy: userId },
            { transaction },
          )
      await writeServiceBillingAudit(
        {
          locationId,
          entityType: ServiceBillingAuditEntity.RULE,
          entityId: rule.id,
          entityLabel: label,
          action: existing ? ServiceBillingAuditAction.UPDATED : ServiceBillingAuditAction.CREATED,
          changes,
          reason: reason ?? null,
          actor,
        },
        transaction,
      )
      return serializeRule(rule)
    })
  } catch (err) {
    if (err instanceof UniqueConstraintError) {
      throw new HttpError(409, 'Someone else just added this rule. Reload to see it.')
    }
    throw err
  }
}

/** Removes an override: that job category goes back to the property default. The default itself stays. */
export async function removeServiceBillingRule(locationId: string, ruleId: string, reason: string, userId: string) {
  const [jobCategories, actor] = await Promise.all([ticketJobCategories(), resolveActor(userId)])
  await sequelize.transaction(async (transaction) => {
    const rule = await ServiceBillingRule.findOne({
      where: { id: ruleId, locationId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    })
    if (!rule) throw new HttpError(404, 'Billing rule not found')
    if (!rule.jobCategoryId) throw new HttpError(400, 'The property default cannot be removed; edit it instead')

    const jobCategory = jobCategories.find((c) => c.id === rule.jobCategoryId)
    await writeServiceBillingAudit(
      {
        locationId,
        entityType: ServiceBillingAuditEntity.RULE,
        entityId: rule.id,
        entityLabel: jobCategory ? `${jobCategory.departmentName} – ${jobCategory.name}` : 'Job category',
        action: ServiceBillingAuditAction.REMOVED,
        changes: diffTerms(termsOf(rule), null),
        reason,
        actor,
      },
      transaction,
    )
    await rule.destroy({ transaction })
  })
}

/** Audit rows as one item per save, in the order of `changeIds` (or of the rows). */
export function groupAuditSaves(
  rows: ServiceBillingAuditLog[],
  fieldOrder: string[],
  changeIds: string[] = [...new Set(rows.map((row) => row.changeId))],
) {
  return changeIds.map((changeId) => {
    const position = (row: ServiceBillingAuditLog) => fieldOrder.indexOf(row.field)
    const fields = rows.filter((row) => row.changeId === changeId).sort((a, b) => position(a) - position(b))
    const first = fields[0]!
    return {
      changeId,
      label: first.entityLabel,
      action: first.action,
      reason: first.reason,
      performedByName: first.performedByName,
      at: first.createdAt,
      changes: fields.map(({ field, oldValue, newValue }) => ({ field, oldValue, newValue })),
    }
  })
}

/** The history of a property's rules and outsourced staff, one item per save, newest first. */
export async function listRuleHistory(locationId: string, { page, limit }: ServiceBillingAuditQuery) {
  const where = { locationId, entityType: [ServiceBillingAuditEntity.RULE, ServiceBillingAuditEntity.STAFF] }
  const [total, saves] = await Promise.all([
    ServiceBillingAuditLog.count({ where, distinct: true, col: 'changeId' }),
    ServiceBillingAuditLog.findAll({
      where,
      attributes: ['changeId', [fn('MAX', col('createdAt')), 'savedAt']],
      group: ['changeId'],
      order: [
        [literal('savedAt'), 'DESC'],
        ['changeId', 'ASC'],
      ],
      limit,
      offset: (page - 1) * limit,
      raw: true,
    }),
  ])
  const rows = saves.length
    ? await ServiceBillingAuditLog.findAll({ where: { changeId: saves.map((s) => s.changeId) } })
    : []
  const items = groupAuditSaves(
    rows,
    HISTORY_FIELDS,
    saves.map((s) => s.changeId),
  )
  return { items, pagination: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) } }
}

// ── Outsourced staff ────────────────────────────────────────────────────────

/** User include for the outsourced roles: payment details only for people who manage employees. */
export const outsourcedInclude = (withPaymentDetails: boolean) => ({
  model: OutsourcedVendor,
  as: 'outsourcedRoles',
  required: false,
  ...(withPaymentDetails ? {} : { attributes: ['id', 'departmentId', 'agencyName'] }),
})

const postingKey = (userId: string, departmentId: string | null | undefined) => `${userId}|${departmentId ?? ''}`

/** Which of these people's roles are outsourced: `get(userId, departmentId)` is undefined when in-house. */
export async function findOutsourcedPostings(userIds: string[]) {
  const rows = userIds.length
    ? await OutsourcedVendor.findAll({
        where: { userId: { [Op.in]: userIds } },
        attributes: ['userId', 'departmentId', 'agencyName'],
      })
    : []
  const byKey = new Map(rows.map((r) => [postingKey(r.userId, r.departmentId), { agencyName: r.agencyName }]))
  return {
    get: (userId: string, departmentId: string | null | undefined) => byKey.get(postingKey(userId, departmentId)),
  }
}

/** Whether every role of this person is outsourced: they do not use the app, so they have no login. */
export async function isOutsourcedOnly(userId: string, transaction?: Transaction): Promise<boolean> {
  const tx = transaction ? { transaction } : {}
  const outsourced = await OutsourcedVendor.findAll({ where: { userId }, attributes: ['departmentId'], ...tx })
  if (outsourced.length === 0) return false
  const roles = await UserLocation.findAll({ where: { userId, isDeleted: false }, attributes: ['departmentId'], ...tx })
  return roles.length > 0 && roles.every((r) => outsourced.some((o) => o.departmentId === r.departmentId))
}

export interface OutsourcedRole {
  roleCode: string
  departmentId: string | null
  sourceDepartmentId: string | null
  locIds: string[]
  /** null = in-house, undefined = keep what the role has. */
  outsourced?: OutsourcedInput | null | undefined
}

/**
 * Writes which of a person's roles are outsourced. Called by syncUserRoles, in its transaction.
 * `heldBefore`: departmentId → properties of the roles the person had until now.
 */
export async function syncOutsourcedVendors(params: {
  userId: string
  roles: OutsourcedRole[]
  heldBefore: Map<string, string[]>
  operatingUserId: string | null
  transaction: Transaction
}): Promise<void> {
  const { userId, roles, heldBefore, operatingUserId, transaction } = params
  const rows = await OutsourcedVendor.findAll({ where: { userId }, transaction, lock: transaction.LOCK.UPDATE })
  if (rows.length === 0 && !roles.some((r) => r.outsourced)) return

  const departmentIds = [...new Set([...rows.map((r) => r.departmentId), ...roles.map((r) => r.departmentId)])]
  const departments = await Department.findAll({
    where: { id: { [Op.in]: departmentIds.filter((d): d is string => !!d) } },
    attributes: ['id', 'name', 'code', 'flowCode'],
    transaction,
  })
  const departmentById = new Map(departments.map((d) => [d.id, d]))

  // A row whose role is already gone (the person had left that department) is not a current detail.
  const rowOf = (departmentId: string | null) =>
    departmentId && heldBefore.has(departmentId) ? rows.find((r) => r.departmentId === departmentId) : undefined

  interface Plan {
    row: OutsourcedVendor | undefined
    before: OutsourcedDetails | null
    after: OutsourcedDetails | null
    departmentId: string
    locIds: string[]
    reason: string | null
  }
  const plans: Plan[] = []
  const claimed = new Set<string>()
  for (const role of roles) {
    if (!role.departmentId) continue
    const department = departmentById.get(role.departmentId)
    const flow = flowOf(department)
    const allowed = role.roleCode === 'EMPLOYEE' && !!flow && TICKET_FLOWS.includes(flow)
    if (role.outsourced && !allowed) {
      throw new HttpError(400, 'Only Repair & Maintenance and Concierge staff can be outsourced.')
    }
    const row = rowOf(role.sourceDepartmentId)
    if (row) claimed.add(row.id)
    const before = row ? outsourcedDetailsOf(row) : null
    let after: OutsourcedDetails | null = allowed && role.outsourced === undefined ? before : null
    if (role.outsourced) {
      after = mergeOutsourced(before, role.outsourced)
      const problem = outsourcedProblem(after)
      if (problem) throw new HttpError(400, problem)
      if (before && commissionChanged(before, after) && !role.outsourced.commissionReason) {
        throw new HttpError(400, 'Enter a reason for changing the commission')
      }
    }
    if (!before && !after) continue
    plans.push({
      row,
      before,
      after,
      departmentId: role.departmentId,
      locIds: role.locIds,
      reason: role.outsourced?.commissionReason || null,
    })
  }
  for (const row of rows) {
    if (claimed.has(row.id) || !heldBefore.has(row.departmentId)) continue
    plans.push({
      row,
      before: outsourcedDetailsOf(row),
      after: null,
      departmentId: row.departmentId,
      locIds: heldBefore.get(row.departmentId)!,
      reason: null,
    })
  }

  // Rows that end or change department go first, so two roles can swap departments (unique per department).
  const staying = new Set(plans.filter((p) => p.after && p.row?.departmentId === p.departmentId).map((p) => p.row!.id))
  const leaving = rows.filter((r) => !staying.has(r.id)).map((r) => r.id)
  if (leaving.length > 0) await OutsourcedVendor.destroy({ where: { id: { [Op.in]: leaving } }, transaction })

  const changed = plans
    .map((p) => ({ ...p, changes: diffOutsourced(p.before, p.after) }))
    .filter((p) => p.changes.length > 0 || (p.after && !staying.has(p.row?.id ?? '')))
  if (changed.length === 0) return

  const [actor, person] = await Promise.all([
    resolveActor(operatingUserId),
    User.findByPk(userId, {
      attributes: ['id', 'username'],
      include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName'], required: false }],
      transaction,
    }) as Promise<(User & { profile?: UserDetail | null }) | null>,
  ])
  const name = `${person?.profile?.firstName ?? ''} ${person?.profile?.lastName ?? ''}`.trim() || person?.username

  for (const { row, after, departmentId, locIds, reason, changes } of changed) {
    const id = row?.id ?? randomUUID()
    if (after && row && staying.has(row.id)) {
      await row.update({ ...after, updatedBy: operatingUserId }, { transaction })
    } else if (after) {
      await OutsourcedVendor.create(
        {
          id,
          userId,
          departmentId,
          ...after,
          createdBy: row?.createdBy ?? operatingUserId,
          updatedBy: operatingUserId,
        },
        { transaction },
      )
    }
    if (changes.length === 0) continue
    // The history is kept per property.
    for (const locationId of locIds) {
      await writeServiceBillingAudit(
        {
          locationId,
          entityType: ServiceBillingAuditEntity.STAFF,
          entityId: userId,
          entityLabel: `${name || 'Employee'} (${departmentById.get(departmentId)?.name ?? 'Department'})`,
          action: ServiceBillingAuditAction.UPDATED,
          changes,
          reason,
          actor,
        },
        transaction,
      )
    }
  }
}
