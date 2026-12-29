/** Ticket costs as the resident app shows them. */
import { ServiceBillingRule, type Ticket } from '../models/index.js'
import { pickRule, termsOf } from '../utils/serviceBilling.util.js'
import {
  residentCharging,
  residentTerms,
  type ResidentCharging,
  type ResidentTerms,
} from '../utils/residentCharging.util.js'
import { getTaxConfig } from './billing/tax.service.js'
import { getChargingOfTickets } from './ticketCharge.service.js'

/** Looks up what a ticket of a job category would cost at this property; null while it has no rule for it. */
export async function residentTermsLookup(
  locationId: string,
): Promise<(jobCategoryId: string | null) => (ResidentTerms & { plusGst: boolean }) | null> {
  const [rules, tax] = await Promise.all([ServiceBillingRule.findAll({ where: { locationId } }), getTaxConfig()])
  return (jobCategoryId) => {
    const rule = pickRule(rules, jobCategoryId)
    return rule && { ...residentTerms(termsOf(rule)), plusGst: tax.gstEnabled }
  }
}

/** A resident may only see and act on their household's tickets: those of its flat, or that it raised. */
export const isHouseholdTicket = (
  ticket: Pick<Ticket, 'unitId' | 'residentId'>,
  resident: { id: string; unitId?: string | null },
) => ticket.residentId === resident.id || (!!ticket.unitId && ticket.unitId === resident.unitId)

/** The costs of this household's tickets, by ticket id. Other tickets, and those without costs, are left out. */
export async function getResidentCharging(
  tickets: Ticket[],
  resident: { id: string; unitId?: string | null },
): Promise<Map<string, ResidentCharging>> {
  const own = tickets.filter((ticket) => isHouseholdTicket(ticket, resident))
  if (own.length === 0) return new Map()
  const [charging, tax] = await Promise.all([getChargingOfTickets(own), getTaxConfig()])
  return new Map(
    own.flatMap((ticket) => {
      const { billing, charges, invoices } = charging.get(ticket.id)!
      const costs = residentCharging({
        ticket,
        terms: billing?.hasRule ? billing : null,
        charges,
        invoices,
        gstEnabled: tax.gstEnabled,
      })
      return costs ? [[ticket.id, costs]] : []
    }),
  )
}
