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
  isCrmIntegrationEnabled,
  verifyCrmCredentials,
} from '../../services/crmIntegration.service.js'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import type { LoginInput } from '../../validations/login.validation.js'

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

    const user = await User.findOne({
      where: {
        isDeleted: false,
        [Op.or]: [{ username: trimmedUsername }, { email: trimmedUsername.toLowerCase() }],
      },
      include: [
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
      ],
    })

    if (!user || !user.passwordHash) {
      // Fallback: if user exists only in CRM DB (e.g., created before sync), verify directly via CRM
      if (isCrmIntegrationEnabled()) {
        const crmCheck = await verifyCrmCredentials({ username: trimmedUsername, password: strPassword })
        if (crmCheck.valid && crmCheck.user) {
          const crmRedirectUrl = buildCrmRedirectUrl(req.headers.origin)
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
    if (!isMatch && isCrmIntegrationEnabled() && user.isCrmUser) {
      const crmCheck = await verifyCrmCredentials({
        username: user.email || trimmedUsername,
        password: strPassword,
      })
      if (crmCheck.valid) {
        isMatch = true
      }
    }

    if (!isMatch) {
      res.status(401).json({
        success: false,
        message: 'Invalid credentials.',
      })
      return
    }

    const lastLogin = new Date()
    await user.update({ lastLogin })

    const authCtx = await AuthorizationService.getUserAuthorizationContext(user.id)
    const crmAccess = await checkCrmUserAccess({
      email: user.email,
      activeUserId: user.id,
      username: user.username,
    })

    const platformAccess = computePlatformAccess({
      userId: user.id,
      email: user.email,
      username: user.username,
      activeRoles: authCtx.roles,
      isSuperAdmin: authCtx.isSuperAdmin,
      isCrmUserFlag: user.isCrmUser,
      crmRoleFallback: user.crmRole,
      crmAccess,
      requestOrigin: req.headers.origin,
    })

    const token =
      platformAccess.targetPlatform === 'CRM'
        ? ''
        : generateToken({
            userId: user.id,
            email: user.email,
            companyId: user.companyId,
            defaultLocationId: user.defaultLocationId,
            roles: authCtx.roles,
          })

    if (platformAccess.targetPlatform !== 'CRM') {
      await registerDeviceTokenSafe({
        recipientType: NotificationRecipientType.USER,
        recipientUserId: user.id,
        appSurface: NotificationAppSurface.WEB_APP,
        platform,
        fcmToken,
        deviceId,
        appVersion,
        createdBy: user.id,
      })
    }

    const userLocs =
      (user as User & { userLocations?: Array<UserLocation & { role?: Role; department?: Department }> })
        .userLocations || []
    const primaryUserLoc = userLocs[0]
    const primaryDept = primaryUserLoc?.department
    const primaryRole = primaryUserLoc?.role

    res.status(200).json({
      success: true,
      message: 'Login successful',
      data: {
        token,
        platformAccess,
        user: {
          id: user.id,
          username: user.username,
          email: user.email,
          phone: user.phone,
          companyId: user.companyId,
          defaultLocationId: user.defaultLocationId,
          profile: (user as User & { profile?: unknown }).profile,
          isSuperAdmin: authCtx.isSuperAdmin,
          roles: authCtx.roles,
          permissions: authCtx.permissions,
          scopes: authCtx.scopes,
          isCrmUser: user.isCrmUser,
          crmRole: user.crmRole,
          platformAccess,
          department: primaryDept
            ? {
                id: primaryDept.id,
                name: primaryDept.name,
                code: primaryDept.code,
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
      },
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal server error during login'
    res.status(500).json({
      success: false,
      message,
    })
  }
}

export async function getMe(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    if (!req.user?.id) {
      res.status(401).json({ success: false, message: 'Authentication required' })
      return
    }

    const user = await User.findByPk(req.user.id, {
      include: [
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
      ],
    })

    if (!user) {
      res.status(404).json({ success: false, message: 'User not found' })
      return
    }

    const authCtx = await AuthorizationService.getUserAuthorizationContext(user.id)
    const crmAccess = await checkCrmUserAccess({
      email: user.email,
      activeUserId: user.id,
      username: user.username,
    })
    const platformAccess = computePlatformAccess({
      userId: user.id,
      email: user.email,
      username: user.username,
      activeRoles: authCtx.roles,
      isSuperAdmin: authCtx.isSuperAdmin,
      isCrmUserFlag: user.isCrmUser,
      crmRoleFallback: user.crmRole,
      crmAccess,
    })

    const userLocs =
      (user as User & { userLocations?: Array<UserLocation & { role?: Role; department?: Department }> })
        .userLocations || []
    const primaryUserLoc = userLocs[0]
    const primaryDept = primaryUserLoc?.department
    const primaryRole = primaryUserLoc?.role

    res.status(200).json({
      success: true,
      data: {
        id: user.id,
        username: user.username,
        email: user.email,
        phone: user.phone,
        companyId: user.companyId,
        defaultLocationId: user.defaultLocationId,
        profile: (user as User & { profile?: unknown }).profile,
        isSuperAdmin: authCtx.isSuperAdmin,
        roles: authCtx.roles,
        permissions: authCtx.permissions,
        scopes: authCtx.scopes,
        isCrmUser: user.isCrmUser,
        crmRole: user.crmRole,
        platformAccess,
        department: primaryDept
          ? {
              id: primaryDept.id,
              name: primaryDept.name,
              code: primaryDept.code,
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
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal server error fetching user profile'
    res.status(500).json({
      success: false,
      message,
    })
  }
}
