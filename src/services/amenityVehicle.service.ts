import { Op, type Transaction } from 'sequelize'
import { HttpError } from '../middlewares/error/http-error.js'
import {
  Amenity,
  AmenityVehicle,
  PropertyAmenity,
  Role,
  StaffAmenityAssignment,
  User,
  UserDetail,
  UserLocation,
} from '../models/index.js'

type PropertyAmenityWithAmenity = PropertyAmenity & { amenity?: Amenity | null }
type UserWithProfile = User & { profile?: UserDetail | null }
type StaffAssignmentWithUser = StaffAmenityAssignment & {
  user?: UserWithProfile | null
  userLocation?: (UserLocation & { role?: Role | null }) | null
}

export interface AmenityVehicleDriverView {
  id: string
  name: string
  employeeCode: string | null
  roleLabel: string | null
}

export type AmenityVehicleAssigneeView = AmenityVehicleDriverView

export interface AmenityVehicleView {
  id: string
  propertyAmenityId: string
  driverUserId: string | null
  driver: AmenityVehicleDriverView | null
  name: string
  vehicleNumber: string
  seatCapacity: number
  isActive: boolean
  createdAt: Date
  updatedAt: Date
}

export interface CreateAmenityVehicleInput {
  name: string
  vehicleNumber: string
  seatCapacity: number
  driverUserId?: string | null | undefined
  isActive?: boolean | undefined
}

export interface UpdateAmenityVehicleInput {
  name?: string | undefined
  vehicleNumber?: string | undefined
  seatCapacity?: number | undefined
  driverUserId?: string | null | undefined
  isActive?: boolean | undefined
}

const toView = (row: AmenityVehicle, driversById: Map<string, AmenityVehicleDriverView>): AmenityVehicleView => ({
  id: row.id,
  propertyAmenityId: row.propertyAmenityId,
  driverUserId: row.driverUserId ?? null,
  driver: row.driverUserId ? driversById.get(row.driverUserId) || null : null,
  name: row.name,
  vehicleNumber: row.vehicleNumber,
  seatCapacity: row.seatCapacity,
  isActive: row.isActive,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
})

const normalizeName = (value: string) => value.trim().replace(/\s+/g, ' ')
const normalizeVehicleNumber = (value: string) => value.trim().toUpperCase()
const normalizeDriverUserId = (value: string | null | undefined): string | null | undefined => {
  if (value === undefined) return undefined
  if (value === null) return null
  const trimmed = value.trim()
  return trimmed || null
}

const displayNameOf = (user: UserWithProfile | null | undefined): string => {
  const fullName = `${user?.profile?.firstName || ''} ${user?.profile?.lastName || ''}`.trim()
  return fullName || user?.username || 'Staff'
}

export async function loadAmenityVehicleAssigneesByPropertyAmenity(
  propertyAmenityId: string,
  locationId: string,
  transaction: Transaction | null = null,
): Promise<AmenityVehicleAssigneeView[]> {
  const rows = (await StaffAmenityAssignment.findAll({
    where: {
      propertyAmenityId,
      locationId,
    },
    include: [
      {
        model: User,
        as: 'user',
        attributes: ['id', 'username', 'isActive', 'isDeleted'],
        where: { isActive: true, isDeleted: false },
        required: true,
        include: [
          { model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName', 'employeeCode'], required: false },
        ],
      },
      {
        model: UserLocation,
        as: 'userLocation',
        attributes: ['id', 'locId', 'roleName', 'isActive', 'isDeleted'],
        where: { locId: locationId, isActive: true, isDeleted: false },
        required: true,
        include: [{ model: Role, as: 'role', attributes: ['name'], required: false }],
      },
    ],
    order: [['createdAt', 'ASC']],
    transaction,
  })) as StaffAssignmentWithUser[]

  const byUser = new Map<string, AmenityVehicleAssigneeView>()
  for (const row of rows) {
    const user = row.user
    if (!user) continue
    const roleLabel = row.userLocation?.roleName?.trim() || row.userLocation?.role?.name || null
    const existing = byUser.get(user.id)
    if (existing && existing.roleLabel) continue
    byUser.set(user.id, {
      id: user.id,
      name: displayNameOf(user),
      employeeCode: user.profile?.employeeCode || null,
      roleLabel,
    })
  }

  return [...byUser.values()].sort((a, b) => a.name.localeCompare(b.name))
}

export async function assertAmenityVehicleDriverAssignable(params: {
  propertyAmenityId: string
  locationId: string
  driverUserId: string
  transaction?: Transaction | null
}): Promise<void> {
  const { propertyAmenityId, locationId, driverUserId } = params
  const transaction = params.transaction ?? null
  const assignees = await loadAmenityVehicleAssigneesByPropertyAmenity(propertyAmenityId, locationId, transaction)
  if (!assignees.some((candidate) => candidate.id === driverUserId)) {
    throw new HttpError(400, 'Selected driver is not assigned to this amenity at this property')
  }
}

export async function loadAmenityVehicleDriversMap(params: {
  propertyAmenityId: string
  locationId: string
  driverUserIds: string[]
  transaction?: Transaction | null
}): Promise<Map<string, AmenityVehicleDriverView>> {
  const { propertyAmenityId, locationId, driverUserIds } = params
  const transaction = params.transaction ?? null
  const uniqueIds = Array.from(new Set(driverUserIds.filter(Boolean)))
  if (uniqueIds.length === 0) return new Map()

  const byId = new Map<string, AmenityVehicleDriverView>()
  const assignees = await loadAmenityVehicleAssigneesByPropertyAmenity(propertyAmenityId, locationId, transaction)
  for (const assignee of assignees) {
    if (uniqueIds.includes(assignee.id)) byId.set(assignee.id, assignee)
  }

  const missingIds = uniqueIds.filter((id) => !byId.has(id))
  if (missingIds.length === 0) return byId

  const rows = (await User.findAll({
    where: { id: { [Op.in]: missingIds }, isDeleted: false },
    attributes: ['id', 'username'],
    include: [
      { model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName', 'employeeCode'], required: false },
    ],
    transaction,
  })) as UserWithProfile[]
  for (const user of rows) {
    byId.set(user.id, {
      id: user.id,
      name: displayNameOf(user),
      employeeCode: user.profile?.employeeCode || null,
      roleLabel: null,
    })
  }

  return byId
}

export async function resolveAmenityVehicleById(params: {
  propertyAmenityId: string
  vehicleId: string
  requireActive?: boolean
  transaction?: Transaction | null
}): Promise<AmenityVehicle | null> {
  const { propertyAmenityId, vehicleId } = params
  const transaction = params.transaction ?? null
  return AmenityVehicle.findOne({
    where: {
      id: vehicleId,
      propertyAmenityId,
      isDeleted: false,
      ...(params.requireActive ? { isActive: true } : {}),
    },
    transaction,
  })
}

async function resolvePropertyAmenity(
  locationId: string,
  amenityId: string,
  transaction?: Transaction,
): Promise<PropertyAmenityWithAmenity> {
  const row = (await PropertyAmenity.findOne({
    where: {
      propertyId: locationId,
      amenityId,
      isDeleted: false,
      isActive: true,
    },
    include: [
      {
        model: Amenity,
        as: 'amenity',
        where: { isDeleted: false, isActive: true },
        required: true,
      },
    ],
    ...(transaction ? { transaction } : {}),
  })) as PropertyAmenityWithAmenity | null

  if (!row) throw new HttpError(404, 'Amenity not found for this property')
  if (!row.slotBookable) throw new HttpError(400, 'Only slot-bookable amenities can have vehicles')
  if (row.amenity?.amenityKind !== 'TRANSPORTATION') {
    throw new HttpError(400, 'Vehicles are supported only for Transportation amenities')
  }
  return row
}

export async function listAmenityVehicles(locationId: string, amenityId: string): Promise<AmenityVehicleView[]> {
  const propertyAmenity = await resolvePropertyAmenity(locationId, amenityId)
  const rows = await AmenityVehicle.findAll({
    where: { propertyAmenityId: propertyAmenity.id, isDeleted: false },
    order: [
      ['name', 'ASC'],
      ['createdAt', 'ASC'],
    ],
  })
  const driversById = await loadAmenityVehicleDriversMap({
    propertyAmenityId: propertyAmenity.id,
    locationId,
    driverUserIds: rows.map((row) => row.driverUserId || '').filter(Boolean),
  })
  return rows.map((row) => toView(row, driversById))
}

export async function listAmenityVehicleAssignees(
  locationId: string,
  amenityId: string,
): Promise<AmenityVehicleAssigneeView[]> {
  const propertyAmenity = await resolvePropertyAmenity(locationId, amenityId)
  return loadAmenityVehicleAssigneesByPropertyAmenity(propertyAmenity.id, locationId)
}

export async function createAmenityVehicle(params: {
  locationId: string
  amenityId: string
  input: CreateAmenityVehicleInput
  operatingUserId: string | null
}): Promise<AmenityVehicleView> {
  const { locationId, amenityId, input, operatingUserId } = params
  const propertyAmenity = await resolvePropertyAmenity(locationId, amenityId)
  const name = normalizeName(input.name)
  const vehicleNumber = normalizeVehicleNumber(input.vehicleNumber)
  const driverUserId = normalizeDriverUserId(input.driverUserId) ?? null

  if (driverUserId) {
    await assertAmenityVehicleDriverAssignable({
      propertyAmenityId: propertyAmenity.id,
      locationId,
      driverUserId,
    })
  }

  const existing = await AmenityVehicle.findOne({
    where: { propertyAmenityId: propertyAmenity.id, vehicleNumber },
  })
  if (existing && !existing.isDeleted) {
    throw new HttpError(409, `A vehicle with number ${vehicleNumber} already exists for this amenity`)
  }

  if (existing && existing.isDeleted) {
    await existing.update(
      {
        name,
        vehicleNumber,
        seatCapacity: input.seatCapacity,
        driverUserId,
        isActive: input.isActive ?? true,
        isDeleted: false,
        updatedBy: operatingUserId,
      },
      {},
    )
    const driversById = await loadAmenityVehicleDriversMap({
      propertyAmenityId: propertyAmenity.id,
      locationId,
      driverUserIds: existing.driverUserId ? [existing.driverUserId] : [],
    })
    return toView(existing, driversById)
  }

  const created = await AmenityVehicle.create({
    propertyAmenityId: propertyAmenity.id,
    driverUserId,
    name,
    vehicleNumber,
    seatCapacity: input.seatCapacity,
    isActive: input.isActive ?? true,
    isDeleted: false,
    createdBy: operatingUserId,
    updatedBy: operatingUserId,
  })
  const driversById = await loadAmenityVehicleDriversMap({
    propertyAmenityId: propertyAmenity.id,
    locationId,
    driverUserIds: created.driverUserId ? [created.driverUserId] : [],
  })
  return toView(created, driversById)
}

export async function updateAmenityVehicle(params: {
  locationId: string
  amenityId: string
  vehicleId: string
  input: UpdateAmenityVehicleInput
  operatingUserId: string | null
}): Promise<AmenityVehicleView> {
  const { locationId, amenityId, vehicleId, input, operatingUserId } = params
  const propertyAmenity = await resolvePropertyAmenity(locationId, amenityId)

  const vehicle = await AmenityVehicle.findOne({
    where: { id: vehicleId, propertyAmenityId: propertyAmenity.id, isDeleted: false },
  })
  if (!vehicle) throw new HttpError(404, 'Vehicle not found for this amenity')

  const patch: Record<string, unknown> = { updatedBy: operatingUserId }

  if (input.name !== undefined) patch.name = normalizeName(input.name)
  if (input.seatCapacity !== undefined) patch.seatCapacity = input.seatCapacity
  if (input.isActive !== undefined) patch.isActive = input.isActive
  if (input.driverUserId !== undefined) {
    const driverUserId = normalizeDriverUserId(input.driverUserId)
    if (driverUserId && driverUserId !== vehicle.driverUserId) {
      await assertAmenityVehicleDriverAssignable({
        propertyAmenityId: propertyAmenity.id,
        locationId,
        driverUserId,
      })
    }
    patch.driverUserId = driverUserId
  }

  if (input.vehicleNumber !== undefined) {
    const vehicleNumber = normalizeVehicleNumber(input.vehicleNumber)
    const clash = await AmenityVehicle.findOne({
      where: {
        propertyAmenityId: propertyAmenity.id,
        vehicleNumber,
        id: { [Op.ne]: vehicle.id },
      },
    })
    if (clash) {
      throw new HttpError(409, `A vehicle with number ${vehicleNumber} already exists for this amenity`)
    }
    patch.vehicleNumber = vehicleNumber
  }

  await vehicle.update(patch)
  const driversById = await loadAmenityVehicleDriversMap({
    propertyAmenityId: propertyAmenity.id,
    locationId,
    driverUserIds: vehicle.driverUserId ? [vehicle.driverUserId] : [],
  })
  return toView(vehicle, driversById)
}

export async function deleteAmenityVehicle(params: {
  locationId: string
  amenityId: string
  vehicleId: string
  operatingUserId: string | null
}): Promise<void> {
  const { locationId, amenityId, vehicleId, operatingUserId } = params
  const propertyAmenity = await resolvePropertyAmenity(locationId, amenityId)

  const vehicle = await AmenityVehicle.findOne({
    where: { id: vehicleId, propertyAmenityId: propertyAmenity.id, isDeleted: false },
  })
  if (!vehicle) throw new HttpError(404, 'Vehicle not found for this amenity')

  await vehicle.update({ isDeleted: true, isActive: false, updatedBy: operatingUserId })
}
