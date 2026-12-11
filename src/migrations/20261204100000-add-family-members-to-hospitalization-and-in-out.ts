import { DataTypes, type QueryInterface } from 'sequelize'

const MEMBERS = 'resident_family_members'
const TABLES = [
  { table: 'resident_hospitalizations', index: 'idx_hospitalizations_family_member' },
  { table: 'resident_in_out_logs', index: 'idx_in_out_logs_family_member' },
]

/** Family members can be hospitalized and marked out like residents: a null familyMemberId means the resident. */
export async function up({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  if (!(await queryInterface.describeTable(MEMBERS)).isHospitalized) {
    await queryInterface.addColumn(MEMBERS, 'isHospitalized', {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    })
    console.log(`✅ Added ${MEMBERS}.isHospitalized`)
  }
  for (const { table, index } of TABLES) {
    if (!(await queryInterface.describeTable(table)).familyMemberId) {
      await queryInterface.addColumn(table, 'familyMemberId', { type: DataTypes.UUID, allowNull: true })
      console.log(`✅ Added ${table}.familyMemberId`)
    }
    const indexes = (await queryInterface.showIndex(table)) as Array<{ name: string }>
    if (!indexes.some((i) => i.name === index)) {
      await queryInterface.addIndex(table, ['familyMemberId'], { name: index })
    }
  }
}

export async function down({ context: queryInterface }: { context: QueryInterface }): Promise<void> {
  for (const { table } of TABLES) {
    if ((await queryInterface.describeTable(table)).familyMemberId) {
      await queryInterface.removeColumn(table, 'familyMemberId')
    }
  }
  if ((await queryInterface.describeTable(MEMBERS)).isHospitalized) {
    await queryInterface.removeColumn(MEMBERS, 'isHospitalized')
  }
}
