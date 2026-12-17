import { AssigneeType } from '../enums/asset.enum.js'
import { Asset, AssetAssignment, AssetCategory, AssetItem, User } from '../models/index.js'

type AssignmentWithRelations = AssetAssignment & {
  asset?: (Asset & { item?: (AssetItem & { category?: AssetCategory | null }) | null }) | null
  assigner?: User | null
}

export function formatResidentAsset(assignment: AssetAssignment): Record<string, unknown> {
  const a = assignment as AssignmentWithRelations
  const asset = a.asset
  return {
    assignmentId: a.id,
    assetId: a.assetId,
    assetName: asset?.item?.name ?? 'Asset',
    categoryName: asset?.item?.category?.name ?? null,
    assetTag: asset?.assetTag ?? null,
    serialNumber: asset?.serialNumber ?? null,
    condition: asset?.condition ?? null,
    assetStatus: asset?.status ?? null,
    assignedAt: a.assignedAt,
    expectedReturnDate: a.expectedReturnDate ?? null,
    returnedAt: a.returnedAt ?? null,
    returnCondition: a.returnCondition ?? null,
    notes: a.notes ?? null,
    assignedByName: a.assigner?.username ?? a.assigner?.email ?? null,
    status: a.returnedAt ? 'returned' : 'active',
  }
}

export async function listResidentAssets(residentId: string) {
  const rows = await AssetAssignment.findAll({
    where: { assigneeType: AssigneeType.RESIDENT, assigneeId: residentId },
    include: [
      {
        model: Asset,
        as: 'asset',
        include: [
          {
            model: AssetItem,
            as: 'item',
            attributes: ['id', 'name'],
            include: [{ model: AssetCategory, as: 'category', attributes: ['id', 'name'] }],
          },
        ],
      },
      { model: User, as: 'assigner', required: false, attributes: ['id', 'username', 'email'] },
    ],
    order: [['assignedAt', 'DESC']],
  })
  return rows.map(formatResidentAsset)
}
