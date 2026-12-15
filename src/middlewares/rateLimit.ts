import type { NextFunction, Request, Response } from 'express'

interface RateLimitBucket {
  count: number
  resetAt: number
}

/**
 * Fixed-window per-IP rate limiter for sensitive auth and switch-token endpoints.
 */
export function createRateLimiter(options: { windowMs: number; max: number; message?: string }) {
  const buckets = new Map<string, RateLimitBucket>()
  const { windowMs, max, message = 'Too many requests, please try again later.' } = options

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now()
    if (buckets.size > 5000) {
      for (const [k, b] of buckets.entries()) {
        if (b.resetAt <= now) buckets.delete(k)
      }
    }

    const key = req.ip || req.socket?.remoteAddress || 'unknown'
    const current = buckets.get(key)
    if (!current || current.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs })
      next()
      return
    }

    current.count += 1
    if (current.count > max) {
      res.status(429).json({ success: false, message })
      return
    }
    next()
  }
}
