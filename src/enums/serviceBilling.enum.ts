// Service billing and vendor settlement for Repair & Maintenance and Concierge tickets.

/** Who may do the work. BOTH: decided per ticket, by who is assigned. */
export enum ServiceExecutionType {
  IN_HOUSE = 'IN_HOUSE',
  THIRD_PARTY = 'THIRD_PARTY',
  BOTH = 'BOTH',
}

export enum ServiceChargeType {
  /** Covered by monthly maintenance: a ticket never gets a service charge. Materials are separate. */
  INCLUDED = 'INCLUDED',
  CHARGEABLE = 'CHARGEABLE',
}

export enum MaterialChargeType {
  CHARGEABLE = 'CHARGEABLE',
  NON_CHARGEABLE = 'NON_CHARGEABLE',
}

export enum ServiceBillingCycle {
  IMMEDIATE = 'IMMEDIATE',
  MONTHLY = 'MONTHLY',
}

export enum ServicePayer {
  CLIENT = 'CLIENT',
  RESIDENT = 'RESIDENT',
}

export enum CommissionType {
  PERCENTAGE = 'PERCENTAGE',
  FIXED = 'FIXED',
}

export enum VendorSettlementCycle {
  PER_TRANSACTION = 'PER_TRANSACTION',
  PERIODIC = 'PERIODIC',
}

export enum TicketChargeType {
  SERVICE = 'SERVICE',
  CONSUMABLE = 'CONSUMABLE',
  REPLACEMENT = 'REPLACEMENT',
  PURCHASE = 'PURCHASE',
}

export enum TicketChargeStatus {
  /** Entered, not confirmed by an admin yet. */
  DRAFT = 'DRAFT',
  CONFIRMED = 'CONFIRMED',
  WAIVED = 'WAIVED',
}

export enum VendorSettlementStatus {
  UNPAID = 'UNPAID',
  PARTIALLY_PAID = 'PARTIALLY_PAID',
  PAID = 'PAID',
}

export enum SettlementEntryType {
  /** Money given to the outsourced person, out of petty cash. */
  PAYMENT = 'PAYMENT',
  /** What the resident paid for the ticket, put back into petty cash. */
  RECOVERY = 'RECOVERY',
}

export enum ServiceBillingAuditEntity {
  RULE = 'RULE',
  TICKET_BILLING = 'TICKET_BILLING',
  CHARGE = 'CHARGE',
  SETTLEMENT = 'SETTLEMENT',
  /** An employee made outsourced or in-house, or their vendor details changed. */
  STAFF = 'STAFF',
}

export enum ServiceBillingAuditAction {
  CREATED = 'CREATED',
  UPDATED = 'UPDATED',
  REMOVED = 'REMOVED',
}
