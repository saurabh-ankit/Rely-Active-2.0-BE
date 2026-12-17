import 'dotenv/config'
import path from 'node:path'
import cors from 'cors'
import express from 'express'
import helmet from 'helmet'
import { pinoHttp } from 'pino-http'
import { logger } from './config/logger.js'
import { errorHandler } from './middlewares/error/errorHandler.js'
import { notFound } from './middlewares/error/notFound.js'
import { apiRouter } from './web-app/routes/index.js'
import { mobileApiRouter } from './mobile-app/routes/index.js'

const corsOrigins = (process.env.CORS_ORIGINS || 'http://localhost:5173,http://localhost:5174')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean)

export function createApp() {
  const app = express()
  app.disable('x-powered-by')
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      crossOriginOpenerPolicy: false,
    }),
  )
  app.use(
    cors({
      origin: (origin, callback) => {
        // Allow requests with no origin (like mobile apps, curl, postman)
        if (!origin) return callback(null, true)

        // Allow configured CORS_ORIGINS, plus explicit localhost origins in non-production
        if (
          corsOrigins.includes(origin) ||
          (process.env.NODE_ENV !== 'production' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))
        ) {
          return callback(null, true)
        }

        callback(new Error(`Origin ${origin} not allowed by CORS`))
      },
      credentials: true,
    }),
  )
  app.use(express.json({ limit: '10mb' }))
  app.use(
    pinoHttp({
      logger,
      customSuccessMessage: (req, res, responseTime) => {
        return `${req.method} ${req.url} ${res.statusCode} - ${responseTime}ms`
      },
      customErrorMessage: (req, res, err) => {
        return `${req.method} ${req.url} ${res.statusCode} - ${err.message}`
      },
      serializers: {
        req: (req) => ({
          method: req.method,
          url: req.url,
        }),
        res: (res) => ({
          statusCode: res.statusCode,
        }),
      },
    }),
  )

  // Static uploads directory
  app.use('/uploads', express.static(path.join(process.cwd(), 'uploads')))

  app.get('/health', (_request, response) => response.json({ status: 'ok', service: 'rely-active-backend' }))

  // Mobile API Router (/api/v1/mobile/l1 for Resident, /api/v1/mobile/l3 for Staff/Technician)
  app.use('/api/v1/mobile', mobileApiRouter)

  app.use('/api/v1', apiRouter)

  app.use(notFound)
  app.use(errorHandler)
  return app
}
