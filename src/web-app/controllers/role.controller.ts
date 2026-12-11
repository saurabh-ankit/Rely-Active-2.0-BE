import type { Request, Response } from 'express'
import { Op } from 'sequelize'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import { Role } from '../../models/index.js'

export async function getAllRoles(_req: Request, res: Response): Promise<void> {
  try {
    const roles = await Role.findAll({
      where: {
        isActive: true,
        // RESIDENT is not a staff role; MANAGER is retired (employees report to admins).
        code: { [Op.notIn]: ['RESIDENT', 'MANAGER'] },
      },
      order: [['name', 'ASC']],
    })

    res.status(200).json({
      success: true,
      data: roles,
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    res.status(500).json({ success: false, message })
  }
}

export async function createRole(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const { name, code, description } = req.body

    if (!name || !code) {
      res.status(400).json({ success: false, message: 'name and code are required' })
      return
    }

    const formattedCode = code.toUpperCase().trim()
    const operatingUserId = (req as AuthenticatedRequest).user?.id || null

    const role = await Role.create({
      name: name.trim(),
      code: formattedCode,
      description: description || null,
      isSystem: false,
      isActive: true,
      createdBy: operatingUserId,
      updatedBy: operatingUserId,
    })

    res.status(201).json({
      success: true,
      message: 'Role created successfully',
      data: role,
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    res.status(500).json({ success: false, message })
  }
}
