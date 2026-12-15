import type { Response } from 'express'
import { Op } from 'sequelize'
import sequelize from '../../config/db/index.js'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import { resolveResidentCareRole, type ResidentCareRole } from '../../utils/residentCareRole.util.js'
import {
  PropertyBlock,
  PropertyFloor,
  PropertyUnit,
  Resident,
  ResidentCareTeam,
  ResidentFamilyMember,
} from '../../models/index.js'

/**
 * "Manage residents" on an employee's roster page.
 *
 * Nurses and in-house doctors care for a fixed set of people: those people are the employee's
 * care team rows (resident_care_teams), the same rows the resident profile's "Assign Care Team"
 * edits. The roster then decides *when* the employee sees them in the staff app.
 */

type CareRole = ResidentCareRole

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const subjectKey = (residentId: string, familyMemberId: string | null | undefined) =>
  `${residentId}:${familyMemberId ?? ''}`

interface CandidatePerson {
  residentId: string
  familyMemberId: string | null
  name: string
  /** Owner / Tenant for residents, the relation for family members. */
  label: string
  photoUrl: string | null
  householdName: string
  unitId: string | null
  unitLabel: string
  assigned: boolean
}

/** Everyone who lives at the property: residing residents and residing family members. */
async function listResidingPeople(locationId: string) {
  const residents = (await Resident.findAll({
    where: { locId: locationId, isDeleted: false },
    attributes: ['id', 'firstName', 'lastName', 'residentType', 'isResiding', 'photoUrl', 'unitId'],
    include: [
      {
        model: ResidentFamilyMember,
        as: 'familyMembers',
        required: false,
        where: { isDeleted: false },
        attributes: ['id', 'firstName', 'lastName', 'relation', 'isResiding', 'photoUrl'],
      },
      {
        model: PropertyUnit,
        as: 'unit',
        required: false,
        attributes: ['id', 'unit_number'],
        include: [
          {
            model: PropertyFloor,
            as: 'floor',
            attributes: ['id', 'floor_name', 'floor_number'],
            include: [{ model: PropertyBlock, as: 'block', attributes: ['id', 'block_name'] }],
          },
        ],
      },
    ],
    order: [['firstName', 'ASC']],
  })) as Array<
    Resident & {
      familyMembers?: ResidentFamilyMember[]
      unit?: PropertyUnit & { floor?: PropertyFloor & { block?: PropertyBlock } }
    }
  >

  const people: Array<Omit<CandidatePerson, 'assigned'>> = []
  for (const r of residents) {
    const householdName = `${r.firstName} ${r.lastName || ''}`.trim()
    const unit = r.unit
    const unitLabel = unit
      ? [unit.floor?.block?.block_name, unit.unit_number].filter(Boolean).join(' · ') || unit.unit_number
      : 'No flat'
    const base = { householdName, unitId: unit?.id ?? r.unitId ?? null, unitLabel }
    if (r.isResiding) {
      people.push({
        ...base,
        residentId: r.id,
        familyMemberId: null,
        name: householdName,
        label: r.residentType === 'RENTAL' ? 'Rental' : r.residentType === 'SHORT_STAY' ? 'Short stay' : 'RTL',
        photoUrl: r.photoUrl ?? null,
      })
    }
    for (const fm of r.familyMembers || []) {
      if (fm.isResiding === false) continue
      people.push({
        ...base,
        residentId: r.id,
        familyMemberId: fm.id,
        name: `${fm.firstName} ${fm.lastName || ''}`.trim(),
        label: fm.relation || 'Family',
        photoUrl: fm.photoUrl ?? null,
      })
    }
  }
  return people
}

async function activeCareRows(userId: string, role: CareRole, locationId: string) {
  return ResidentCareTeam.findAll({
    where: { userId, role, locId: locationId, isDeleted: false },
    attributes: ['id', 'residentId', 'familyMemberId'],
  })
}

/**
 * GET /location/:locationId/shift-roster/employees/:employeeId/care-team
 * Who the employee cares for, plus everyone they could be assigned to.
 */
export async function getEmployeeCareTeam(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const locationId = String(req.params.locationId)
    const employeeId = String(req.params.employeeId)
    const role = await resolveResidentCareRole(employeeId, locationId)
    if (!role) {
      res.status(200).json({ success: true, data: { eligible: false, role: null, people: [] } })
      return
    }

    const [people, rows] = await Promise.all([
      listResidingPeople(locationId),
      activeCareRows(employeeId, role, locationId),
    ])
    const assigned = new Set(rows.map((r) => subjectKey(r.residentId, r.familyMemberId)))
    res.status(200).json({
      success: true,
      data: {
        eligible: true,
        role,
        people: people.map((p) => ({ ...p, assigned: assigned.has(subjectKey(p.residentId, p.familyMemberId)) })),
      },
    })
  } catch (err: unknown) {
    res.status(500).json({ success: false, message: err instanceof Error ? err.message : 'Failed to load care team' })
  }
}

/**
 * PUT /location/:locationId/shift-roster/employees/:employeeId/care-team
 * Body: { subjects: [{ residentId, familyMemberId | null }] } — the full list to keep.
 * Adds missing care team rows and removes the ones no longer ticked, in one transaction.
 */
export async function updateEmployeeCareTeam(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const locationId = String(req.params.locationId)
    const employeeId = String(req.params.employeeId)
    const operatingUserId = req.user?.id || null

    const raw: unknown = req.body?.subjects
    if (!Array.isArray(raw)) {
      res.status(400).json({ success: false, message: 'subjects must be an array' })
      return
    }
    const wanted = new Map<string, { residentId: string; familyMemberId: string | null }>()
    for (const s of raw as Array<{ residentId?: unknown; familyMemberId?: unknown }>) {
      const residentId = typeof s?.residentId === 'string' ? s.residentId : ''
      const familyMemberId = typeof s?.familyMemberId === 'string' && s.familyMemberId ? s.familyMemberId : null
      if (!UUID_RE.test(residentId) || (familyMemberId && !UUID_RE.test(familyMemberId))) {
        res.status(400).json({ success: false, message: 'Each subject needs a valid residentId (and familyMemberId)' })
        return
      }
      wanted.set(subjectKey(residentId, familyMemberId), { residentId, familyMemberId })
    }

    const role = await resolveResidentCareRole(employeeId, locationId)
    if (!role) {
      res.status(400).json({
        success: false,
        message: 'Residents can only be assigned to nurses and in-house doctors of this property',
      })
      return
    }

    // Only people who live at this property can be assigned.
    const residing = new Set(
      (await listResidingPeople(locationId)).map((p) => subjectKey(p.residentId, p.familyMemberId)),
    )
    const invalid = [...wanted.keys()].filter((k) => !residing.has(k))
    if (invalid.length) {
      res.status(400).json({
        success: false,
        message: `${invalid.length} selected ${invalid.length === 1 ? 'person does' : 'people do'} not live at this property`,
      })
      return
    }

    const rows = await activeCareRows(employeeId, role, locationId)
    const current = new Map(rows.map((r) => [subjectKey(r.residentId, r.familyMemberId), r]))
    const toRemove = rows.filter((r) => !wanted.has(subjectKey(r.residentId, r.familyMemberId)))
    const toAdd = [...wanted.entries()].filter(([k]) => !current.has(k)).map(([, v]) => v)

    await sequelize.transaction(async (transaction) => {
      if (toRemove.length) {
        await ResidentCareTeam.update(
          { isDeleted: true, isActive: false, updatedBy: operatingUserId },
          { where: { id: { [Op.in]: toRemove.map((r) => r.id) } }, transaction },
        )
      }
      if (toAdd.length) {
        await ResidentCareTeam.bulkCreate(
          toAdd.map((s) => ({
            residentId: s.residentId,
            familyMemberId: s.familyMemberId,
            userId: employeeId,
            role,
            locId: locationId,
            note: null,
            isActive: true,
            isDeleted: false,
            createdBy: operatingUserId,
            updatedBy: operatingUserId,
          })),
          { transaction },
        )
      }
    })

    res.status(200).json({
      success: true,
      message: 'Assigned residents updated',
      data: { role, added: toAdd.length, removed: toRemove.length, total: wanted.size },
    })
  } catch (err: unknown) {
    res.status(500).json({ success: false, message: err instanceof Error ? err.message : 'Failed to update care team' })
  }
}
