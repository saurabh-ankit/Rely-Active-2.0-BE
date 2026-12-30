import type { Request, Response } from 'express'
import bcrypt from 'bcryptjs'
import { Op } from 'sequelize'
import { NotificationAppSurface, NotificationRecipientType } from '../../enums/notification.enum.js'
import { User, UserDetail, UserLocation, Role, Department } from '../../models/index.js'
import { generateToken } from '../../utils/jwt.js'
import { AuthorizationService } from '../../services/authorization.service.js'
import { registerDeviceTokenSafe } from '../../services/notifications/notificationDeviceToken.service.js'
import {
  buildCrmRedirectUrl,
  checkCrmUserAccess,
  computePlatformAccess,
  consumeActiveSwitchCode,
  isCrmIntegrationEnabled,
  requestCrmSwitchCode,
  verifyCrmCredentials,
} from '../../services/crmIntegration.service.js'
import { isOutsourcedOnly } from '../../services/serviceBilling.service.js'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import type { LoginInput } from '../../validations/login.validation.js'
import { flowOf } from '../../utils/departmentFlow.util.js'

const USER_AUTH_INCLUDE = [
  { model: UserDetail, as: 'profile' },
  {
    model: UserLocation,
    as: 'userLocations',
    where: { isActive: true, isDeleted: false },
    required: false,
    include: [
      { model: Role, as: 'role' },
      { model: Department, as: 'department' },
    ],
  },
]

type UserWithAuthRelations = User & {
  profile?: unknown
  userLocations?: Array<UserLocation & { role?: Role; department?: Department }>
}

async function buildUserAuthData(
  user: UserWithAuthRelations,
  options?: {
    issueToken?: boolean | undefined
    fcmToken?: string | undefined
    deviceId?: string | undefined
    platform?: LoginInput['platform'] | undefined
    appVersion?: string | undefined
  },
) {
  const authCtx = await AuthorizationService.getUserAuthorizationContext(user.id)
  const crmAccess = await checkCrmUserAccess({
    email: user.email,
    activeUserId: user.id,
    username: user.username,
  })
  const platformAccess = computePlatformAccess({
    email: user.email,
    activeRoles: authCtx.roles,
    isSuperAdmin: authCtx.isSuperAdmin,
    isCrmUserFlag: user.isCrmUser,
    crmAccess,
  })

  if (platformAccess.targetPlatform === 'CRM' && options?.issueToken) {
    const switchCode = await requestCrmSwitchCode({
      activeUserId: user.id,
      email: user.email,
      username: user.username,
    })
    platformAccess.crmRedirectUrl = switchCode ? buildCrmRedirectUrl(switchCode) : null
  }

  const token =
    options?.issueToken && platformAccess.targetPlatform !== 'CRM'
      ? generateToken({
          userId: user.id,
          email: user.email,
          companyId: user.companyId,
          defaultLocationId: user.defaultLocationId,
          roles: authCtx.roles,
        })
      : ''

  if (options?.issueToken && platformAccess.targetPlatform !== 'CRM') {
    await registerDeviceTokenSafe({
      recipientType: NotificationRecipientType.USER,
      recipientUserId: user.id,
      appSurface: NotificationAppSurface.WEB_APP,
      platform: options.platform,
      fcmToken: options.fcmToken,
      deviceId: options.deviceId,
      appVersion: options.appVersion,
      createdBy: user.id,
    })
  }

  const userLocs = user.userLocations || []
  const primaryUserLoc = userLocs[0]
  const primaryDept = primaryUserLoc?.department
  const primaryRole = primaryUserLoc?.role

  return {
    token,
    platformAccess,
    user: {
      id: user.id,
      username: user.username,
      email: user.email,
      phone: user.phone,
      companyId: user.companyId,
      defaultLocationId: user.defaultLocationId,
      profile: user.profile,
      isSuperAdmin: authCtx.isSuperAdmin,
      roles: authCtx.roles,
      permissions: authCtx.permissions,
      scopes: authCtx.scopes,
      isCrmUser: user.isCrmUser,
      crmRole: platformAccess.crmRole,
      crmJobCategoryCode: user.crmJobCategoryCode,
      platformAccess,
      department: primaryDept
        ? {
            id: primaryDept.id,
            name: primaryDept.name,
            code: primaryDept.code,
            flowCode: flowOf(primaryDept),
          }
        : null,
      role: primaryRole
        ? {
            id: primaryRole.id,
            name: primaryRole.name,
            code: primaryRole.code,
          }
        : null,
      userLocations: userLocs,
    },
  }
}

export async function login(req: Request, res: Response): Promise<void> {
  try {
    const { username, password, fcmToken, deviceId, platform, appVersion } = (req.body || {}) as LoginInput

    if (!username || !password) {
      res.status(400).json({
        success: false,
        message: 'Please provide username and password.',
      })
      return
    }

    const trimmedUsername = String(username).trim()
    const strPassword = String(password)

    if (!trimmedUsername || !strPassword) {
      res.status(400).json({
        success: false,
        message: 'Please provide username and password.',
      })
      return
    }

    const user = (await User.findOne({
      where: {
        isDeleted: false,
        [Op.or]: [{ username: trimmedUsername }, { email: trimmedUsername.toLowerCase() }],
      },
      include: USER_AUTH_INCLUDE,
    })) as UserWithAuthRelations | null

    if (!user || !user.passwordHash) {
      // Fallback: if user exists only in CRM DB (e.g., created before sync), verify directly via CRM
      if (isCrmIntegrationEnabled()) {
        const crmCheck = await verifyCrmCredentials({ username: trimmedUsername, password: strPassword })
        if (crmCheck.valid && crmCheck.user) {
          const switchCode = await requestCrmSwitchCode({
            crmUserId: crmCheck.user.id,
            email: crmCheck.user.email,
          })
          const crmRedirectUrl = switchCode ? buildCrmRedirectUrl(switchCode) : null
          const platformAccess = {
            crmEnabled: true,
            canAccessActive: false,
            canAccessCrm: true,
            isActiveAdmin: false,
            isDualAdmin: false,
            canSwitchPlatform: false,
            targetPlatform: 'CRM' as const,
            crmEmail: crmCheck.user.email,
            crmRole: crmCheck.user.role,
            crmRedirectUrl,
          }
          res.status(200).json({
            success: true,
            message: 'Login successful',
            data: {
              token: '',
              platformAccess,
              user: {
                id: crmCheck.user.id,
                username: crmCheck.user.email,
                email: crmCheck.user.email,
                phone: crmCheck.user.phoneNumber || null,
                isSuperAdmin: false,
                roles: ['CRM_USER'],
                permissions: [],
                isCrmUser: true,
                crmRole: crmCheck.user.role,
                platformAccess,
              },
            },
          })
          return
        }
      }

      res.status(401).json({
        success: false,
        message: 'Invalid credentials.',
      })
      return
    }

    if (user.status !== 'ACTIVE' || !user.isActive) {
      res.status(403).json({
        success: false,
        message: 'Your account is pending approval or inactive.',
      })
      return
    }

    let isMatch = await bcrypt.compare(strPassword, user.passwordHash)
    if (
      !isMatch &&
      isCrmIntegrationEnabled() &&
      (user.isCrmUser || user.sourceSystem === 'CRM' || Boolean(user.crmJobCategoryCode))
    ) {
      const crmCheck = await verifyCrmCredentials({
        username: user.email || trimmedUsername,
        password: strPassword,
      })
      if (crmCheck.valid) {
        isMatch = true
        const syncedHash = await bcrypt.hash(strPassword, 10)
        await user.update({ passwordHash: syncedHash })
      }
    }

    if (!isMatch) {
      res.status(401).json({
        success: false,
        message: 'Invalid credentials.',
      })
      return
    }

    if (await isOutsourcedOnly(user.id)) {
      res.status(403).json({ success: false, message: 'Outsourced staff do not have a login.' })
      return
    }

    await user.update({ lastLogin: new Date() })
    const data = await buildUserAuthData(user, {
      issueToken: true,
      fcmToken,
      deviceId,
      platform,
      appVersion,
    })

    res.status(200).json({
      success: true,
      message: 'Login successful',
      data,
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal server error during login'
    res.status(500).json({
      success: false,
      message,
    })
  }
}

export async function exchangeSwitchToken(req: Request, res: Response): Promise<void> {
  try {
    const { code, fcmToken, deviceId, platform, appVersion } = (req.body || {}) as {
      code?: string
      fcmToken?: string
      deviceId?: string
      platform?: LoginInput['platform']
      appVersion?: string
    }

    if (!code || typeof code !== 'string') {
      res.status(400).json({ success: false, message: 'Switch code is required' })
      return
    }

    const userId = await consumeActiveSwitchCode(code)
    if (!userId) {
      res.status(401).json({ success: false, message: 'Switch link expired or invalid. Please sign in again.' })
      return
    }

    const user = (await User.findOne({
      where: { id: userId, isDeleted: false },
      include: USER_AUTH_INCLUDE,
    })) as UserWithAuthRelations | null

    if (!user || user.status !== 'ACTIVE' || !user.isActive) {
      res.status(403).json({ success: false, message: 'Your account is pending approval or inactive.' })
      return
    }

    await user.update({ lastLogin: new Date() })
    const data = await buildUserAuthData(user, {
      issueToken: true,
      fcmToken,
      deviceId,
      platform,
      appVersion,
    })

    res.status(200).json({
      success: true,
      message: 'Switch sign-in successful',
      data,
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal server error during switch sign-in'
    res.status(500).json({ success: false, message })
  }
}

export async function switchToCrm(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    if (!req.user?.id) {
      res.status(401).json({ success: false, message: 'Authentication required' })
      return
    }
    if (!isCrmIntegrationEnabled()) {
      res.status(503).json({ success: false, message: 'Rely CRM integration is not configured.' })
      return
    }

    const user = (await User.findOne({
      where: { id: req.user.id, isDeleted: false },
      include: USER_AUTH_INCLUDE,
    })) as UserWithAuthRelations | null

    if (!user || user.status !== 'ACTIVE' || !user.isActive) {
      res.status(403).json({ success: false, message: 'Your account is pending approval or inactive.' })
      return
    }

    const authData = await buildUserAuthData(user, { issueToken: false })
    if (!authData.platformAccess.canAccessCrm) {
      res.status(403).json({ success: false, message: 'You do not have access to switch to Rely CRM.' })
      return
    }

    const switchCode = await requestCrmSwitchCode({
      activeUserId: user.id,
      email: user.email,
      username: user.username,
    })
    const redirectUrl = switchCode ? buildCrmRedirectUrl(switchCode) : null
    if (!redirectUrl) {
      res.status(503).json({
        success: false,
        message: 'Rely CRM is not reachable right now. Please try again in a moment.',
      })
      return
    }

    res.status(200).json({
      success: true,
      data: { redirectUrl },
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to switch to Rely CRM'
    res.status(500).json({ success: false, message })
  }
}

export async function getMe(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    if (!req.user?.id) {
      res.status(401).json({ success: false, message: 'Authentication required' })
      return
    }

    const user = (await User.findByPk(req.user.id, {
      include: USER_AUTH_INCLUDE,
    })) as UserWithAuthRelations | null

    if (!user) {
      res.status(404).json({ success: false, message: 'User not found' })
      return
    }

    const authData = await buildUserAuthData(user, { issueToken: false })
    res.status(200).json({
      success: true,
      data: authData.user,
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal server error fetching user profile'
    res.status(500).json({
      success: false,
      message,
    })
  }
}
