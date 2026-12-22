import jwt from 'jsonwebtoken'

const MIN_JWT_SECRET_LENGTH = 32

function getJwtSecret(): string {
  const secret = (process.env.JWT_SECRET || '').trim()
  if (secret.length < MIN_JWT_SECRET_LENGTH) {
    throw new Error(`JWT_SECRET must be configured with at least ${MIN_JWT_SECRET_LENGTH} characters`)
  }
  return secret
}

/** Validates JWT_SECRET at process startup so the server never boots with a weak or missing secret. */
export function assertJwtSecretConfigured(): void {
  getJwtSecret()
}

export interface JwtPayloadData {
  userId: string
  email?: string | null
  companyId?: string | null
  defaultLocationId?: string | null
  roles: string[]
}

export function generateToken(payload: JwtPayloadData): string {
  return jwt.sign(payload, getJwtSecret(), { algorithm: 'HS256', expiresIn: '7d' })
}

export function verifyToken(token: string): JwtPayloadData {
  return jwt.verify(token, getJwtSecret(), { algorithms: ['HS256'] }) as JwtPayloadData
}
