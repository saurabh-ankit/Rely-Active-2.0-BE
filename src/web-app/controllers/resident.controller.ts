import { subjectKey } from '../../utils/clinicalSubject.util.js'
import { familyMemberOf } from '../../utils/clinicalSubject.util.js'
import type { Request, Response } from 'express'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import bcrypt from 'bcryptjs'
import { Op, type WhereOptions } from 'sequelize'
import { checkUsernameAvailability } from '../../utils/usernameValidation.js'
import {
  type CareTeamRole,
  Property,
  PropertyBlock,
  PropertyEntity,
  PropertyFloor,
  PropertyUnit,
  Resident,
  ResidentFamilyMember,
  Package,
  PackageSubscription,
  PackageSubscriptionFeature,
  CarePackageFeaturesMap,
  FnbResidentPackage,
  CareTaskAssignment,
  AdditionalTaskCharge,
  CareTask,
  InventoryStockTransaction,
  InventoryStockTransactionLine,
  PettyCash,
  User,
  UserDetail,
  UserLocation,
  Role,
  JobCategory,
  ResidentCareTeam,
  ResidentDocument,
  ResidentConditionLog,
} from '../../models/index.js'
import { CareLevel, OwnershipType, ResidentStatus, ResidentType } from '../../enums/resident.enum.js'
import { PettyCashType } from '../../models/pettyCash.model.js'
import { SubscriptionStatus } from '../../enums/packageSubscription.enum.js'
import { FnbSubscriptionStatus } from '../../enums/fnb.enum.js'
import { uploadFileToS3, uploadBase64ToS3 } from '../../middlewares/s3/index.js'
import { syncPackageTasksForResidents } from './careTaskAssignment.controller.js'
import { setFamilyCarePackage } from '../../services/familyCarePackage.service.js'
import { getResidentClinicalChart, listResidentLabReportsForResident } from '../../services/residentClinical.service.js'
import { formatResidentDocument, listResidentDocumentsForResident } from '../../services/residentDocument.service.js'
import { listResidentAssets } from '../../services/residentAsset.service.js'
import { getResidentTimeline } from '../../services/residentTimeline.service.js'
import { getOutSubjectKeys } from '../../services/residentInOut.service.js'
import { getLifeRecordStatuses } from '../../services/residentLifeRecord.service.js'
import { getResidentCurrentCondition } from '../../services/residentCondition.service.js'
import type { ResidentTimelineQuery } from '../../validations/residentTimeline.validation.js'
import type { CreateResidentDocumentInput } from '../../validations/residentDocument.validation.js'
import type { UpdateResidentConditionInput } from '../../validations/residentCondition.validation.js'
import { verifyToken } from '../../utils/jwt.js'
import { getPermissionSet } from '../../services/permission.service.js'
import { isInhouseCategory, resolveResidentCareRole } from '../../utils/residentCareRole.util.js'
import sequelize from '../../config/db/index.js'
import {
  applyUnitChange,
  checkUnitChange,
  getFlatHistory,
  getUnitChangeImpact,
  refreshOccupancy,
  UnitChangeError,
  type UnitChangeChoices,
} from '../../services/residentUnitMove.service.js'
import { ADULT_DOB_MESSAGE, isAtLeastAge } from '../../utils/age.util.js'
import { todayYmdLocal } from '../../utils/roster.util.js'
import { resolveStayPeriod, toYmd } from '../../utils/stayPeriod.util.js'

/** A short stay's per-day charge from the request: null when blank, undefined when not a valid amount. */
function parseDailyRate(value: unknown): number | null | undefined {
  if (value === undefined || value === null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : undefined
}

export async function createResident(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const {
      unitId,
      locId,
      companyId,
      residentType,
      ownershipType,
      isResiding,
      firstName,
      lastName,
      gender,
      dob,
      username,
      password,
      email,
      phone,
      emergencyContact,
      bloodGroup,
      photoUrl,
      moveInDate,
      moveOutDate,
      dailyRate,
      rentAmount,
      payRentToCompany,
      careLevel,
      carePackageId,
      carePackageStartDate,
      taskSchedules,
      familyMembers,
    } = req.body

    if (!unitId || !locId || !firstName || !residentType || !email || !phone) {
      res.status(400).json({
        success: false,
        message: 'unitId, locId, firstName, residentType, email, and phone are required.',
      })
      return
    }

    if (dob && !isAtLeastAge(String(dob))) {
      res.status(400).json({ success: false, message: `Resident date of birth: ${ADULT_DOB_MESSAGE}.` })
      return
    }

    // Validate Care Package if provided
    let selectedCarePackage: Package | null = null
    if (carePackageId) {
      selectedCarePackage = await Package.findOne({
        where: { id: carePackageId, isDeleted: false, isActive: true },
      })
      if (!selectedCarePackage) {
        res.status(404).json({
          success: false,
          message: 'Selected Care Package not found or inactive.',
        })
        return
      }
    }

    const phoneRegex = /^[6-9]\d{9}$/
    const cleanPhone = String(phone).replace(/[\s-]/g, '')
    if (!phoneRegex.test(cleanPhone)) {
      res.status(400).json({
        success: false,
        message: 'Mobile phone must be a 10-digit number starting with 6, 7, 8, or 9.',
      })
      return
    }

    if (emergencyContact) {
      const cleanEmergency = String(emergencyContact).replace(/[\s-]/g, '')
      if (!phoneRegex.test(cleanEmergency)) {
        res.status(400).json({
          success: false,
          message: 'Emergency contact phone must be a 10-digit number starting with 6, 7, 8, or 9.',
        })
        return
      }
    }

    const unit = await PropertyUnit.findByPk(unitId)
    if (!unit) {
      res.status(404).json({ success: false, message: 'Property Unit not found.' })
      return
    }

    if (!Object.values(ResidentType).includes(residentType as ResidentType)) {
      res.status(400).json({
        success: false,
        message: `residentType must be one of: ${Object.values(ResidentType).join(', ')}.`,
      })
      return
    }
    const type = residentType as ResidentType
    // Rentals and short stays always live in the flat; only an RTL holder can be off-site.
    const residingFlag =
      type === ResidentType.RIGHT_TO_LIVE ? (isResiding !== undefined ? Boolean(isResiding) : true) : true

    // Planned end of the rental / short stay (stored in moveOutDate).
    const stayPeriod = resolveStayPeriod(type, moveInDate || todayYmdLocal(), moveOutDate)
    if (!stayPeriod.ok) {
      res.status(400).json({ success: false, message: stayPeriod.message })
      return
    }

    // Per-day charge of a short stay (blank = complimentary stay).
    const stayDailyRate = type === ResidentType.SHORT_STAY ? parseDailyRate(dailyRate) : null
    if (stayDailyRate === undefined) {
      res.status(400).json({ success: false, message: 'Daily rate must be a non-negative number.' })
      return
    }

    // 1. Mandatory Off-site Owner (RTL) Validation for Rental and Short stay Onboarding
    if (type === ResidentType.RENTAL || type === ResidentType.SHORT_STAY) {
      const stayWord = type === ResidentType.RENTAL ? 'tenant' : 'short-stay resident'
      const existingOwner = await Resident.findOne({
        where: {
          unitId,
          residentType: ResidentType.RIGHT_TO_LIVE,
          isDeleted: false,
        },
      })

      if (!existingOwner) {
        res.status(400).json({
          success: false,
          message: `Cannot onboard ${stayWord}: Flat/Unit "${unit.unit_number}" has no registered Right To Live (RTL) resident. Please register the RTL resident first.`,
        })
        return
      }

      if (existingOwner.isResiding) {
        res.status(400).json({
          success: false,
          message: `Cannot onboard ${stayWord}: The RTL resident of Flat/Unit "${unit.unit_number}" is currently marked as Physically Residing. The flat must be vacant (RTL resident off-site).`,
        })
        return
      }

      // A short stay never displaces anyone: the flat must have no one living in it.
      if (type === ResidentType.SHORT_STAY) {
        const occupant = await Resident.findOne({
          where: {
            unitId,
            isDeleted: false,
            isResiding: true,
            status: { [Op.notIn]: [ResidentStatus.INACTIVE, ResidentStatus.MOVED_OUT] },
          },
        })
        if (occupant) {
          res.status(400).json({
            success: false,
            message: `Cannot onboard short-stay resident: Flat/Unit "${unit.unit_number}" is currently occupied.`,
          })
          return
        }
      }
    }

    // 2. Check username uniqueness if provided for primary resident and family members
    let hashedPassword: string | null = null
    const seenUsernames = new Set<string>()

    if (username && String(username).trim()) {
      const trimmedUsername = String(username).trim()
      seenUsernames.add(trimmedUsername.toLowerCase())
      const taken = await checkUsernameAvailability(trimmedUsername)
      if (taken) {
        res.status(400).json({
          success: false,
          message: 'Username is already existing',
        })
        return
      }
      const defaultPassword = password || 'Resident@123'
      hashedPassword = await bcrypt.hash(defaultPassword, 10)
    }

    if (Array.isArray(familyMembers) && familyMembers.length > 0) {
      for (const fm of familyMembers) {
        if (fm.username && String(fm.username).trim()) {
          const fmUser = String(fm.username).trim()
          const fmLower = fmUser.toLowerCase()
          if (seenUsernames.has(fmLower)) {
            res.status(400).json({
              success: false,
              message: 'Username is already existing',
            })
            return
          }
          seenUsernames.add(fmLower)

          const taken = await checkUsernameAvailability(fmUser)
          if (taken) {
            res.status(400).json({
              success: false,
              message: 'Username is already existing',
            })
            return
          }
        }
      }
    }

    // 3. Single Residing Constraint: If new resident is residing, flip previous residing status for flat
    if (residingFlag && (type === ResidentType.RIGHT_TO_LIVE || type === ResidentType.RENTAL)) {
      await Resident.update(
        { isResiding: false },
        {
          where: {
            unitId,
            isDeleted: false,
          },
        },
      )
    }

    const userPayload = (req as Request & { user?: { id?: string; username?: string } }).user
    const operatorId = userPayload?.id || userPayload?.username || 'system'

    let finalPhotoUrl: string | null = photoUrl || null
    const uploadedFile =
      req.file ||
      (req.files && typeof req.files === 'object' && ('photo' in req.files || 'avatar' in req.files)
        ? (req.files as Record<string, Express.Multer.File[]>).photo?.[0] ||
          (req.files as Record<string, Express.Multer.File[]>).avatar?.[0]
        : undefined)

    if (uploadedFile) {
      const s3Res = await uploadFileToS3(uploadedFile, 'residents/avatars')
      finalPhotoUrl = s3Res.location
    } else if (finalPhotoUrl) {
      finalPhotoUrl = await uploadBase64ToS3(finalPhotoUrl, 'residents/avatars')
    }

    // 4. Create Resident Record
    const resident = await Resident.create({
      unitId,
      locId,
      companyId: companyId || null,
      carePackageId: selectedCarePackage ? selectedCarePackage.id : null,
      residentType: type,
      ownershipType: (ownershipType as OwnershipType) || OwnershipType.PRIMARY,
      isResiding: residingFlag,
      firstName: firstName.trim(),
      lastName: lastName ? lastName.trim() : null,
      gender: gender || null,
      dob: dob || null,
      username: username ? username.trim() : null,
      passwordHash: hashedPassword,
      email: email ? email.trim() : null,
      phone: phone ? phone.trim() : null,
      emergencyContact: emergencyContact || null,
      bloodGroup: bloodGroup || null,
      photoUrl: finalPhotoUrl,
      moveInDate: moveInDate || null,
      moveOutDate: stayPeriod.moveOutDate,
      dailyRate: stayDailyRate,
      rentAmount:
        type === ResidentType.RENTAL && rentAmount !== undefined && rentAmount !== null && rentAmount !== ''
          ? Number(rentAmount)
          : null,
      payRentToCompany:
        type === ResidentType.RENTAL && payRentToCompany !== undefined ? Boolean(payRentToCompany) : false,
      careLevel: careLevel ? (careLevel as CareLevel) : CareLevel.STABLE,
      status: ResidentStatus.ACTIVE,
      isActive: true,
      createdBy: operatorId,
      updatedBy: operatorId,
    })

    // Package care tasks are synced once, after every subscription exists: syncing earlier would
    // auto-create a second subscription for the resident's own package.
    let needsPackageTaskSync = false

    // 5. Create Family Members if provided
    if (Array.isArray(familyMembers) && familyMembers.length > 0) {
      const familyMemberRecords = await Promise.all(
        familyMembers.map(async (fm) => {
          let fmPasswordHash: string | null = null
          if (fm.username) {
            const rawPass = fm.password || 'Resident@123'
            fmPasswordHash = await bcrypt.hash(rawPass, 10)
          }

          const fmResiding = residingFlag
          const fmPhotoUrl = await uploadBase64ToS3(fm.photoUrl, 'residents/avatars')

          return {
            residentId: resident.id,
            firstName: fm.firstName.trim(),
            lastName: fm.lastName ? fm.lastName.trim() : null,
            relation: fm.relation ? fm.relation.trim() : 'Family',
            isResiding: fmResiding,
            gender: fm.gender || null,
            dob: fm.dob || null,
            bloodGroup: fm.bloodGroup || null,
            photoUrl: fmPhotoUrl,
            phone: fm.phone ? fm.phone.trim() : null,
            username: fm.username ? fm.username.trim() : null,
            passwordHash: fmPasswordHash,
            email: fm.email ? fm.email.trim() : null,
            createdBy: operatorId,
            updatedBy: operatorId,
            isDeleted: false,
          }
        }),
      )
      const createdMembers = []
      for (const record of familyMemberRecords) createdMembers.push(await ResidentFamilyMember.create(record))

      // A family member can have their own care package (with its own start date).
      if (residingFlag) {
        for (const [idx, fm] of familyMembers.entries()) {
          const member = createdMembers[idx]
          if (!member || !fm.carePackageId) continue
          needsPackageTaskSync =
            (await setFamilyCarePackage({
              residentId: resident.id,
              familyMemberId: member.id,
              propertyId: locId,
              carePackageId: fm.carePackageId,
              startDate: fm.carePackageStartDate || moveInDate || null,
              operatorId,
            })) || needsPackageTaskSync
        }
      }
    }

    // 6. Create Package Subscription and Seed Features if carePackageId was provided
    if (selectedCarePackage) {
      // The care package starts on the date picked at onboarding (else the move-in date).
      const startDate = carePackageStartDate
        ? new Date(carePackageStartDate)
        : moveInDate
          ? new Date(moveInDate)
          : new Date()
      const subscription = await PackageSubscription.create({
        residentId: resident.id,
        carePackageId: selectedCarePackage.id,
        propertyId: locId,
        startDate,
        endDate: null,
        totalCost: selectedCarePackage.packageCost,
        status: SubscriptionStatus.ACTIVE,
        isPrevious: false,
        notes: `Assigned during onboarding: ${selectedCarePackage.packageName}`,
        createdBy: operatorId,
        updatedBy: operatorId,
      })

      const featureMappings = await CarePackageFeaturesMap.findAll({
        where: { carePackageId: selectedCarePackage.id, isDeleted: false },
      })

      if (featureMappings.length > 0) {
        const subFeatures = featureMappings.map((fm) => ({
          packageSubscriptionId: subscription.id,
          featureId: fm.featureId,
          complimentaryCount: Number(fm.complimentaryCount || 0),
          remainingCount: Number(fm.complimentaryCount || 0),
          createdBy: operatorId,
          updatedBy: operatorId,
        }))
        await PackageSubscriptionFeature.bulkCreate(subFeatures)
        needsPackageTaskSync = true
      }
    }

    if (needsPackageTaskSync) await syncPackageTasksForResidents(resident.id, resident.locId, taskSchedules)

    // 7. Update PropertyUnit Occupancy Status
    await refreshOccupancy(unitId)

    const createdRecord = await Resident.findByPk(resident.id, {
      include: [
        { model: PropertyUnit, as: 'unit' },
        { model: ResidentFamilyMember, as: 'familyMembers', where: { isDeleted: false }, required: false },
        { model: Package, as: 'carePackage', required: false },
        {
          model: PackageSubscription,
          as: 'packageSubscriptions',
          required: false,
          where: { isDeleted: false },
          include: [{ model: PackageSubscriptionFeature, as: 'packageSubscriptionFeatures', required: false }],
        },
      ],
    })

    res.status(201).json({
      success: true,
      message: 'Resident onboarded successfully',
      data: createdRecord,
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Error onboarding resident'
    res.status(500).json({ success: false, message })
  }
}

export async function getResidentsByUnit(req: Request, res: Response): Promise<void> {
  try {
    const { unitId } = req.params

    const residents = await Resident.findAll({
      where: { unitId, isDeleted: false },
      include: [
        { model: PropertyUnit, as: 'unit' },
        { model: ResidentFamilyMember, as: 'familyMembers', where: { isDeleted: false }, required: false },
      ],
      order: [['createdAt', 'DESC']],
    })

    const residingOccupant = residents.find((r) => r.isResiding)
    const owner = residents.find((r) => r.residentType === ResidentType.RIGHT_TO_LIVE)

    res.status(200).json({
      success: true,
      data: {
        allOccupants: residents,
        residingOccupant,
        owner,
      },
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Error fetching unit residents'
    res.status(500).json({ success: false, message })
  }
}

export async function getAllResidents(req: Request, res: Response): Promise<void> {
  try {
    const { locId, unitId, residentType, isResiding, search } = req.query

    const whereClause: Record<string, unknown> = { isDeleted: false }
    if (locId) whereClause.locId = locId
    if (unitId) whereClause.unitId = unitId
    if (residentType && residentType !== 'ALL') whereClause.residentType = residentType
    if (isResiding !== undefined && isResiding !== 'ALL' && isResiding !== '') {
      const residingStr = String(isResiding).toUpperCase()
      if (residingStr === 'TRUE' || residingStr === 'RESIDING' || residingStr === '1') {
        whereClause.isResiding = true
      } else if (residingStr === 'FALSE' || residingStr === 'OFFSITE' || residingStr === '0') {
        whereClause.isResiding = false
      }
    }

    if (search && typeof search === 'string' && search.trim().length > 0) {
      const q = `%${search.trim()}%`
      whereClause[Op.or as unknown as string] = [
        { firstName: { [Op.like]: q } },
        { lastName: { [Op.like]: q } },
        { username: { [Op.like]: q } },
        { phone: { [Op.like]: q } },
        { email: { [Op.like]: q } },
        { '$unit.unit_number$': { [Op.like]: q } },
      ]
    }

    const residents = await Resident.findAll({
      where: whereClause,
      include: [
        { model: Property, as: 'property' },
        {
          model: PropertyUnit,
          as: 'unit',
          include: [
            {
              model: PropertyFloor,
              as: 'floor',
              include: [
                {
                  model: PropertyBlock,
                  as: 'block',
                  attributes: ['id', 'block_name', 'is_virtual', 'entityId'],
                  // The entity (Apartment, Villa…) so lists can say which one the home is in.
                  include: [{ model: PropertyEntity, as: 'entity', attributes: ['id', 'name', 'entity_type'] }],
                },
              ],
            },
          ],
        },
        { model: ResidentFamilyMember, as: 'familyMembers', where: { isDeleted: false }, required: false },
        { model: Package, as: 'carePackage', required: false },
        {
          model: PackageSubscription,
          as: 'packageSubscriptions',
          required: false,
          where: { isDeleted: false },
          include: [{ model: PackageSubscriptionFeature, as: 'packageSubscriptionFeatures', required: false }],
        },
      ],
      order: [['createdAt', 'DESC']],
    })

    const out = await getOutSubjectKeys(residents.map((r) => r.id))
    const mccd = await getLifeRecordStatuses(residents.map((r) => r.id))
    const careTeams = await getCareTeamsBySubject(residents.map((r) => r.id))
    res.status(200).json({
      success: true,
      data: residents.map((r) => {
        const json = r.toJSON() as ReturnType<typeof r.toJSON> & { familyMembers?: Array<{ id?: string }> }
        return {
          ...json,
          isOut: out.has(r.id),
          lifeRecordStatus: mccd.get(r.id) ?? null,
          careTeam: careTeams.get(r.id) ?? [],
          familyMembers: json.familyMembers?.map((m) => ({
            ...m,
            isOut: out.has(subjectKey(r.id, m.id)),
            lifeRecordStatus: mccd.get(subjectKey(r.id, m.id)) ?? null,
            careTeam: careTeams.get(subjectKey(r.id, m.id)) ?? [],
          })),
        }
      }),
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Error fetching residents'
    res.status(500).json({ success: false, message })
  }
}

export async function getResidentById(req: Request, res: Response): Promise<void> {
  try {
    const id = req.params.id as string
    const resident = await Resident.findOne({
      where: { id, isDeleted: false },
      include: [
        { model: Property, as: 'property' },
        {
          model: PropertyUnit,
          as: 'unit',
          include: [
            {
              model: PropertyFloor,
              as: 'floor',
              include: [
                {
                  model: PropertyBlock,
                  as: 'block',
                  attributes: ['id', 'block_name', 'is_virtual', 'entityId'],
                  // The entity (Apartment, Villa…) so lists can say which one the home is in.
                  include: [{ model: PropertyEntity, as: 'entity', attributes: ['id', 'name', 'entity_type'] }],
                },
              ],
            },
          ],
        },
        { model: ResidentFamilyMember, as: 'familyMembers', where: { isDeleted: false }, required: false },
        { model: Package, as: 'carePackage', required: false },
        {
          model: PackageSubscription,
          as: 'packageSubscriptions',
          required: false,
          where: { isDeleted: false },
          include: [{ model: PackageSubscriptionFeature, as: 'packageSubscriptionFeatures', required: false }],
        },
      ],
    })

    if (!resident) {
      res.status(404).json({ success: false, message: 'Resident profile not found' })
      return
    }

    res.status(200).json({
      success: true,
      // The flats lived in (oldest first) and the day they moved into the current one.
      data: { ...resident.toJSON(), ...(await getFlatHistory(resident)) },
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Error fetching resident profile'
    res.status(500).json({ success: false, message })
  }
}

export async function updateResident(req: Request, res: Response): Promise<void> {
  try {
    const id = req.params.id as string
    const resident = await Resident.findByPk(id)

    if (!resident) {
      res.status(404).json({ success: false, message: 'Resident not found' })
      return
    }

    const {
      firstName,
      lastName,
      gender,
      dob,
      username,
      password,
      email,
      phone,
      emergencyContact,
      bloodGroup,
      photoUrl,
      moveOutDate,
      dailyRate,
      rentAmount,
      payRentToCompany,
      careLevel,
      status,
      isResiding,
      carePackageId,
      carePackageStartDate,
      taskSchedules: rawTaskSchedules,
      familyMembers,
      unitId,
      unitChange: rawUnitChange,
    } = req.body

    // Only a changed date of birth is checked, so older records can still be edited.
    if (dob && String(dob).slice(0, 10) !== String(resident.dob || '').slice(0, 10) && !isAtLeastAge(String(dob))) {
      res.status(400).json({ success: false, message: `Resident date of birth: ${ADULT_DOB_MESSAGE}.` })
      return
    }

    // A rental / short stay's planned end date can't be before it starts (renewals and early
    // checkouts may change it later, so the onboarding window isn't enforced here).
    if (moveOutDate && resident.residentType !== ResidentType.RIGHT_TO_LIVE) {
      const end = toYmd(moveOutDate)
      const start = toYmd(resident.moveInDate)
      if (!end) {
        res.status(400).json({ success: false, message: 'End date must be a valid date (YYYY-MM-DD).' })
        return
      }
      if (start && end < start) {
        res.status(400).json({ success: false, message: 'End date cannot be before the move-in date.' })
        return
      }
    }

    // A short stay's per-day charge; a change applies to the whole stay and is reconciled on the next monthly bill.
    let updatedDailyRate = resident.dailyRate
    if (dailyRate !== undefined && resident.residentType === ResidentType.SHORT_STAY) {
      const parsed = parseDailyRate(dailyRate)
      if (parsed === undefined) {
        res.status(400).json({ success: false, message: 'Daily rate must be a non-negative number.' })
        return
      }
      updatedDailyRate = parsed
    }

    // Moving to another flat: check it before changing anything.
    const newUnitId = unitId && String(unitId) !== resident.unitId ? String(unitId) : null
    let unitChange: UnitChangeChoices = {}
    if (newUnitId) {
      try {
        await checkUnitChange(resident, newUnitId)
      } catch (err) {
        if (err instanceof UnitChangeError) {
          res.status(err.status).json({ success: false, message: err.message })
          return
        }
        throw err
      }
      if (rawUnitChange) unitChange = typeof rawUnitChange === 'string' ? JSON.parse(rawUnitChange) : rawUnitChange
    }

    let taskSchedules: Array<{ taskId: string; taskName?: string; frequency?: number; times?: string[] }> | undefined
    if (rawTaskSchedules) {
      taskSchedules = typeof rawTaskSchedules === 'string' ? JSON.parse(rawTaskSchedules) : rawTaskSchedules
    }

    const userPayload = (req as Request & { user?: { id?: string; userId?: string; username?: string } }).user
    let rawUserId = userPayload?.id || userPayload?.userId || null
    if (!rawUserId && req.headers.authorization?.startsWith('Bearer ')) {
      try {
        const decoded = verifyToken(req.headers.authorization.substring(7))
        if (decoded?.userId) {
          rawUserId = decoded.userId
        }
      } catch {
        // ignore invalid token
      }
    }

    let validUserId: string | null = null
    if (rawUserId) {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawUserId)
      if (isUuid) {
        const userExists = await User.findOne({ where: { id: rawUserId, isDeleted: false } })
        if (userExists) {
          validUserId = userExists.id
        }
      }
    }

    const operatorId = validUserId || userPayload?.username || 'system'
    const stoppedByUserId = validUserId
    const updatedResiding = isResiding !== undefined ? Boolean(isResiding) : resident.isResiding

    // Handle username uniqueness for primary resident and family members
    let updatedUsername = resident.username
    let updatedPasswordHash = resident.passwordHash
    const seenUsernames = new Set<string>()

    if (username !== undefined) {
      const trimmedUsername = username ? String(username).trim() : null
      if (trimmedUsername && trimmedUsername !== resident.username) {
        const taken = await checkUsernameAvailability(trimmedUsername, { excludeResidentId: resident.id })
        if (taken) {
          res.status(400).json({
            success: false,
            message: 'Username is already existing',
          })
          return
        }
        updatedUsername = trimmedUsername
      } else if (!trimmedUsername) {
        updatedUsername = null
      }
    }

    if (updatedUsername && updatedUsername.trim()) {
      seenUsernames.add(updatedUsername.trim().toLowerCase())
    }

    if (Array.isArray(familyMembers) && familyMembers.length > 0) {
      for (const fm of familyMembers) {
        if (fm.username && String(fm.username).trim()) {
          const fmUser = String(fm.username).trim()
          const fmLower = fmUser.toLowerCase()
          if (seenUsernames.has(fmLower)) {
            res.status(400).json({
              success: false,
              message: 'Username is already existing',
            })
            return
          }
          seenUsernames.add(fmLower)

          const taken = await checkUsernameAvailability(fmUser, {
            excludeResidentId: resident.id,
            excludeFamilyMemberId: fm.id ? String(fm.id) : null,
          })
          if (taken) {
            res.status(400).json({
              success: false,
              message: 'Username is already existing',
            })
            return
          }
        }
      }
    }

    if (password) {
      updatedPasswordHash = await bcrypt.hash(String(password), 10)
    } else if (updatedUsername && !updatedPasswordHash) {
      updatedPasswordHash = await bcrypt.hash('Resident@123', 10)
    }

    const phoneRegex = /^[6-9]\d{9}$/
    if (phone) {
      const cleanPhone = String(phone).replace(/[\s-]/g, '')
      if (!phoneRegex.test(cleanPhone)) {
        res.status(400).json({
          success: false,
          message: 'Mobile phone must be a 10-digit number starting with 6, 7, 8, or 9.',
        })
        return
      }
    }

    if (emergencyContact) {
      const cleanEmergency = String(emergencyContact).replace(/[\s-]/g, '')
      if (!phoneRegex.test(cleanEmergency)) {
        res.status(400).json({
          success: false,
          message: 'Emergency contact phone must be a 10-digit number starting with 6, 7, 8, or 9.',
        })
        return
      }
    }

    let finalPhotoUrl = resident.photoUrl
    const uploadedFile =
      req.file ||
      (req.files && typeof req.files === 'object' && ('photo' in req.files || 'avatar' in req.files)
        ? (req.files as Record<string, Express.Multer.File[]>).photo?.[0] ||
          (req.files as Record<string, Express.Multer.File[]>).avatar?.[0]
        : undefined)

    if (uploadedFile) {
      const s3Res = await uploadFileToS3(uploadedFile, 'residents/avatars')
      finalPhotoUrl = s3Res.location
    } else if (photoUrl !== undefined) {
      finalPhotoUrl = await uploadBase64ToS3(photoUrl, 'residents/avatars')
    }

    // Handle Care Package update/assignment if provided
    let updatedCarePackageId = resident.carePackageId
    if (carePackageId !== undefined) {
      const trimmedPkgId = carePackageId && typeof carePackageId === 'string' ? carePackageId.trim() : null
      if (trimmedPkgId) {
        const pkg = await Package.findOne({
          where: { id: trimmedPkgId, isDeleted: false, isActive: true },
        })
        if (pkg) {
          updatedCarePackageId = pkg.id
          const currentActiveSub = await PackageSubscription.findOne({
            where: {
              residentId: resident.id,
              familyMemberId: null,
              status: SubscriptionStatus.ACTIVE,
              isDeleted: false,
            },
          })

          if (!currentActiveSub || currentActiveSub.carePackageId !== pkg.id) {
            const currentDate = new Date()

            if (currentActiveSub) {
              await currentActiveSub.update({
                status: SubscriptionStatus.INACTIVE,
                endDate: currentDate,
                isPrevious: true,
                updatedBy: operatorId,
              })

              await PackageSubscriptionFeature.update(
                { isDeleted: true, updatedBy: operatorId },
                { where: { packageSubscriptionId: currentActiveSub.id, isDeleted: false } },
              )
            }

            // Ensure all other active subscriptions for this resident are marked inactive with static endDate as current date
            await PackageSubscription.update(
              {
                status: SubscriptionStatus.INACTIVE,
                endDate: currentDate,
                isPrevious: true,
                updatedBy: operatorId,
              },
              {
                where: {
                  residentId: resident.id,
                  familyMemberId: null,
                  status: SubscriptionStatus.ACTIVE,
                  isDeleted: false,
                },
              },
            )

            // Cancel and soft delete all previous package care task assignments for this resident
            await CareTaskAssignment.update(
              {
                status: 'CANCELLED',
                isStopped: true,
                stoppedAt: new Date(),
                stoppedBy: stoppedByUserId,
                isActive: false,
                isDeleted: true,
                updatedBy: operatorId,
              },
              {
                where: {
                  residentId: resident.id,
                  familyMemberId: null,
                  source: 'PACKAGE',
                  isDeleted: false,
                },
              },
            )

            const newSub = await PackageSubscription.create({
              residentId: resident.id,
              carePackageId: pkg.id,
              propertyId: resident.locId,
              // The new package starts on the date picked (default today); the old one ends today.
              startDate: carePackageStartDate ? new Date(carePackageStartDate) : currentDate,
              endDate: null,
              totalCost: pkg.packageCost,
              status: SubscriptionStatus.ACTIVE,
              isPrevious: false,
              notes: `Assigned during resident update: ${pkg.packageName}`,
              createdBy: operatorId,
              updatedBy: operatorId,
            })

            const featureMappings = await CarePackageFeaturesMap.findAll({
              where: { carePackageId: pkg.id, isDeleted: false },
            })
            if (featureMappings.length > 0) {
              await PackageSubscriptionFeature.bulkCreate(
                featureMappings.map((fm) => ({
                  packageSubscriptionId: newSub.id,
                  featureId: fm.featureId,
                  complimentaryCount: Number(fm.complimentaryCount || 0),
                  remainingCount: Number(fm.complimentaryCount || 0),
                  createdBy: operatorId,
                  updatedBy: operatorId,
                })),
              )
            }
          }
        }
      } else {
        // Care package was cleared
        updatedCarePackageId = null
        const currentDate = new Date()

        const currentActiveSub = await PackageSubscription.findOne({
          where: { residentId: resident.id, familyMemberId: null, status: SubscriptionStatus.ACTIVE, isDeleted: false },
        })
        if (currentActiveSub) {
          await currentActiveSub.update({
            status: SubscriptionStatus.INACTIVE,
            endDate: currentDate,
            isPrevious: true,
            updatedBy: operatorId,
          })

          await PackageSubscriptionFeature.update(
            { isDeleted: true, updatedBy: operatorId },
            { where: { packageSubscriptionId: currentActiveSub.id, isDeleted: false } },
          )
        }

        // Ensure all other active subscriptions for this resident are marked inactive with static endDate as current date
        await PackageSubscription.update(
          {
            status: SubscriptionStatus.INACTIVE,
            endDate: currentDate,
            isPrevious: true,
            updatedBy: operatorId,
          },
          {
            where: {
              residentId: resident.id,
              familyMemberId: null,
              status: SubscriptionStatus.ACTIVE,
              isDeleted: false,
            },
          },
        )

        // Cancel and soft delete all previous package care task assignments for this resident
        await CareTaskAssignment.update(
          {
            status: 'CANCELLED',
            isStopped: true,
            stoppedAt: new Date(),
            stoppedBy: stoppedByUserId,
            isActive: false,
            isDeleted: true,
            updatedBy: operatorId,
          },
          {
            where: {
              residentId: resident.id,
              familyMemberId: null,
              source: 'PACKAGE',
              isDeleted: false,
            },
          },
        )
      }
    }

    if (newUnitId) {
      await sequelize.transaction((transaction) =>
        applyUnitChange(resident, newUnitId, unitChange, validUserId, transaction),
      )
    }

    await resident.update({
      firstName: firstName ? firstName.trim() : resident.firstName,
      lastName: lastName !== undefined ? lastName : resident.lastName,
      gender: gender !== undefined ? gender : resident.gender,
      dob: dob !== undefined ? dob : resident.dob,
      username: updatedUsername,
      passwordHash: updatedPasswordHash,
      email: email !== undefined ? email : resident.email,
      phone: phone !== undefined ? phone : resident.phone,
      emergencyContact: emergencyContact !== undefined ? emergencyContact : resident.emergencyContact,
      bloodGroup: bloodGroup !== undefined ? bloodGroup : resident.bloodGroup,
      photoUrl: finalPhotoUrl,
      moveOutDate: moveOutDate !== undefined ? moveOutDate : resident.moveOutDate,
      dailyRate: updatedDailyRate,
      rentAmount:
        rentAmount !== undefined
          ? rentAmount !== null && rentAmount !== ''
            ? Number(rentAmount)
            : null
          : resident.rentAmount,
      payRentToCompany: payRentToCompany !== undefined ? Boolean(payRentToCompany) : resident.payRentToCompany,
      status: status || resident.status,
      careLevel: careLevel !== undefined ? (careLevel as CareLevel) : resident.careLevel,
      isResiding: updatedResiding,
      carePackageId: updatedCarePackageId,
      updatedBy: operatorId,
    })

    // If resident has a care package, sync and insert any missing care task assignments
    if (updatedCarePackageId) {
      await syncPackageTasksForResidents(resident.id, resident.locId, taskSchedules)
    }

    // Sync family members in place: keep each member's id (their food and care packages, orders,
    // tickets and invoice lines point at it), add new ones, and retire the ones removed.
    if (Array.isArray(familyMembers)) {
      const existingMembers = await ResidentFamilyMember.findAll({
        where: { residentId: resident.id, isDeleted: false },
      })
      const keptIds = new Set<string>()
      let familyPackagesChanged = false
      for (const fm of familyMembers) {
        const current = fm.id ? existingMembers.find((m) => m.id === fm.id) : undefined
        const username = fm.username ? String(fm.username).trim() : null
        // A password is only (re)set when one is typed, or when a login is first given.
        const passwordHash = !username
          ? null
          : fm.password
            ? await bcrypt.hash(fm.password, 10)
            : current?.passwordHash || (await bcrypt.hash('Resident@123', 10))
        const fields = {
          firstName: fm.firstName.trim(),
          lastName: fm.lastName ? fm.lastName.trim() : null,
          relation: fm.relation ? fm.relation.trim() : 'Family',
          isResiding: updatedResiding,
          gender: fm.gender || null,
          dob: fm.dob || null,
          bloodGroup: fm.bloodGroup || null,
          photoUrl: await uploadBase64ToS3(fm.photoUrl, 'residents/avatars'),
          phone: fm.phone ? fm.phone.trim() : null,
          username,
          passwordHash,
          email: fm.email ? fm.email.trim() : null,
          updatedBy: operatorId,
          isDeleted: false,
        }
        const member = current
          ? await current.update(fields)
          : await ResidentFamilyMember.create({ ...fields, residentId: resident.id, createdBy: operatorId } as never)
        keptIds.add(member.id)

        if (fm.carePackageId !== undefined) {
          familyPackagesChanged =
            (await setFamilyCarePackage({
              residentId: resident.id,
              familyMemberId: member.id,
              propertyId: resident.locId,
              carePackageId: updatedResiding ? fm.carePackageId || null : null,
              startDate: fm.carePackageStartDate || null,
              operatorId,
            })) || familyPackagesChanged
        }
      }

      // Removed members: retire the record and end their care and food packages.
      for (const gone of existingMembers.filter((m) => !keptIds.has(m.id))) {
        familyPackagesChanged =
          (await setFamilyCarePackage({
            residentId: resident.id,
            familyMemberId: gone.id,
            propertyId: resident.locId,
            carePackageId: null,
            operatorId,
          })) || familyPackagesChanged
        await FnbResidentPackage.update(
          {
            status: FnbSubscriptionStatus.CANCELLED,
            endDate: todayYmdLocal(),
            updatedBy: operatorId,
          },
          { where: { familyMemberId: gone.id, status: [FnbSubscriptionStatus.ACTIVE, FnbSubscriptionStatus.PAUSED] } },
        )
        await gone.update({
          isDeleted: true,
          isResiding: false,
          username: null,
          passwordHash: null,
          updatedBy: operatorId,
        })
      }
      if (familyPackagesChanged) await syncPackageTasksForResidents(resident.id, resident.locId, taskSchedules)
    } else if (!updatedResiding) {
      // If owner changed to non-residing, update existing family members to non-residing as well
      await ResidentFamilyMember.update({ isResiding: false }, { where: { residentId: resident.id } })
    }

    // Re-evaluate PropertyUnit OccupancyStatus
    await refreshOccupancy(resident.unitId)

    const updatedRecord = await Resident.findByPk(resident.id, {
      include: [
        { model: PropertyUnit, as: 'unit' },
        { model: Package, as: 'carePackage', required: false },
        { model: ResidentFamilyMember, as: 'familyMembers', where: { isDeleted: false }, required: false },
      ],
    })

    res.status(200).json({
      success: true,
      message: 'Resident updated successfully',
      data: updatedRecord,
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Error updating resident'
    res.status(500).json({ success: false, message })
  }
}

/** What moving the resident to another flat affects: unbilled charges, orders, tickets, assets… */
export async function getResidentUnitChangeImpact(req: Request, res: Response): Promise<void> {
  try {
    const toUnitId = String(req.query.toUnitId || '')
    if (!toUnitId) {
      res.status(400).json({ success: false, message: 'toUnitId is required' })
      return
    }
    const data = await getUnitChangeImpact(String(req.params.id), toUnitId)
    res.status(200).json({ success: true, data })
  } catch (err: unknown) {
    if (err instanceof UnitChangeError) {
      res.status(err.status).json({ success: false, message: err.message })
      return
    }
    const message = err instanceof Error ? err.message : 'Error checking the flat change'
    res.status(500).json({ success: false, message })
  }
}

export async function deleteResident(req: Request, res: Response): Promise<void> {
  try {
    const id = req.params.id as string
    const resident = await Resident.findByPk(id)

    if (!resident) {
      res.status(404).json({ success: false, message: 'Resident not found' })
      return
    }

    await resident.update({ isDeleted: true, isResiding: false })

    // Soft delete associated family members
    await ResidentFamilyMember.update({ isDeleted: true }, { where: { residentId: resident.id } })

    // Re-evaluate PropertyUnit OccupancyStatus
    await refreshOccupancy(resident.unitId)

    res.status(200).json({
      success: true,
      message: 'Resident removed successfully',
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Error deleting resident'
    res.status(500).json({ success: false, message })
  }
}

export async function getResidentBillingData(req: Request, res: Response): Promise<void> {
  try {
    const residentId = (req.params.id || req.query.residentId || req.query.id) as string
    if (!residentId) {
      res.status(400).json({ success: false, message: 'Resident ID is required' })
      return
    }

    const resident = await Resident.findOne({
      where: { id: residentId, isDeleted: false },
      include: [
        {
          model: Property,
          as: 'property',
        },
        {
          model: PropertyUnit,
          as: 'unit',
        },
        {
          model: Package,
          as: 'carePackage',
        },
      ],
    })

    if (!resident) {
      res.status(404).json({ success: false, message: 'Resident not found' })
      return
    }

    // Determine target month and year from query params or current date
    const now = new Date()
    let targetYear = now.getFullYear()
    let targetMonth = now.getMonth() + 1 // 1-12

    if (req.query.year) {
      const y = parseInt(req.query.year as string, 10)
      if (!isNaN(y) && y > 2000) targetYear = y
    }
    if (req.query.month) {
      const m = parseInt(req.query.month as string, 10)
      if (!isNaN(m) && m >= 1 && m <= 12) targetMonth = m
    }

    const daysInMonth = new Date(targetYear, targetMonth, 0).getDate()
    const monthStartStr = `${targetYear}-${String(targetMonth).padStart(2, '0')}-01`
    const monthEndStr = `${targetYear}-${String(targetMonth).padStart(2, '0')}-${String(daysInMonth).padStart(2, '0')}`

    interface ResidentBillingServiceItem {
      id: string
      name: string
      category: string
      description: string
      quantity: string | number
      price: number
      total: number
      monthlyPrice?: number | undefined
      type: string
      isEditable: boolean
      date?: string | Date | undefined
      formattedDate?: string | undefined
      nurseName?: string | null | undefined
    }

    // Check move-in date for proration
    let isProrated = false
    let billableDays = daysInMonth
    let periodStartStr = monthStartStr

    if (resident.moveInDate) {
      const moveIn = new Date(resident.moveInDate)
      const moveInYear = moveIn.getFullYear()
      const moveInMonth = moveIn.getMonth() + 1
      const moveInDay = moveIn.getDate()

      if (moveInYear === targetYear && moveInMonth === targetMonth) {
        billableDays = daysInMonth - moveInDay + 1
        if (billableDays < daysInMonth && billableDays > 0) {
          isProrated = true
          periodStartStr = `${targetYear}-${String(targetMonth).padStart(2, '0')}-${String(moveInDay).padStart(2, '0')}`
        }
      } else if (moveIn > new Date(targetYear, targetMonth - 1, daysInMonth)) {
        // Resident moves in future month
        billableDays = 0
      }
    }

    const unitNumber = resident.unit?.unit_number || 'Unit'
    const propertyName = resident.property?.property_name || ''

    const services: ResidentBillingServiceItem[] = []

    // 1. Care Packages (Advance & Refund / Credit Reconciliation)
    const monthSubscriptions = await PackageSubscription.findAll({
      where: {
        residentId: resident.id,
        isDeleted: false,
        startDate: { [Op.lte]: monthEndStr },
        [Op.or]: [{ endDate: null }, { endDate: { [Op.gte]: monthStartStr } }],
      },
      include: [{ model: Package, as: 'carePackage' }],
      order: [
        ['startDate', 'ASC'],
        ['createdAt', 'ASC'],
      ],
    })

    let activeDisplayPkg: Package | null = null

    if (monthSubscriptions.length > 0 && billableDays > 0) {
      for (const sub of monthSubscriptions) {
        const carePkg = sub.carePackage
        if (!carePkg) continue

        const pkgMonthlyPrice = Number(carePkg.packageCost || sub.totalCost || 0)
        const dailyPkgRate = Math.round((pkgMonthlyPrice / daysInMonth) * 100) / 100

        const rawSubStartStr = sub.startDate ? new Date(sub.startDate).toISOString().slice(0, 10) : monthStartStr
        const effStartStr = rawSubStartStr > periodStartStr ? rawSubStartStr : periodStartStr

        const isActive = sub.status === SubscriptionStatus.ACTIVE && !sub.endDate
        if (isActive) {
          activeDisplayPkg = carePkg
          const activeDays = Math.max(
            0,
            Math.round((new Date(monthEndStr).getTime() - new Date(effStartStr).getTime()) / (1000 * 60 * 60 * 24)) + 1,
          )
          const isSubProrated = activeDays < daysInMonth

          if (isSubProrated) {
            const proratedPkgTotal = Math.round(activeDays * dailyPkgRate * 100) / 100
            services.push({
              id: `package-advance-${sub.id}`,
              name: `Care Package (${carePkg.packageName})`,
              category: 'Advance',
              description: `${carePkg.packageName} - Prorated (${effStartStr} to ${monthEndStr})`,
              quantity: `${activeDays} Days`,
              price: dailyPkgRate,
              total: proratedPkgTotal,
              monthlyPrice: pkgMonthlyPrice,
              type: 'PACKAGE',
              isEditable: false,
              date: effStartStr,
            })
          } else {
            services.push({
              id: `package-advance-${sub.id}`,
              name: `Care Package (${carePkg.packageName})`,
              category: 'Advance',
              description: `${carePkg.packageName} (${monthStartStr} to ${monthEndStr})`,
              quantity: '1 month',
              price: pkgMonthlyPrice,
              total: pkgMonthlyPrice,
              monthlyPrice: pkgMonthlyPrice,
              type: 'PACKAGE',
              isEditable: false,
              date: monthStartStr,
            })
          }
        } else {
          // Inactive / Changed / Stopped subscription in this month
          if (!activeDisplayPkg) {
            activeDisplayPkg = carePkg
          }
          const rawSubEndStr = sub.endDate
            ? new Date(sub.endDate).toISOString().slice(0, 10)
            : sub.updatedAt
              ? new Date(sub.updatedAt).toISOString().slice(0, 10)
              : monthEndStr
          const effEndStr = rawSubEndStr < monthEndStr ? rawSubEndStr : monthEndStr

          // Scheduled advance days for this package in the month
          const scheduledBilledDays = Math.max(
            0,
            Math.round((new Date(monthEndStr).getTime() - new Date(effStartStr).getTime()) / (1000 * 60 * 60 * 24)) + 1,
          )
          const scheduledTotal = Math.round(scheduledBilledDays * dailyPkgRate * 100) / 100

          services.push({
            id: `package-advance-${sub.id}`,
            name: `Care Package (${carePkg.packageName})`,
            category: 'Advance',
            description:
              scheduledBilledDays < daysInMonth
                ? `${carePkg.packageName} - Prorated (${effStartStr} to ${monthEndStr})`
                : `${carePkg.packageName} (${monthStartStr} to ${monthEndStr})`,
            quantity: scheduledBilledDays < daysInMonth ? `${scheduledBilledDays} Days` : '1 month',
            price: dailyPkgRate,
            total: scheduledTotal,
            monthlyPrice: pkgMonthlyPrice,
            type: 'PACKAGE',
            isEditable: false,
            date: effStartStr,
          })

          // Actual days utilized
          const daysUtilized = Math.max(
            1,
            Math.round((new Date(effEndStr).getTime() - new Date(effStartStr).getTime()) / (1000 * 60 * 60 * 24)) + 1,
          )
          const unusedDays = Math.max(0, scheduledBilledDays - daysUtilized)

          if (unusedDays > 0) {
            const unusedStartDate = new Date(effEndStr)
            unusedStartDate.setDate(unusedStartDate.getDate() + 1)
            const unusedStartStr = unusedStartDate.toISOString().slice(0, 10)
            const refundAmt = Math.round(unusedDays * dailyPkgRate * 100) / 100

            services.push({
              id: `package-refund-${sub.id}`,
              name: `Refund: Care Package (${carePkg.packageName})`,
              category: 'Refund',
              description: `Credit for ${unusedDays} unused day(s) (${unusedStartStr} to ${monthEndStr})`,
              quantity: `${unusedDays} Days`,
              price: dailyPkgRate,
              total: -refundAmt,
              monthlyPrice: pkgMonthlyPrice,
              type: 'REFUND',
              isEditable: false,
              date: unusedStartStr,
            })
          }
        }
      }
    } else if (resident.carePackage && billableDays > 0) {
      // Fallback if no subscriptions exist in package_subscriptions table
      const carePkg = resident.carePackage
      activeDisplayPkg = carePkg
      const pkgMonthlyPrice = Number(carePkg.packageCost) || 0
      if (isProrated) {
        const dailyPkgRate = Math.round((pkgMonthlyPrice / daysInMonth) * 100) / 100
        const proratedPkgTotal = Math.round(billableDays * dailyPkgRate * 100) / 100
        services.push({
          id: `package-${carePkg.id}`,
          name: `Care Package (${carePkg.packageName})`,
          category: 'Advance',
          description: `${carePkg.packageName} - Prorated (${periodStartStr} to ${monthEndStr})`,
          quantity: `${billableDays} Days`,
          price: dailyPkgRate,
          total: proratedPkgTotal,
          monthlyPrice: pkgMonthlyPrice,
          type: 'PACKAGE',
          isEditable: false,
          date: periodStartStr,
        })
      } else {
        services.push({
          id: `package-${carePkg.id}`,
          name: `Care Package (${carePkg.packageName})`,
          category: 'Advance',
          description: `${carePkg.packageName} (${monthStartStr} to ${monthEndStr})`,
          quantity: '1 month',
          price: pkgMonthlyPrice,
          total: pkgMonthlyPrice,
          monthlyPrice: pkgMonthlyPrice,
          type: 'PACKAGE',
          isEditable: false,
          date: monthStartStr,
        })
      }
    }

    // 2. Additional Tasks Done (exclusive of subscribed package) / Add-ons
    const monthStartDate = new Date(targetYear, targetMonth - 1, 1, 0, 0, 0, 0)
    const monthEndDate = new Date(targetYear, targetMonth, 0, 23, 59, 59, 999)

    const additionalCharges = await AdditionalTaskCharge.findAll({
      where: {
        residentId: resident.id,
        isDeleted: false,
        [Op.or]: [
          {
            completedAt: {
              [Op.between]: [monthStartDate, monthEndDate],
            },
          },
          {
            createdAt: {
              [Op.between]: [monthStartDate, monthEndDate],
            },
          },
        ],
      } as WhereOptions,
      include: [
        { model: CareTask, as: 'feature' },
        {
          model: User,
          as: 'nurse',
          attributes: ['id', 'username'],
          include: [
            {
              model: UserDetail,
              as: 'profile',
              attributes: ['firstName', 'lastName'],
              required: false,
            },
          ],
          required: false,
        },
      ],
      order: [['completedAt', 'DESC']],
    })

    // Group identical additional tasks by (featureId or taskName) + unitPrice
    interface GroupedAddon {
      id: string
      name: string
      category: string
      description: string
      quantity: number
      price: number
      total: number
      type: string
      isEditable: boolean
      date: string
      formattedDate: string
      nurseName: string | null
      nurseNames: Set<string>
      count: number
    }

    const groupedAddons = new Map<string, GroupedAddon>()

    for (const charge of additionalCharges) {
      const chargeDate = charge.completedAt ? new Date(charge.completedAt) : new Date(charge.createdAt)
      const chargeDateStr = chargeDate.toISOString().slice(0, 10)
      const formattedDate = chargeDate.toLocaleString('en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
      const nurseObj = charge.nurse as (User & { profile?: UserDetail }) | undefined
      const nurseName = nurseObj?.profile?.firstName
        ? `${nurseObj.profile.firstName} ${nurseObj.profile.lastName || ''}`.trim()
        : nurseObj?.username || null

      const unitPrice =
        charge.unitPrice != null && Number(charge.unitPrice) > 0 ? Number(charge.unitPrice) : Number(charge.price)
      const chargeTotal = Number(charge.price) || unitPrice
      const qty = unitPrice > 0 ? Math.round(chargeTotal / unitPrice) || 1 : 1
      const taskName = charge.taskName || charge.feature?.careTaskName || 'Care Task Session'

      const groupKey = charge.featureId
        ? `feature_${charge.featureId}_${unitPrice}`
        : `name_${taskName.trim().toLowerCase()}_${unitPrice}`

      if (!groupedAddons.has(groupKey)) {
        const nurseSet = new Set<string>()
        if (nurseName) nurseSet.add(nurseName)

        groupedAddons.set(groupKey, {
          id: `task-charge-${charge.id}`,
          name: taskName,
          category: 'Add-on',
          description: charge.description || `Additional Care Task (${taskName})`,
          quantity: qty,
          price: unitPrice,
          total: chargeTotal,
          type: 'ADDITIONAL_TASK',
          isEditable: false,
          date: chargeDateStr,
          formattedDate,
          nurseName,
          nurseNames: nurseSet,
          count: 1,
        })
      } else {
        const existing = groupedAddons.get(groupKey)!
        existing.quantity += qty
        existing.total += chargeTotal
        existing.count += 1
        if (nurseName) {
          existing.nurseNames.add(nurseName)
          existing.nurseName = Array.from(existing.nurseNames).join(', ')
        }
      }
    }

    for (const addon of groupedAddons.values()) {
      services.push({
        id: addon.id,
        name: addon.name,
        category: addon.category,
        description: addon.description,
        quantity: addon.quantity,
        price: addon.price,
        total: Math.round(addon.total * 100) / 100,
        type: addon.type,
        isEditable: addon.isEditable,
        date: addon.date,
        formattedDate: addon.formattedDate,
        nurseName: addon.nurseName,
      })
    }

    // 3. Inventory Stock Issues (Consumables / Items Assigned to Resident)
    const inventoryIssues = await InventoryStockTransaction.findAll({
      where: {
        residentId: resident.id,
        transactionType: 'issue',
        date: {
          [Op.between]: [monthStartStr, monthEndStr],
        },
      },
      include: [{ model: InventoryStockTransactionLine, as: 'lines' }],
      order: [['date', 'DESC']],
    })

    for (const tx of inventoryIssues) {
      const lines = (tx as unknown as { lines?: InventoryStockTransactionLine[] }).lines || []
      const txDateStr = tx.date ? new Date(tx.date).toISOString().slice(0, 10) : monthStartStr
      const formattedDate = tx.date
        ? new Date(tx.date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
        : txDateStr

      for (const line of lines) {
        const packQty = Number(line.packQuantity) && Number(line.packQuantity) > 0 ? Number(line.packQuantity) : 1
        const baseUnitPrice = Math.round((Number(line.mrpPrice) / packQty) * 100) / 100
        const lineTotal = Math.round((Number(line.quantity) / packQty) * Number(line.mrpPrice) * 100) / 100
        const unitLabel = line.packUnit ? ` ${line.packUnit}` : ''

        services.push({
          id: `inventory-issue-${line.id}`,
          name: line.itemName || 'Inventory Item',
          category: 'Inventory',
          description: `Assigned Item (${line.itemName}) · Batch: ${line.batchNumber || 'N/A'} · Tx: ${tx.transactionNumber}`,
          quantity: `${line.quantity}${unitLabel}`,
          price: baseUnitPrice,
          total: lineTotal,
          type: 'INVENTORY_ISSUE',
          isEditable: false,
          date: txDateStr,
          formattedDate,
        })
      }
    }

    // 4. Property petty cash spends tied to this resident: billed at the price entered for them, else at cost.
    // The entry's date is a calendar day stored as UTC midnight.
    const pettyCashSpends = await PettyCash.findAll({
      where: {
        residentId: resident.id,
        type: PettyCashType.DEDUCT,
        isDeleted: false,
        date: { [Op.between]: [new Date(`${monthStartStr}T00:00:00.000Z`), new Date(`${monthEndStr}T23:59:59.999Z`)] },
      },
      order: [['date', 'DESC']],
    })

    for (const entry of pettyCashSpends) {
      const entryDateStr = new Date(entry.date).toISOString().slice(0, 10)
      const price = Math.round(Number(entry.priceToResident ?? entry.amount) * 100) / 100
      services.push({
        id: `petty-cash-${entry.id}`,
        name: `Petty Cash – ${entry.category}`,
        category: 'Petty Cash',
        description: entry.description,
        quantity: 1,
        price,
        total: price,
        type: 'PETTY_CASH',
        isEditable: false,
        date: entryDateStr,
        formattedDate: new Date(entry.date).toLocaleDateString('en-IN', {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          timeZone: 'UTC',
        }),
      })
    }

    const refundTotal = services
      .filter((s) => s.category === 'Refund' || s.type === 'REFUND' || (Number(s.total) || 0) < 0)
      .reduce((sum, s) => sum + Math.abs(Number(s.total) || 0), 0)

    const grossTotal = services
      .filter((s) => (Number(s.total) || 0) > 0)
      .reduce((sum, s) => sum + (Number(s.total) || 0), 0)

    const subtotal = Math.max(0, grossTotal - refundTotal)

    res.status(200).json({
      success: true,
      message: 'Billing data fetched successfully',
      data: {
        resident: {
          id: resident.id,
          firstName: resident.firstName,
          lastName: resident.lastName,
          fullName: `${resident.firstName} ${resident.lastName || ''}`.trim(),
          residentType: resident.residentType,
          status: resident.status,
          unitNumber,
          unitId: resident.unitId,
          propertyName,
          moveInDate: resident.moveInDate,
          package: activeDisplayPkg
            ? { id: activeDisplayPkg.id, name: activeDisplayPkg.packageName, price: activeDisplayPkg.packageCost }
            : null,
        },
        billingMode: 'MONTHLY',
        invoice: {
          admissionDate: resident.moveInDate ? new Date(resident.moveInDate).toISOString().slice(0, 10) : null,
          startDate: monthStartStr,
          endDate: monthEndStr,
          periodStartDate: periodStartStr,
          periodEndDate: monthEndStr,
          billableDays,
          daysInMonth,
          isProrated,
          services,
          additionalTasksCount: additionalCharges.length,
          additionalTasksTotal: additionalCharges.reduce((s, c) => s + (Number(c.price) || 0), 0),
          inventoryItemsCount: services.filter((s) => s.category === 'Inventory').length,
          inventoryItemsTotal: services
            .filter((s) => s.category === 'Inventory')
            .reduce((s, c) => s + (Number(c.total) || 0), 0),
          grossTotal: Math.round(grossTotal * 100) / 100,
          refundTotal: Math.round(refundTotal * 100) / 100,
          subtotal: Math.round(subtotal * 100) / 100,
          total: Math.round(subtotal * 100) / 100,
          currency: 'INR',
        },
      },
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Error fetching billing data'
    res.status(500).json({ success: false, message })
  }
}

// ── Clinical Chart ────────────────────────────────────────────────────────────

/**
 * GET /residents/:residentId/clinical
 * Allergies, vitals, medications, insulin and completed doctor notes for a resident.
 */
/**
 * The family member a clinical request is about (`?familyMemberId=`), checked against the household.
 * Returns null for the resident themselves, or undefined after sending a 404.
 */
async function resolveFamilyMember(res: Response, residentId: string): Promise<string | null | undefined> {
  const familyMemberId = familyMemberOf(res)
  if (!familyMemberId) return null
  const member = await ResidentFamilyMember.findOne({
    where: { id: familyMemberId, residentId, isDeleted: false },
    attributes: ['id', 'isResiding'],
  })
  if (!member) {
    res.status(404).json({ success: false, message: 'Family member not found in this household' })
    return undefined
  }
  return familyMemberId
}

export async function getResidentClinicalData(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const residentId = String(req.params.residentId || '').trim()
    const resident = await Resident.findOne({ where: { id: residentId, isDeleted: false }, attributes: ['id'] })
    if (!resident) {
      res.status(404).json({ success: false, message: 'Resident not found' })
      return
    }

    const familyMemberId = await resolveFamilyMember(res, residentId)
    if (familyMemberId === undefined) return

    const data = await getResidentClinicalChart(residentId, familyMemberId)
    res.status(200).json({ success: true, message: 'Resident clinical chart fetched successfully', data })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to fetch resident clinical chart'
    res.status(500).json({ success: false, message })
  }
}

/**
 * POST /residents/:residentId/condition
 * Body: condition (CRITICAL | STABLE | RECOVERING | GOOD), note (optional)
 */
export async function updateResidentCondition(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const residentId = String(req.params.residentId || '').trim()
    const resident = await Resident.findOne({
      where: { id: residentId, isDeleted: false },
      attributes: ['id', 'locId'],
    })
    if (!resident) {
      res.status(404).json({ success: false, message: 'Resident not found' })
      return
    }
    if (!resident.locId) {
      res.status(400).json({ success: false, message: 'Resident is not assigned to a location' })
      return
    }

    const familyMemberId = await resolveFamilyMember(res, residentId)
    if (familyMemberId === undefined) return

    const input = req.body as UpdateResidentConditionInput
    const createdBy = req.user?.id ?? null

    await ResidentConditionLog.create({
      residentId,
      familyMemberId,
      locationId: resident.locId,
      condition: input.condition,
      note: input.note?.trim() || null,
      isDeleted: false,
      createdBy,
      updatedBy: createdBy,
    })

    const data = await getResidentCurrentCondition(residentId, familyMemberId)
    res.status(201).json({ success: true, message: 'Resident condition updated successfully', data })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to update resident condition'
    res.status(500).json({ success: false, message })
  }
}

/**
 * GET /residents/:residentId/lab-reports
 */
export async function getResidentLabReports(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const residentId = String(req.params.residentId || '').trim()
    const resident = await Resident.findOne({ where: { id: residentId, isDeleted: false }, attributes: ['id'] })
    if (!resident) {
      res.status(404).json({ success: false, message: 'Resident not found' })
      return
    }

    const familyMemberId = await resolveFamilyMember(res, residentId)
    if (familyMemberId === undefined) return

    const data = await listResidentLabReportsForResident(residentId, familyMemberId)
    res.status(200).json({ success: true, message: 'Lab reports fetched successfully', data })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to fetch lab reports'
    res.status(500).json({ success: false, message })
  }
}

/**
 * GET /residents/:residentId/documents
 */
export async function getResidentDocuments(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const residentId = String(req.params.residentId || '').trim()
    const resident = await Resident.findOne({ where: { id: residentId, isDeleted: false }, attributes: ['id'] })
    if (!resident) {
      res.status(404).json({ success: false, message: 'Resident not found' })
      return
    }

    const familyMemberId = await resolveFamilyMember(res, residentId)
    if (familyMemberId === undefined) return

    const data = await listResidentDocumentsForResident(residentId, familyMemberId)
    res.status(200).json({ success: true, message: 'Resident documents fetched successfully', data })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to fetch resident documents'
    res.status(500).json({ success: false, message })
  }
}

/**
 * GET /residents/:residentId/assets
 * Assets assigned directly to the resident (active and returned).
 */
export async function getResidentAssets(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const residentId = String(req.params.residentId || '').trim()
    const resident = await Resident.findOne({ where: { id: residentId, isDeleted: false }, attributes: ['id'] })
    if (!resident) {
      res.status(404).json({ success: false, message: 'Resident not found' })
      return
    }

    const data = await listResidentAssets(residentId)
    res.status(200).json({ success: true, message: 'Resident assets fetched successfully', data })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to fetch resident assets'
    res.status(500).json({ success: false, message })
  }
}

/**
 * POST /residents/:residentId/documents
 * Multipart: file (required), name (required), note (optional)
 */
export async function createResidentDocument(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const residentId = String(req.params.residentId || '').trim()
    const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined
    const file = files?.file?.[0]
    if (!file) {
      res.status(400).json({ success: false, message: 'Document file is required' })
      return
    }

    const resident = await Resident.findOne({
      where: { id: residentId, isDeleted: false },
      attributes: ['id', 'locId'],
    })
    if (!resident) {
      res.status(404).json({ success: false, message: 'Resident not found' })
      return
    }
    if (!resident.locId) {
      res.status(400).json({ success: false, message: 'Resident is not assigned to a location' })
      return
    }

    const familyMemberId = await resolveFamilyMember(res, residentId)
    if (familyMemberId === undefined) return

    const input = req.body as CreateResidentDocumentInput
    const createdBy = req.user?.id ?? null
    const uploaded = await uploadFileToS3(file, 'resident-documents')

    const document = await ResidentDocument.create({
      residentId,
      familyMemberId,
      locationId: resident.locId,
      name: input.name.trim(),
      fileUrl: uploaded.location,
      fileName: file.originalname || null,
      mimeType: file.mimetype || null,
      note: input.note?.trim() || null,
      isActive: true,
      isDeleted: false,
      createdBy,
      updatedBy: createdBy,
    })

    res.status(201).json({
      success: true,
      message: 'Document uploaded successfully',
      data: formatResidentDocument(document),
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to upload document'
    res.status(500).json({ success: false, message })
  }
}

/**
 * GET /residents/:residentId/timeline?startDate&endDate&page&limit&type&types
 * Allergies, vitals, medications, insulin, lab reports, doctor visits, care tasks, condition changes, incidents and fluid balance merged newest first.
 */
export async function getResidentTimelineData(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const residentId = String(req.params.residentId || '').trim()
    const resident = await Resident.findOne({ where: { id: residentId, isDeleted: false }, attributes: ['id'] })
    if (!resident) {
      res.status(404).json({ success: false, message: 'Resident not found' })
      return
    }

    const familyMemberId = await resolveFamilyMember(res, residentId)
    if (familyMemberId === undefined) return

    const data = await getResidentTimeline(residentId, req.query as unknown as ResidentTimelineQuery, familyMemberId)
    res.status(200).json({ success: true, message: 'Resident timeline fetched successfully', data })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to fetch resident timeline'
    res.status(500).json({ success: false, message })
  }
}

// ── Care Team ─────────────────────────────────────────────────────────────────

/** A care team member as the resident list shows them. */
interface CareTeamSummary {
  id: string
  userId: string
  role: CareTeamRole
  name: string
  photoUrl: string | null
}

/**
 * Active care teams of these households, keyed by clinical subject (resident id, or
 * `residentId:familyMemberId`), in one query.
 */
async function getCareTeamsBySubject(residentIds: string[]): Promise<Map<string, CareTeamSummary[]>> {
  const bySubject = new Map<string, CareTeamSummary[]>()
  if (residentIds.length === 0) return bySubject
  const rows = (await ResidentCareTeam.findAll({
    where: { residentId: residentIds, isActive: true, isDeleted: false },
    attributes: ['id', 'residentId', 'familyMemberId', 'userId', 'role'],
    include: [
      {
        model: User,
        as: 'user',
        attributes: ['id', 'username'],
        where: { isDeleted: false },
        include: [
          { model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName', 'photoUrl'], required: false },
        ],
      },
    ],
    order: [['createdAt', 'ASC']],
  })) as Array<ResidentCareTeam & { user?: User & { profile?: UserDetail | null } }>
  for (const row of rows) {
    const key = subjectKey(row.residentId, row.familyMemberId)
    const profile = row.user?.profile
    const name = `${profile?.firstName || ''} ${profile?.lastName || ''}`.trim() || row.user?.username || 'Staff'
    if (!bySubject.has(key)) bySubject.set(key, [])
    bySubject
      .get(key)!
      .push({ id: row.id, userId: row.userId, role: row.role, name, photoUrl: profile?.photoUrl ?? null })
  }
  return bySubject
}

/**
 * Who may change a resident's care team: Super Admins, and anyone who can update the resident's
 * Medical tab or the roster at the resident's property (the roster's "Manage residents" edits the
 * same rows). Sends 403 and returns false otherwise.
 */
async function canEditCareTeam(req: AuthenticatedRequest, res: Response, locId: string): Promise<boolean> {
  const perms = await getPermissionSet(req.user?.id ?? '', locId)
  if (perms.can('RESIDENT.MEDICAL', 'update') || perms.can('ROSTER', 'update')) return true
  res.status(403).json({ success: false, message: 'You do not have access to change this care team.' })
  return false
}

/**
 * GET /residents/:residentId/care-team/candidates
 * Staff of the resident's property who can join the care team: nurses, caregivers and in-house
 * doctors (visiting doctors have no fixed residents), the same people the roster's
 * "Manage residents" accepts.
 */
export async function getCareTeamCandidates(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const residentId = String(req.params.residentId)
    const resident = await Resident.findOne({
      where: { id: residentId, isDeleted: false },
      attributes: ['id', 'locId'],
    })
    if (!resident) {
      res.status(404).json({ success: false, message: 'Resident not found' })
      return
    }

    const rows = (await UserLocation.findAll({
      where: { locId: resident.locId, isActive: true, isDeleted: false },
      include: [
        { model: Role, as: 'role', attributes: ['code'], where: { code: ['NURSE', 'CAREGIVER', 'DOCTOR'] } },
        { model: JobCategory, as: 'jobCategory', attributes: ['code', 'name'], required: false },
        {
          model: User,
          as: 'user',
          attributes: ['id', 'username'],
          where: { isActive: true, isDeleted: false },
          include: [
            {
              model: UserDetail,
              as: 'profile',
              attributes: ['firstName', 'lastName', 'photoUrl', 'employeeCode'],
              required: false,
            },
          ],
        },
      ],
    })) as Array<
      UserLocation & {
        role?: Role
        jobCategory?: JobCategory | null
        user?: User & { profile?: UserDetail | null }
      }
    >

    // One entry per person, with the same role order as resolveResidentCareRole.
    const RANK: Record<string, number> = { NURSE: 0, CAREGIVER: 1, DOCTOR: 2 }
    const byUser = new Map<
      string,
      { userId: string; role: CareTeamRole; name: string; photoUrl: string | null; employeeCode: string | null }
    >()
    for (const ul of rows) {
      const code = ul.role?.code as CareTeamRole | undefined
      if (!code || !ul.user) continue
      if (code === 'DOCTOR' && !isInhouseCategory(ul.jobCategory)) continue
      const prev = byUser.get(ul.userId)
      if (prev && RANK[prev.role]! <= RANK[code]!) continue
      const profile = ul.user.profile
      const name = `${profile?.firstName || ''} ${profile?.lastName || ''}`.trim() || ul.user.username || 'Staff'
      byUser.set(ul.userId, {
        userId: ul.userId,
        role: code,
        name,
        photoUrl: profile?.photoUrl ?? null,
        employeeCode: profile?.employeeCode ?? null,
      })
    }
    const data = [...byUser.values()].sort((a, b) => a.name.localeCompare(b.name))
    res.status(200).json({ success: true, data })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    res.status(500).json({ success: false, message })
  }
}

/**
 * GET /residents/:residentId/care-team
 * Returns the care team (doctors + nurses) assigned to a resident.
 */
export async function getResidentCareTeam(req: Request, res: Response): Promise<void> {
  try {
    const residentId = String(req.params.residentId)
    const familyMemberId = await resolveFamilyMember(res, residentId)
    if (familyMemberId === undefined) return

    const careTeam = await ResidentCareTeam.findAll({
      where: { residentId, familyMemberId, isDeleted: false },
      include: [
        {
          model: User,
          as: 'user',
          include: [
            { model: UserDetail, as: 'profile' },
            {
              model: UserLocation,
              as: 'userLocations',
              include: [{ model: Role, as: 'role' }],
            },
          ],
        },
      ],
      order: [['createdAt', 'ASC']],
    })

    res.status(200).json({ success: true, data: careTeam })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    res.status(500).json({ success: false, message })
  }
}

/**
 * POST /residents/:residentId/care-team
 * Assign a Doctor, Nurse or Caregiver to a resident's care team.
 * Body: { userId, role: 'DOCTOR' | 'NURSE' | 'CAREGIVER', locId, note? }
 */
export async function assignCareTeamMember(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const { residentId } = req.params
    const { userId, role, note } = req.body
    const operatingUserId = req.user?.id || null

    if (!userId || !role) {
      res.status(400).json({ success: false, message: 'userId and role are required' })
      return
    }

    const upperRole = (role as string).toUpperCase()
    if (!['DOCTOR', 'NURSE', 'CAREGIVER'].includes(upperRole)) {
      res.status(400).json({ success: false, message: 'role must be DOCTOR, NURSE or CAREGIVER' })
      return
    }

    const resident = await Resident.findByPk(residentId as string)
    if (!resident || resident.isDeleted) {
      res.status(404).json({ success: false, message: 'Resident not found' })
      return
    }
    // The care team belongs to the resident's own property.
    const locId = resident.locId
    if (!(await canEditCareTeam(req, res, locId))) return

    const familyMemberId = await resolveFamilyMember(res, residentId as string)
    if (familyMemberId === undefined) return

    // The person getting the care team must live in the flat: the resident, or the family member.
    const livesHere = familyMemberId
      ? (await ResidentFamilyMember.findByPk(familyMemberId, { attributes: ['isResiding'] }))?.isResiding !== false
      : resident.isResiding
    if (!livesHere) {
      res.status(400).json({ success: false, message: 'Cannot assign care team to a non-residing resident' })
      return
    }

    const user = await User.findOne({ where: { id: userId as string, isDeleted: false }, attributes: ['id'] })
    if (!user) {
      res.status(404).json({ success: false, message: 'User not found' })
      return
    }

    // Same rule as the roster's "Manage residents": a nurse, caregiver or in-house doctor of this property.
    const careRole = await resolveResidentCareRole(userId as string, locId)
    if (careRole !== upperRole) {
      res.status(400).json({
        success: false,
        message: careRole
          ? `Selected user is a ${careRole.toLowerCase()} at this property, not a ${upperRole.toLowerCase()}`
          : 'Only nurses, caregivers and in-house doctors of this property can be on the care team',
      })
      return
    }

    // Soft-delete any existing assignment for this user + resident
    await ResidentCareTeam.update(
      { isDeleted: true, updatedBy: operatingUserId },
      { where: { residentId: residentId as string, familyMemberId, userId: userId as string, isDeleted: false } },
    )

    const assignment = await ResidentCareTeam.create({
      residentId: residentId as string,
      familyMemberId,
      userId: userId as string,
      role: upperRole as CareTeamRole,
      locId,
      note: (note as string | undefined)?.trim() || null,
      isActive: true,
      isDeleted: false,
      createdBy: operatingUserId,
      updatedBy: operatingUserId,
    })

    const created = await ResidentCareTeam.findByPk(assignment.id, {
      include: [
        {
          model: User,
          as: 'user',
          include: [
            { model: UserDetail, as: 'profile' },
            {
              model: UserLocation,
              as: 'userLocations',
              include: [{ model: Role, as: 'role' }],
            },
          ],
        },
      ],
    })

    res.status(201).json({
      success: true,
      message: `${upperRole === 'DOCTOR' ? 'Doctor' : upperRole === 'NURSE' ? 'Nurse' : 'Caregiver'} assigned to care team successfully`,
      data: created,
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    res.status(500).json({ success: false, message })
  }
}

/**
 * DELETE /residents/:residentId/care-team/:memberId
 * Remove a care team member from a resident.
 */
export async function removeCareTeamMember(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const { residentId, memberId } = req.params
    const operatingUserId = req.user?.id || null
    const familyMemberId = await resolveFamilyMember(res, String(residentId))
    if (familyMemberId === undefined) return

    const record = await ResidentCareTeam.findOne({
      where: { id: memberId, residentId, familyMemberId, isDeleted: false },
    })

    if (!record) {
      res.status(404).json({ success: false, message: 'Care team member not found' })
      return
    }
    if (!(await canEditCareTeam(req, res, record.locId))) return

    await record.update({ isDeleted: true, isActive: false, updatedBy: operatingUserId })

    res.status(200).json({ success: true, message: 'Care team member removed successfully' })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    res.status(500).json({ success: false, message })
  }
}
