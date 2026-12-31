import type { Request, Response } from 'express'
import { Op, QueryTypes, type Transaction } from 'sequelize'
import sequelize from '../../config/db/index.js'
import { Department, Designation, JobCategory, UserLocation } from '../../models/index.js'
import { getCrmDepartment } from '../../services/crmIntegration.service.js'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import { HttpError } from '../../middlewares/error/http-error.js'
import { AuthorizationService } from '../../services/authorization.service.js'
import { CUSTOM_DEPARTMENT_FLOWS, DEPARTMENT_FLOWS, flowOf, isDepartmentFlow } from '../../utils/departmentFlow.util.js'
import { renameDepartmentCategories } from '../../services/pettyCashCategoryRename.js'

/**
 * Ensure standard operational departments and their job categories exist.
 * Runs on every GET /departments, so it only creates or re-enables: it never deletes. The one-time
 * removal of obsolete departments / job categories is migration 20261210120000.
 */
const STANDARD_DEPARTMENT_CODES = ['RNM', 'CON', 'FNB', 'SEC', 'HK', 'EVT', 'ATT', 'MED', 'AMN']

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
      // Amenities Staff: verify residents' amenity bookings (QR / booking number) and mark arrivals in L3.
      code: 'AMN',
      name: 'Amenities',
      description: 'Amenity booking check-in',
      jobCategories: [{ code: 'AMN_OPS', name: 'Amenity Operations', description: 'Amenity booking check-in' }],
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

  // Ensure the CRM department exists. Its job categories are not stored in Active: they come live from Rely CRM.
  await getCrmDepartment()
}

/** Active designations of a department loaded with its `designations`, in order. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const designationsOf = (d: any): Array<{ id: string; name: string }> =>
  ((d.designations || []) as Designation[]).map((x) => ({ id: x.id, name: x.name }))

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
        {
          model: Designation,
          as: 'designations',
          where: { isActive: true },
          required: false,
          attributes: ['id', 'name', 'sortOrder'],
        },
      ],
      order: [
        ['name', 'ASC'],
        [{ model: Designation, as: 'designations' }, 'sortOrder', 'ASC'],
        [{ model: Designation, as: 'designations' }, 'name', 'ASC'],
      ],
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
          designations: designationsOf(d),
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
          designations: designationsOf(d),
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
        designations: designationsOf(d),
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

    // A custom department has no job categories of its own: it uses its workflow's (the standard
    // department of that flow), so its staff are picked from the same categories.
    const standardByCode = new Map(formattedDepartments.filter((d) => !d.isCustom).map((d) => [d.code, d]))
    const withWorkflowCategories = formattedDepartments.map((d) =>
      d.isCustom ? { ...d, jobCategories: (d.flowCode && standardByCode.get(d.flowCode)?.jobCategories) || [] } : d,
    )

    res.status(200).json({
      success: true,
      data: withWorkflowCategories,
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

const cleanName = (v: unknown) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '')

/** Super Admins and Admins manage departments. Returns the caller's id. */
async function requireDepartmentAdmin(req: AuthenticatedRequest, message: string): Promise<string | null> {
  const callerId = req.user?.id
  const ctx = callerId ? await AuthorizationService.getUserAuthorizationContext(callerId) : null
  if (!ctx || (!ctx.isSuperAdmin && !ctx.roles.includes('ADMIN'))) throw new HttpError(403, message)
  return callerId ?? null
}

/** No other active department has this name (case ignored). */
async function assertNameFree(name: string, exceptId?: string, transaction?: Transaction): Promise<void> {
  const clash = await Department.findOne({
    where: {
      isActive: true,
      ...(exceptId ? { id: { [Op.ne]: exceptId } } : {}),
      [Op.and]: [sequelize.where(sequelize.fn('LOWER', sequelize.col('name')), name.toLowerCase())],
    },
    attributes: ['id'],
    ...(transaction ? { transaction } : {}),
  })
  if (clash) throw new HttpError(409, `A department named "${name}" already exists.`)
}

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

/** Active job categories of a workflow: those of its standard department (code = flow). */
async function workflowJobCategories(flow: string | null, transaction?: Transaction): Promise<JobCategory[]> {
  if (!flow) return []
  const std = await Department.findOne({
    where: { code: flow },
    attributes: ['id'],
    ...(transaction ? { transaction } : {}),
  })
  if (!std) return []
  return JobCategory.findAll({
    where: { departmentId: std.id, isActive: true },
    order: [['name', 'ASC']],
    ...(transaction ? { transaction } : {}),
  })
}

const jobCategoryJson = (j: JobCategory) => ({ id: j.id, code: j.code, name: j.name, description: j.description })

async function departmentJson(dept: Department, transaction?: Transaction) {
  const flow = flowOf(dept)
  const designations = await Designation.findAll({
    where: { departmentId: dept.id, isActive: true },
    order: [
      ['sortOrder', 'ASC'],
      ['name', 'ASC'],
    ],
    ...(transaction ? { transaction } : {}),
  })
  return {
    id: dept.id,
    code: dept.code,
    flowCode: flow,
    isCustom: isCustomDepartment(dept),
    isActive: dept.isActive !== false,
    name: dept.name,
    description: dept.description,
    jobCategories: (await workflowJobCategories(flow, transaction)).map(jobCategoryJson),
    designations: designations.map((x) => ({ id: x.id, name: x.name })),
  }
}

/**
 * A flowCode from a request: one of the flows a custom department can use, or null (empty) for a
 * department without a workflow, which is for Admins only.
 */
function readFlowCode(raw: unknown): string | null {
  const flowCode = String(raw ?? '')
    .trim()
    .toUpperCase()
  if (!flowCode || flowCode === 'NONE') return null
  if (!isDepartmentFlow(flowCode) || !CUSTOM_DEPARTMENT_FLOWS.includes(flowCode)) {
    throw new HttpError(400, 'Choose a workflow from the list, or none for an Admins-only department.')
  }
  return flowCode
}

const describe = (name: string, flowCode: string | null) =>
  flowCode && isDepartmentFlow(flowCode) ? `${name} (${DEPARTMENT_FLOWS[flowCode]})` : `${name} (Admins only)`

/**
 * POST /departments: a new department. Body: { name, flowCode? }.
 * With a flowCode its staff work in that flow (L3 screens, tickets, roster, ...) under the department's
 * own name, with the flow's job categories (a custom department has none of its own). Without one it is
 * for Admins only: Operational Staff can't be put in it. Admins of any department hold one of its
 * designations (no workflow for them). Super Admins and Admins only.
 */
export async function createDepartment(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const callerId = await requireDepartmentAdmin(req, 'Only a Super Admin or an Admin can add departments.')

    const body = (req.body || {}) as Record<string, unknown>
    const name = cleanName(body.name)
    const flowCode = readFlowCode(body.flowCode ?? body.flow_code)
    if (!name) throw new HttpError(400, 'Enter a department name.')
    if (name.length > NAME_MAX) throw new HttpError(400, `Department names can be at most ${NAME_MAX} characters.`)

    await assertNameFree(name)

    const dept = await sequelize.transaction(async (transaction) => {
      const code = await uniqueCode(
        'D_',
        name,
        async (c) => (await Department.count({ where: { code: c }, transaction })) > 0,
      )
      return Department.create(
        {
          code,
          flowCode,
          name,
          // Company-wide: a department applies at every property.
          locationId: null,
          description: describe(name, flowCode),
          isActive: true,
          createdBy: callerId ?? null,
        },
        { transaction },
      )
    })

    res.status(201).json({ success: true, message: 'Department added', data: await departmentJson(dept) })
  } catch (err: unknown) {
    sendError(res, err)
  }
}

/* ------------------------------------------------------------------ managing departments */

/**
 * People holding a role in each department, and in each department × job category: active,
 * non-deleted user_locations rows of users who are not deleted.
 */
async function staffCounts(transaction?: Transaction): Promise<{
  byDepartment: Map<string, number>
  byDepartmentCategory: Map<string, number>
  /** People holding each designation (any role). */
  byDesignation: Map<string, number>
  /** Admins whose designation is in each department (Admin rows have no departmentId). */
  adminsByDepartment: Map<string, number>
}> {
  const opts = { type: QueryTypes.SELECT, ...(transaction ? { transaction } : {}) } as const
  const people = await sequelize.query<{ departmentId: string; n: number }>(
    `SELECT ul.departmentId, COUNT(DISTINCT ul.userId) AS n
       FROM user_locations ul
       JOIN users u ON u.id = ul.userId AND u.isDeleted = 0
      WHERE ul.isDeleted = 0 AND ul.isActive = 1 AND ul.departmentId IS NOT NULL
      GROUP BY ul.departmentId`,
    opts,
  )
  const cats = await sequelize.query<{ departmentId: string; jobCategoryId: string; n: number }>(
    `SELECT ul.departmentId, ul.jobCategoryId, COUNT(DISTINCT ul.userId) AS n
       FROM user_locations ul
       JOIN users u ON u.id = ul.userId AND u.isDeleted = 0
      WHERE ul.isDeleted = 0 AND ul.isActive = 1 AND ul.departmentId IS NOT NULL AND ul.jobCategoryId IS NOT NULL
      GROUP BY ul.departmentId, ul.jobCategoryId`,
    opts,
  )
  const titles = await sequelize.query<{ designationId: string; n: number }>(
    `SELECT ul.designationId, COUNT(DISTINCT ul.userId) AS n
       FROM user_locations ul
       JOIN users u ON u.id = ul.userId AND u.isDeleted = 0
      WHERE ul.isDeleted = 0 AND ul.isActive = 1 AND ul.designationId IS NOT NULL
      GROUP BY ul.designationId`,
    opts,
  )
  const admins = await sequelize.query<{ departmentId: string; n: number }>(
    `SELECT ds.departmentId, COUNT(DISTINCT ul.userId) AS n
       FROM user_locations ul
       JOIN users u ON u.id = ul.userId AND u.isDeleted = 0
       JOIN roles r ON r.id = ul.roleId AND r.code = 'ADMIN'
       JOIN designations ds ON ds.id = ul.designationId
      WHERE ul.isDeleted = 0 AND ul.isActive = 1
      GROUP BY ds.departmentId`,
    opts,
  )
  return {
    byDepartment: new Map(people.map((r) => [r.departmentId, Number(r.n)])),
    byDepartmentCategory: new Map(cats.map((r) => [`${r.departmentId}|${r.jobCategoryId}`, Number(r.n)])),
    byDesignation: new Map(titles.map((r) => [r.designationId, Number(r.n)])),
    adminsByDepartment: new Map(admins.map((r) => [r.departmentId, Number(r.n)])),
  }
}

/**
 * GET /departments/manage: every department (active or not) with its flow, its job categories (a
 * custom department's are its workflow's) and how many people work in each. For the Departments
 * screen in Global Settings.
 */
export async function getManagedDepartments(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    await requireDepartmentAdmin(req, 'Only a Super Admin or an Admin can manage departments.')
    await ensureStandardDepartmentsAndJobCategories()
    const departments = await Department.findAll({
      include: [
        { model: JobCategory, as: 'jobCategories', required: false, where: { isActive: true } },
        { model: Designation, as: 'designations', required: false },
      ],
      order: [
        ['name', 'ASC'],
        [{ model: JobCategory, as: 'jobCategories' }, 'name', 'ASC'],
        [{ model: Designation, as: 'designations' }, 'sortOrder', 'ASC'],
        [{ model: Designation, as: 'designations' }, 'name', 'ASC'],
      ],
    })
    const counts = await staffCounts()
    const catsOf = (d: Department) => (d as Department & { jobCategories?: JobCategory[] }).jobCategories || []
    const standardByCode = new Map(departments.filter((d) => !isCustomDepartment(d)).map((d) => [d.code, d]))
    res.status(200).json({
      success: true,
      data: departments.map((d) => {
        const flow = flowOf(d)
        const custom = isCustomDepartment(d)
        const source = custom ? (flow ? standardByCode.get(flow) : undefined) : d
        return {
          id: d.id,
          code: d.code,
          name: d.name,
          description: d.description,
          flowCode: flow,
          flowName: flow ? DEPARTMENT_FLOWS[flow] : null,
          isCustom: custom,
          isActive: d.isActive !== false,
          staffCount: counts.byDepartment.get(d.id) || 0,
          adminCount: counts.adminsByDepartment.get(d.id) || 0,
          designations: ((d as Department & { designations?: Designation[] }).designations || []).map((x) => ({
            id: x.id,
            name: x.name,
            isActive: x.isActive !== false,
            staffCount: counts.byDesignation.get(x.id) || 0,
          })),
          jobCategories: (source ? catsOf(source) : []).map((j) => ({
            ...jobCategoryJson(j),
            isActive: true,
            staffCount: counts.byDepartmentCategory.get(`${d.id}|${j.id}`) || 0,
          })),
        }
      }),
    })
  } catch (err: unknown) {
    sendError(res, err)
  }
}

/**
 * PATCH /departments/:id: change a custom department. Body (all optional): { name, flowCode, isActive }.
 * - flowCode can change only while nobody works in the department (their L3 screens and job
 *   categories would change). An empty flowCode makes it Admins only.
 * - isActive false (deactivate) only while nobody works in it.
 * Standard departments can't be changed. Job categories come from the workflow.
 */
export async function updateDepartment(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const callerId = await requireDepartmentAdmin(req, 'Only a Super Admin or an Admin can change departments.')
    const body = (req.body || {}) as Record<string, unknown>
    const result = await sequelize.transaction(async (transaction) =>
      applyDepartmentChange(String(req.params.id), body, callerId, transaction),
    )
    res.status(200).json({ success: true, message: 'Department saved', data: result })
  } catch (err: unknown) {
    sendError(res, err)
  }
}

/** Admin rows whose designation is in this department show its new name. */
async function syncAdminDepartmentLabels(departmentId: string, name: string, transaction: Transaction) {
  await sequelize.query(
    `UPDATE user_locations ul
       JOIN designations ds ON ds.id = ul.designationId AND ds.departmentId = :departmentId
       JOIN roles r ON r.id = ul.roleId AND r.code = 'ADMIN'
        SET ul.departmentLabel = :name`,
    { replacements: { departmentId, name }, transaction },
  )
}

/** DELETE /departments/:id: deactivate a custom department nobody works in. */
export async function deactivateDepartment(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const callerId = await requireDepartmentAdmin(req, 'Only a Super Admin or an Admin can change departments.')
    const result = await sequelize.transaction(async (transaction) =>
      applyDepartmentChange(String(req.params.id), { isActive: false }, callerId, transaction),
    )
    res.status(200).json({ success: true, message: 'Department deactivated', data: result })
  } catch (err: unknown) {
    sendError(res, err)
  }
}

async function applyDepartmentChange(
  id: string,
  body: Record<string, unknown>,
  callerId: string | null,
  transaction: Transaction,
) {
  const dept = await Department.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE })
  if (!dept) throw new HttpError(404, 'Department not found.')
  if (!isCustomDepartment(dept)) throw new HttpError(400, "Standard departments can't be changed.")

  const counts = await staffCounts(transaction)
  const staff = counts.byDepartment.get(dept.id) || 0
  const admins = counts.adminsByDepartment.get(dept.id) || 0
  const inUse = (what: string) =>
    new HttpError(
      409,
      `${staff} ${staff === 1 ? 'person works' : 'people work'} in ${dept.name}. Move them to another department before you ${what}.`,
      { staffCount: staff },
    )

  const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k)
  const wantActive = has('isActive') ? body.isActive !== false : dept.isActive !== false

  let name = dept.name
  if (has('name')) {
    name = cleanName(body.name)
    if (!name) throw new HttpError(400, 'Enter a department name.')
    if (name.length > NAME_MAX) throw new HttpError(400, `Department names can be at most ${NAME_MAX} characters.`)
  }
  if (wantActive && (name !== dept.name || dept.isActive === false)) await assertNameFree(name, dept.id, transaction)

  let flowCode: string | null = flowOf(dept)
  if (has('flowCode') || has('flow_code')) {
    const next = readFlowCode(body.flowCode ?? body.flow_code)
    if (next !== flowCode && staff > 0) throw inUse('change its workflow')
    flowCode = next
  }
  if (!wantActive && dept.isActive !== false && staff > 0) throw inUse('deactivate it')
  if (!wantActive && dept.isActive !== false && admins > 0) {
    throw new HttpError(
      409,
      `${admins} ${admins === 1 ? 'admin has' : 'admins have'} a designation in ${dept.name}. Give them another designation before you deactivate it.`,
      { adminCount: admins },
    )
  }

  const previousName = dept.name
  const renamed = name !== previousName
  await dept.update(
    {
      name,
      flowCode,
      locationId: null,
      description: describe(name, flowCode),
      isActive: wantActive,
      updatedBy: callerId,
    },
    { transaction },
  )
  // Admin rows show their designation's department by name: keep it in step.
  if (renamed) await syncAdminDepartmentLabels(dept.id, name, transaction)
  if (renamed) await renameDepartmentCategories(dept.id, previousName, name, transaction)
  return departmentJson(dept, transaction)
}

/* ------------------------------------------------------------------ designations */

const DESIGNATION_MAX = 100

/** Only Super Admins manage designations. Returns the caller's id. */
async function requireSuperAdmin(req: AuthenticatedRequest, message: string): Promise<string | null> {
  const callerId = req.user?.id
  const ctx = callerId ? await AuthorizationService.getUserAuthorizationContext(callerId) : null
  if (!ctx?.isSuperAdmin) throw new HttpError(403, message)
  return callerId ?? null
}

function readDesignationName(raw: unknown): string {
  const name = cleanName(raw)
  if (!name) throw new HttpError(400, 'Enter a designation name.')
  if (name.length > DESIGNATION_MAX) {
    throw new HttpError(400, `Designation names can be at most ${DESIGNATION_MAX} characters.`)
  }
  return name
}

/** No other active designation of the department has this name (case ignored). */
async function assertDesignationNameFree(
  departmentId: string,
  name: string,
  exceptId: string | undefined,
  transaction: Transaction,
): Promise<void> {
  const clash = await Designation.findOne({
    where: {
      departmentId,
      isActive: true,
      ...(exceptId ? { id: { [Op.ne]: exceptId } } : {}),
      [Op.and]: [sequelize.where(sequelize.fn('LOWER', sequelize.col('name')), name.toLowerCase())],
    },
    attributes: ['id'],
    transaction,
  })
  if (clash) throw new HttpError(409, `This department already has a designation called "${name}".`)
}

const designationJson = (d: Designation, staffCount = 0) => ({
  id: d.id,
  departmentId: d.departmentId,
  name: d.name,
  isActive: d.isActive !== false,
  staffCount,
})

/**
 * POST /departments/:id/designations: a new designation in a department (standard or custom).
 * Body: { name }. Super Admins only. A deactivated one of the same name is switched back on.
 */
export async function createDesignation(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const callerId = await requireSuperAdmin(req, 'Only a Super Admin can add designations.')
    const name = readDesignationName((req.body || {}).name)
    const result = await sequelize.transaction(async (transaction) => {
      const dept = await Department.findByPk(String(req.params.id), { transaction })
      if (!dept) throw new HttpError(404, 'Department not found.')
      if (dept.isActive === false) throw new HttpError(400, `${dept.name} is no longer active.`)
      await assertDesignationNameFree(dept.id, name, undefined, transaction)
      const off = await Designation.findOne({
        where: {
          departmentId: dept.id,
          isActive: false,
          [Op.and]: [sequelize.where(sequelize.fn('LOWER', sequelize.col('name')), name.toLowerCase())],
        },
        transaction,
      })
      if (off) {
        await off.update({ name, isActive: true, updatedBy: callerId }, { transaction })
        await UserLocation.update({ roleName: name }, { where: { designationId: off.id }, transaction })
        return off
      }
      const max = (await Designation.max('sortOrder', { where: { departmentId: dept.id }, transaction })) as
        number | null
      return Designation.create(
        {
          departmentId: dept.id,
          name,
          sortOrder: (max ?? 0) + 1,
          isActive: true,
          createdBy: callerId,
          updatedBy: callerId,
        },
        { transaction },
      )
    })
    res.status(201).json({ success: true, message: 'Designation added', data: designationJson(result) })
  } catch (err: unknown) {
    sendError(res, err)
  }
}

/**
 * PATCH /departments/designations/:designationId: rename or (de)activate a designation.
 * Body (optional): { name, isActive }. A rename shows on everyone holding it. Deactivating keeps it
 * on the people who hold it, but it can't be chosen for anyone else. Super Admins only.
 */
export async function updateDesignation(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const callerId = await requireSuperAdmin(req, 'Only a Super Admin can change designations.')
    const body = (req.body || {}) as Record<string, unknown>
    const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k)
    const result = await sequelize.transaction(async (transaction) => {
      const d = await Designation.findByPk(String(req.params.designationId), {
        transaction,
        lock: transaction.LOCK.UPDATE,
      })
      if (!d) throw new HttpError(404, 'Designation not found.')
      const name = has('name') ? readDesignationName(body.name) : d.name
      const isActive = has('isActive') ? body.isActive !== false : d.isActive !== false
      if (isActive && (name !== d.name || d.isActive === false)) {
        await assertDesignationNameFree(d.departmentId, name, d.id, transaction)
      }
      const renamed = name !== d.name
      await d.update({ name, isActive, updatedBy: callerId }, { transaction })
      if (renamed) await UserLocation.update({ roleName: name }, { where: { designationId: d.id }, transaction })
      const holders = (await staffCounts(transaction)).byDesignation.get(d.id) || 0
      return designationJson(d, holders)
    })
    res.status(200).json({ success: true, message: 'Designation saved', data: result })
  } catch (err: unknown) {
    sendError(res, err)
  }
}

function sendError(res: Response, err: unknown): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ success: false, message: err.message, ...(err.details ? { data: err.details } : {}) })
    return
  }
  const message = err instanceof Error ? err.message : 'Unknown error'
  res.status(500).json({ success: false, message })
}
