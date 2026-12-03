/**
 * Retire the Department Manager role: employees report to admins.
 *
 *   npx tsx src/scripts/retireManagers.ts            # dry run: prints the plan, changes nothing
 *   npx tsx src/scripts/retireManagers.ts --apply    # applies it (backup JSON written first)
 *   add --all-admin                                   # every manager becomes an admin
 *
 * For every active MANAGER row (one per user per property):
 *  - The property has another active admin  -> the person becomes an employee there
 *    (keeps department and job category).
 *  - The property has no other admin        -> the person becomes its admin
 *    (department and job category cleared: admins see every department).
 * Reporting rows that pointed at a manager who becomes an employee are removed (= "Not
 * reporting"); a manager who becomes an admin keeps them. Admins don't report to anyone, so a
 * promoted manager's own reporting row is removed.
 */
import fs from 'fs'
import path from 'path'
import { Op } from 'sequelize'
import sequelize from '../config/db/index.js'
import { EmployeeManager, Property, Role, User, UserDetail, UserLocation } from '../models/index.js'

const APPLY = process.argv.includes('--apply')
/** Make every manager an admin of their property (instead of admin only where there is none). */
const ALL_ADMIN = process.argv.includes('--all-admin')

type Row = UserLocation & { role?: Role; user?: User & { profile?: UserDetail } }

async function main() {
  await sequelize.authenticate()
  const [managerRole, adminRole, employeeRole] = await Promise.all(
    ['MANAGER', 'ADMIN', 'EMPLOYEE'].map((code) => Role.findOne({ where: { code } })),
  )
  if (!managerRole || !adminRole || !employeeRole) throw new Error('MANAGER / ADMIN / EMPLOYEE role missing')

  const managerRows = (await UserLocation.findAll({
    where: { roleId: managerRole.id, isDeleted: false },
    include: [{ model: User, as: 'user', include: [{ model: UserDetail, as: 'profile' }] }],
    order: [['createdAt', 'ASC']],
  })) as Row[]

  const properties = new Map((await Property.findAll({ attributes: ['id', 'property_name'] })).map((p) => [p.id, p]))
  const adminsAt = async (locId: string) =>
    (
      await UserLocation.findAll({
        where: { locId, roleId: adminRole.id, isDeleted: false, isActive: true },
        include: [{ model: User, as: 'user', where: { isDeleted: false, isActive: true }, attributes: ['id'] }],
        order: [['createdAt', 'ASC']],
      })
    ).map((r) => r.userId)

  // Decide per row. A manager promoted at a property counts as its admin for later rows there.
  const promotedAt = new Map<string, string>()
  const plan: Array<{
    row: Row
    name: string
    property: string
    to: 'ADMIN' | 'EMPLOYEE'
    reportsMoving: number
  }> = []
  for (const row of managerRows) {
    const admins = await adminsAt(row.locId)
    const hasAdmin = admins.length > 0 || promotedAt.has(row.locId)
    const to = ALL_ADMIN || !hasAdmin ? 'ADMIN' : 'EMPLOYEE'
    if (to === 'ADMIN') promotedAt.set(row.locId, row.userId)
    const prop = properties.get(row.locId)
    plan.push({
      row,
      name:
        `${row.user?.profile?.firstName || ''} ${row.user?.profile?.lastName || ''}`.trim() ||
        row.user?.username ||
        row.userId,
      property: prop?.property_name || row.locId,
      to,
      reportsMoving: await EmployeeManager.count({
        where: { managerId: row.userId, locId: row.locId, isDeleted: false },
      }),
    })
  }

  console.log(`\n${APPLY ? 'APPLYING' : 'DRY RUN'}: ${plan.length} manager role row(s)\n`)
  for (const p of plan) {
    console.log(
      `- ${p.name} @ ${p.property}: MANAGER -> ${p.to}` +
        `${p.to === 'ADMIN' ? ' (department cleared)' : ''}; ` +
        `${p.reportsMoving} report(s) ${p.to === 'ADMIN' ? 'stay with them (now admin)' : 'become Not reporting'}`,
    )
  }

  if (!APPLY) {
    console.log('\nNothing changed. Re-run with --apply to make these changes.')
    return
  }

  const backupDir = path.resolve('backups')
  fs.mkdirSync(backupDir, { recursive: true })
  const backupFile = path.join(backupDir, `retire-managers-${Date.now()}.json`)
  fs.writeFileSync(
    backupFile,
    JSON.stringify(
      {
        userLocations: managerRows.map((r) => r.toJSON()),
        employeeManagers: (
          await EmployeeManager.findAll({
            where: {
              [Op.or]: [
                { managerId: { [Op.in]: managerRows.map((r) => r.userId) } },
                { userId: { [Op.in]: managerRows.map((r) => r.userId) } },
              ],
            },
          })
        ).map((r) => r.toJSON()),
      },
      null,
      2,
    ),
  )
  console.log(`\nBackup written: ${backupFile}`)

  await sequelize.transaction(async (transaction) => {
    for (const p of plan) {
      const { row } = p
      if (p.to === 'ADMIN') {
        await row.update({ roleId: adminRole.id, departmentId: null, jobCategoryId: null }, { transaction })
        // Admins don't report to anyone.
        await EmployeeManager.destroy({ where: { userId: row.userId, locId: row.locId }, force: true, transaction })
      } else {
        await row.update({ roleId: employeeRole.id }, { transaction })
        // Their reports become "Not reporting" (no automatic replacement).
        await EmployeeManager.destroy({
          where: { managerId: row.userId, locId: row.locId },
          force: true,
          transaction,
        })
      }
    }
  })
  console.log('Applied.')
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })
