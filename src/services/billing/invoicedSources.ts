import { Op, type Transaction } from 'sequelize'
import { ServiceType, VOID_INVOICE_STATUSES } from '../../enums/billing.enum.js'
import { Invoice, ServicesInvoice } from '../../models/index.js'

const LIVE_INVOICE = { isDeleted: false, status: { [Op.notIn]: [...VOID_INVOICE_STATUSES] } }

/**
 * Which of these source records (lab reports, orders, …) are on an invoice that isn't cancelled.
 * Once invoiced a record is locked: editing it would make the invoice disagree with its source.
 */
export async function invoicedSourceIds(
  serviceType: ServiceType,
  sourceIds: string[],
  transaction?: Transaction,
): Promise<Set<string>> {
  if (!sourceIds.length) return new Set()
  const rows = await ServicesInvoice.findAll({
    where: { serviceType, sourceId: [...new Set(sourceIds)], isDeleted: false },
    attributes: ['sourceId'],
    include: [
      {
        model: Invoice,
        as: 'invoice',
        attributes: [],
        required: true,
        where: LIVE_INVOICE,
      },
    ],
    ...(transaction ? { transaction } : {}),
  })
  return new Set(rows.map((r) => r.sourceId as string))
}

/** The live invoice each of these source records is on, by record id. */
export async function invoicesOfSources(serviceType: ServiceType, sourceIds: string[]): Promise<Map<string, Invoice>> {
  if (!sourceIds.length) return new Map()
  const rows = (await ServicesInvoice.findAll({
    where: { serviceType, sourceId: [...new Set(sourceIds)], isDeleted: false },
    attributes: ['sourceId'],
    include: [
      {
        model: Invoice,
        as: 'invoice',
        attributes: ['id', 'invoiceNumber', 'unitId', 'status', 'dueDate', 'createdAt'],
        required: true,
        where: LIVE_INVOICE,
      },
    ],
  })) as (ServicesInvoice & { invoice: Invoice })[]
  return new Map(rows.map((r) => [r.sourceId as string, r.invoice]))
}
