import type { Response } from 'express'
import type { AuthenticatedRequest } from '../../middlewares/authenticate.js'
import { resolveLocationId } from '../../middlewares/authorizeResource.js'
import { HttpError } from '../../middlewares/error/http-error.js'
import { uploadFileToS3 } from '../../middlewares/s3/index.js'
import * as ledger from '../../services/residentPettyCash.service.js'
import type {
  CreateResidentPettyCashInput,
  ResidentPettyCashListQuery,
  UpdateResidentPettyCashInput,
} from '../../validations/residentPettyCash.validation.js'

const PROOF_FIELD = 'proof'
const ALLOWED_PROOF_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp']

function sendError(res: Response, err: unknown, logLabel: string): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ success: false, message: err.message })
    return
  }
  console.error(logLabel, err)
  res.status(500).json({ success: false, message: err instanceof Error ? err.message : 'Unknown error' })
}

const requireUserId = (req: AuthenticatedRequest): string => {
  const userId = req.user?.id
  if (!userId) throw new HttpError(401, 'User not authenticated')
  return userId
}

/** The resident named in the URL, provided they are at the property the request acts on. */
const residentOf = (req: AuthenticatedRequest) =>
  ledger.assertResidentAtProperty(String(req.params.residentId), resolveLocationId(req))

async function uploadProof(req: AuthenticatedRequest, residentId: string): Promise<string | null> {
  const files = (req.files as Record<string, Express.Multer.File[]> | undefined) || {}
  const file = files[PROOF_FIELD]?.[0]
  if (!file) return null
  if (!ALLOWED_PROOF_TYPES.includes(file.mimetype)) {
    throw new HttpError(400, 'Proof must be a PDF, JPEG, PNG or WebP file')
  }
  const uploaded = await uploadFileToS3(file, `residents/${residentId}/petty-cash`)
  return uploaded.location
}

/** GET /residents/:residentId/petty-cash/summary */
export async function getResidentPettyCashSummary(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const resident = await residentOf(req)
    res.json({ success: true, message: 'Summary fetched', data: await ledger.getSummary(resident.id) })
  } catch (err) {
    sendError(res, err, 'Resident petty cash summary error:')
  }
}

/** GET /residents/:residentId/petty-cash */
export async function listResidentPettyCash(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const resident = await residentOf(req)
    const data = await ledger.listEntries(resident.id, req.query as unknown as ResidentPettyCashListQuery)
    res.json({ success: true, message: 'Entries fetched', data })
  } catch (err) {
    sendError(res, err, 'Resident petty cash list error:')
  }
}

/** GET /residents/:residentId/petty-cash/export — PDF statement with a running balance. */
export async function exportResidentPettyCash(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const resident = await residentOf(req)
    const pdf = await ledger.buildStatementPdf(resident, req.query as unknown as ResidentPettyCashListQuery)
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="petty-cash-${resident.id}.pdf"`)
    res.send(pdf)
  } catch (err) {
    sendError(res, err, 'Resident petty cash export error:')
  }
}

/** GET /residents/:residentId/petty-cash/:id */
export async function getResidentPettyCashEntry(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const resident = await residentOf(req)
    res.json({
      success: true,
      message: 'Entry fetched',
      data: await ledger.getEntry(resident.id, String(req.params.id)),
    })
  } catch (err) {
    sendError(res, err, 'Resident petty cash get error:')
  }
}

/** POST /residents/:residentId/petty-cash (multipart, optional `proof`) */
export async function createResidentPettyCashEntry(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = requireUserId(req)
    const resident = await residentOf(req)
    const proofUrl = await uploadProof(req, resident.id)
    const entry = await ledger.createEntry(resident, req.body as CreateResidentPettyCashInput, userId, proofUrl)
    res.status(201).json({ success: true, message: 'Petty cash entry added', data: entry })
  } catch (err) {
    sendError(res, err, 'Resident petty cash create error:')
  }
}

/** PUT /residents/:residentId/petty-cash/:id */
export async function updateResidentPettyCashEntry(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = requireUserId(req)
    const resident = await residentOf(req)
    const proofUrl = await uploadProof(req, resident.id)
    const entry = await ledger.updateEntry(
      resident.id,
      String(req.params.id),
      req.body as UpdateResidentPettyCashInput,
      userId,
      proofUrl,
    )
    res.json({ success: true, message: 'Petty cash entry updated', data: entry })
  } catch (err) {
    sendError(res, err, 'Resident petty cash update error:')
  }
}

/** DELETE /residents/:residentId/petty-cash/:id — soft delete; the reason is required. */
export async function deleteResidentPettyCashEntry(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const userId = requireUserId(req)
    const resident = await residentOf(req)
    const raw = (req.body as { reason?: unknown } | undefined)?.reason ?? req.query.reason
    const reason = typeof raw === 'string' ? raw.trim() : ''
    if (!reason) throw new HttpError(400, 'A reason is required to delete an entry')
    if (reason.length > 500) throw new HttpError(400, 'Reason must be 500 characters or fewer')
    const entry = await ledger.deleteEntry(resident.id, String(req.params.id), reason, userId)
    res.json({ success: true, message: 'Petty cash entry deleted', data: entry })
  } catch (err) {
    sendError(res, err, 'Resident petty cash delete error:')
  }
}
