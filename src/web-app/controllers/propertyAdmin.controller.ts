import type { Response } from 'express'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import { Property, User, UserDetail } from '../../models/index.js'
import { locationAdminIds } from '../../utils/reportingAdmin.util.js'

/**
 * GET /properties/:id/admins
 * The property's active admins: who its employees can report to.
 */
export async function getPropertyAdmins(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const locId = String(req.params.id)
    const property = await Property.findByPk(locId, { attributes: ['id'] })
    if (!property) {
      res.status(404).json({ success: false, message: 'Property not found' })
      return
    }
    const ids = await locationAdminIds(locId)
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
          }
        }),
      },
    })
  } catch (err) {
    res.status(500).json({ success: false, message: err instanceof Error ? err.message : 'Failed to load admins' })
  }
}
