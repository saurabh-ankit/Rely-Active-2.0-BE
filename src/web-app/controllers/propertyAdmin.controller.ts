import type { Response } from 'express'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import { Department, Designation, Property, Role, User, UserDetail, UserLocation } from '../../models/index.js'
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

/** One role a person holds at the property, as the hierarchy shows it. */
interface TreeRole {
  roleCode: string
  roleName: string
  designation: string | null
  department: string | null
}

/**
 * GET /properties/:id/reporting-tree
 * Who reports to whom at one property. Reports to is per role (department) there, so a person can
 * report to one admin for one department and another admin for another: they come back once per
 * person they report to (an entry), each entry with the roles that report there. Their Admin (or
 * Super Admin) role's entry is the one people report to (isManagerEntry). Super Admins are listed only
 * when someone at the property reports to them. A Reports to pointing at someone no longer at the
 * property comes back as null (not reporting).
 */
export async function getPropertyReportingTree(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const locId = String(req.params.id)
    const property = await Property.findByPk(locId, { attributes: ['id', 'property_name'] })
    if (!property) {
      res.status(404).json({ success: false, message: 'Property not found' })
      return
    }
    const rows = (await UserLocation.findAll({
      where: { locId, isDeleted: false, isActive: true },
      attributes: ['userId', 'departmentId', 'departmentLabel', 'reportingToId', 'createdAt'],
      include: [
        { model: Role, as: 'role', attributes: ['code', 'name'] },
        { model: Designation, as: 'designation', attributes: ['name'] },
        { model: Department, as: 'department', attributes: ['name'] },
        {
          model: User,
          as: 'user',
          attributes: ['id', 'username', 'email', 'isActive'],
          where: { isDeleted: false },
          required: true,
          include: [
            { model: UserDetail, as: 'profile', attributes: ['firstName', 'lastName', 'employeeCode', 'photoUrl'] },
          ],
        },
      ],
      order: [['createdAt', 'ASC']],
    })) as Array<
      UserLocation & {
        role?: Role | null
        designation?: Designation | null
        department?: Department | null
        user?: (User & { profile?: UserDetail | null }) | null
      }
    >

    const userIds = new Set(rows.map((r) => r.userId))
    const superAdminIds = new Set(
      rows.filter((r) => (r.role?.code || '').toUpperCase() === 'SUPER_ADMIN').map((r) => r.userId),
    )

    interface Entry {
      /** userId:reportingToId, unique in the list. */
      id: string
      userId: string
      name: string
      employeeCode: string | null
      photoUrl: string | null
      isActive: boolean
      isSuperAdmin: boolean
      /** People report to this entry: it holds the person's Admin or Super Admin role. */
      isManagerEntry: boolean
      reportingToId: string | null
      roles: TreeRole[]
    }
    const entries = new Map<string, Entry>()
    for (const r of rows) {
      const u = r.user
      if (!u) continue
      const code = (r.role?.code || '').toUpperCase()
      const isSuper = superAdminIds.has(u.id)
      // A Super Admin shows only their Super Admin role; they report to no one.
      if (isSuper && code !== 'SUPER_ADMIN') continue
      const managerId = isSuper || !r.reportingToId || !userIds.has(r.reportingToId) ? null : r.reportingToId
      const key = `${u.id}:${managerId ?? 'none'}`
      let e = entries.get(key)
      if (!e) {
        const name = `${u.profile?.firstName || ''} ${u.profile?.lastName || ''}`.trim()
        e = {
          id: key,
          userId: u.id,
          name: name || u.username || u.email || 'Employee',
          employeeCode: u.profile?.employeeCode ?? null,
          photoUrl: u.profile?.photoUrl ?? null,
          isActive: u.isActive !== false,
          isSuperAdmin: isSuper,
          isManagerEntry: false,
          reportingToId: managerId,
          roles: [],
        }
        entries.set(key, e)
      }
      if (code === 'ADMIN' || code === 'SUPER_ADMIN') e.isManagerEntry = true
      const role: TreeRole = {
        roleCode: code,
        roleName: r.role?.name || code,
        designation: r.designation?.name ?? null,
        // Admin rows have no department row: their department is the designation's, copied to departmentLabel.
        department: r.department?.name || r.departmentLabel || null,
      }
      if (
        !e.roles.some(
          (x) => x.roleCode === role.roleCode && x.designation === role.designation && x.department === role.department,
        )
      ) {
        e.roles.push(role)
      }
    }

    const reportedTo = new Set([...entries.values()].map((e) => e.reportingToId).filter(Boolean))
    const listed = [...entries.values()].filter((e) => !e.isSuperAdmin || reportedTo.has(e.userId))

    res.status(200).json({
      success: true,
      data: { property: { id: property.id, name: property.property_name }, people: listed },
    })
  } catch (err) {
    res
      .status(500)
      .json({ success: false, message: err instanceof Error ? err.message : 'Failed to load the reporting hierarchy' })
  }
}
