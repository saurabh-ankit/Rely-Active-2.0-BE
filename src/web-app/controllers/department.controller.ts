import type { Request, Response } from 'express'
import { Op } from 'sequelize'
import sequelize from '../../config/db/index.js'
import { Department, JobCategory } from '../../models/index.js'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import { HttpError } from '../../middlewares/error/http-error.js'
import { AuthorizationService } from '../../services/authorization.service.js'
import { CUSTOM_DEPARTMENT_FLOWS, DEPARTMENT_FLOWS, flowOf, isDepartmentFlow } from '../../utils/departmentFlow.util.js'

/**
 * Ensure standard operational departments and their job categories exist.
 * Runs on every GET /departments, so it only creates or re-enables: it never deletes. The one-time
 * removal of obsolete departments / job categories is migration 20261210120000.
 */
const STANDARD_DEPARTMENT_CODES = ['RNM', 'CON', 'FNB', 'SEC', 'HK', 'EVT', 'ATT', 'MED']

/** A department someone created (in one of the flows), not one of the standard ones. */
const isCustomDepartment = (d: { code?: string | null }) =>
  !STANDARD_DEPARTMENT_CODES.includes((d.code || '').toUpperCase())

async function ensureStandardDepartmentsAndJobCategories() {
  const TARGET_DEPARTMENTS = [
    {
      code: 'RNM',
      name: 'Repair & Maintenance',
      description: 'Repair & Maintenance Services',
      jobCategories: [
        { code: 'RNM_ELEC', name: 'Electrical', description: 'Electrical maintenance & repairs' },
        { code: 'RNM_CARP', name: 'Carpentry', description: 'Carpentry & woodwork maintenance' },
        { code: 'RNM_PLUM', name: 'Plumbing', description: 'Plumbing maintenance & repairs' },
        { code: 'RNM_MISC', name: 'Miscellaneous', description: 'General & miscellaneous repairs' },
      ],
    },
    {
      code: 'CON',
      name: 'Concierge',
      description: 'Concierge & Hospitality Services',
      jobCategories: [
        { code: 'CON_HK', name: 'Housekeeping', description: 'Housekeeping & cleaning services' },
        { code: 'CON_LAUNDRY', name: 'Laundry', description: 'Laundry & linen services' },
        { code: 'CON_SUPPORT', name: 'Customer Support', description: 'Customer support & resident helpdesk' },
        { code: 'CON_TRANS', name: 'Transportation', description: 'Transportation & shuttle services' },
        { code: 'CON_OTHERS', name: 'Others', description: 'Other concierge services' },
      ],
    },
    {
      code: 'FNB',
      name: 'Food & Beverage',
      description: 'Food, Dining & Culinary Services',
      jobCategories: [{ code: 'FNB_OPS', name: 'F&B Operations', description: 'Food & Beverage Operations' }],
    },
    {
      code: 'SEC',
      name: 'Gate & Security',
      description: 'Security & Access Control Services',
      jobCategories: [
        { code: 'SEC_VISITOR', name: 'Visitor Management', description: 'Visitor management & gate entry' },
      ],
    },
    {
      code: 'HK',
      name: 'Housekeeping',
      description: 'Facility Cleanliness & Sanitation',
      jobCategories: [{ code: 'HK_OPS', name: 'Housekeeping Operations', description: 'Housekeeping Operations' }],
    },
    {
      code: 'EVT',
      name: 'Event',
      description: 'Community Events & Activity Management',
      jobCategories: [{ code: 'EVT_OPS', name: 'Event Operations', description: 'Event Operations' }],
    },
    {
      // Marks residents' dine-in and event attendance from the L3 app.
      code: 'ATT',
      name: 'Attendance',
      description: 'Dine-in and event attendance',
      jobCategories: [{ code: 'ATT_OPS', name: 'Attendance Operations', description: 'Attendance Operations' }],
    },
    {
      code: 'MED',
      name: 'Medical',
      description: 'Medical & Healthcare Services',
      jobCategories: [
        { code: 'MED_INHOUSE', name: 'Inhouse', description: 'In-house Medical Staff' },
        { code: 'MED_VISITING', name: 'Visiting', description: 'Visiting Medical Staff' },
      ],
    },
  ]

  for (const deptData of TARGET_DEPARTMENTS) {
    let dept = await Department.findOne({ where: { code: deptData.code } })
    if (!dept) {
      dept = await Department.create({
        code: deptData.code,
        flowCode: deptData.code,
        name: deptData.name,
        description: deptData.description,
        isActive: true,
      })
    } else if (dept.name !== deptData.name || !dept.isActive || dept.flowCode !== deptData.code) {
      dept.name = deptData.name
      dept.flowCode = deptData.code
      dept.isActive = true
      await dept.save()
    }

    for (const jcData of deptData.jobCategories) {
      const jc = await JobCategory.findOne({ where: { code: jcData.code } })
      if (!jc) {
        await JobCategory.create({
          departmentId: dept.id,
          code: jcData.code,
          name: jcData.name,
          description: jcData.description,
          isActive: true,
        })
      } else if (jc.departmentId !== dept.id || jc.name !== jcData.name || !jc.isActive) {
        jc.departmentId = dept.id
        jc.name = jcData.name
        jc.isActive = true
        await jc.save()
      }
    }
  }
}

export async function getAllDepartments(req: Request, res: Response): Promise<void> {
  try {
    // Ensure standard operational departments and job categories exist
    await ensureStandardDepartmentsAndJobCategories()

    const isTicketsFlow = req.query.for === 'tickets' || req.query.ticketsOnly === 'true'

    const whereCondition: Record<string, unknown> = {
      isActive: true,
    }

    if (isTicketsFlow) {
      whereCondition.code = ['RNM', 'CON']
    }

    const departments = await Department.findAll({
      where: whereCondition,
      include: [
        {
          model: JobCategory,
          as: 'jobCategories',
          where: { isActive: true },
          required: false,
        },
      ],
      order: [['name', 'ASC']],
    })

    const RNM_CATS = ['Electrical', 'Carpentry', 'Plumbing', 'Miscellaneous']
    const CON_CATS = ['Housekeeping', 'Laundry', 'Customer Support', 'Transportation', 'Others']

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const formattedDepartments = departments.map((d: any) => {
      const existingJobCats = d.jobCategories || []

      if (isTicketsFlow && (d.code === 'RNM' || d.code === 'CON')) {
        const isRNM = d.code === 'RNM'
        const targetCats = isRNM ? RNM_CATS : CON_CATS

        const filteredJobCats = targetCats.map((catName) => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const matched = existingJobCats.find((j: any) => String(j.name || '').toLowerCase() === catName.toLowerCase())
          return {
            id: matched?.id || `jc-${catName.toLowerCase()}`,
            code: matched?.code || `${String(d.code)}_${catName.substring(0, 4).toUpperCase()}`,
            name: catName,
            description: matched?.description || catName,
          }
        })

        return {
          id: d.id,
          code: d.code,
          flowCode: flowOf(d),
          isCustom: isCustomDepartment(d),
          name: d.name,
          description: d.description,
          jobCategories: filteredJobCats,
        }
      }

      // Gate & Security (SEC): Strictly return ONLY Visitor Management
      if (d.code === 'SEC') {
        const visitorCat = existingJobCats.find(
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (j: any) =>
            String(j.code || '').toUpperCase() === 'SEC_VISITOR' ||
            String(j.name || '').toLowerCase() === 'visitor management',
        )

        return {
          id: d.id,
          code: d.code,
          flowCode: flowOf(d),
          isCustom: isCustomDepartment(d),
          name: d.name,
          description: d.description,
          jobCategories: [
            {
              id: visitorCat?.id || 'jc-sec-visitor',
              code: visitorCat?.code || 'SEC_VISITOR',
              name: 'Visitor Management',
              description: visitorCat?.description || 'Visitor management & gate entry',
            },
          ],
        }
      }

      // Default for employee creation / general dropdowns: return all active job categories from DB
      return {
        id: d.id,
        code: d.code,
        flowCode: flowOf(d),
        isCustom: isCustomDepartment(d),
        name: d.name,
        description: d.description,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        jobCategories: existingJobCats.map((j: any) => ({
          id: j.id,
          code: j.code,
          name: j.name,
          description: j.description || j.name,
        })),
      }
    })

    res.status(200).json({
      success: true,
      data: formattedDepartments,
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    res.status(500).json({ success: false, message })
  }
}

/** GET /departments/flows: the flows a new department can work in. */
export function getDepartmentFlows(_req: Request, res: Response): void {
  res.status(200).json({
    success: true,
    data: CUSTOM_DEPARTMENT_FLOWS.map((code) => ({ code, name: DEPARTMENT_FLOWS[code] })),
  })
}

const NAME_MAX = 150
const JOB_CATEGORY_MAX = 20

const cleanName = (v: unknown) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '')

/** A unique department or job category code made from a name, e.g. "Night Crew" -> "D_NIGHT_CREW". */
async function uniqueCode(prefix: string, name: string, taken: (code: string) => Promise<boolean>): Promise<string> {
  const slug =
    name
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'DEPT'
  const base = `${prefix}${slug}`
  if (!(await taken(base))) return base
  for (let i = 2; i < 1000; i++) {
    const code = `${base.slice(0, 45)}_${i}`
    if (!(await taken(code))) return code
  }
  throw new HttpError(409, 'Could not make a unique code for this name.')
}

/**
 * POST /departments: a new department in one of the flows. Body: { name, flowCode, jobCategories?: string[] }.
 * Its staff then work in that flow (L3 screens, tickets, roster, ...) under the department's own name.
 * Super Admins and Admins only.
 */
export async function createDepartment(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const callerId = req.user?.id
    const ctx = callerId ? await AuthorizationService.getUserAuthorizationContext(callerId) : null
    if (!ctx || (!ctx.isSuperAdmin && !ctx.roles.includes('ADMIN'))) {
      throw new HttpError(403, 'Only a Super Admin or an Admin can add departments.')
    }

    const body = (req.body || {}) as Record<string, unknown>
    const name = cleanName(body.name)
    const flowCode = String(body.flowCode ?? body.flow_code ?? '').toUpperCase()
    if (!name) throw new HttpError(400, 'Enter a department name.')
    if (name.length > NAME_MAX) throw new HttpError(400, `Department names can be at most ${NAME_MAX} characters.`)
    if (!isDepartmentFlow(flowCode) || !CUSTOM_DEPARTMENT_FLOWS.includes(flowCode)) {
      throw new HttpError(400, 'Choose the flow this department works in.')
    }

    const rawCats = Array.isArray(body.jobCategories) ? body.jobCategories : []
    const catNames: string[] = []
    for (const raw of rawCats) {
      const n = cleanName(raw)
      if (!n) continue
      if (n.length > NAME_MAX) throw new HttpError(400, `Job category names can be at most ${NAME_MAX} characters.`)
      if (catNames.some((c) => c.toLowerCase() === n.toLowerCase())) continue
      catNames.push(n)
    }
    if (catNames.length > JOB_CATEGORY_MAX) {
      throw new HttpError(400, `A department can have at most ${JOB_CATEGORY_MAX} job categories.`)
    }
    if (catNames.length === 0) catNames.push('General')

    const clash = await Department.findOne({
      where: {
        isActive: true,
        [Op.and]: [sequelize.where(sequelize.fn('LOWER', sequelize.col('name')), name.toLowerCase())],
      },
      attributes: ['id'],
    })
    if (clash) throw new HttpError(409, `A department named "${name}" already exists.`)

    const created = await sequelize.transaction(async (transaction) => {
      const code = await uniqueCode(
        'D_',
        name,
        async (c) => (await Department.count({ where: { code: c }, transaction })) > 0,
      )
      const dept = await Department.create(
        {
          code,
          flowCode,
          name,
          description: `${name} (${DEPARTMENT_FLOWS[flowCode]})`,
          isActive: true,
          createdBy: callerId ?? null,
        },
        { transaction },
      )
      const jobCategories = []
      for (const catName of catNames) {
        const jcCode = await uniqueCode(
          `${code.slice(0, 20)}_`,
          catName,
          async (c) => (await JobCategory.count({ where: { code: c }, transaction })) > 0,
        )
        jobCategories.push(
          await JobCategory.create(
            {
              departmentId: dept.id,
              code: jcCode,
              name: catName,
              description: catName,
              isActive: true,
              createdBy: callerId ?? null,
            },
            { transaction },
          ),
        )
      }
      return { dept, jobCategories }
    })

    res.status(201).json({
      success: true,
      message: 'Department added',
      data: {
        id: created.dept.id,
        code: created.dept.code,
        flowCode,
        isCustom: true,
        name: created.dept.name,
        description: created.dept.description,
        jobCategories: created.jobCategories.map((j) => ({
          id: j.id,
          code: j.code,
          name: j.name,
          description: j.description,
        })),
      },
    })
  } catch (err: unknown) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ success: false, message: err.message })
      return
    }
    const message = err instanceof Error ? err.message : 'Unknown error'
    res.status(500).json({ success: false, message })
  }
}
