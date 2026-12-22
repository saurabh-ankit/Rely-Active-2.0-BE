import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

const mockState = {
  user: {
    id: 'sa-1',
    username: 'saurabh@gmail.com',
    email: 'saurabh@gmail.com',
    phone: '9876543098',
    passwordHash: 'hash',
    isCrmUser: false,
    crmJobCategoryCode: 'CRM_SALESADMIN',
    crmReportingToEmail: null as string | null,
    sourceSystem: 'CRM',
    update: vi.fn(async function (this: Record<string, unknown>, patch: Record<string, unknown>) {
      Object.assign(this, patch)
      return this
    }),
  },
  isCurrentlySuperAdmin: true,
  pushUserToCrm: vi.fn(async () => undefined),
  syncSuperAdminLocations: vi.fn(async () => undefined),
  assertCanDemoteSuperAdmin: vi.fn(async () => undefined),
  userLocationDestroy: vi.fn(async () => 1),
}

vi.mock('../../config/db/index.js', () => ({
  default: {
    transaction: vi.fn(async () => ({
      commit: vi.fn(async () => undefined),
      rollback: vi.fn(async () => undefined),
    })),
  },
}))

vi.mock('../../services/superAdmin.service.js', () => ({
  assertCallerIsSuperAdmin: vi.fn(async () => undefined),
  assertCanDemoteSuperAdmin: mockState.assertCanDemoteSuperAdmin,
  isSeededSuperAdmin: vi.fn(() => false),
  isSuperAdminRoleCode: (code?: string | null) => (code || '').toUpperCase() === 'SUPER_ADMIN',
  isUserSuperAdmin: vi.fn(async () => mockState.isCurrentlySuperAdmin),
  syncSuperAdminLocations: mockState.syncSuperAdminLocations,
}))

vi.mock('../../services/crmIntegration.service.js', () => ({
  CRM_USER_ROLE_CODE: 'CRM_USER',
  getCrmLinkState: vi.fn(async () => ({
    isSuperAdmin: mockState.isCurrentlySuperAdmin,
    isCrmUser: false,
    roles: mockState.isCurrentlySuperAdmin ? ['SUPER_ADMIN'] : [],
  })),
  getCrmUserOptions: vi.fn(),
  isCrmIntegrationEnabled: vi.fn(() => true),
  isCrmLinked: vi.fn(() => true),
  pushUserToCrm: mockState.pushUserToCrm,
  validateCrmAssignment: vi.fn(
    async (input: { jobCategoryCode?: string | null; reportingToEmail?: string | null }) => ({
      jobCategoryCode: input.jobCategoryCode || 'CRM_SALESMANAGER',
      jobCategoryName: 'Sales Manager',
      crmRole: 'salesmanager',
      reportingToEmail: input.reportingToEmail || null,
      crmReportingToId: null,
    }),
  ),
}))

vi.mock('../../services/userRoles.service.js', () => ({
  currentRoleInputs: vi.fn(async () => []),
  groupUserRoles: vi.fn(() => []),
  readRolesInput: vi.fn(() => null),
  resolveRoles: vi.fn(async () => []),
  syncUserRoles: vi.fn(async () => undefined),
}))

vi.mock('../../utils/reportingAdmin.util.js', () => ({
  adminLocIdsOf: vi.fn(async () => []),
  managerLocIdsOf: vi.fn(async () => []),
  setReportsTo: vi.fn(async () => undefined),
  setRoleReportsTo: vi.fn(async () => undefined),
  validateRoleReportsTo: vi.fn(async () => null),
  clearReportsAfterAdminChange: vi.fn(async () => undefined),
  RETIRED_ROLE_CODES: ['MANAGER'],
  validateReportingAdmins: vi.fn(async () => null),
}))

vi.mock('../../utils/usernameValidation.js', () => ({
  checkUsernameAvailability: vi.fn(async () => false),
}))

vi.mock('../../services/doctorSpecialization.service.js', () => ({
  getDoctorSpecializations: vi.fn(async () => []),
  getSpecializationsForUsers: vi.fn(async () => ({})),
  readSpecializationInput: vi.fn(() => ({})),
  syncDoctorSpecializations: vi.fn(async () => []),
}))

vi.mock('../../middlewares/s3/index.js', () => ({
  uploadFileToS3: vi.fn(),
  uploadBase64ToS3: vi.fn(async (v: string) => v),
}))

vi.mock('../../services/authorization.service.js', () => ({
  AuthorizationService: {
    getUserAuthorizationContext: vi.fn(async () => ({ isSuperAdmin: true, roles: ['SUPER_ADMIN'] })),
  },
}))

vi.mock('../../models/index.js', () => ({
  StaffAmenityAssignment: {},
  Amenity: {},
  PropertyAmenity: {},
  Designation: {},
  Department: {},
  JobCategory: {},
  Property: {},
  Role: {
    findByPk: vi.fn(async () => null),
    findOne: vi.fn(async ({ where }: { where: { code: string } }) => ({
      id: `role-${where.code}`,
      code: where.code,
    })),
  },
  UserLocation: {
    findOne: vi.fn(async () => null),
    destroy: mockState.userLocationDestroy,
  },
  UserDetail: {
    findOne: vi.fn(async () => ({
      id: 'detail-1',
      consultantFee: null,
      update: vi.fn(async () => undefined),
    })),
  },
  User: {
    findByPk: vi.fn(async () => mockState.user),
    findOne: vi.fn(async () => null),
  },
}))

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

describe('Active edit Super Admin rules', () => {
  beforeEach(() => {
    mockState.user.isCrmUser = false
    mockState.user.crmJobCategoryCode = 'CRM_SALESADMIN'
    mockState.user.crmReportingToEmail = null
    mockState.user.sourceSystem = 'CRM'
    mockState.isCurrentlySuperAdmin = true
    mockState.user.update.mockClear()
    mockState.pushUserToCrm.mockClear()
    mockState.syncSuperAdminLocations.mockClear()
    mockState.assertCanDemoteSuperAdmin.mockClear()
    mockState.userLocationDestroy.mockClear()
  })

  it('rejects changing a SUPER_ADMIN to a non-CRM_USER role like ADMIN or EMPLOYEE', async () => {
    const { updateUser } = await import('./user.controller.js')
    const req = {
      params: { id: 'sa-1' },
      user: { id: 'caller-sa' },
      headers: {},
      query: {},
      body: {
        roleCode: 'ADMIN',
        firstName: 'Saurabh',
        lastName: 'Kumar',
        email: 'saurabh@gmail.com',
        phone: '9876543098',
      },
    } as unknown as Request
    const res = makeRes()

    await updateUser(req, res as unknown as Response)

    expect(res.statusCode).toBe(400)
    expect((res.body as { message: string }).message).toBe('A Super Admin can only be changed to a CRM User role.')
  })

  it('allows demoting a SUPER_ADMIN to CRM_USER without properties and syncs to CRM', async () => {
    const { updateUser } = await import('./user.controller.js')
    const req = {
      params: { id: 'sa-1' },
      user: { id: 'caller-sa' },
      headers: {},
      query: {},
      body: {
        roleCode: 'CRM_USER',
        crmJobCategoryCode: 'CRM_SALESMANAGER',
        crmReportingToEmail: 'superadmin@rely.com',
        firstName: 'Saurabh',
        lastName: 'Kumar',
        email: 'saurabh@gmail.com',
        phone: '9876543098',
      },
    } as unknown as Request
    const res = makeRes()

    await updateUser(req, res as unknown as Response)

    expect(res.statusCode).toBe(200)
    expect(mockState.assertCanDemoteSuperAdmin).toHaveBeenCalledTimes(1)
    expect(mockState.userLocationDestroy).toHaveBeenCalledTimes(1)
    expect(mockState.user.isCrmUser).toBe(true)
    expect(mockState.user.crmJobCategoryCode).toBe('CRM_SALESMANAGER')
    expect(mockState.pushUserToCrm).toHaveBeenCalledTimes(1)
  })

  it('allows editing a SUPER_ADMIN while keeping SUPER_ADMIN and preserves CRM link fields', async () => {
    const { updateUser } = await import('./user.controller.js')
    const req = {
      params: { id: 'sa-1' },
      user: { id: 'caller-sa' },
      headers: {},
      query: {},
      body: {
        roleCode: 'SUPER_ADMIN',
        firstName: 'Saurabh',
        lastName: 'Updated',
        email: 'saurabh@gmail.com',
        phone: '9876543098',
      },
    } as unknown as Request
    const res = makeRes()

    await updateUser(req, res as unknown as Response)

    expect(res.statusCode).toBe(200)
    expect(mockState.user.sourceSystem).toBe('CRM')
    expect(mockState.user.crmJobCategoryCode).toBe('CRM_SALESADMIN')
    expect(mockState.syncSuperAdminLocations).toHaveBeenCalledTimes(1)
    expect(mockState.pushUserToCrm).toHaveBeenCalledTimes(1)
  })
})
