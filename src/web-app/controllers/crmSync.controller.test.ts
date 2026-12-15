import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

const mockState = {
  users: [] as Array<Record<string, unknown>>,
  details: [] as Array<Record<string, unknown>>,
  locations: [] as Array<Record<string, unknown>>,
  superAdminRole: { id: 'role-sa', code: 'SUPER_ADMIN' },
  crmUserRole: { id: 'role-crm', code: 'CRM_USER' },
  linkState: { isSuperAdmin: false, isCrmUser: false, roles: [] as string[] },
  syncSuperAdminLocations: vi.fn(async (userId: string) => {
    mockState.locations = mockState.locations.filter((l) => l.userId !== userId)
    mockState.locations.push({ userId, locId: 'prop-1', roleId: 'role-sa', isDeleted: false })
  }),
  assertCanDemoteSuperAdmin: vi.fn(async (target: { username?: string | null; email?: string | null }) => {
    if (target.username === 'superadmin' || target.email === 'superadmin@rely.com') {
      const { HttpError } = await import('../../middlewares/error/http-error.js')
      throw new HttpError(400, 'The default Super Admin account cannot be changed to another role.')
    }
  }),
}

vi.mock('../../config/db/index.js', () => ({
  default: {
    transaction: async <T>(cb: (t: unknown) => Promise<T>) => cb({ LOCK: { UPDATE: 'UPDATE' } }),
  },
}))

vi.mock('../../services/superAdmin.service.js', () => ({
  assertCanDemoteSuperAdmin: mockState.assertCanDemoteSuperAdmin,
  syncSuperAdminLocations: mockState.syncSuperAdminLocations,
}))

vi.mock('../../services/crmIntegration.service.js', () => ({
  CRM_USER_ROLE_CODE: 'CRM_USER',
  createActiveSwitchCode: vi.fn(),
  getCrmLinkState: vi.fn(async () => mockState.linkState),
  isCrmIntegrationEnabled: vi.fn(() => true),
}))

vi.mock('../../services/authorization.service.js', () => ({
  AuthorizationService: {
    getUserAuthorizationContext: vi.fn(),
  },
}))

vi.mock('../../models/index.js', () => {
  const wrapUser = (row: Record<string, unknown>) => ({
    ...row,
    update: vi.fn(async (patch: Record<string, unknown>) => {
      Object.assign(row, patch)
      return row
    }),
  })

  return {
    Department: {},
    Property: {},
    EmployeeManager: {
      destroy: vi.fn(async () => 0),
    },
    Role: {
      findOne: vi.fn(async ({ where }: { where: { code: string } }) =>
        where.code === 'SUPER_ADMIN'
          ? mockState.superAdminRole
          : where.code === 'CRM_USER'
            ? mockState.crmUserRole
            : null,
      ),
    },
    User: {
      findByPk: vi.fn(async (id: string) => {
        const found = mockState.users.find((u) => u.id === id)
        return found ? wrapUser(found) : null
      }),
      findOne: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        if (typeof where.username === 'string') {
          const found = mockState.users.find((u) => u.username === where.username)
          return found ? wrapUser(found) : null
        }
        if (typeof where.email === 'string') {
          const found = mockState.users.find((u) => u.email === where.email && !u.isDeleted)
          return found ? wrapUser(found) : null
        }
        const orList = (where as Record<symbol, Array<{ email?: string; username?: string }>>)[
          Object.getOwnPropertySymbols(where)[0]!
        ]
        if (Array.isArray(orList)) {
          const emailVal = orList.find((c) => c.email)?.email
          const userVal = orList.find((c) => c.username)?.username
          const found = mockState.users.find((u) => u.email === emailVal || u.username === userVal)
          return found ? wrapUser(found) : null
        }
        return null
      }),
      create: vi.fn(async (payload: Record<string, unknown>) => {
        const row = { id: `active-${mockState.users.length + 1}`, ...payload }
        mockState.users.push(row)
        return wrapUser(row)
      }),
    },
    UserDetail: {
      count: vi.fn(async () => mockState.details.length),
      findOne: vi.fn(async ({ where }: { where: { userId: string } }) => {
        const found = mockState.details.find((d) => d.userId === where.userId)
        if (!found) return null
        return {
          ...found,
          update: vi.fn(async (patch: Record<string, unknown>) => {
            Object.assign(found, patch)
            return found
          }),
        }
      }),
      create: vi.fn(async (payload: Record<string, unknown>) => {
        mockState.details.push({ ...payload })
        return payload
      }),
    },
    UserLocation: {
      count: vi.fn(
        async ({ where }: { where: { userId: string } }) =>
          mockState.locations.filter((l) => l.userId === where.userId && !l.isDeleted).length,
      ),
      destroy: vi.fn(async ({ where }: { where: { userId: string; roleId?: string } }) => {
        mockState.locations = mockState.locations.filter(
          (l) => !(l.userId === where.userId && (!where.roleId || l.roleId === where.roleId)),
        )
        return 1
      }),
    },
  }
})

function makeRes() {
  const res = {
    statusCode: 200,
    body: null as unknown,
    status: vi.fn(function (this: typeof res, code: number) {
      this.statusCode = code
      return this
    }),
    json: vi.fn(function (this: typeof res, payload: unknown) {
      this.body = payload
      return this
    }),
  }
  return res
}

describe('syncFromCrm: Sales Admin <-> Super Admin parity', () => {
  beforeEach(() => {
    mockState.users = []
    mockState.details = []
    mockState.locations = []
    mockState.linkState = { isSuperAdmin: false, isCrmUser: false, roles: [] }
    mockState.syncSuperAdminLocations.mockClear()
    mockState.assertCanDemoteSuperAdmin.mockClear()
  })

  it('creates a new CRM salesadmin as an Active SUPER_ADMIN across all properties', async () => {
    const { syncFromCrm } = await import('./crmSync.controller.js')
    const req = {
      body: {
        crmUserId: 'crm-1',
        email: 'sales.admin@rely.com',
        fullName: 'Priya Sharma',
        phoneNumber: '9876543210',
        passwordHash: '$2b$10$hash',
        jobCategoryCode: 'CRM_SALESADMIN',
        crmRole: 'salesadmin',
        isSuperAdmin: true,
        isActive: true,
        isDeleted: false,
      },
    } as unknown as Request
    const res = makeRes()

    await syncFromCrm(req, res as unknown as Response)

    expect(res.statusCode).toBe(200)
    expect(mockState.users).toHaveLength(1)
    expect(mockState.users[0]).toMatchObject({
      email: 'sales.admin@rely.com',
      isCrmUser: false,
      crmJobCategoryCode: 'CRM_SALESADMIN',
      crmReportingToEmail: null,
      sourceSystem: 'CRM',
    })
    expect(mockState.syncSuperAdminLocations).toHaveBeenCalledTimes(1)
    expect((res.body as { data: { isSuperAdmin: boolean; isCrmUser: boolean } }).data).toMatchObject({
      isSuperAdmin: true,
      isCrmUser: false,
    })
  })

  it('promotes an existing CRM_USER to Active SUPER_ADMIN when role becomes salesadmin', async () => {
    mockState.users.push({
      id: 'active-1',
      username: 'mgr@rely.com',
      email: 'mgr@rely.com',
      isCrmUser: true,
      crmJobCategoryCode: 'CRM_SALESMANAGER',
      sourceSystem: 'CRM',
      isActive: true,
      isDeleted: false,
    })
    mockState.linkState = { isSuperAdmin: false, isCrmUser: true, roles: ['CRM_USER'] }

    const { syncFromCrm } = await import('./crmSync.controller.js')
    const req = {
      body: {
        activeUserId: 'active-1',
        email: 'mgr@rely.com',
        fullName: 'Rajesh Kumar',
        crmRole: 'salesadmin',
        isSuperAdmin: true,
        jobCategoryCode: 'CRM_SALESADMIN',
        isActive: true,
        isDeleted: false,
      },
    } as unknown as Request
    const res = makeRes()

    await syncFromCrm(req, res as unknown as Response)

    expect(res.statusCode).toBe(200)
    expect(mockState.users[0]).toMatchObject({
      isCrmUser: false,
      crmJobCategoryCode: 'CRM_SALESADMIN',
      crmReportingToEmail: null,
    })
    expect(mockState.syncSuperAdminLocations).toHaveBeenCalledWith('active-1', null, expect.anything())
  })

  it('demotes a non-seeded SUPER_ADMIN back to CRM_USER when role changes away from salesadmin', async () => {
    mockState.users.push({
      id: 'active-2',
      username: 'admin2@rely.com',
      email: 'admin2@rely.com',
      isCrmUser: false,
      crmJobCategoryCode: 'CRM_SALESADMIN',
      sourceSystem: 'CRM',
      isActive: true,
      isDeleted: false,
    })
    mockState.locations.push({ userId: 'active-2', locId: 'prop-1', roleId: 'role-sa', isDeleted: false })
    mockState.linkState = { isSuperAdmin: true, isCrmUser: false, roles: ['SUPER_ADMIN'] }

    const { syncFromCrm } = await import('./crmSync.controller.js')
    const req = {
      body: {
        activeUserId: 'active-2',
        email: 'admin2@rely.com',
        fullName: 'Admin Two',
        crmRole: 'salesmanager',
        isSuperAdmin: false,
        jobCategoryCode: 'CRM_SALESMANAGER',
        reportingToEmail: 'superadmin@rely.com',
        isActive: true,
        isDeleted: false,
      },
    } as unknown as Request
    const res = makeRes()

    await syncFromCrm(req, res as unknown as Response)

    expect(res.statusCode).toBe(200)
    expect(mockState.assertCanDemoteSuperAdmin).toHaveBeenCalledTimes(1)
    expect(mockState.locations).toHaveLength(0)
    expect(mockState.users[0]).toMatchObject({
      isCrmUser: true,
      crmJobCategoryCode: 'CRM_SALESMANAGER',
      crmReportingToEmail: 'superadmin@rely.com',
    })
  })

  it('blocks demoting or deleting the seeded superadmin from CRM', async () => {
    mockState.users.push({
      id: 'active-seed',
      username: 'superadmin',
      email: 'superadmin@rely.com',
      isCrmUser: false,
      sourceSystem: 'ACTIVE',
      isActive: true,
      isDeleted: false,
    })
    mockState.linkState = { isSuperAdmin: true, isCrmUser: false, roles: ['SUPER_ADMIN'] }

    const { syncFromCrm } = await import('./crmSync.controller.js')
    const req = {
      body: {
        activeUserId: 'active-seed',
        email: 'superadmin@rely.com',
        crmRole: 'salesmanager',
        isSuperAdmin: false,
        jobCategoryCode: 'CRM_SALESMANAGER',
        isActive: true,
        isDeleted: false,
      },
    } as unknown as Request
    const res = makeRes()

    await syncFromCrm(req, res as unknown as Response)

    expect(res.statusCode).toBe(400)
  })

  it('rejects overwriting an unrelated Active staff account with 409', async () => {
    mockState.users.push({
      id: 'active-nurse',
      username: 'nurse@rely.com',
      email: 'nurse@rely.com',
      isCrmUser: false,
      sourceSystem: 'ACTIVE',
      isActive: true,
      isDeleted: false,
    })
    mockState.linkState = { isSuperAdmin: false, isCrmUser: false, roles: ['NURSE'] }

    const { syncFromCrm } = await import('./crmSync.controller.js')
    const req = {
      body: {
        email: 'nurse@rely.com',
        fullName: 'Nurse Account',
        crmRole: 'salesadmin',
        isSuperAdmin: true,
        jobCategoryCode: 'CRM_SALESADMIN',
      },
    } as unknown as Request
    const res = makeRes()

    await syncFromCrm(req, res as unknown as Response)

    expect(res.statusCode).toBe(409)
  })
})
