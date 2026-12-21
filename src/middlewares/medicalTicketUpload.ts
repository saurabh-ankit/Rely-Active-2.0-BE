import type { NextFunction, Request, Response } from 'express'
import multer from 'multer'
import { MedicalTicketError } from '../services/medicalTicket.service.js'
import { uploadFileToS3 } from './s3/index.js'
import { upload } from './upload.js'

export const MEDICAL_TICKET_MAX_PHOTOS = 3

/** Raising or closing a medical emergency: up to 3 `photos` and one `audio` note, each 10 MB at most. */
const medicalTicketUpload = upload.fields([
  { name: 'photos', maxCount: MEDICAL_TICKET_MAX_PHOTOS },
  { name: 'audio', maxCount: 1 },
])

/** Upload problems as 400 / 413 with a message the resident app can show. */
export function handleMedicalTicketUpload(req: Request, res: Response, next: NextFunction): void {
  medicalTicketUpload(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({
          success: false,
          code: 'FILE_TOO_LARGE',
          message: 'Each photo or voice note must be 10 MB or smaller. Please choose a smaller file.',
        })
        return
      }
      const message =
        err.code === 'LIMIT_UNEXPECTED_FILE'
          ? `You can attach up to ${MEDICAL_TICKET_MAX_PHOTOS} photos and one voice note.`
          : 'The attachment could not be read. Please try again without it.'
      res.status(400).json({ success: false, code: 'INVALID_ATTACHMENT', message })
      return
    }
    if (err) {
      res.status(400).json({
        success: false,
        code: 'INVALID_ATTACHMENT',
        message: 'The attachment could not be read. Please try again without it.',
      })
      return
    }
    next()
  })
}

export interface MedicalTicketFiles {
  photos: Express.Multer.File[]
  audio: Express.Multer.File | null
}

/** The photos and voice note from a request that went through handleMedicalTicketUpload (checked: images / audio only). */
export function medicalTicketFilesOf(req: Request): MedicalTicketFiles {
  const files = req.files as Record<string, Express.Multer.File[]> | undefined
  const photos = files?.photos ?? []
  const audio = files?.audio?.[0] ?? null
  if (photos.some((f) => !f.mimetype?.startsWith('image/'))) {
    throw new MedicalTicketError(400, 'Photos must be images (JPG or PNG).', 'INVALID_ATTACHMENT')
  }
  if (audio && !audio.mimetype?.startsWith('audio/')) {
    throw new MedicalTicketError(400, 'The voice note must be an audio recording.', 'INVALID_ATTACHMENT')
  }
  return { photos, audio }
}

/**
 * Uploads the files to S3 under `medical-tickets/[<folder>/]photos|audio`.
 * skipFailures: drop a file that fails (raising must never be blocked); otherwise a failure is a 502.
 */
export async function uploadMedicalTicketFiles(
  files: MedicalTicketFiles,
  folder: string,
  { skipFailures }: { skipFailures: boolean },
): Promise<{ photos: string[]; audio: string | null; skipped: number }> {
  const upload = async (file: Express.Multer.File, kind: string): Promise<string | null> => {
    try {
      return (await uploadFileToS3(file, `medical-tickets/${folder ? `${folder}/` : ''}${kind}`)).location
    } catch (error) {
      if (!skipFailures) {
        throw new MedicalTicketError(
          502,
          'The photo or voice note could not be uploaded. Check your connection and try again.',
          'UPLOAD_FAILED',
        )
      }
      console.warn(`[MEDICAL TICKET] ${kind} upload failed, continuing without it:`, error)
      return null
    }
  }
  const photos: string[] = []
  for (const photo of files.photos) {
    const url = await upload(photo, 'photos')
    if (url) photos.push(url)
  }
  const audio = files.audio ? await upload(files.audio, 'audio') : null
  const skipped = files.photos.length - photos.length + (files.audio && !audio ? 1 : 0)
  return { photos, audio, skipped }
}
