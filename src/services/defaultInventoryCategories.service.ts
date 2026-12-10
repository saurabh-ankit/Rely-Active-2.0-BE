import { Op, fn, col, where as sqlWhere } from 'sequelize'
import { InventoryCategory, InventoryCategoryLocation, Property } from '../models/index.js'

/** Inventory categories every location must have. */
const DEFAULT_CATEGORIES = [{ name: 'Pharmacy', description: 'Medicines and pharmacy supplies' }]

/**
 * Makes sure each default category exists (matched by name, ignoring case) and is
 * available at the given locations — or at every active location when none are given.
 * Safe to run repeatedly. Returns how many category-location links it added.
 */
export async function ensureDefaultInventoryCategories(
  locationIds?: string[],
  userId: string | null = null,
): Promise<number> {
  let linkedCount = 0
  const ids =
    locationIds ??
    (await Property.findAll({ attributes: ['id'], where: { isDeleted: false } })).map((p) => p.id as string)

  for (const def of DEFAULT_CATEGORIES) {
    let category = await InventoryCategory.findOne({
      where: sqlWhere(fn('LOWER', fn('TRIM', col('name'))), def.name.toLowerCase()),
    })
    if (!category) {
      category = await InventoryCategory.create({
        name: def.name,
        description: def.description,
        isActive: true,
        createdBy: userId,
        updatedBy: userId,
      })
    }
    if (!ids.length) continue
    const linked = await InventoryCategoryLocation.findAll({
      attributes: ['locationId'],
      where: { categoryId: category.id, locationId: { [Op.in]: ids } },
    })
    const have = new Set(linked.map((l) => l.locationId))
    const missing = ids.filter((id) => !have.has(id))
    if (missing.length) {
      await InventoryCategoryLocation.bulkCreate(
        missing.map((locationId) => ({ categoryId: category.id, locationId, createdBy: userId, updatedBy: userId })),
      )
      linkedCount += missing.length
    }
  }
  return linkedCount
}
