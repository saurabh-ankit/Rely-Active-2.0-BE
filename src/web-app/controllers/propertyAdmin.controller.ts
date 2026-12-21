import type { Response } from 'express'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import { Property, Role, User, UserDetail, UserLocation } from '../../models/index.js'
import { ADMIN_MANAGER_ROLE_CODES, locationManagerIds } from '../../utils/reportingAdmin.util.js'

/**
 * GET /properties/:id/admins
 * Who someone at the property can report to:
 * - default: its active Admins (for Operational Staff);
 * - ?for=admin: its active Admins and Super Admins (for an Admin), without ?exclude=<userId>.
 * Each entry says whether the person is a Super Admin.
 */
export async function getPropertyAdmins(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const locId = String(req.params.id)
    const property = await Property.findByPk(locId, { attributes: ['id'] })
    if (!property) {
      res.status(404).json({ success: false, message: 'Property not found' })
      return
    }
    const forAdmin = String(req.query.for || '').toLowerCase() === 'admin'
    const exclude = typeof req.query.exclude === 'string' && req.query.exclude ? [req.query.exclude] : []
    const ids = await locationManagerIds(locId, forAdmin ? ADMIN_MANAGER_ROLE_CODES : ['ADMIN'], exclude)
    const superRows = forAdmin
      ? await UserLocation.findAll({
          where: { locId, userId: ids, isDeleted: false },
          attributes: ['userId'],
          include: [{ model: Role, as: 'role', attributes: ['code'], where: { code: 'SUPER_ADMIN' }, required: true }],
        })
      : []
    const superIds = new Set(superRows.map((r) => r.userId))
    const users = ids.length
      ? await User.findAll({
          where: { id: ids },
          attributes: ['id', 'username', 'email'],
          include: [{ model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName', 'employeeCode'] }],
        })
      : []
    const byId = new Map(users.map((u) => [u.id, u]))
    res.status(200).json({
      success: true,
      data: {
        admins: ids.map((id) => {
          const u = byId.get(id) as (User & { profile?: UserDetail }) | undefined
          const name = `${u?.profile?.firstName || ''} ${u?.profile?.lastName || ''}`.trim()
          return {
            id,
            name: name || u?.username || u?.email || 'Admin',
            employeeCode: u?.profile?.employeeCode ?? null,
            isSuperAdmin: superIds.has(id),
          }
        }),
      },
    })
  } catch (err) {
    res.status(500).json({ success: false, message: err instanceof Error ? err.message : 'Failed to load admins' })
  }
}
