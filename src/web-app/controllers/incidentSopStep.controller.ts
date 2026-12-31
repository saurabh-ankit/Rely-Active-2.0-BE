import type { Response } from 'express'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import { HttpError } from '../../middlewares/error/http-error.js'
import {
  createSopStepDefinitions,
  deleteSopStepDefinition,
  listSopStepDefinitions,
  reorderSopStepDefinitions,
  updateSopStepDefinition,
} from '../../services/incidentSop.service.js'
import type {
  CreateIncidentSopStepsInput,
  ListIncidentSopStepsQuery,
  ReorderIncidentSopStepsInput,
  UpdateIncidentSopStepDefinitionInput,
} from '../../validations/incidentSopStep.validation.js'

function sendError(res: Response, err: unknown, logLabel: string): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({
      success: false,
      message: err.message,
      ...(err.details ? { details: err.details } : {}),
    })
    return
  }
  console.error(logLabel, err)
  res.status(500).json({
    success: false,
    message: err instanceof Error ? err.message : 'Unknown error',
  })
}

/** GET /api/v1/incident-sop-steps?incidentType= */
export async function getIncidentSopSteps(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const { incidentType } = req.query as ListIncidentSopStepsQuery
    const data = await listSopStepDefinitions(incidentType)
    res.status(200).json({ success: true, message: 'SOP steps fetched successfully', data })
  } catch (err) {
    sendError(res, err, 'getIncidentSopSteps error:')
  }
}

/** POST /api/v1/incident-sop-steps  { incidentType, steps: [{ title, isMandatory }] } */
export async function createIncidentSopSteps(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await createSopStepDefinitions(req.body as CreateIncidentSopStepsInput, req.user?.id ?? null)
    res.status(201).json({ success: true, message: `${data.length} SOP step(s) added`, data })
  } catch (err) {
    sendError(res, err, 'createIncidentSopSteps error:')
  }
}

/** PUT /api/v1/incident-sop-steps/reorder  { incidentType, stepIds } */
export async function reorderIncidentSopSteps(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await reorderSopStepDefinitions(req.body as ReorderIncidentSopStepsInput, req.user?.id ?? null)
    res.status(200).json({ success: true, message: 'SOP steps reordered', data })
  } catch (err) {
    sendError(res, err, 'reorderIncidentSopSteps error:')
  }
}

/** PUT /api/v1/incident-sop-steps/:id  { title?, isMandatory? } */
export async function updateIncidentSopStep(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const data = await updateSopStepDefinition(
      String(req.params.id),
      req.body as UpdateIncidentSopStepDefinitionInput,
      req.user?.id ?? null,
    )
    res.status(200).json({ success: true, message: 'SOP step updated', data })
  } catch (err) {
    sendError(res, err, 'updateIncidentSopStep error:')
  }
}

/** DELETE /api/v1/incident-sop-steps/:id */
export async function deleteIncidentSopStep(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    await deleteSopStepDefinition(String(req.params.id), req.user?.id ?? null)
    res.status(200).json({ success: true, message: 'SOP step deleted' })
  } catch (err) {
    sendError(res, err, 'deleteIncidentSopStep error:')
  }
}
