import { Op, Sequelize, type WhereOptions } from 'sequelize'
import sequelize from '../config/db/index.js'
import {
  CareTask,
  CareTaskAssignment,
  Package,
  PackageSubscription,
  PackageSubscriptionFeature,
  Property,
  PropertyBlock,
  PropertyFloor,
  PropertyUnit,
  Resident,
  ResidentCareTaskCompletion,
  ResidentFamilyMember,
  SubscriptionStatus,
  User,
  UserDetail,
} from '../models/index.js'
import {
  getTodayDateStr,
  doesResidentMatchShiftScope,
  isTimeInShiftWindow,
  timeToMinutes,
  type EmployeeShiftScope,
} from '../mobile-app/L3/controllers/medical.controller.js'
import {
  careTaskExtraMinutes,
  DEFAULT_CARE_TASK_DURATION_MINUTES,
  formatCareTaskExtraTimeLabel,
  isCareTaskSlotOverdue,
  partitionGroupedCareTasksByOverdue,
  actionableFirst,
  isActionableGroup,
  prefersSlot,
} from '../utils/careTaskOverdue.util.js'
import { syncPackageTasksForResidents } from '../web-app/controllers/careTaskAssignment.controller.js'
import {
  careTaskAvailability,
  dueMoment,
  loadAvailability,
  nurseTaskAvailability,
  type Availability,
} from './residentAvailability.service.js'

/** The family member a task is for (null = the resident), for the nurse's patient label. */
const familyMemberInclude = {
  model: ResidentFamilyMember,
  as: 'familyMember',
  attributes: ['id', 'firstName', 'lastName', 'relation'],
  required: false,
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function patientOf(json: any): {
  familyMemberId: string | null
  familyMember: { id: string; firstName: string; lastName: string | null; relation: string | null } | null
  patientName: string
} {
  const fm = json.familyMember
  const resident = json.resident
  const familyMember = fm
    ? { id: fm.id, firstName: fm.firstName, lastName: fm.lastName || null, relation: fm.relation || null }
    : null
  const patientName = familyMember
    ? `${familyMember.firstName} ${familyMember.lastName || ''}`.trim()
    : `${resident?.firstName || ''} ${resident?.lastName || ''}`.trim()
  return { familyMemberId: json.familyMemberId ?? null, familyMember, patientName }
}

/**
 * Nurse visibility for care tasks. `null` fields mean unrestricted (admin).
 */
export interface CareTaskScope {
  residentIds: string[] | null
  shifts: EmployeeShiftScope[] | null
  /** Exact people on the nurse's care team; a family member's tasks need that member on the team. */
  subjects?: Array<{ residentId: string; familyMemberId: string | null }> | null
}

export type CareTaskTab = 'PENDING' | 'COMPLETED' | 'OVERDUE' | 'ALL'

interface AssignmentSlotData {
  id: string
  time: string
  frequency: number
  startDate: string | Date
  endDate: string | Date | null
  durationMinutes: number
  status: string
  isStopped: boolean
  source: string
  completionCount: number
  completedAt?: Date | string | null
  customInstructions?: string | null
  rawAssignment: Record<string, unknown>
  availability: Availability | null
}

interface GroupedCareAssignment {
  groupKey: string
  residentId: string
  familyMemberId: string | null
  familyMember: { id: string; firstName: string; lastName: string | null; relation: string | null } | null
  patientName: string
  taskId: string
  propertyId: string | null
  source: string
  sources: string[]
  billingType: string
  price: number
  frequency: number
  startDate: string | Date
  endDate: string | Date | null
  customInstructions: string | null
  status: string
  isStopped: boolean
  totalCompletionCount: number
  totalSlots: number
  resident: {
    id: string
    firstName?: string
    lastName?: string
    phone?: string | null
    unitId?: string | null
    unitNumber?: string | null
    blockName?: string | null
  } | null
  task: {
    id: string
    careTaskName?: string
    careTaskDescription?: string | null
    billingType?: string
    price?: number
    careTaskImage?: string | null
  } | null
  property: {
    id: string
    property_name?: string
  } | null
  carePackage: {
    id: string
    packageName?: string
  } | null
  packageInfo: {
    isIncludedInPackage: boolean
    packageName: string | null
    complimentaryCount: number
    remainingCount: number
    usedCount: number
    subscriptionStatus: string | null
  } | null
  slots: AssignmentSlotData[]
}

/**
 * Care tasks for the nurse Tasks tab.
 * PENDING / OVERDUE return assignments grouped by resident and task (split by schedule deadline);
 * COMPLETED returns completion records.
 */
export async function listNurseCareTasks(params: {
  targetDate: string
  tab: CareTaskTab
  search: string
  /** Limits completed tasks to those completed on targetDate (default: all-time). */
  dateScopeDay: boolean
  locationId: string | null
  scope: CareTaskScope
  nurseId: string | null
}) {
  const { locationId, nurseId: filterNurseId } = params
  const activeTab = params.tab
  const search = params.search.trim()
  const targetDateStr = params.targetDate
  const careTeamResidentIds = params.scope.residentIds
  const activeShifts = params.scope.shifts
  const todayStr = getTodayDateStr()
  const completedDayCondition: WhereOptions | null = params.dateScopeDay
    ? Sequelize.where(
        Sequelize.fn(
          'DATE',
          Sequelize.fn('CONVERT_TZ', Sequelize.col('ResidentCareTaskCompletion.completedAt'), '+00:00', '+05:30'),
        ),
        targetDateStr,
      )
    : null

  // 1. Ensure any bundled care package tasks are auto-synced
  if (locationId) {
    await syncPackageTasksForResidents(undefined, locationId)
  }

  // 2. Base Location Condition
  const locationWhere: WhereOptions = locationId
    ? {
        [Op.or]: [
          { propertyId: locationId },
          { propertyId: null },
          Sequelize.literal(
            `EXISTS (SELECT 1 FROM residents r WHERE r.id = CareTaskAssignment.residentId AND r.locId = ${sequelize.escape(locationId)})`,
          ),
        ],
      }
    : {}

  // 3. Build Pending Conditions
  const pendingAndConditions: WhereOptions[] = [
    { isDeleted: false },
    { status: 'ACTIVE' },
    { isStopped: false },
    {
      [Op.or]: [{ endDate: null }, { endDate: { [Op.gte]: todayStr } }],
    },
    {
      startDate: { [Op.lte]: targetDateStr },
    },
    ...(careTeamResidentIds ? [{ residentId: { [Op.in]: careTeamResidentIds } }] : []),
    ...(params.scope.subjects
      ? [
          {
            [Op.or]: params.scope.subjects.map((s) => ({ residentId: s.residentId, familyMemberId: s.familyMemberId })),
          },
        ]
      : []),
    Sequelize.literal(`
      EXISTS (
        SELECT 1 FROM residents r 
        WHERE r.id = CareTaskAssignment.residentId 
          AND r.isResiding = true 
          AND r.isDeleted = false
      )
    `),
    Sequelize.literal(`
      (
        (CareTaskAssignment.completedAt IS NULL OR DATE(CONVERT_TZ(CareTaskAssignment.completedAt, '+00:00', '+05:30')) != ${sequelize.escape(targetDateStr)})
        AND NOT EXISTS (
          SELECT 1 FROM resident_care_task_completions rctc 
          WHERE rctc.residentCareTaskAssignmentId = CareTaskAssignment.id 
            AND DATE(CONVERT_TZ(rctc.completedAt, '+00:00', '+05:30')) = ${sequelize.escape(targetDateStr)} 
            AND rctc.status = 'COMPLETED' 
            AND rctc.isDeleted = false
        )
      )
    `),
    Sequelize.literal(`
      (
        CareTaskAssignment.source != 'PACKAGE'
        OR (
          CareTaskAssignment.packageSubscriptionId IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM package_subscriptions ps
            WHERE ps.id = CareTaskAssignment.packageSubscriptionId
              AND ps.status = 'ACTIVE'
              AND ps.isDeleted = false
              AND (ps.endDate IS NULL OR DATE(ps.endDate) >= CURRENT_DATE)
          )
        )
      )
    `),
  ]

  if (locationId) {
    pendingAndConditions.push(locationWhere)
  }

  // 4. Completed count for header badges (pending/overdue come from partitioned groups)
  const completedCountWhere: Record<string | symbol, unknown> = {
    isDeleted: false,
    status: 'COMPLETED',
    ...(filterNurseId ? { completedBy: filterNurseId } : {}),
    ...(locationId
      ? {
          [Op.or]: [
            { propertyId: locationId },
            { propertyId: null },
            Sequelize.literal(
              `EXISTS (SELECT 1 FROM residents r WHERE r.id = ResidentCareTaskCompletion.residentId AND r.locId = ${sequelize.escape(locationId)} AND r.isResiding = true AND r.isDeleted = false)`,
            ),
          ],
        }
      : {
          [Op.and]: [
            Sequelize.literal(
              `EXISTS (SELECT 1 FROM residents r WHERE r.id = ResidentCareTaskCompletion.residentId AND r.isResiding = true AND r.isDeleted = false)`,
            ),
          ],
        }),
  }

  const completedCount = await ResidentCareTaskCompletion.count({
    where: completedDayCondition ? { [Op.and]: [completedCountWhere, completedDayCondition] } : completedCountWhere,
  })

  // ── If Tab is PENDING or OVERDUE ──
  if (activeTab === 'PENDING' || activeTab === 'OVERDUE') {
    if (search) {
      const searchPattern = `%${search}%`
      pendingAndConditions.push({
        [Op.or]: [
          { '$resident.firstName$': { [Op.like]: searchPattern } },
          { '$resident.lastName$': { [Op.like]: searchPattern } },
          { '$task.careTaskName$': { [Op.like]: searchPattern } },
        ],
      })
    }

    const assignments = await CareTaskAssignment.findAll({
      where: { [Op.and]: pendingAndConditions },
      include: [
        familyMemberInclude,
        {
          model: Resident,
          as: 'resident',
          attributes: ['id', 'firstName', 'lastName', 'phone', 'locId', 'unitId', 'isResiding'],
          where: { isDeleted: false, isResiding: true },
          required: true,
          include: [
            {
              model: PropertyUnit,
              as: 'unit',
              attributes: ['id', 'unit_number', 'floorId'],
              required: false,
              include: [
                {
                  model: PropertyFloor,
                  as: 'floor',
                  attributes: ['id', 'floor_name', 'blockId', 'is_virtual'],
                  required: false,
                  include: [
                    {
                      model: PropertyBlock,
                      as: 'block',
                      attributes: ['id', 'block_name'],
                      required: false,
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          model: CareTask,
          as: 'task',
          attributes: ['id', 'careTaskName', 'careTaskDescription', 'billingType', 'price', 'careTaskImage'],
          where: { isDeleted: false },
          required: false,
        },
        {
          model: Property,
          as: 'property',
          attributes: ['id', 'property_name'],
          required: false,
        },
        {
          model: Package,
          as: 'carePackage',
          attributes: ['id', 'packageName'],
          required: false,
        },
        {
          model: PackageSubscription,
          as: 'packageSubscription',
          attributes: ['id', 'status', 'startDate', 'endDate'],
          required: false,
        },
      ],
      order: [
        ['createdAt', 'DESC'],
        ['startDate', 'DESC'],
      ],
    })

    // Fetch package subscription features for complimentary quota
    const residentIds = [...new Set(assignments.map((a) => a.residentId).filter(Boolean))]
    const activeSubs =
      residentIds.length > 0
        ? await PackageSubscription.findAll({
            where: {
              residentId: { [Op.in]: residentIds },
              status: SubscriptionStatus.ACTIVE,
              isDeleted: false,
            },
            include: [
              {
                model: PackageSubscriptionFeature,
                as: 'packageSubscriptionFeatures',
                where: { isDeleted: false },
                required: false,
              },
              {
                model: Package,
                as: 'carePackage',
                attributes: ['id', 'packageName'],
                required: false,
              },
            ],
          })
        : []

    const subFeatureMap = new Map<
      string,
      {
        isIncludedInPackage: boolean
        packageName: string | null
        packageSubscriptionId?: string
        complimentaryCount: number
        remainingCount: number
        usedCount: number
        subscriptionStatus: string | null
      }
    >()

    for (const sub of activeSubs) {
      for (const feat of sub.packageSubscriptionFeatures || []) {
        subFeatureMap.set(`${sub.residentId}_${sub.familyMemberId ?? ''}_${feat.featureId}`, {
          isIncludedInPackage: true,
          packageName: sub.carePackage?.packageName || 'Care Package',
          packageSubscriptionId: sub.id,
          complimentaryCount: Number(feat.complimentaryCount) || 0,
          remainingCount: Number(feat.remainingCount) || 0,
          usedCount: Math.max(0, (Number(feat.complimentaryCount) || 0) - (Number(feat.remainingCount) || 0)),
          subscriptionStatus: sub.status,
        })
      }
    }

    // Filter assignments by active shift area and shift working hours
    let effectiveAssignments = assignments
    if (activeShifts && activeShifts.length > 0) {
      effectiveAssignments = assignments.filter((a) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const json = typeof a.toJSON === 'function' ? a.toJSON() : (a as any)
        const taskTime = json.time ? String(json.time) : null
        return activeShifts!.some(
          // On the care team, inside the shift's tower / floor / flat, and within its hours.
          (s) =>
            doesResidentMatchShiftScope(json.resident, s) &&
            isTimeInShiftWindow(taskTime, s.startMinutes, s.endMinutes),
        )
      })
    }

    // Group assignments by resident & task
    const groupMap = new Map<string, GroupedCareAssignment>()

    const availabilityContext = await loadAvailability(effectiveAssignments.map((a) => a.residentId))
    for (const a of effectiveAssignments) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const json = typeof a.toJSON === 'function' ? a.toJSON() : (a as any)
      const resId = String(json.residentId || '')
      const tId = String(json.taskId || '')
      // Per person: a family member's task never merges into the resident's.
      const fmId = String(json.familyMemberId || '')
      const groupKey = `${resId}_${fmId}_${tId}`

      const taskObj = json.task
      const resObj = json.resident
      const pkgObj = json.carePackage
      const isPkg = json.source === 'PACKAGE' && Boolean(json.packageSubscriptionId || json.carePackageId)
      const pkgInfo = isPkg
        ? subFeatureMap.get(`${resId}_${fmId}_${tId}`) || {
            isIncludedInPackage: true,
            packageName: pkgObj?.packageName || 'Care Package',
            complimentaryCount: 0,
            remainingCount: 0,
            usedCount: 0,
            subscriptionStatus: null,
          }
        : {
            isIncludedInPackage: false,
            packageName: null,
            complimentaryCount: 0,
            remainingCount: 0,
            usedCount: 0,
            subscriptionStatus: null,
          }

      if (!groupMap.has(groupKey)) {
        const unitObj = resObj?.unit
        const floorObj = unitObj?.floor
        const blockObj = floorObj?.block
        const unitNumber = unitObj?.unit_number || null
        const blockName = blockObj?.block_name || null

        groupMap.set(groupKey, {
          groupKey,
          residentId: resId,
          ...patientOf(json),
          taskId: tId,
          propertyId: json.propertyId || null,
          source: String(json.source || 'ADDON'),
          sources: [String(json.source || 'ADDON')],
          billingType: String(json.billingType || 'SESSION'),
          price: Number(json.price || 0),
          frequency: Number(json.frequency || 1),
          startDate: json.startDate,
          endDate: json.endDate || null,
          customInstructions: json.customInstructions || null,
          status: String(json.status || 'ACTIVE'),
          isStopped: Boolean(json.isStopped),
          totalCompletionCount: 0,
          totalSlots: 0,
          resident: resObj
            ? {
                id: resObj.id,
                firstName: resObj.firstName,
                lastName: resObj.lastName,
                phone: resObj.phone || null,
                unitId: resObj.unitId || null,
                unitNumber,
                blockName,
              }
            : null,
          task: taskObj
            ? {
                id: taskObj.id,
                careTaskName: taskObj.careTaskName || 'Care Task',
                careTaskDescription: taskObj.careTaskDescription || null,
                billingType: taskObj.billingType || 'SESSION',
                price: Number(taskObj.price || 0),
                careTaskImage: taskObj.careTaskImage || null,
              }
            : {
                id: tId,
                careTaskName: 'Care Task',
                careTaskDescription: null,
                billingType: 'SESSION',
                price: 0,
                careTaskImage: null,
              },
          property: json.property
            ? {
                id: json.property.id,
                property_name: json.property.property_name,
              }
            : null,
          carePackage: pkgObj
            ? {
                id: pkgObj.id,
                packageName: pkgObj.packageName,
              }
            : null,
          packageInfo: pkgInfo,
          slots: [],
        })
      } else {
        const existingGroup = groupMap.get(groupKey)!
        const curSource = String(json.source || 'ADDON')
        if (!existingGroup.sources.includes(curSource)) {
          existingGroup.sources.push(curSource)
        }
        if (curSource === 'PACKAGE' || pkgInfo.isIncludedInPackage) {
          existingGroup.source = 'PACKAGE'
          existingGroup.packageInfo = pkgInfo
          if (pkgObj) existingGroup.carePackage = { id: pkgObj.id, packageName: pkgObj.packageName }
        }
        if (!existingGroup.customInstructions && json.customInstructions) {
          existingGroup.customInstructions = json.customInstructions
        }
      }

      const group = groupMap.get(groupKey)!
      group.totalCompletionCount += Number(json.completionCount || 0)
      if (json.frequency && Number(json.frequency) > group.frequency) {
        group.frequency = Number(json.frequency)
      }

      const slotTime = String(json.time || '12:00 PM')
      const availability = nurseTaskAvailability(
        availabilityContext,
        json,
        careTaskAvailability(availabilityContext, json, dueMoment(targetDateStr, slotTime)),
      )
      const existingSlotIdx = group.slots.findIndex((s) => s.time === slotTime)

      const slotData: AssignmentSlotData = {
        id: String(json.id),
        time: slotTime,
        frequency: Number(json.frequency || 1),
        startDate: json.startDate,
        endDate: json.endDate || null,
        durationMinutes: Number(json.durationMinutes || DEFAULT_CARE_TASK_DURATION_MINUTES),
        status: String(json.status || 'ACTIVE'),
        isStopped: Boolean(json.isStopped),
        source: String(json.source || 'ADDON'),
        completionCount: Number(json.completionCount || 0),
        completedAt: json.completedAt || null,
        customInstructions: json.customInstructions || null,
        rawAssignment: json,
        availability,
      }

      if (existingSlotIdx >= 0) {
        if (prefersSlot(slotData, group.slots[existingSlotIdx]!)) {
          group.slots[existingSlotIdx] = slotData
        }
      } else {
        group.slots.push(slotData)
      }
    }

    const groupedAssignments = Array.from(groupMap.values())
      .filter((group) => group.slots.length > 0)
      .map((group) => {
        group.slots.sort((a, b) => timeToMinutes(a.time) - timeToMinutes(b.time))
        group.totalSlots = group.slots.length
        return group
      })

    const pendingGrouped = actionableFirst(partitionGroupedCareTasksByOverdue(groupedAssignments, false))
    const overdueGrouped = partitionGroupedCareTasksByOverdue(groupedAssignments, true)
    const data = activeTab === 'OVERDUE' ? overdueGrouped : pendingGrouped

    return {
      counts: {
        pending: pendingGrouped.filter(isActionableGroup).length,
        completed: completedCount,
        overdue: overdueGrouped.length,
      },
      data,
    }
  }

  // ── If Tab is COMPLETED ──
  const completedAndConditions: WhereOptions[] = [
    { isDeleted: false },
    { status: 'COMPLETED' },
    ...(filterNurseId ? [{ completedBy: filterNurseId }] : []),
    ...(completedDayCondition ? [completedDayCondition] : []),
    Sequelize.literal(`
      EXISTS (
        SELECT 1 FROM residents r 
        WHERE r.id = ResidentCareTaskCompletion.residentId 
          AND r.isResiding = true 
          AND r.isDeleted = false
      )
    `),
  ]

  if (locationId) {
    completedAndConditions.push({
      [Op.or]: [
        { propertyId: locationId },
        { propertyId: null },
        Sequelize.literal(
          `EXISTS (SELECT 1 FROM residents r WHERE r.id = ResidentCareTaskCompletion.residentId AND r.locId = ${sequelize.escape(locationId)})`,
        ),
      ],
    })
  }

  if (search) {
    const searchPattern = `%${search}%`
    completedAndConditions.push({
      [Op.or]: [
        { '$resident.firstName$': { [Op.like]: searchPattern } },
        { '$resident.lastName$': { [Op.like]: searchPattern } },
        { '$task.careTaskName$': { [Op.like]: searchPattern } },
      ],
    })
  }

  const completions = await ResidentCareTaskCompletion.findAll({
    where: { [Op.and]: completedAndConditions },
    include: [
      familyMemberInclude,
      {
        model: Resident,
        as: 'resident',
        attributes: ['id', 'firstName', 'lastName', 'phone', 'locId', 'unitId', 'isResiding'],
        where: { isDeleted: false, isResiding: true },
        required: true,
        include: [
          {
            model: PropertyUnit,
            as: 'unit',
            attributes: ['id', 'unit_number', 'floorId'],
            required: false,
            include: [
              {
                model: PropertyFloor,
                as: 'floor',
                attributes: ['id', 'floor_name', 'blockId', 'is_virtual'],
                required: false,
                include: [
                  {
                    model: PropertyBlock,
                    as: 'block',
                    attributes: ['id', 'block_name'],
                    required: false,
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        model: CareTask,
        as: 'task',
        attributes: ['id', 'careTaskName', 'careTaskDescription', 'billingType', 'price', 'careTaskImage'],
        required: false,
      },
      {
        model: User,
        as: 'completedByUser',
        attributes: ['id', 'email', 'phone', 'username'],
        required: false,
        include: [
          {
            model: UserDetail,
            as: 'profile',
            attributes: ['firstName', 'lastName', 'phone'],
            required: false,
          },
        ],
      },
      {
        model: CareTaskAssignment,
        as: 'assignment',
        attributes: [
          'id',
          'time',
          'durationMinutes',
          'frequency',
          'source',
          'billingType',
          'price',
          'startDate',
          'endDate',
          'customInstructions',
        ],
        required: false,
      },
      {
        model: Property,
        as: 'property',
        attributes: ['id', 'property_name'],
        required: false,
      },
    ],
    order: [['completedAt', 'DESC']],
    limit: 100,
  })

  const effectiveCompletions = completions

  const formattedCompletions = effectiveCompletions.map((c) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const json = typeof c.toJSON === 'function' ? c.toJSON() : (c as any)
    const resObj = json.resident
    const unitObj = resObj?.unit
    const floorObj = unitObj?.floor
    const blockObj = floorObj?.block
    const nurseProfile = json.completedByUser?.profile
    const nurseName = nurseProfile?.firstName
      ? `${nurseProfile.firstName} ${nurseProfile.lastName || ''}`.trim()
      : json.completedByUser?.username || 'Nurse'
    const extraMinutes = careTaskExtraMinutes(
      {
        time: json.assignment?.time,
        durationMinutes: json.assignment?.durationMinutes,
      },
      json.completedAt,
    )

    return {
      id: json.id,
      assignmentId: json.residentCareTaskAssignmentId,
      residentId: json.residentId,
      taskId: json.taskId,
      propertyId: json.propertyId || locationId,
      completedAt: json.completedAt,
      status: json.status || 'COMPLETED',
      description: json.description,
      notes: json.notes,
      nurseId: json.completedBy,
      nurseName,
      time: json.assignment?.time || '12:00 PM',
      extraMinutes,
      extraTimeLabel: formatCareTaskExtraTimeLabel(extraMinutes),
      source: json.assignment?.source || 'ADDON',
      billingType: json.assignment?.billingType || json.task?.billingType || 'SESSION',
      ...patientOf(json),
      resident: resObj
        ? {
            id: resObj.id,
            firstName: resObj.firstName,
            lastName: resObj.lastName,
            phone: resObj.phone || null,
            unitNumber: unitObj?.unit_number || null,
            blockName: blockObj?.block_name || null,
          }
        : null,
      task: json.task
        ? {
            id: json.task.id,
            careTaskName: json.task.careTaskName,
            billingType: json.task.billingType || 'SESSION',
            price: Number(json.task.price || 0),
            careTaskImage: json.task.careTaskImage || null,
          }
        : null,
    }
  })

  const resolvedCompletedCount = search ? formattedCompletions.length : completedCount

  // Build pending groups (shift-filtered) so badge counts split pending vs overdue.
  const pendingForCount = await CareTaskAssignment.findAll({
    where: { [Op.and]: pendingAndConditions },
    attributes: ['id', 'residentId', 'familyMemberId', 'taskId', 'time', 'durationMinutes', 'packageSubscriptionId'],
    include: [
      {
        model: Resident,
        as: 'resident',
        attributes: ['id', 'unitId', 'isResiding'],
        where: { isDeleted: false, isResiding: true },
        required: true,
        include: [
          {
            model: PropertyUnit,
            as: 'unit',
            attributes: ['id', 'floorId'],
            include: [
              {
                model: PropertyFloor,
                as: 'floor',
                attributes: ['id', 'blockId'],
              },
            ],
          },
        ],
      },
    ],
  })

  const countAvailability = await loadAvailability(pendingForCount.map((a) => a.residentId))
  const pendingGroupKeys = new Set<string>()
  const overdueGroupKeys = new Set<string>()
  for (const a of pendingForCount) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const json = typeof a.toJSON === 'function' ? a.toJSON() : (a as any)
    const taskTime = json.time ? String(json.time) : null
    const inShift =
      !activeShifts ||
      activeShifts.length === 0 ||
      activeShifts.some(
        // On the care team, inside the shift's tower / floor / flat, and within its hours.
        (s) =>
          doesResidentMatchShiftScope(json.resident, s) && isTimeInShiftWindow(taskTime, s.startMinutes, s.endMinutes),
      )
    if (!inShift) continue
    // Paused or hospitalized work is listed, but it isn't counted as something to do.
    const own = careTaskAvailability(countAvailability, json, dueMoment(targetDateStr, taskTime || '12:00 PM'))
    if (nurseTaskAvailability(countAvailability, json, own)) continue

    const slotTime = taskTime || '12:00 PM'
    const groupKey = `${json.residentId}_${json.familyMemberId || ''}_${json.taskId}`
    const slot = {
      time: slotTime,
      durationMinutes: Number(json.durationMinutes || DEFAULT_CARE_TASK_DURATION_MINUTES),
    }
    if (isCareTaskSlotOverdue(slot)) {
      overdueGroupKeys.add(groupKey)
    } else {
      pendingGroupKeys.add(groupKey)
    }
  }

  return {
    counts: {
      pending: pendingGroupKeys.size,
      completed: resolvedCompletedCount,
      overdue: overdueGroupKeys.size,
    },
    data: formattedCompletions,
  }
}
