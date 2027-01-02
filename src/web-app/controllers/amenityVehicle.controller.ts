import type { Response } from 'express'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import { HttpError } from '../../middlewares/error/http-error.js'
import {
  createAmenityVehicle,
  deleteAmenityVehicle,
  listAmenityVehicleAssignees,
  listAmenityVehicles,
  updateAmenityVehicle,
} from '../../services/amenityVehicle.service.js'
import type { CreateAmenityVehicleInput, UpdateAmenityVehicleInput } from '../../validations/amenitySlot.validation.js'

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
  res.status(500).json({ success: false, message: err instanceof Error ? err.message : 'Unknown error' })
}

/** GET /api/v1/location/:locationId/amenities/:amenityId/vehicles */
export async function getAmenityVehicles(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const locationId = req.params.locationId as string
    const amenityId = req.params.amenityId as string
    const vehicles = await listAmenityVehicles(locationId, amenityId)
    res.status(200).json({ success: true, data: { vehicles } })
  } catch (err: unknown) {
    sendError(res, err, 'Error fetching amenity vehicles:')
  }
}

/** GET /api/v1/location/:locationId/amenities/:amenityId/vehicles/assignees */
export async function getAmenityVehicleAssignees(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const locationId = req.params.locationId as string
    const amenityId = req.params.amenityId as string
    const assignees = await listAmenityVehicleAssignees(locationId, amenityId)
    res.status(200).json({ success: true, data: { assignees } })
  } catch (err: unknown) {
    sendError(res, err, 'Error fetching amenity vehicle assignees:')
  }
}

/** POST /api/v1/location/:locationId/amenities/:amenityId/vehicles */
export async function createAmenityVehicleForProperty(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const locationId = req.params.locationId as string
    const amenityId = req.params.amenityId as string
    const vehicle = await createAmenityVehicle({
      locationId,
      amenityId,
      input: req.body as CreateAmenityVehicleInput,
      operatingUserId: req.user?.id || null,
    })
    res.status(201).json({
      success: true,
      message: 'Vehicle created successfully',
      data: vehicle,
    })
  } catch (err: unknown) {
    sendError(res, err, 'Error creating amenity vehicle:')
  }
}

/** PUT /api/v1/location/:locationId/amenities/:amenityId/vehicles/:vehicleId */
export async function updateAmenityVehicleForProperty(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const locationId = req.params.locationId as string
    const amenityId = req.params.amenityId as string
    const vehicleId = req.params.vehicleId as string
    const vehicle = await updateAmenityVehicle({
      locationId,
      amenityId,
      vehicleId,
      input: req.body as UpdateAmenityVehicleInput,
      operatingUserId: req.user?.id || null,
    })
    res.status(200).json({
      success: true,
      message: 'Vehicle updated successfully',
      data: vehicle,
    })
  } catch (err: unknown) {
    sendError(res, err, 'Error updating amenity vehicle:')
  }
}

/** DELETE /api/v1/location/:locationId/amenities/:amenityId/vehicles/:vehicleId */
export async function deleteAmenityVehicleForProperty(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const locationId = req.params.locationId as string
    const amenityId = req.params.amenityId as string
    const vehicleId = req.params.vehicleId as string
    await deleteAmenityVehicle({
      locationId,
      amenityId,
      vehicleId,
      operatingUserId: req.user?.id || null,
    })
    res.status(200).json({ success: true, message: 'Vehicle deleted successfully' })
  } catch (err: unknown) {
    sendError(res, err, 'Error deleting amenity vehicle:')
  }
}
