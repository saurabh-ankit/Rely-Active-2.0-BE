import bcrypt from 'bcryptjs'
import sequelize from '../config/db/index.js'
import { Department, JobCategory, Property, Resource, Role, User, UserDetail, UserLocation } from '../models/index.js'
import { ensureDefaultInventoryCategories } from '../services/defaultInventoryCategories.service.js'

export async function seedRbacData() {
  /** What this run actually created; existing rows are never changed. */
  const added: string[] = []

  await sequelize.authenticate()

  // ── 1. Roles ───────────────────────────────────────────────────────────────
  const rolesData = [
    {
      name: 'Super Admin',
      code: 'SUPER_ADMIN',
      description: 'Platform-level administrator with full system access',
      isSystem: true,
    },
    { name: 'Admin', code: 'ADMIN', description: 'Property-level administrator', isSystem: true },
    { name: 'Department Manager', code: 'MANAGER', description: 'Department-level manager', isSystem: true },
    { name: 'Operational Staff', code: 'EMPLOYEE', description: 'Operational staff member', isSystem: true },
    { name: 'Doctor', code: 'DOCTOR', description: 'Medical practitioner', isSystem: true },
    { name: 'Nurse', code: 'NURSE', description: 'Nursing staff member', isSystem: true },
    { name: 'Caregiver', code: 'CAREGIVER', description: 'Assigned resident caregiver', isSystem: true },
  ]

  // Remove obsolete Resident role if present
  await Role.destroy({ where: { code: 'RESIDENT' } })

  const createdRoles: Record<string, Role> = {}
  for (const r of rolesData) {
    const [role, created] = await Role.findOrCreate({
      where: { code: r.code },
      defaults: r,
    })
    createdRoles[r.code] = role
    if (created) added.push(`role ${r.code}`)
  }

  // ── 2. Resources (Modules) ──────────────────────────────────────────────────
  const resourcesData = [
    {
      key: 'FNB',
      name: 'Food',
      description: 'Food & Beverage dining and orders',
    },
    {
      key: 'RESIDENT',
      name: 'Resident',
      description: 'Resident management & directory',
    },
    {
      key: 'EMPLOYEE',
      name: 'Employee',
      description: 'Employee directory & staff profiles',
    },
    {
      key: 'ROSTER',
      name: 'Shift & Roster',
      description: 'Shift & roster schedules',
    },
    {
      key: 'TICKETS',
      name: 'Ticket Management',
      description: 'Repair & Maintenance, Concierge, Housekeeping, Food Tickets',
    },
    {
      key: 'GNS',
      name: 'Gate & Security',
      description: 'Gate passes, visitor check-ins & security scans',
    },
    {
      key: 'INVENTORY',
      name: 'Inventory',
      description: 'Inventory & stock management',
    },
    {
      key: 'ASSET',
      name: 'Asset Management',
      description: 'Asset tracking & maintenance',
    },
    {
      key: 'MEDICAL',
      name: 'Medical',
      description: 'Medical dashboard, care tasks & records',
    },
    {
      key: 'BILLING',
      name: 'Billing',
      description: 'Invoices, payments & ledgers',
    },
    {
      key: 'EVENTS',
      name: 'Events',
      description: 'Community events & activities',
    },
    {
      key: 'SETTINGS',
      name: 'Settings',
      description: 'Property settings, feedback forms & advertisements',
    },
  ]

  for (const resItem of resourcesData) {
    const [, created] = await Resource.findOrCreate({
      where: { key: resItem.key },
      defaults: resItem,
    })
    if (created) added.push(`module ${resItem.key}`)
  }

  // ── 3. Departments ─────────────────────────────────────────────────────────
  const departmentsData = [
    { code: 'RNM', name: 'Repair & Maintenance', description: 'Maintenance & engineering services' },
    { code: 'CON', name: 'Concierge', description: 'Front desk & resident services' },
    { code: 'FNB', name: 'Food & Beverage', description: 'Dining, kitchen & catering' },
    { code: 'EVT', name: 'Events', description: 'Community events & activities' },
    { code: 'SEC', name: 'Gate & Security', description: 'Security guards & entry control' },
    { code: 'HK', name: 'Housekeeping', description: 'Cleaning & facilities upkeep' },
    { code: 'ATT', name: 'Attendance', description: 'Dine-in and event attendance' },
    { code: 'AMN', name: 'Amenities', description: 'Amenity booking check-in' },
    { code: 'MED', name: 'Medical', description: 'Medical & Healthcare Services' },
  ]

  // ── 4. Job Categories per Department ───────────────────────────────────────
  const jobCategoriesData = [
    // Repair & Maintenance (RNM)
    { departmentCode: 'RNM', code: 'RNM_ELEC', name: 'Electrical', description: 'Electrical maintenance & repairs' },
    { departmentCode: 'RNM', code: 'RNM_CARP', name: 'Carpentry', description: 'Carpentry & woodwork maintenance' },
    { departmentCode: 'RNM', code: 'RNM_PLUM', name: 'Plumbing', description: 'Plumbing maintenance & repairs' },
    {
      departmentCode: 'RNM',
      code: 'RNM_IT',
      name: 'Information Technology',
      description: 'Wi-Fi, internet, computer & other IT support',
    },
    { departmentCode: 'RNM', code: 'RNM_MISC', name: 'Miscellaneous', description: 'General & miscellaneous repairs' },

    // Concierge (CON)
    { departmentCode: 'CON', code: 'CON_HK', name: 'Housekeeping', description: 'Housekeeping & cleaning services' },
    { departmentCode: 'CON', code: 'CON_LAUNDRY', name: 'Laundry', description: 'Laundry & linen services' },
    {
      departmentCode: 'CON',
      code: 'CON_SUPPORT',
      name: 'Customer Support',
      description: 'Customer support & resident helpdesk',
    },
    {
      departmentCode: 'CON',
      code: 'CON_TRANS',
      name: 'Transportation',
      description: 'Transportation & shuttle services',
    },
    { departmentCode: 'CON', code: 'CON_OTHERS', name: 'Others', description: 'Other concierge services' },

    // Food & Beverage (FNB) - ONLY F&B Operations
    { departmentCode: 'FNB', code: 'FNB_OPS', name: 'F&B Operations', description: 'Food & Beverage Operations' },

    // Gate & Security (SEC) - ONLY Visitor Management
    { departmentCode: 'SEC', code: 'SEC_VISITOR', name: 'Visitor Management', description: 'Visitor Management' },

    // Housekeeping (HK) - ONLY Housekeeping Operations
    { departmentCode: 'HK', code: 'HK_OPS', name: 'Housekeeping Operations', description: 'Housekeeping Operations' },

    // Events (EVT) - ONLY Event Operations
    { departmentCode: 'EVT', code: 'EVT_OPS', name: 'Event Operations', description: 'Event Operations' },

    // Attendance (ATT)
    { departmentCode: 'ATT', code: 'ATT_OPS', name: 'Attendance Operations', description: 'Attendance Operations' },

    // Amenities (AMN)
    { departmentCode: 'AMN', code: 'AMN_OPS', name: 'Amenity Operations', description: 'Amenity booking check-in' },

    // Medical (MED)
    { departmentCode: 'MED', code: 'MED_INHOUSE', name: 'Inhouse', description: 'In-house Medical Staff' },
    { departmentCode: 'MED', code: 'MED_VISITING', name: 'Visiting', description: 'Visiting Medical Staff' },
  ]

  const createdDepartments: Record<string, Department> = {}
  for (const dep of departmentsData) {
    const [d, created] = await Department.findOrCreate({
      where: { code: dep.code },
      defaults: { ...dep, isActive: true },
    })
    createdDepartments[dep.code] = d
    if (created) added.push(`department ${dep.code}`)
  }

  for (const jc of jobCategoriesData) {
    const parentDept = createdDepartments[jc.departmentCode]
    if (parentDept) {
      const [, created] = await JobCategory.findOrCreate({
        where: { code: jc.code },
        defaults: {
          departmentId: parentDept.id,
          code: jc.code,
          name: jc.name,
          description: jc.description,
          isActive: true,
        },
      })
      if (created) added.push(`job category ${jc.code}`)
    }
  }

  // ── 5. Seed SUPER_ADMIN User ────────────────────────────────────────────────
  // The password is set only when the account is created; an existing account is never changed.
  const superAdminEmail = 'superadmin@rely.com'
  const defaultPassword = 'SuperAdmin@123'

  let superAdminUser = await User.findOne({ where: { email: superAdminEmail } })
  if (!superAdminUser) {
    superAdminUser = await User.create({
      username: 'superadmin',
      email: superAdminEmail,
      phone: '9999999999',
      passwordHash: await bcrypt.hash(defaultPassword, 10),
      status: 'ACTIVE',
      isActive: true,
      isDeleted: false,
    })
    added.push(`super admin ${superAdminEmail} (password: ${defaultPassword})`)
  }

  await UserDetail.findOrCreate({
    where: { userId: superAdminUser.id },
    defaults: {
      userId: superAdminUser.id,
      firstName: 'Super',
      lastName: 'Admin',
      dateOfJoining: '2026-08-28',
      employeeCode: 'EMP-20260828-0001',
    },
  })

  const superAdminRole = createdRoles['SUPER_ADMIN']
  if (superAdminRole) {
    const firstProperty = await Property.findOne()
    const locId = firstProperty?.id || '00000000-0000-0000-0000-000000000000'
    await UserLocation.findOrCreate({
      where: {
        userId: superAdminUser.id,
        roleId: superAdminRole.id,
      },
      defaults: {
        userId: superAdminUser.id,
        locId,
        roleId: superAdminRole.id,
        isActive: true,
      },
    })
  }

  // ── 6. Default inventory categories (Pharmacy) at every location ───────────
  const linked = await ensureDefaultInventoryCategories()
  if (linked > 0) added.push(`Pharmacy inventory category at ${linked} location(s)`)

  if (added.length === 0) {
    console.log('🌱 Base data already present: nothing to seed')
  } else {
    console.log(`🌱 Seeded ${added.length} missing item(s):`)
    added.forEach((item) => console.log(`   + ${item}`))
  }
}

if (process.argv[1]?.includes('seed.ts')) {
  seedRbacData()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('❌ Seeding failed:', err)
      process.exit(1)
    })
}
