import { HttpError } from '../middlewares/error/http-error.js'
import { personNoun } from '../utils/clinicalSubject.util.js'
import { Resident } from './resident.model.js'
import { ResidentFamilyMember } from './residentFamilyMember.model.js'

interface PersonRow {
  residentId?: string | null
  familyMemberId?: string | null
}

/**
 * Rejects (409) adding or changing a record of someone whose death is recorded. Hooked on the models
 * themselves so every way of writing one (web, resident app, staff app) is covered.
 */
export async function assertSubjectAlive(row: { get: () => unknown }): Promise<void> {
  const { residentId, familyMemberId } = row.get() as PersonRow
  const person = familyMemberId
    ? await ResidentFamilyMember.findByPk(familyMemberId, { attributes: ['id', 'isDeceased'] })
    : residentId
      ? await Resident.findByPk(residentId, { attributes: ['id', 'isDeceased'] })
      : null
  if (person?.isDeceased) {
    throw new HttpError(
      409,
      `This ${personNoun(familyMemberId)}'s death is recorded, so nothing can be added or changed`,
    )
  }
}
