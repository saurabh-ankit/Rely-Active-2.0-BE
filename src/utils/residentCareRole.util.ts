import { JobCategory, Role, UserLocation } from '../models/index.js'

/** Care role of staff who look after a fixed set of residents (their care team). */
export type ResidentCareRole = 'NURSE' | 'DOCTOR' | 'CAREGIVER'

/** An in-house doctor's job category (MED_INHOUSE, or a name like "In-house"). */
export const isInhouseCategory = (jc?: { code?: string | null; name?: string | null } | null) => {
  const code = (jc?.code || '').toUpperCase()
  const name = (jc?.name || '').toLowerCase()
  return code === 'MED_INHOUSE' || name.includes('inhouse') || name.includes('in-house') || name.includes('in house')
}

/**
 * The care role the employee has at this property: NURSE, CAREGIVER, or DOCTOR when they
 * are an in-house doctor.
 * Visiting doctors and other staff get null (they have no fixed residents).
 */
export async function resolveResidentCareRole(userId: string, locationId: string): Promise<ResidentCareRole | null> {
  const rows = (await UserLocation.findAll({
    where: { userId, locId: locationId, isDeleted: false },
    include: [
      { model: Role, as: 'role', attributes: ['code'] },
      { model: JobCategory, as: 'jobCategory', attributes: ['code', 'name'] },
    ],
  })) as Array<UserLocation & { role?: Role; jobCategory?: JobCategory }>
  if (rows.some((ul) => ul.role?.code === 'NURSE')) return 'NURSE'
  if (rows.some((ul) => ul.role?.code === 'CAREGIVER')) return 'CAREGIVER'
  if (rows.some((ul) => ul.role?.code === 'DOCTOR' && isInhouseCategory(ul.jobCategory))) return 'DOCTOR'
  return null
}
