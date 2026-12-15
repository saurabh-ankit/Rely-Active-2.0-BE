import type { Request, Response } from 'express'
import bcrypt from 'bcryptjs'
import { Op } from 'sequelize'
import sequelize from '../../config/db/index.js'
import { HttpError } from '../../middlewares/error/http-error.js'
import { Department, Property, Role, User, UserDetail, UserLocation } from '../../models/index.js'
import {
  CRM_USER_ROLE_CODE,
  createActiveSwitchCode,
  getCrmLinkState,
  isCrmIntegrationEnabled,
} from '../../services/crmIntegration.service.js'
import { AuthorizationService } from '../../services/authorization.service.js'

// Every handler here is behind requireSyncKey (see web-app/routes/auth.routes.ts).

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
 * POST /api/v1/crm/internal/sync-from-crm
 * Upserts a CRM user into Active `users` (isCrmUser) and `user_details`. CRM users get no `user_locations`.
 * Active stores the CRM job category *code* and the reporting manager's *email*; the CRM keeps the IDs.
 * All writes run in one transaction.
 */
export async function syncFromCrm(req: Request, res: Response): Promise<void> {
  try {
    const {
      activeUserId,
      email,
      fullName,
      phoneNumber,
      passwordHash,
      jobCategoryCode,
      reportingToEmail,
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
      jobCategoryCode?: string | null
      reportingToEmail?: string | null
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
    const crmFields = {
      crmJobCategoryCode: (jobCategoryCode || '').trim().toUpperCase() || null,
      crmReportingToEmail: (reportingToEmail || '').trim().toLowerCase() || null,
    }

    const result = await sequelize.transaction(async (transaction) => {
      let user: User | null = null
      if (activeUserId) {
        user = await User.findByPk(activeUserId, { transaction })
      }
      if (!user && trimmedEmail) {
        user = await User.findOne({
          where: { [Op.or]: [{ email: trimmedEmail }, { username: trimmedEmail }] },
          transaction,
        })
      }

      // A super admin's CRM account mirrors Active (pushUserToCrm), never the other way round.
      const linkState = user ? await getCrmLinkState(user.id, transaction) : null
      if (user && linkState?.isSuperAdmin) {
        return user
      }

      const { firstName, lastName } = splitFullName(fullName)
      const normalizedStatus = isActive && !isDeleted ? 'ACTIVE' : 'INACTIVE'
      const effectiveCrmUser = Boolean(isActive && !isDeleted)

      if (user) {
        if (user.sourceSystem === 'ACTIVE') {
          if (!linkState?.isCrmUser) {
            throw new HttpError(
              409,
              'This email belongs to an existing Rely Active staff account and cannot be overwritten from Rely CRM.',
            )
          }
          // Never overwrite Active-native profile fields or password when updating a linked account
          await user.update({ isCrmUser: effectiveCrmUser, ...crmFields }, { transaction })
        } else {
          await user.update(
            {
              email: trimmedEmail || user.email,
              username: user.username || trimmedEmail,
              phone: phoneNumber ?? user.phone,
              ...(passwordHash ? { passwordHash } : {}),
              status: normalizedStatus,
              isActive: Boolean(isActive),
              isDeleted: Boolean(isDeleted),
              isCrmUser: effectiveCrmUser,
              ...crmFields,
            },
            { transaction },
          )

          const existingDetail = await UserDetail.findOne({ where: { userId: user.id }, transaction })
          if (existingDetail) {
            await existingDetail.update(
              {
                firstName,
                lastName,
                phone: phoneNumber ?? existingDetail.phone,
                ...(gender ? { gender: normalizeGender(gender) } : {}),
                ...(address !== undefined ? { address: address || null } : {}),
                ...(dateOfBirth ? { dateOfBirth } : {}),
                ...(profilePicture ? { photoUrl: profilePicture } : {}),
              },
              { transaction },
            )
          } else {
            await UserDetail.create(
              {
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
              },
              { transaction },
            )
          }
        }
      } else {
        user = await User.create(
          {
            username: trimmedEmail,
            email: trimmedEmail,
            phone: phoneNumber || null,
            passwordHash: passwordHash || null,
            status: normalizedStatus,
            isActive: Boolean(isActive),
            isDeleted: Boolean(isDeleted),
            isCrmUser: true,
            ...crmFields,
            sourceSystem: 'CRM',
          },
          { transaction },
        )

        await UserDetail.create(
          {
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
          },
          { transaction },
        )
      }

      // A CRM user holds no property: users.isCrmUser marks them. Drop any CRM_USER rows left from before.
      const crmUserRole = await Role.findOne({ where: { code: CRM_USER_ROLE_CODE }, transaction })
      if (crmUserRole) {
        await UserLocation.destroy({ where: { userId: user.id, roleId: crmUserRole.id }, force: true, transaction })
      }
      return user
    })

    res.status(200).json({
      success: true,
      data: {
        activeUserId: result.id,
        email: result.email,
        username: result.username,
        isCrmUser: result.isCrmUser,
        crmJobCategoryCode: result.crmJobCategoryCode,
      },
    })
  } catch (err: unknown) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ success: false, message: err.message })
      return
    }
    const message = err instanceof Error ? err.message : 'Failed to sync CRM user'
    res.status(500).json({ success: false, message })
  }
}

/**
 * GET /api/v1/crm/internal/employees
 * Returns Active employees so CRM Onboard can display and onboard them.
 */
export async function listEmployeesForCrm(req: Request, res: Response): Promise<void> {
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
      if (u.isCrmUser) rawRoles.push(CRM_USER_ROLE_CODE) // CRM users hold no locations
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
        crmJobCategoryCode: u.crmJobCategoryCode || null,
        crmReportingToEmail: u.crmReportingToEmail || null,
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
 * POST /api/v1/crm/internal/verify-credentials
 * Verifies a linked Active user's password locally without ever exporting passwordHash over the bridge.
 */
export async function verifyCredentialsForCrm(req: Request, res: Response): Promise<void> {
  try {
    const { activeUserId, email, password } = (req.body || {}) as {
      activeUserId?: string
      email?: string | null
      password?: string
    }
    if (!activeUserId || typeof activeUserId !== 'string' || !password || typeof password !== 'string') {
      res.status(200).json({ success: true, data: { valid: false } })
      return
    }

    const user = await User.findOne({ where: { id: activeUserId, isDeleted: false } })
    if (!user || !user.passwordHash || !user.isActive || user.status !== 'ACTIVE') {
      res.status(200).json({ success: true, data: { valid: false } })
      return
    }

    if (email && typeof email === 'string' && email.trim()) {
      const normalizedEmail = email.trim().toLowerCase()
      const matchesIdentity =
        (user.email || '').trim().toLowerCase() === normalizedEmail ||
        (user.username || '').trim().toLowerCase() === normalizedEmail
      if (!matchesIdentity) {
        res.status(200).json({ success: true, data: { valid: false } })
        return
      }
    }

    const linkState = await getCrmLinkState(user.id)
    if (!linkState.isSuperAdmin && !linkState.isCrmUser) {
      res.status(200).json({ success: true, data: { valid: false } })
      return
    }

    const valid = await bcrypt.compare(password, user.passwordHash)
    res.status(200).json({ success: true, data: { valid } })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to verify employee credentials'
    res.status(500).json({ success: false, message })
  }
}

/**
 * POST /api/v1/crm/internal/switch-token
 * Creates a single-use, 60s switch code for CRM -> Active handoff.
 */
export async function createSwitchTokenForCrm(req: Request, res: Response): Promise<void> {
  try {
    if (!isCrmIntegrationEnabled()) {
      res.status(503).json({ success: false, message: 'Rely CRM integration is disabled' })
      return
    }
    const { activeUserId, email } = (req.body || {}) as {
      activeUserId?: string | null
      email?: string | null
    }
    const trimmedEmail = (email || '').trim().toLowerCase()
    if (!activeUserId && !trimmedEmail) {
      res.status(400).json({ success: false, message: 'activeUserId or email is required' })
      return
    }

    let user: User | null = null
    if (activeUserId) {
      user = await User.findOne({ where: { id: activeUserId, isDeleted: false } })
    }
    if (!user && trimmedEmail) {
      user = await User.findOne({
        where: {
          isDeleted: false,
          [Op.or]: [{ email: trimmedEmail }, { username: trimmedEmail }],
        },
      })
    }

    if (!user || user.status !== 'ACTIVE' || !user.isActive) {
      res.status(404).json({ success: false, message: 'Active user not found or inactive' })
      return
    }

    if (activeUserId && trimmedEmail) {
      const matchesEmail =
        (user.email || '').trim().toLowerCase() === trimmedEmail ||
        (user.username || '').trim().toLowerCase() === trimmedEmail
      if (!matchesEmail) {
        res.status(403).json({ success: false, message: 'Active user identity mismatch' })
        return
      }
    }

    const authCtx = await AuthorizationService.getUserAuthorizationContext(user.id)
    const linkState = await getCrmLinkState(user.id)
    const canAccessActive =
      authCtx.isSuperAdmin ||
      (!linkState.isCrmUser && authCtx.roles.some((r) => r.toUpperCase() !== CRM_USER_ROLE_CODE))

    if (!canAccessActive) {
      res.status(403).json({ success: false, message: 'User does not have Rely Active access' })
      return
    }

    const data = await createActiveSwitchCode(user.id)
    res.status(200).json({ success: true, data })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to create switch token'
    res.status(500).json({ success: false, message })
  }
}
