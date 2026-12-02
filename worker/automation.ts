import { z } from 'zod'
import { ApiError, type Ctx, audit, body, ok, parseJson, router, sha256 } from './context'
import { reverifyRepositoryRelease, fetchGitHubReleaseAsset, type VerifiedGitHubReleaseAsset } from './github/releases'
import { parseSubmissionValidationResult, verifyValidationWorkflowRequest } from './github/validation'
import { processGitHubWebhook, type VerifiedGitHubDelivery } from './github/webhook'
import { findSubmission, type SubmissionRow } from './projects'
import { syncRegistry } from './registry'
import { packageLimit, stagingStorage } from './storage'
import type { UploadRow } from './uploads'

export const internal = router()
export const webhooks = router()
const safeAttempt = z.string().regex(/^[a-f0-9]{32}$/)
const safeSubmission = z.string().regex(/^[a-z0-9-]{36}$/)
interface AttemptData {validationId?:string;verifiedAsset?:VerifiedGitHubReleaseAsset;draft?:{license?:string}}

async function scopedSubmission(c:Ctx) {
  const id = safeSubmission.safeParse(c.req.param('id'))
  const attempt = safeAttempt.safeParse(c.req.param('attempt'))
  if (!id.success || !attempt.success) throw new ApiError(404,'validation_missing','The validation attempt is unavailable.')
  const identity = await verifyValidationWorkflowRequest(c.env,c.req.raw)
  const row = await findSubmission(c.env.DB,id.data)
  if (!row || row.status!=='scanning' || row.kind!=='version' || identity.runAttempt!=='1') {
    throw new ApiError(404,'validation_missing','The validation attempt is unavailable.')
  }
  const submitted = parseJson<AttemptData>(row.data)
  if (submitted.validationId!==attempt.data || !row.scan_run_id) throw new ApiError(409,'validation_wait','The validation attempt is awaiting dispatch confirmation.')
  if (row.scan_run_id!==identity.runId) throw new ApiError(404,'validation_missing','The validation attempt is unavailable.')
  return {row,submitted,runId:identity.runId}
}
async function stagedPackage(c:Ctx,row:SubmissionRow) {
  return row.upload_id ? c.env.DB.prepare("SELECT * FROM staged_uploads WHERE id=? AND project_id=? AND purpose='package' AND status='ready'")
    .bind(row.upload_id,row.project_id).first<UploadRow>() : null
}
const route = '/submission-validation/:id/:attempt'
const privatePackage = async (c:Ctx) => {
  const {row,submitted} = await scopedSubmission(c)
  const upload = await stagedPackage(c,row)
  let bytes: Uint8Array<ArrayBuffer>
  let expected: string
  if (upload?.sha256) {
    expected = upload.sha256
    bytes = await stagingStorage(c.env,upload.object_key).get(upload.object_key,packageLimit)
    if (bytes.length!==upload.size || await sha256(bytes)!==expected) throw new ApiError(422,'staging_changed','The staged package no longer matches its fingerprint.')
  } else if (submitted.verifiedAsset) {
    const pinned = submitted.verifiedAsset
    expected = pinned.sha256
    if (pinned.size>packageLimit) throw new ApiError(413,'package_too_large','The package exceeds the scanning limit.')
    await reverifyRepositoryRelease(pinned, pinned.actorGithubId)
    bytes = (await fetchGitHubReleaseAsset(pinned, {})).bytes
  } else {
    throw new ApiError(404,'validation_package','The private package is unavailable.')
  }
  return c.body(bytes,200,{'Content-Type':'application/octet-stream','X-Content-SHA256':expected,'Cache-Control':'no-store',
    'Content-Disposition':'attachment; filename="submission.hmod"'})
}
internal.get(route+'/file',privatePackage)
internal.get(route+'/package',privatePackage)
internal.post(route+'/result',async c=>{
  const {row,submitted,runId} = await scopedSubmission(c)
  let result = parseSubmissionValidationResult(await body(c,z.unknown(),131072))
  const upload = await stagedPackage(c,row)
  const source = upload ? {sha256:upload.sha256,size:upload.size} : submitted.verifiedAsset
  const internalId = await c.env.DB.prepare('SELECT internal_id FROM projects WHERE id=?').bind(row.project_id).first<string>('internal_id')
  if (result.ok && (!source || result.sha256!==source.sha256 || result.size!==source.size || result.manifest.id!==internalId ||
      (row.version && result.manifest.version!==row.version) ||
      (result.manifest.license.trim() && result.manifest.license.trim()!==submitted.draft?.license))) {
    result = {ok:false,reason:'The checked package differs from the draft identity, version, license or fingerprint.'}
  }
  if (result.ok) {
    const duplicate = await c.env.DB.prepare(`SELECT version FROM project_versions WHERE project_id=? AND
      revision=(SELECT active_revision FROM registry_sync_state WHERE id=1) AND (version=? OR version LIKE ?)`)
      .bind(row.project_id,result.manifest.version.split('+')[0],result.manifest.version.split('+')[0]+'+%').first()
    if (duplicate) result = {ok:false,reason:'This version is already published. Choose a new version.'}
  }
  const now = new Date().toISOString()
  const persist = async () => c.env.DB.batch([
    c.env.DB.prepare(`UPDATE submissions SET status=?,version=?,checks=?,public_note=?,internal_error=NULL,updated_at=?
      WHERE id=? AND status='scanning' AND scan_run_id=?`).bind(result.ok?'pending_review':'checks_failed',
       result.ok?result.manifest.version:row.version,JSON.stringify(result),result.ok?null:result.reason,now,row.id,runId),
    audit(c.env.DB,null,'submission.validation',row.id,{ok:result.ok,githubRunId:runId})
  ])
  try {await persist()} catch(error) {
    if (!(error instanceof Error) || !/UNIQUE constraint failed|duplicate_version_precedence/.test(error.message)) throw error
    result = {ok:false,reason:'A different submission already uses this version.'}
    await persist()
  }
  return ok(c,{status:result.ok?'pending_review':'checks_failed'})
})

async function commitDelivery(c:Ctx,{deliveryId,bodySha256,event}:VerifiedGitHubDelivery) {
  const db = c.env.DB
  const nonce = crypto.randomUUID()
  const operations: D1PreparedStatement[] = [
    db.prepare('INSERT OR IGNORE INTO webhook_deliveries(id,event,body_sha256,nonce) VALUES(?,?,?,?)').bind(deliveryId,event.kind,bodySha256,nonce)
  ]
  const owner = 'EXISTS(SELECT 1 FROM webhook_deliveries WHERE id=? AND nonce=?)'
  const stamp = new Date().toISOString()
  if (event.kind==='registry-pr' && event.action==='closed') {
    operations.push(db.prepare(`UPDATE submissions SET status=?,updated_at=? WHERE id=? AND pr_number=? AND status IN ('pr_open','merged') AND ${owner}`)
      .bind(event.merged?'merged':'publish_failed',stamp,event.submissionId,event.number,deliveryId,nonce))
  }
  if (event.kind==='validation-completed' && event.conclusion!=='success') {
    operations.push(db.prepare(`UPDATE submissions SET status=CASE WHEN attempts>=4 THEN 'checks_failed' ELSE 'pending_scan' END,
      scan_run_id=NULL,internal_error='validation_run_failed',updated_at=? WHERE scan_run_id=? AND status='scanning' AND ${owner}`)
      .bind(stamp,event.runId,deliveryId,nonce))
  }
  const [delivery] = await db.batch(operations)
  if (!delivery.meta.changes) return 'duplicate'
  if (event.kind==='registry-index-push') {
    try {c.executionCtx.waitUntil(syncRegistry(c.env))} catch { /* scheduled sync will retry */ }
  }
  return 'processed'
}
webhooks.post('/github',async c=>{
  const result = await processGitHubWebhook(c.env,c.req.raw,{commit:delivery=>commitDelivery(c,delivery)})
  return ok(c,{status:result.status})
})
