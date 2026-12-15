export enum ResidentType {
  /** Right To Live (RTL): occupies the apartment until cancellation or demise. */
  RIGHT_TO_LIVE = 'RIGHT_TO_LIVE',
  /** Rental: 11-month renewable contract on a vacant RTL apartment. */
  RENTAL = 'RENTAL',
  SHORT_STAY = 'SHORT_STAY',
}

export enum OwnershipType {
  PRIMARY = 'PRIMARY',
  CO_OWNER = 'CO_OWNER',
  DEPENDENT = 'DEPENDENT',
}

export enum ResidentStatus {
  PENDING = 'PENDING',
  ACTIVE = 'ACTIVE',
  INACTIVE = 'INACTIVE',
  MOVED_OUT = 'MOVED_OUT',
}

export enum Gender {
  MALE = 'MALE',
  FEMALE = 'FEMALE',
  OTHER = 'OTHER',
}

export enum CareLevel {
  STABLE = 'STABLE',
  MODERATE = 'MODERATE',
  CRITICAL = 'CRITICAL',
}
