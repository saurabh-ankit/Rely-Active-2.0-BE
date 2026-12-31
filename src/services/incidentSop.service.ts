import { randomBytes } from 'node:crypto'
import { Op } from 'sequelize'
import sequelize from '../config/db/index.js'
import type { IncidentType } from '../enums/incident.enum.js'
import { HttpError } from '../middlewares/error/http-error.js'
import { IncidentSopStep, ResidentIncident, ResidentIncidentSopStep } from '../models/index.js'
import type {
  CreateIncidentSopStepsInput,
  ReorderIncidentSopStepsInput,
  UpdateIncidentSopStepDefinitionInput,
} from '../validations/incidentSopStep.validation.js'
import type { UpdateIncidentSopStepInput } from '../validations/residentIncident.validation.js'
import { getClinicalResident } from './residentClinical.service.js'
import { userInclude, userName } from './residentCondition.service.js'

export interface IncidentSopSummary {
  total: number
  completed: number
  mandatoryTotal: number
  mandatoryCompleted: number
  /** Every mandatory step is done. */
  isComplete: boolean
}

function loadStepDefinitions(incidentTypes: IncidentType[]) {
  return IncidentSopStep.findAll({
    where: { incidentType: { [Op.in]: incidentTypes }, isActive: true },
    order: [
      ['sortOrder', 'ASC'],
      ['createdAt', 'ASC'],
    ],
  })
}

function summarize(steps: { isMandatory: boolean; isCompleted: boolean }[]): IncidentSopSummary {
  const mandatory = steps.filter((s) => s.isMandatory)
  const mandatoryCompleted = mandatory.filter((s) => s.isCompleted).length
  return {
    total: steps.length,
    completed: steps.filter((s) => s.isCompleted).length,
    mandatoryTotal: mandatory.length,
    mandatoryCompleted,
    isComplete: mandatoryCompleted === mandatory.length,
  }
}

/** SOP progress summary per incident id (only incidents whose type has at least one active SOP step). */
export async function getSopSummaries(
  incidents: { id: string; incidentType: IncidentType }[],
): Promise<Map<string, IncidentSopSummary>> {
  const result = new Map<string, IncidentSopSummary>()
  if (incidents.length === 0) return result

  const definitions = await loadStepDefinitions([...new Set(incidents.map((i) => i.incidentType))])
  const typesWithSop = new Set(definitions.map((d) => d.incidentType))
  const sopIncidents = incidents.filter((i) => typesWithSop.has(i.incidentType))
  if (sopIncidents.length === 0) return result

  const progress = await ResidentIncidentSopStep.findAll({
    where: { incidentId: { [Op.in]: sopIncidents.map((i) => i.id) }, isCompleted: true },
    attributes: ['incidentId', 'sopStepId'],
  })

  const completedByIncident = new Map<string, Set<string>>()
  for (const row of progress) {
    const set = completedByIncident.get(row.incidentId) ?? new Set<string>()
    set.add(row.sopStepId)
    completedByIncident.set(row.incidentId, set)
  }

  for (const incident of sopIncidents) {
    const done = completedByIncident.get(incident.id) ?? new Set<string>()
    const steps = definitions
      .filter((d) => d.incidentType === incident.incidentType)
      .map((d) => ({ isMandatory: d.isMandatory, isCompleted: done.has(d.id) }))
    result.set(incident.id, summarize(steps))
  }
  return result
}

async function loadSopIncident(residentId: string, incidentId: string) {
  await getClinicalResident(residentId)
  const incident = await ResidentIncident.findOne({ where: { id: incidentId, residentId, isDeleted: false } })
  if (!incident) throw new HttpError(404, 'Incident not found')
  const stepCount = await IncidentSopStep.count({ where: { incidentType: incident.incidentType, isActive: true } })
  if (stepCount === 0) throw new HttpError(400, 'This incident type has no SOP')
  return incident
}

/** The incident's SOP steps merged with their progress. */
export async function getIncidentSop(residentId: string, incidentId: string) {
  const incident = await loadSopIncident(residentId, incidentId)

  const [definitions, progress] = await Promise.all([
    loadStepDefinitions([incident.incidentType]),
    ResidentIncidentSopStep.findAll({
      where: { incidentId },
      include: [userInclude('completer')],
    }),
  ])
  const progressByStep = new Map(progress.map((row) => [row.sopStepId, row]))

  const steps = definitions.map((definition) => {
    const row = progressByStep.get(definition.id)
    const isCompleted = !!row?.isCompleted
    return {
      id: definition.id,
      stepKey: definition.stepKey,
      title: definition.title,
      isMandatory: definition.isMandatory,
      sortOrder: definition.sortOrder,
      isCompleted,
      completedAt: isCompleted && row?.completedAt ? new Date(row.completedAt).toISOString() : null,
      completedByName: isCompleted ? userName(row?.completer) : null,
      note: row?.note ?? null,
    }
  })

  return {
    incident: {
      id: incident.id,
      incidentType: incident.incidentType,
      severity: incident.severity,
      incidentAt: new Date(incident.incidentAt).toISOString(),
    },
    steps,
    summary: summarize(steps),
  }
}

/** Marks a step done / not done and/or saves its note. */
export async function updateIncidentSopStep(params: {
  residentId: string
  incidentId: string
  stepId: string
  input: UpdateIncidentSopStepInput
  userId: string | null
}) {
  const { residentId, incidentId, stepId, input, userId } = params
  const incident = await loadSopIncident(residentId, incidentId)

  const step = await IncidentSopStep.findOne({
    where: { id: stepId, incidentType: incident.incidentType, isActive: true },
  })
  if (!step) throw new HttpError(404, 'SOP step not found for this incident')

  const existing = await ResidentIncidentSopStep.findOne({ where: { incidentId, sopStepId: stepId } })
  const changes: Partial<{
    isCompleted: boolean
    completedAt: Date | null
    completedBy: string | null
    note: string | null
  }> = {}
  if (input.isCompleted !== undefined) {
    changes.isCompleted = input.isCompleted
    changes.completedAt = input.isCompleted ? new Date() : null
    changes.completedBy = input.isCompleted ? userId : null
  }
  if (input.note !== undefined) changes.note = input.note ?? null

  if (existing) {
    await existing.update({ ...changes, updatedBy: userId })
  } else {
    await ResidentIncidentSopStep.create({
      incidentId,
      sopStepId: stepId,
      isCompleted: false,
      ...changes,
      createdBy: userId,
      updatedBy: userId,
    })
  }

  return getIncidentSop(residentId, incidentId)
}

/* ------------------------------------------------------------------ */
/* Global Settings: manage the SOP steps of each incident type          */
/* ------------------------------------------------------------------ */

function formatStepDefinition(step: IncidentSopStep) {
  return {
    id: step.id,
    incidentType: step.incidentType,
    stepKey: step.stepKey,
    title: step.title,
    isMandatory: step.isMandatory,
    sortOrder: step.sortOrder,
    createdAt: step.createdAt ? new Date(step.createdAt).toISOString() : null,
    updatedAt: step.updatedAt ? new Date(step.updatedAt).toISOString() : null,
  }
}

/** A key for a new step: the title as a slug plus a random suffix, so it stays unique per type. */
function newStepKey(title: string): string {
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 60) || 'step'
  return `${slug}_${randomBytes(4).toString('hex')}`
}

async function findActiveStep(id: string) {
  const step = await IncidentSopStep.findOne({ where: { id, isActive: true } })
  if (!step) throw new HttpError(404, 'SOP step not found')
  return step
}

/** Active SOP steps in order, for one incident type or for all of them. */
export async function listSopStepDefinitions(incidentType?: IncidentType) {
  const steps = await IncidentSopStep.findAll({
    where: { isActive: true, ...(incidentType ? { incidentType } : {}) },
    order: [
      ['incidentType', 'ASC'],
      ['sortOrder', 'ASC'],
      ['createdAt', 'ASC'],
    ],
  })
  return steps.map(formatStepDefinition)
}

/** Adds steps to the end of an incident type's SOP. */
export async function createSopStepDefinitions(input: CreateIncidentSopStepsInput, userId: string | null) {
  const { incidentType, steps } = input
  return sequelize.transaction(async (transaction) => {
    const maxOrder = (await IncidentSopStep.max<number, IncidentSopStep>('sortOrder', {
      where: { incidentType, isActive: true },
      transaction,
    })) as number | null
    const created = await IncidentSopStep.bulkCreate(
      steps.map((step, index) => ({
        incidentType,
        stepKey: newStepKey(step.title),
        title: step.title,
        isMandatory: step.isMandatory,
        sortOrder: (maxOrder ?? 0) + index + 1,
        isActive: true,
        createdBy: userId,
        updatedBy: userId,
      })),
      { transaction },
    )
    return created.map(formatStepDefinition)
  })
}

/** Renames a step or changes whether it is mandatory. */
export async function updateSopStepDefinition(
  id: string,
  input: UpdateIncidentSopStepDefinitionInput,
  userId: string | null,
) {
  const step = await findActiveStep(id)
  await step.update({
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(input.isMandatory !== undefined ? { isMandatory: input.isMandatory } : {}),
    updatedBy: userId,
  })
  return formatStepDefinition(step)
}

/**
 * Removes a step from the SOP. The row is kept (inactive) so progress already recorded
 * against it on past incidents is not lost; it no longer shows or counts anywhere.
 */
export async function deleteSopStepDefinition(id: string, userId: string | null) {
  const step = await findActiveStep(id)
  await step.update({ isActive: false, updatedBy: userId })
}

/** Saves a new order for an incident type's steps; stepIds must list every active step of that type once. */
export async function reorderSopStepDefinitions(input: ReorderIncidentSopStepsInput, userId: string | null) {
  const { incidentType, stepIds } = input
  return sequelize.transaction(async (transaction) => {
    const steps = await IncidentSopStep.findAll({ where: { incidentType, isActive: true }, transaction })
    const known = new Set(steps.map((s) => s.id))
    const given = new Set(stepIds)
    if (given.size !== stepIds.length || given.size !== known.size || stepIds.some((id) => !known.has(id))) {
      throw new HttpError(400, 'stepIds must list every step of this incident type exactly once')
    }
    const byId = new Map(steps.map((s) => [s.id, s]))
    for (const [index, id] of stepIds.entries()) {
      const step = byId.get(id)!
      if (step.sortOrder !== index + 1) {
        await step.update({ sortOrder: index + 1, updatedBy: userId }, { transaction })
      }
    }
    const ordered = stepIds.map((id) => byId.get(id)!)
    return ordered.map(formatStepDefinition)
  })
}
