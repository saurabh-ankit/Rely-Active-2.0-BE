import { randomBytes, randomInt } from 'node:crypto'

/**
 * Codes on an amenity booking:
 * - bookingRef: what a resident reads out at the amenity, e.g. "AMN-261216-4K7Q" (day booked + 4 letters/digits
 *   without look-alikes such as 0/O and 1/I).
 * - qrToken: the secret in the booking's QR code. Random, so a QR code cannot be guessed from a booking id.
 *   The QR code holds `RELY-AMN:<qrToken>`.
 */

const REF_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
export const QR_PREFIX = 'RELY-AMN:'

const pad = (n: number) => String(n).padStart(2, '0')

export function newBookingRef(day: Date = new Date()): string {
  const date = `${pad(day.getFullYear() % 100)}${pad(day.getMonth() + 1)}${pad(day.getDate())}`
  let suffix = ''
  for (let i = 0; i < 4; i++) suffix += REF_ALPHABET[randomInt(REF_ALPHABET.length)]
  return `AMN-${date}-${suffix}`
}

export const newQrToken = (): string => randomBytes(16).toString('hex')

/** What the QR code shows for a booking. */
export const qrPayloadOf = (qrToken: string | null | undefined): string | null =>
  qrToken ? `${QR_PREFIX}${qrToken}` : null

/** The token in a scanned QR code (with or without the prefix), or null when it is not one of ours. */
export function qrTokenFromScan(raw: unknown): string | null {
  const value = String(raw ?? '').trim()
  const token = value.toUpperCase().startsWith(QR_PREFIX) ? value.slice(QR_PREFIX.length) : value
  return /^[a-f0-9]{32}$/i.test(token) ? token.toLowerCase() : null
}

/** A typed booking number, tidied: upper case, no spaces; "amn 261216 4k7q" → "AMN-261216-4K7Q". */
export function normalizeBookingRef(raw: unknown): string | null {
  const compact = String(raw ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
  const m = /^AMN(\d{6})([A-Z0-9]{4})$/.exec(compact)
  return m ? `AMN-${m[1]}-${m[2]}` : null
}
