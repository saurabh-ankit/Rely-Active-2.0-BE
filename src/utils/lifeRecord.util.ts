import { HttpError } from '../middlewares/error/http-error.js'
import { localDayBounds } from './billing/dates.js'

/** The instant of "HH:mm" on a YYYY-MM-DD day in Indian time. */
export function momentOfDeath(date: string, time: string): Date {
  const [hours = 0, minutes = 0] = time.split(':').map(Number)
  return new Date(localDayBounds(date, date)[0].getTime() + (hours * 60 + minutes) * 60_000)
}

/** Neither time may be in the future, and the doctor's may not be before the incident. */
export function assertValidDeathMoment(at: Date, now: Date = new Date(), incidentAt?: Date): void {
  if (at > now) throw new HttpError(400, 'Date and time cannot be in the future')
  // Screens work in whole minutes, so compare the incident by its minute.
  if (incidentAt && at.getTime() < Math.floor(incidentAt.getTime() / 60_000) * 60_000) {
    throw new HttpError(400, 'Date and time cannot be before the initiated date and time')
  }
}
