import { Op, type Transaction } from 'sequelize'
import { PettyCash, PettyCashCategory, VendorPayment } from '../models/index.js'

/**
 * Entries and expenses keep a copy of their category's name, and balances are totalled by that name,
 * so a rename has to reach them or the old and new names show up as two categories.
 */
export async function renameBookedCategory(categoryId: string, name: string, transaction: Transaction): Promise<void> {
  // `silent`: a rename is not an edit of the entry.
  await PettyCash.update({ category: name }, { where: { categoryId }, silent: true, transaction })
  await VendorPayment.update({ categoryName: name }, { where: { categoryId }, silent: true, transaction })
}

/**
 * A department without job categories has a petty cash category named after it. Renaming the department
 * renames that category too; left alone, a second one would be created under the new name.
 */
export async function renameDepartmentCategories(
  departmentId: string,
  previousName: string,
  name: string,
  transaction: Transaction,
): Promise<void> {
  const categories = await PettyCashCategory.findAll({
    where: { departmentId, isSystem: true, name: previousName.trim() },
    transaction,
  })
  for (const category of categories) {
    const taken = await PettyCashCategory.count({
      where: {
        locationId: category.locationId,
        departmentId,
        name: name.trim(),
        isDeleted: false,
        id: { [Op.ne]: category.id },
      },
      transaction,
    })
    if (taken) continue
    await category.update({ name: name.trim() }, { transaction })
    await renameBookedCategory(category.id, name.trim(), transaction)
  }
}
