import { randomUUID } from 'node:crypto'
import { Op } from 'sequelize'
import sequelize from '../config/db/index.js'
import { FluidBalanceCategory, FluidIntakeType, FluidOutputType, FluidUnit } from '../enums/fluidBalance.enum.js'
import { HttpError } from '../middlewares/error/http-error.js'
import { ResidentFluidBalance, type ResidentFluidBalanceCreationAttributes } from '../models/index.js'
import type {
  CreateResidentFluidBalanceInput,
  UpdateResidentFluidBalanceInput,
} from '../validations/residentFluidBalance.validation.js'
import { getClinicalResident, subjectWhere } from './residentClinical.service.js'
import { userInclude, userName } from './residentCondition.service.js'

const SUMMARY_WINDOW_MS = 24 * 60 * 60 * 1000

function toMl(quantity: number, unit: FluidUnit): number {
  return Math.round((unit === FluidUnit.L ? quantity * 1000 : quantity) * 100) / 100
}

function numOrNull(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

export function formatFluidBalanceRow(row: ResidentFluidBalance) {
  const data = row.toJSON ? row.toJSON() : row
  return {
    id: data.id,
    batchId: data.batchId,
    category: data.category,
    fluidType: data.fluidType ?? null,
    ivFluidType: data.ivFluidType ?? null,
    description: data.description ?? null,
    collectedBy: data.collectedBy ?? null,
    quantity: numOrNull(data.quantity),
    unit: data.unit ?? null,
    quantityMl: numOrNull(data.quantityMl),
    stoolType: data.stoolType ?? null,
    comfortLevel: data.comfortLevel ?? null,
    note: data.note ?? null,
    recordedAt: new Date(data.recordedAt).toISOString(),
    createdBy: data.createdBy ?? null,
    createdByName: userName(row.creator),
    createdAt: data.createdAt ? new Date(data.createdAt).toISOString() : null,
    updatedAt: data.updatedAt ? new Date(data.updatedAt).toISOString() : null,
  }
}

async function findResidentFluidBalanceEntry(residentId: string, id: string) {
  const row = await ResidentFluidBalance.findOne({
    where: { id, residentId, isDeleted: false },
    include: [userInclude('creator')],
  })
  if (!row) {
    throw new HttpError(404, 'Fluid balance entry not found')
  }
  return row
}

export async function createResidentFluidBalance(params: {
  residentId: string
  familyMemberId?: string | null
  input: CreateResidentFluidBalanceInput
  userId: string | null
}) {
  const { residentId, familyMemberId = null, input, userId } = params
  const resident = await getClinicalResident(residentId, familyMemberId)
  const batchId = randomUUID()
  const recordedAt = input.recordedAt ? new Date(input.recordedAt) : new Date()

  const base = {
    residentId,
    familyMemberId,
    locationId: resident.locId,
    batchId,
    recordedAt,
    isDeleted: false,
    createdBy: userId,
    updatedBy: userId,
  }

  const rows: ResidentFluidBalanceCreationAttributes[] = [
    ...input.intakes.map((item) => ({
      ...base,
      category: FluidBalanceCategory.INTAKE,
      fluidType: item.type,
      ivFluidType: item.type === FluidIntakeType.IV_FLUIDS ? (item.ivFluidType ?? null) : null,
      description: item.type === FluidIntakeType.ORAL_NG ? (item.description ?? null) : null,
      quantity: item.quantity,
      unit: item.unit,
      quantityMl: toMl(item.quantity, item.unit),
    })),
    ...input.outputs.map((item) => ({
      ...base,
      category: FluidBalanceCategory.OUTPUT,
      fluidType: item.type,
      collectedBy: item.collectedBy ?? null,
      quantity: item.quantity,
      unit: item.unit,
      quantityMl: toMl(item.quantity, item.unit),
    })),
    ...(input.bowel
      ? [
          {
            ...base,
            category: FluidBalanceCategory.BOWEL,
            stoolType: input.bowel.stoolType,
            comfortLevel: input.bowel.comfortLevel,
            note: input.bowel.note ?? null,
          },
        ]
      : []),
  ]

  const created = await sequelize.transaction((transaction) => ResidentFluidBalance.bulkCreate(rows, { transaction }))
  return { batchId, entries: created.map(formatFluidBalanceRow) }
}

/** Every entry recorded on `date` (YYYY-MM-DD, server local day), newest first. */
export async function listResidentFluidBalanceByDate(
  residentId: string,
  date: string,
  familyMemberId: string | null = null,
) {
  await getClinicalResident(residentId, familyMemberId)
  const dayStart = new Date(`${date}T00:00:00`)
  const dayEnd = new Date(`${date}T23:59:59.999`)

  const rows = await ResidentFluidBalance.findAll({
    where: {
      ...subjectWhere(residentId, familyMemberId),
      isDeleted: false,
      recordedAt: { [Op.between]: [dayStart, dayEnd] },
    },
    include: [userInclude('creator')],
    order: [['recordedAt', 'DESC']],
  })

  return {
    date,
    entries: rows.map((row) => ({ ...formatFluidBalanceRow(row), recordedByName: userName(row.creator) })),
  }
}

/** All non-deleted fluid-balance entries for a resident, newest first. */
export async function listResidentFluidBalances(residentId: string, familyMemberId: string | null = null) {
  await getClinicalResident(residentId, familyMemberId)
  const rows = await ResidentFluidBalance.findAll({
    where: { ...subjectWhere(residentId, familyMemberId), isDeleted: false },
    include: [userInclude('creator')],
    order: [
      ['recordedAt', 'DESC'],
      ['createdAt', 'DESC'],
    ],
  })
  return rows.map(formatFluidBalanceRow)
}

export async function updateResidentFluidBalanceEntry(params: {
  residentId: string
  id: string
  input: UpdateResidentFluidBalanceInput
  userId: string | null
}) {
  const { residentId, id, input, userId } = params
  const row = await findResidentFluidBalanceEntry(residentId, id)

  if (row.category === FluidBalanceCategory.INTAKE) {
    const nextType = (input.type !== undefined ? input.type : row.fluidType) as FluidIntakeType | null
    if (input.type !== undefined) {
      if (!nextType || !Object.values(FluidIntakeType).includes(nextType)) {
        throw new HttpError(400, `Intake type must be one of ${Object.values(FluidIntakeType).join(', ')}`)
      }
    }
    const quantity = input.quantity !== undefined ? input.quantity : numOrNull(row.quantity)
    const unit = (input.unit !== undefined ? input.unit : row.unit) as FluidUnit | null
    if (quantity == null || !unit) {
      throw new HttpError(400, 'Quantity and unit are required for intake entries')
    }
    await row.update({
      fluidType: nextType,
      ivFluidType:
        nextType === FluidIntakeType.IV_FLUIDS
          ? input.ivFluidType !== undefined
            ? input.ivFluidType
            : row.ivFluidType
          : null,
      description:
        nextType === FluidIntakeType.ORAL_NG
          ? input.description !== undefined
            ? input.description
            : row.description
          : null,
      quantity,
      unit,
      quantityMl: toMl(quantity, unit),
      recordedAt: input.recordedAt ? new Date(input.recordedAt) : row.recordedAt,
      updatedBy: userId,
    })
  } else if (row.category === FluidBalanceCategory.OUTPUT) {
    const nextType = (input.type !== undefined ? input.type : row.fluidType) as FluidOutputType | null
    if (input.type !== undefined) {
      if (!nextType || !Object.values(FluidOutputType).includes(nextType)) {
        throw new HttpError(400, `Output type must be one of ${Object.values(FluidOutputType).join(', ')}`)
      }
    }
    const quantity = input.quantity !== undefined ? input.quantity : numOrNull(row.quantity)
    const unit = (input.unit !== undefined ? input.unit : row.unit) as FluidUnit | null
    if (quantity == null || !unit) {
      throw new HttpError(400, 'Quantity and unit are required for output entries')
    }
    await row.update({
      fluidType: nextType,
      collectedBy: input.collectedBy !== undefined ? input.collectedBy : row.collectedBy,
      quantity,
      unit,
      quantityMl: toMl(quantity, unit),
      recordedAt: input.recordedAt ? new Date(input.recordedAt) : row.recordedAt,
      updatedBy: userId,
    })
  } else {
    await row.update({
      stoolType: input.stoolType !== undefined ? input.stoolType : row.stoolType,
      comfortLevel: input.comfortLevel !== undefined ? input.comfortLevel : row.comfortLevel,
      note: input.note !== undefined ? input.note : row.note,
      recordedAt: input.recordedAt ? new Date(input.recordedAt) : row.recordedAt,
      updatedBy: userId,
    })
  }

  const refreshed = await findResidentFluidBalanceEntry(residentId, id)
  return formatFluidBalanceRow(refreshed)
}

export async function deleteResidentFluidBalanceEntry(params: {
  residentId: string
  id: string
  userId: string | null
}) {
  const { residentId, id, userId } = params
  const row = await findResidentFluidBalanceEntry(residentId, id)
  await row.update({ isDeleted: true, updatedBy: userId })
}

/** Intake, output and net totals (ml) over the last 24 hours. */
export async function getResidentFluidBalanceSummary(residentId: string, familyMemberId: string | null = null) {
  await getClinicalResident(residentId, familyMemberId)
  const windowEnd = new Date()
  const windowStart = new Date(windowEnd.getTime() - SUMMARY_WINDOW_MS)

  const rows = await ResidentFluidBalance.findAll({
    where: {
      ...subjectWhere(residentId, familyMemberId),
      isDeleted: false,
      recordedAt: { [Op.between]: [windowStart, windowEnd] },
    },
    attributes: ['category', 'quantityMl', 'recordedAt'],
    order: [['recordedAt', 'DESC']],
  })

  let intakeMl = 0
  let outputMl = 0
  let bowelCount = 0
  for (const row of rows) {
    const ml = numOrNull(row.quantityMl) ?? 0
    if (row.category === FluidBalanceCategory.INTAKE) intakeMl += ml
    else if (row.category === FluidBalanceCategory.OUTPUT) outputMl += ml
    else if (row.category === FluidBalanceCategory.BOWEL) bowelCount += 1
  }

  const round = (n: number) => Math.round(n * 100) / 100
  return {
    intakeMl: round(intakeMl),
    outputMl: round(outputMl),
    netMl: round(intakeMl - outputMl),
    bowelCount,
    lastRecordedAt: rows[0] ? new Date(rows[0].recordedAt).toISOString() : null,
    windowStart: windowStart.toISOString(),
    windowEnd: windowEnd.toISOString(),
  }
}
