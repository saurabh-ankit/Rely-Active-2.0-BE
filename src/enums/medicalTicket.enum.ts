/**
 * Medical emergency tickets: a resident (or family member / guardian) asks for urgent medical help,
 * a Medical admin or Super admin assigns an on-duty doctor or nurse, who sees it, attends and
 * closes it; the resident then rates the help.
 *
 * OPEN → ASSIGNED → ACKNOWLEDGED → IN_PROGRESS → CLOSED, or CANCELLED before it is closed.
 */
export enum MedicalTicketStatus {
  /** Raised, nobody assigned yet. */
  OPEN = 'OPEN',
  /** A doctor or nurse is assigned but has not opened it yet. */
  ASSIGNED = 'ASSIGNED',
  /** The assigned doctor or nurse has seen it. */
  ACKNOWLEDGED = 'ACKNOWLEDGED',
  /** They are attending the resident. */
  IN_PROGRESS = 'IN_PROGRESS',
  /** Attended and closed by the doctor or nurse (with notes). */
  CLOSED = 'CLOSED',
  /** Raised by mistake or no longer needed. */
  CANCELLED = 'CANCELLED',
}

/** What kind of emergency the resident reports. */
export enum MedicalEmergencyType {
  FALL = 'FALL',
  BREATHING = 'BREATHING',
  CHEST_PAIN = 'CHEST_PAIN',
  UNCONSCIOUS = 'UNCONSCIOUS',
  BLEEDING = 'BLEEDING',
  HIGH_FEVER = 'HIGH_FEVER',
  OTHER = 'OTHER',
}

export const MEDICAL_EMERGENCY_TYPE_LABELS: Record<MedicalEmergencyType, string> = {
  [MedicalEmergencyType.FALL]: 'Fall or injury',
  [MedicalEmergencyType.BREATHING]: 'Difficulty breathing',
  [MedicalEmergencyType.CHEST_PAIN]: 'Chest pain',
  [MedicalEmergencyType.UNCONSCIOUS]: 'Unconscious or not responding',
  [MedicalEmergencyType.BLEEDING]: 'Heavy bleeding',
  [MedicalEmergencyType.HIGH_FEVER]: 'High fever',
  [MedicalEmergencyType.OTHER]: 'Other',
}

/**
 * A ticket's short title. Residents may send only text, a voice note or a photo (no type), so
 * without a type it is the start of their message, else what they attached.
 */
export function medicalTicketTitle(ticket: {
  emergencyType: MedicalEmergencyType
  description?: string | null
  attachments?: { photos?: string[]; audio?: string | null } | null
}): string {
  if (ticket.emergencyType !== MedicalEmergencyType.OTHER) return MEDICAL_EMERGENCY_TYPE_LABELS[ticket.emergencyType]
  const text = ticket.description?.replace(/\s+/g, ' ').trim()
  if (text) return text.length > 60 ? `${text.slice(0, 57)}…` : text
  if (ticket.attachments?.audio) return 'Voice note: medical help needed'
  if (ticket.attachments?.photos?.length) return 'Photo: medical help needed'
  return 'Medical help needed'
}

/** The care role of the doctor or nurse the ticket is assigned to. */
export enum MedicalTicketAssigneeRole {
  DOCTOR = 'DOCTOR',
  NURSE = 'NURSE',
}

/** One entry in a ticket's timeline. */
export enum MedicalTicketAction {
  CREATED = 'CREATED',
  ASSIGNED = 'ASSIGNED',
  REASSIGNED = 'REASSIGNED',
  ACKNOWLEDGED = 'ACKNOWLEDGED',
  STARTED = 'STARTED',
  CLOSED = 'CLOSED',
  CANCELLED = 'CANCELLED',
  FEEDBACK = 'FEEDBACK',
  REMINDER = 'REMINDER',
}

/** How the resident rated the help (same scale as ticket feedback). */
export enum MedicalTicketRating {
  GOOD = 'GOOD',
  AVERAGE = 'AVERAGE',
  POOR = 'POOR',
}

/** Statuses still waiting for, or receiving, help. */
export const ACTIVE_MEDICAL_TICKET_STATUSES: MedicalTicketStatus[] = [
  MedicalTicketStatus.OPEN,
  MedicalTicketStatus.ASSIGNED,
  MedicalTicketStatus.ACKNOWLEDGED,
  MedicalTicketStatus.IN_PROGRESS,
]
