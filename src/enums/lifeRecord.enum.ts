export enum LifeRecordStatus {
  /** The MCCD process was started on the web and is waiting for a doctor. */
  DEATH_INITIATED = 'DEATH_INITIATED',
  /** A doctor confirmed the MCCD. Final: the person's services are stopped. */
  DEATH_RECORDED = 'DEATH_RECORDED',
  REJECTED = 'REJECTED',
  /** The death certificate details are saved, after the doctor's confirmation. */
  MCCD_COMPLETED = 'MCCD_COMPLETED',
}
