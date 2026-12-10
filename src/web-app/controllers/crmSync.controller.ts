import type { Request, Response } from 'express'
import { Op } from 'sequelize'
import { Department, Property, Role, User, UserDetail, UserLocation } from '../../models/index.js'
import {
  ensureCrmDepartmentAndJobCategories,
  getInternalSyncApiKey,
  mapCrmRoleToJobCategoryCode,
} from '../../services/crmIntegration.service.js'

function isValidSyncKey(req: Request): boolean {
  const key = req.headers['x-sync-key']
  return typeof key === 'string' && key === getInternalSyncApiKey()
}

function splitFullName(fullName?: string | null): { firstName: string; lastName: string | null } {
  const cleaned = (fullName || '').trim()
  if (!cleaned) return { firstName: 'CRM', lastName: 'User' }
  const parts = cleaned.split(/\s+/)
  const firstName = parts[0] || 'CRM'
  const lastName = parts.length > 1 ? parts.slice(1).join(' ') : null
  return { firstName, lastName }
}

function normalizeGender(raw?: string | null): 'MALE' | 'FEMALE' | 'OTHER' | null {
  if (!raw) return null
  const upper = raw.trim().toUpperCase()
  if (upper === 'MALE' || upper === 'FEMALE' || upper === 'OTHER') return upper
  return null
}

async function generateCrmEmpCode(): Promise<string> {
  const todayStr = (new Date().toISOString().split('T')[0] as string).replace(/-/g, '')
  let count = await UserDetail.count()
  let candidate = `CRM-${todayStr}-${String(count + 1).padStart(4, '0')}`
  let exists = await UserDetail.findOne({ where: { employeeCode: candidate } })
  while (exists) {
    count++
    candidate = `CRM-${todayStr}-${String(count + 1).padStart(4, '0')}`
    exists = await UserDetail.findOne({ where: { employeeCode: candidate } })
  }
  return candidate
}

/**
 * POST /api/v1/auth/internal/sync-from-crm
 * Upserts a CRM user into Active `users`, `user_details`, and `user_locations` (CRM_USER role).
 */
export async function syncFromCrm(req: Request, res: Response): Promise<void> {
  if (!isValidSyncKey(req)) {
    res.status(403).json({ success: false, message: 'Forbidden: invalid sync key' })
    return
  }

  try {
    const {
      activeUserId,
      email,
      fullName,
      phoneNumber,
      passwordHash,
      role,
      reportingToId,
      isActive = true,
      isDeleted = false,
      gender,
      address,
      dateOfBirth,
      profilePicture,
    } = req.body as {
      crmUserId?: string
      activeUserId?: string | null
      email?: string
      fullName?: string
      phoneNumber?: string | null
      passwordHash?: string | null
      role?: string
      reportingToId?: string | null
      reportingToActiveUserId?: string | null
      isActive?: boolean
      isDeleted?: boolean
      gender?: string | null
      address?: string | null
      dateOfBirth?: string | null
      profilePicture?: string | null
    }

    const trimmedEmail = (email || '').trim().toLowerCase()
    if (!trimmedEmail && !activeUserId) {
      res.status(400).json({ success: false, message: 'email or activeUserId is required' })
      return
    }

    let user: User | null = null
    if (activeUserId) {
      user = await User.findByPk(activeUserId)
    }
    if (!user && trimmedEmail) {
      user = await User.findOne({
        where: {
          [Op.or]: [{ email: trimmedEmail }, { username: trimmedEmail }],
        },
      })
    }

    const { firstName, lastName } = splitFullName(fullName)
    const normalizedStatus = isActive && !isDeleted ? 'ACTIVE' : 'INACTIVE'

    if (user) {
      if (user.sourceSystem === 'ACTIVE') {
        // Never overwrite Active-native profile fields or password when linking a CRM account
        await user.update({
          isCrmUser: true,
          crmRole: role || user.crmRole || null,
          ...(reportingToId !== undefined ? { crmReportingToId: reportingToId || null } : {}),
        })
      } else {
        await user.update({
          email: trimmedEmail || user.email,
          username: user.username || trimmedEmail,
          phone: phoneNumber ?? user.phone,
          ...(passwordHash ? { passwordHash } : {}),
          status: normalizedStatus,
          isActive: Boolean(isActive),
          isDeleted: Boolean(isDeleted),
          isCrmUser: true,
          crmRole: role || user.crmRole || null,
          ...(reportingToId !== undefined ? { crmReportingToId: reportingToId || null } : {}),
        })

        const existingDetail = await UserDetail.findOne({ where: { userId: user.id } })
        if (existingDetail) {
          await existingDetail.update({
            firstName,
            lastName,
            phone: phoneNumber ?? existingDetail.phone,
            ...(gender ? { gender: normalizeGender(gender) } : {}),
            ...(address !== undefined ? { address: address || null } : {}),
            ...(dateOfBirth ? { dateOfBirth } : {}),
            ...(profilePicture ? { photoUrl: profilePicture } : {}),
          })
        } else {
          await UserDetail.create({
            userId: user.id,
            firstName,
            lastName,
            phone: phoneNumber || null,
            employeeCode: await generateCrmEmpCode(),
            dateOfJoining: new Date().toISOString().split('T')[0] ?? null,
            gender: normalizeGender(gender),
            address: address || null,
            dateOfBirth: dateOfBirth || null,
            photoUrl: profilePicture || null,
          })
        }
      }
    } else {
      const firstProperty = await Property.findOne({
        where: { isDeleted: false },
        order: [['createdAt', 'ASC']],
      })

      user = await User.create({
        username: trimmedEmail,
        email: trimmedEmail,
        phone: phoneNumber || null,
        passwordHash: passwordHash || null,
        defaultLocationId: firstProperty?.id || null,
        companyId: firstProperty?.companyId || null,
        status: normalizedStatus,
        isActive: Boolean(isActive),
        isDeleted: Boolean(isDeleted),
        isCrmUser: true,
        crmRole: role || null,
        crmReportingToId: reportingToId || null,
        sourceSystem: 'CRM',
      })

      await UserDetail.create({
        userId: user.id,
        firstName,
        lastName,
        phone: phoneNumber || null,
        employeeCode: await generateCrmEmpCode(),
        dateOfJoining: new Date().toISOString().split('T')[0] ?? null,
        gender: normalizeGender(gender),
        address: address || null,
        dateOfBirth: dateOfBirth || null,
        photoUrl: profilePicture || null,
      })
    }

    // Ensure CRM_USER role assignment + CRM department + matching job category exist
    const [crmUserRole] = await Role.findOrCreate({
      where: { code: 'CRM_USER' },
      defaults: {
        name: 'CRM User',
        code: 'CRM_USER',
        description: 'CRM user synced from Rely CRM',
        isSystem: true,
        isActive: true,
      },
    })

    const { department: crmDept, jobCategories: crmJobCats } = await ensureCrmDepartmentAndJobCategories()
    const targetJcCode = mapCrmRoleToJobCategoryCode(role)
    const matchedCrmJobCat = crmJobCats.find((jc) => jc.code === targetJcCode) || crmJobCats[0] || null

    const existingLocations = await UserLocation.findAll({
      where: { userId: user.id, isDeleted: false },
    })

    if (existingLocations.length === 0) {
      const firstProperty = await Property.findOne({
        where: { isDeleted: false },
        order: [['createdAt', 'ASC']],
      })
      if (firstProperty) {
        await UserLocation.create({
          userId: user.id,
          locId: firstProperty.id,
          companyId: firstProperty.companyId || null,
          roleId: crmUserRole.id,
          departmentId: crmDept.id,
          jobCategoryId: matchedCrmJobCat?.id || null,
          isActive: Boolean(isActive),
          isDeleted: Boolean(isDeleted),
        })
      }
    } else {
      for (const loc of existingLocations) {
        if (loc.roleId === crmUserRole.id) {
          await loc.update({
            departmentId: crmDept.id,
            jobCategoryId: matchedCrmJobCat?.id || loc.jobCategoryId,
            isActive: Boolean(isActive),
            isDeleted: Boolean(isDeleted),
          })
        }
      }
    }

    res.status(200).json({
      success: true,
      data: {
        activeUserId: user.id,
        email: user.email,
        username: user.username,
        isCrmUser: user.isCrmUser,
        crmRole: user.crmRole,
      },
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to sync CRM user'
    res.status(500).json({ success: false, message })
  }
}

/**
 * GET /api/v1/auth/internal/employees
 * Returns Active employees so CRM Onboard can display and onboard them.
 */
export async function listEmployeesForCrm(req: Request, res: Response): Promise<void> {
  if (!isValidSyncKey(req)) {
    res.status(403).json({ success: false, message: 'Forbidden: invalid sync key' })
    return
  }

  try {
    const users = (await User.findAll({
      where: { isDeleted: false },
      include: [
        { model: UserDetail, as: 'profile' },
        {
          model: UserLocation,
          as: 'userLocations',
          where: { isDeleted: false },
          required: false,
          include: [
            { model: Role, as: 'role' },
            { model: Department, as: 'department' },
            { model: Property, as: 'property' },
          ],
        },
      ],
      order: [['createdAt', 'DESC']],
    })) as Array<
      User & {
        profile?: UserDetail | null
        userLocations?: Array<
          UserLocation & { role?: Role | null; department?: Department | null; property?: Property | null }
        >
      }
    >

    const mapped = users.map((u) => {
      const rawRoles = (u.userLocations || []).map((ul) => ul.role?.code).filter((c): c is string => Boolean(c))
      const isSeededSuperAdmin =
        u.username === 'superadmin' || (u.email || '').trim().toLowerCase() === 'superadmin@rely.com'
      const roles = Array.from(
        new Set(isSeededSuperAdmin && !rawRoles.includes('SUPER_ADMIN') ? ['SUPER_ADMIN', ...rawRoles] : rawRoles),
      )
      const roleNames = Array.from(
        new Set((u.userLocations || []).map((ul) => ul.role?.name).filter((c): c is string => Boolean(c))),
      )
      const firstName = u.profile?.firstName || ''
      const lastName = u.profile?.lastName || ''
      const fullName = `${firstName} ${lastName}`.trim() || u.username || u.email || 'Active Employee'
      return {
        activeUserId: u.id,
        username: u.username,
        email: u.email,
        phoneNumber: u.phone || u.profile?.phone || null,
        fullName,
        gender: u.profile?.gender || null,
        dateOfBirth: u.profile?.dateOfBirth || null,
        address: u.profile?.address || null,
        profilePicture: u.profile?.photoUrl || null,
        employeeCode: u.profile?.employeeCode || null,
        status: u.status,
        isActive: Boolean(u.isActive && u.status === 'ACTIVE'),
        isCrmUser: Boolean(u.isCrmUser),
        crmRole: u.crmRole || null,
        sourceSystem: u.sourceSystem || 'ACTIVE',
        roles,
        roleNames,
        createdAt: u.createdAt,
      }
    })

    res.status(200).json({ success: true, data: mapped })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to fetch employees'
    res.status(500).json({ success: false, message })
  }
}

/**
 * GET /api/v1/auth/internal/employee-credential/:activeUserId
 * Internal sync helper so CRM onboarding can preserve an Active employee's existing password hash.
 */
export async function getEmployeeCredentialForCrm(req: Request, res: Response): Promise<void> {
  if (!isValidSyncKey(req)) {
    res.status(403).json({ success: false, message: 'Forbidden: invalid sync key' })
    return
  }
  try {
    const activeUserId = req.params.activeUserId as string
    const user = await User.findOne({ where: { id: activeUserId, isDeleted: false } })
    if (!user) {
      res.status(404).json({ success: false, message: 'Active user not found' })
      return
    }
    res.status(200).json({
      success: true,
      data: {
        activeUserId: user.id,
        passwordHash: user.passwordHash || null,
      },
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to fetch employee credential'
    res.status(500).json({ success: false, message })
  }
}
