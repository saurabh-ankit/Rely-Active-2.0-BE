import type { Response } from 'express'
import { hasPausedFoodPackage } from '../../../services/residentServiceStatus.service.js'
import { Op } from 'sequelize'
import {
  FnbDish,
  FnbGlobalMealSlot,
  FnbGlobalPackage,
  FnbMenuItem,
  FnbPropertyMealSlot,
  FnbPropertyPackage,
  FnbPropertySpecialSlot,
  FnbPropertySpecialSlotDish,
  FnbResidentOrder,
  FnbResidentOrderDetail,
  FnbResidentPackage,
  Resident,
  ResidentFamilyMember,
} from '../../../models/index.js'
import { FnbMealSlot, FnbOrderStatus } from '../../../enums/fnb.enum.js'
import type { AuthenticatedRequest } from '../../../middlewares/authenticate.js'
import { resolveHousehold } from '../../../utils/household.util.js'

/** Where clause for the signed-in person's own package (owner: no familyMemberId). */
function personalPackageScope(who: { residentId: string; familyMemberId: string | null }) {
  return who.familyMemberId
    ? { familyMemberId: who.familyMemberId }
    : { residentId: who.residentId, familyMemberId: null }
}

export async function getResidentDailyMenu(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const locId = (req.query.locationId as string) || (req.query.locId as string) || req.user?.defaultLocationId
    if (!locId) {
      res.status(400).json({ success: false, message: 'locationId is required' })
      return
    }

    const todayStr = (req.query.date as string) || new Date().toISOString().split('T')[0]
    const dateObj = new Date(todayStr + 'T00:00:00Z')
    const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
    const targetDayOfWeek = days[dateObj.getUTCDay()]

    // Fetch menu items filtered by location AND requested date/dayOfWeek schedule
    const menuItems = await FnbMenuItem.findAll({
      where: {
        locId,
        [Op.or]: [{ date: todayStr }, { dayOfWeek: targetDayOfWeek }, { dayOfWeek: targetDayOfWeek?.toUpperCase() }],
      },
      include: [
        {
          model: FnbDish,
          as: 'dish',
        },
      ],
    })

    const groupedSlots: Record<string, unknown[]> = {
      breakfast: [],
      lunch: [],
      snacks: [],
      dinner: [],
      mid_night_snacks: [],
      BREAKFAST: [],
      LUNCH: [],
      SNACKS: [],
      DINNER: [],
      MID_NIGHT_SNACKS: [],
    }

    menuItems.forEach((item) => {
      const plain = item.get({ plain: true }) as {
        id: string
        mealSlot?: string
        mealSlotId?: string
        dishId?: string
        dish?: {
          id?: string
          name?: string
          description?: string
          dietaryType?: string
          calories?: number
          imageUrl?: string
        }
      }
      const rawSlot = String(plain.mealSlot || '').trim()
      if (!rawSlot) return

      const dishObj = plain.dish
      const itemPrice =
        dishObj && (dishObj as unknown as { basePrice?: number }).basePrice !== undefined
          ? Number((dishObj as unknown as { basePrice?: number }).basePrice)
          : 0

      const formattedItem = {
        id: plain.id,
        dishId: dishObj?.id || plain.dishId || null,
        mealSlot: plain.mealSlot,
        mealSlotId: plain.mealSlotId,
        name: dishObj?.name || 'Dish Item',
        description: dishObj?.description || '',
        dietaryType: dishObj?.dietaryType || 'Veg',
        calories: dishObj?.calories || 250,
        imageUrl: dishObj?.imageUrl || null,
        price: itemPrice,
        basePrice: itemPrice,
        effectivePrice: itemPrice,
      }

      const keysToSet = new Set<string>()
      keysToSet.add(rawSlot)
      keysToSet.add(rawSlot.toLowerCase())
      keysToSet.add(rawSlot.toUpperCase())
      keysToSet.add(rawSlot.toLowerCase().replace(/[^a-z0-9]/g, '_'))
      keysToSet.add(rawSlot.toUpperCase().replace(/[^A-Z0-9]/g, '_'))
      keysToSet.add(rawSlot.toLowerCase().replace(/[^a-z0-9]/g, ''))

      keysToSet.forEach((k) => {
        if (!groupedSlots[k]) groupedSlots[k] = []
        if (!(groupedSlots[k] as Array<{ id: string }>).some((existing) => existing.id === formattedItem.id)) {
          groupedSlots[k].push(formattedItem)
        }
      })
    })

    // Fetch property meal slots for this location
    const propertyMealSlots = await FnbPropertyMealSlot.findAll({
      where: { locId },
      include: [{ model: FnbGlobalMealSlot, as: 'globalMealSlot' }],
    })

    // The signed-in person's own active package. Packages are personal: a
    // family member never falls back to the owner's package, and vice versa.
    const household = resolveHousehold(req)
    let activePkg: FnbResidentPackage | null = null

    if (household) {
      activePkg = await FnbResidentPackage.findOne({
        where: {
          ...personalPackageScope(household),
          status: ['active', 'ACTIVE', 'paused', 'PAUSED'],
        },
        include: [
          {
            model: FnbPropertyPackage,
            as: 'propertyPackage',
            include: [{ model: FnbGlobalPackage, as: 'globalPackage' }],
          },
        ],
        order: [['createdAt', 'DESC']],
      })
    }

    const globalSlots = await FnbGlobalMealSlot.findAll()
    const slotNameMap = new Map<string, string>()
    globalSlots.forEach((gs) => {
      if (gs.id) slotNameMap.set(gs.id, gs.name)
    })

    const formattedActivePackage = activePkg
      ? {
          id: activePkg.id,
          name: activePkg.propertyPackage?.globalPackage?.name || 'Active Package',
          code: activePkg.propertyPackage?.globalPackage?.code || 'PKG',
          dietaryType:
            activePkg.propertyPackage?.globalPackage?.dietaryType || activePkg.dietaryPreference || 'Standard',
          includedMealSlots: (activePkg.propertyPackage?.globalPackage?.includedMealSlots || []).map(
            (s: string) => slotNameMap.get(s) || s,
          ),
          status: activePkg.status || 'active',
          startDate: activePkg.startDate,
          endDate: activePkg.endDate || null,
        }
      : null

    res.status(200).json({
      success: true,
      data: {
        date: todayStr,
        locationId: locId,
        hasActivePackage: Boolean(formattedActivePackage),
        activePackage: formattedActivePackage,
        packageSubscription: formattedActivePackage,
        residentPackage: formattedActivePackage,
        foodPackage: formattedActivePackage,
        menu: groupedSlots,
        propertyMealSlots,
        menuItems,
      },
    })
  } catch (err) {
    console.error('Error fetching resident daily menu:', err)
    res.status(500).json({ success: false, message: 'Failed to fetch daily menu' })
  }
}

export async function getResidentSpecialMenu(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const locId = (req.query.locationId as string) || (req.query.locId as string) || req.user?.defaultLocationId
    if (!locId) {
      res.status(400).json({ success: false, message: 'locationId is required' })
      return
    }

    const slots = await FnbPropertySpecialSlot.findAll({
      where: { locId: String(locId), isActive: true },
      include: [
        {
          model: FnbPropertySpecialSlotDish,
          as: 'specialDishes',
          include: [{ model: FnbDish, as: 'dish' }],
        },
      ],
      order: [['createdAt', 'ASC']],
    })

    const formatted = slots.map((s) => {
      const plain = s.get({ plain: true }) as Record<string, unknown> & {
        price?: number
        specialDishes?: Array<{
          id: string
          dishId: string
          dish?: {
            id: string
            name: string
            description?: string
            dietaryType?: string
            imageUrl?: string
          }
        }>
      }
      return {
        ...plain,
        price: Number(plain.price || 0),
        dishes: (plain.specialDishes || []).map((sd) => ({
          id: sd.id,
          dishId: sd.dishId,
          name: sd.dish?.name || 'Special Dish',
          description: sd.dish?.description || '',
          dietaryType: sd.dish?.dietaryType || 'Veg',
          imageUrl: sd.dish?.imageUrl || null,
        })),
      }
    })

    res.status(200).json({
      success: true,
      data: formatted,
    })
  } catch (err) {
    console.error('Error fetching resident special menu:', err)
    res.status(500).json({ success: false, message: 'Failed to fetch special menu' })
  }
}

export async function placeMealOrder(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const rawOrdersList = Array.isArray(req.body.orders) && req.body.orders.length > 0 ? req.body.orders : [req.body]

    // Resolve authenticated resident or family member once
    const userId = req.user?.id
    let resident = await Resident.findByPk(userId)
    let familyMemberId: string | null = null

    if (!resident && userId) {
      const fm = await ResidentFamilyMember.findByPk(userId)
      if (fm) {
        familyMemberId = fm.id
        resident = await Resident.findByPk(fm.residentId)
      }
    }

    if (!resident) {
      res.status(404).json({ success: false, message: 'Resident account not found' })
      return
    }

    // Only the orderer's own package covers the meal, never the owner's or a family member's.
    const activePkg = await FnbResidentPackage.findOne({
      where: {
        ...personalPackageScope({ residentId: resident.id, familyMemberId }),
        status: ['active', 'ACTIVE'],
      },
      include: [
        {
          model: FnbPropertyPackage,
          as: 'propertyPackage',
          include: [{ model: FnbGlobalPackage, as: 'globalPackage' }],
        },
      ],
    })

    if (!activePkg && (await hasPausedFoodPackage(resident.id, familyMemberId))) {
      res.status(409).json({ success: false, message: 'Your food service is paused, so you cannot place orders' })
      return
    }

    const globalSlots = await FnbGlobalMealSlot.findAll()
    const slotMap = new Map<string, string>()
    globalSlots.forEach((gs) => {
      if (gs.id) slotMap.set(gs.id, gs.name)
    })

    const createdOrders: FnbResidentOrder[] = []

    for (const singleBody of rawOrdersList) {
      const {
        orderType = 'personal',
        orderMode,
        selectionType = 'dish',
        serviceType = 'room_service',
        date,
        mealSlotId,
        mealSlot,
        specialMealSlotId,
        items: rawItems,
        menuItemId: topMenuItemId,
        dishId: topDishId,
        quantity: topQuantity,
      } = singleBody

      const targetOrderType = orderMode || orderType
      const targetDate = date || new Date().toISOString().split('T')[0]

      let itemsPayload: Array<{
        dishId?: string
        menuItemId?: string
        specialMealSlotDishId?: string
        quantity?: number
        unitPrice?: number
      }> = Array.isArray(rawItems) ? rawItems : []

      if (itemsPayload.length === 0 && topDishId) {
        itemsPayload = [
          {
            dishId: topDishId,
            menuItemId: topMenuItemId || undefined,
            quantity: topQuantity || 1,
          },
        ]
      }

      if (itemsPayload.length === 0 && selectionType === 'dish') {
        continue
      }

      // Resolve meal slot string
      let resolvedMealSlot: string = (mealSlot as string) || 'breakfast'
      if (mealSlotId) {
        const pSlot = await FnbPropertyMealSlot.findByPk(mealSlotId, {
          include: [{ model: FnbGlobalMealSlot, as: 'globalMealSlot' }],
        })
        if (pSlot) {
          resolvedMealSlot = pSlot.globalMealSlot?.name || 'breakfast'
        } else {
          const gSlot = await FnbGlobalMealSlot.findByPk(mealSlotId)
          if (gSlot) resolvedMealSlot = gSlot.name
        }
      }

      // Determine package coverage for this specific meal slot
      let isPackageCovered = false
      if (targetOrderType === 'personal' && activePkg) {
        const gp = activePkg.propertyPackage?.globalPackage
        const includedSlots = gp?.includedMealSlots || []

        const targetSlotObj = mealSlotId
          ? await FnbPropertyMealSlot.findByPk(mealSlotId, {
              include: [{ model: FnbGlobalMealSlot, as: 'globalMealSlot' }],
            })
          : null

        const targetGlobalSlotId = targetSlotObj?.globalMealSlotId || null
        const targetSlotName = targetSlotObj?.globalMealSlot?.name || resolvedMealSlot

        isPackageCovered = includedSlots.some((inc: string) => {
          if (inc === targetGlobalSlotId || inc === mealSlotId) return true
          const incName = slotMap.get(inc) || inc
          return (
            incName.toLowerCase().replace(/[^a-z0-9]/g, '') === targetSlotName.toLowerCase().replace(/[^a-z0-9]/g, '')
          )
        })
      }

      const firstItem = itemsPayload[0]
      const totalQty = itemsPayload.reduce((sum, item) => sum + Number(item.quantity || 1), 0) || 1

      // Calculate item prices and total header amount
      let calculatedHeaderTotal = 0
      const detailsRecordsPayload = []

      for (const it of itemsPayload) {
        const targetDishId = it.dishId || firstItem?.dishId
        let unitPrice = Number(it.unitPrice || 0)

        if (!isPackageCovered && unitPrice === 0 && targetDishId) {
          const dishObj = await FnbDish.findByPk(targetDishId)
          if (dishObj && dishObj.basePrice) {
            unitPrice = Number(dishObj.basePrice)
          }
        }

        const qty = Number(it.quantity || 1)
        const itemAmount = isPackageCovered ? 0 : qty * unitPrice
        calculatedHeaderTotal += itemAmount

        if (targetDishId) {
          detailsRecordsPayload.push({
            dishId: targetDishId,
            mealSlotId: mealSlotId || null,
            specialMealSlotId: specialMealSlotId || null,
            specialMealSlotDishId: it.specialMealSlotDishId || null,
            quantity: qty,
            unitPrice: isPackageCovered ? 0 : unitPrice,
            amount: itemAmount,
            isPackageCovered,
            createdBy: req.user?.id || null,
          })
        }
      }

      if (!isPackageCovered && calculatedHeaderTotal === 0 && singleBody.totalAmount) {
        calculatedHeaderTotal = Number(singleBody.totalAmount)
      }

      const order = await FnbResidentOrder.create({
        locId: resident.locId,
        residentId: resident.id,
        familyMemberId,
        // Delivered to the flat the resident lives in when ordering (kept if they move later).
        unitId: resident.unitId,
        residentPackageId: activePkg?.id || null,
        date: targetDate,
        mealSlotId: mealSlotId || null,
        specialMealSlotId: specialMealSlotId || null,
        orderType: targetOrderType,
        selectionType,
        serviceType,
        quantity: totalQty,
        unitPrice: isPackageCovered ? 0 : detailsRecordsPayload[0]?.unitPrice || 0,
        totalAmount: isPackageCovered ? 0 : calculatedHeaderTotal,
        isPackageCovered,
        orderStatus: FnbOrderStatus.PLACED,
        menuItemId: firstItem?.menuItemId || topMenuItemId || null,
        dishId: firstItem?.dishId || topDishId || null,
        mealSlot: (resolvedMealSlot.toLowerCase().replace(/[^a-z0-9]/g, '_') as FnbMealSlot) || FnbMealSlot.BREAKFAST,
      })

      if (detailsRecordsPayload.length > 0) {
        try {
          const recordsToInsert = detailsRecordsPayload.map((rec) => ({
            ...rec,
            orderId: order.id,
            mealSlotId: null, // Avoid FK constraint mismatch on global/property slot ID
          }))
          await FnbResidentOrderDetail.bulkCreate(recordsToInsert)
        } catch (detailErr) {
          console.error('Error inserting order details:', detailErr)
        }
      }

      createdOrders.push(order)
    }

    if (createdOrders.length === 0) {
      res.status(400).json({
        success: false,
        message: 'Please select at least one dish item to place an order',
      })
      return
    }

    const isBatch = Array.isArray(req.body.orders)
    res.status(201).json({
      success: true,
      message: createdOrders.length > 1 ? 'Meal orders placed successfully' : 'Meal order placed successfully',
      data: isBatch ? createdOrders : createdOrders[0],
    })
  } catch (err) {
    console.error('Error placing meal order:', err)
    res.status(500).json({ success: false, message: 'Failed to place meal order' })
  }
}

export async function getResidentOrdersHistory(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const household = resolveHousehold(req)
    if (!household) {
      res.status(401).json({ success: false, message: 'Authentication required' })
      return
    }

    // Meals are personal, not shared with the flat: a family member sees only
    // their own orders, and the resident only theirs (familyMemberId IS NULL).
    const orders = await FnbResidentOrder.findAll({
      where: household.familyMemberId
        ? { familyMemberId: household.familyMemberId }
        : { residentId: household.residentId, familyMemberId: null },
      order: [['createdAt', 'DESC']],
      limit: 50,
    })

    res.status(200).json({
      success: true,
      data: orders,
    })
  } catch (err) {
    console.error('Error fetching resident orders history:', err)
    res.status(500).json({ success: false, message: 'Failed to fetch order history' })
  }
}
