import type { NextFunction, Request, Response } from 'express'
import multer from 'multer'
import type { EvidenceFiles } from '../services/taskOccurrence.service.js'
import { upload } from './upload.js'

/** Evidence for a task item arrives as `photos_<task item id>` (up to 10 files each, 30 in all). */
export const EVIDENCE_FIELD_PREFIX = 'photos_'

const anyUpload = upload.any()

/** Returns multer failures (file too large, too many files) as 400s. */
export function handleTaskEvidenceUpload(req: Request, res: Response, next: NextFunction): void {
  anyUpload(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      res.status(400).json({
        success: false,
        message: err.code === 'LIMIT_FILE_SIZE' ? 'Each file must be 10MB or smaller' : err.message,
      })
      return
    }
    if (err) {
      next(err)
      return
    }
    next()
  })
}

/** The uploaded files, grouped by the task item they are for. */
export function groupEvidenceFiles(req: Request): EvidenceFiles {
  const grouped: EvidenceFiles = {}
  const files = Array.isArray(req.files) ? req.files : []
  if (files.length > 30) throw new Error('Too many files: at most 30 per submission')
  for (const file of files) {
    if (!file.fieldname.startsWith(EVIDENCE_FIELD_PREFIX)) continue
    const itemId = file.fieldname.slice(EVIDENCE_FIELD_PREFIX.length)
    ;(grouped[itemId] ??= []).push(file)
  }
  return grouped
}
