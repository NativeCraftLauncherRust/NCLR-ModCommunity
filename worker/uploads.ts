import { z } from 'zod'
import { ApiError, type Ctx, body, ok, projectIdSchema, rate, readBounded, requireActor, router, sha256 } from './context'
import { HMOD_MIME_TYPES } from './github/releases'
import { inspectPackage, type PackagePreview } from './hmod'
import { imageType, mediaLimit, packageLimit, stagingStorage, storageEnabled } from './storage'

export type UploadRow = {
  id:string;project_id:string|null;user_id:string;object_key:string;name:string;purpose:'package'|'icon'|'screenshot'
  content_type:string;size:number;sha256:string|null;status:string;expires_at:number;receiving_at:number|null
  package_metadata:string|null;published_media?:string|null
}
export const uploadIdSchema = z.uuid({version:'v4'})
const upload = z.object({
  id:uploadIdSchema.optional(),projectId:projectIdSchema.optional(),
  name:z.string().min(1).max(120).refine(value=>!/[\\/\u0000-\u001f]/.test(value)), // eslint-disable-line no-control-regex
  size:z.number().int().min(1),purpose:z.enum(['package','icon','screenshot']),
  contentType:z.string().min(1).max(100)
}).strict()
const contentDeadline = 7 * 86400
const receiveLease = 120
export const uploads = router()

export async function canEdit(c: Ctx,id:string) {
  const actor = requireActor(c)
  const member = await c.env.DB.prepare("SELECT role FROM project_members WHERE project_id=? AND user_id=? AND role IN('owner','maintainer')")
    .bind(id,actor.id).first<{role:string}>()
  if (!member) throw new ApiError(404,'project_missing','This draft project is unavailable.')
  return {actor,role:member.role}
}

type UploadTable = 'staged_uploads' | 'intake_uploads'
async function lookupUpload(c:Ctx,id:string,userId:string) {
  const item = await c.env.DB.prepare('SELECT * FROM staged_uploads WHERE id=? AND user_id=?').bind(id,userId).first<UploadRow>()
  if (item?.project_id) return {item,table:'staged_uploads' as const}
  const intake = await c.env.DB.prepare('SELECT *,NULL AS project_id FROM intake_uploads WHERE id=? AND user_id=?').bind(id,userId).first<UploadRow>()
  return intake ? {item:intake,table:'intake_uploads' as const} : null
}
async function ownUpload(c: Ctx,allowExpired=false) {
  const actor = requireActor(c)
  const id = c.req.param('id') ?? ''
  const found = uploadIdSchema.safeParse(id).success ? await lookupUpload(c,id,actor.id) : null
  if (!found || (!allowExpired && found.item.expires_at<=Math.floor(Date.now()/1000))) {
    throw new ApiError(404,'upload_missing','The upload is unavailable or expired.')
  }
  if (found.item.project_id) await canEdit(c,found.item.project_id)
  return found
}
function uploadView(item:UploadRow,status=item.status) {
  return {id:item.id,status,sha256:item.sha256,size:item.size,
    ...(item.package_metadata ? {metadata:JSON.parse(item.package_metadata) as PackagePreview}:{})}
}
uploads.post('/',async c=>{
  if (!storageEnabled(c.env)) throw new ApiError(503,'storage_unavailable','Upload storage has not been configured.')
  const input = await body(c,upload)
  const actor = requireActor(c)
  if (input.projectId) await canEdit(c,input.projectId)
  const id = input.id ?? crypto.randomUUID()
  const sameUpload = async () => {
    const found = await lookupUpload(c,id,actor.id)
    if (!found) return null
    const item = found.item
    if ((item.project_id ?? undefined)!==input.projectId || item.name!==input.name || item.purpose!==input.purpose ||
        item.size!==input.size || item.content_type!==input.contentType || item.expires_at<=Math.floor(Date.now()/1000)) {
      throw new ApiError(409,'upload_conflict','Start a new upload for the selected file.')
    }
    return ok(c,uploadView(item))
  }
  if (input.id) {
    const replay = await sameUpload()
    if (replay) return replay
  }
  const packageFile = input.purpose==='package'
  if (input.size>(packageFile ? packageLimit : mediaLimit)) throw new ApiError(413,'body_too_large','The selected file exceeds the size limit.')
  if (packageFile && (!/\.hmod$/i.test(input.name) || input.size<22 || !HMOD_MIME_TYPES.has(input.contentType))) {
    throw new ApiError(422,'invalid_package','Select a Horizon .hmod package.')
  }
  if (!packageFile && !['image/png','image/jpeg','image/webp'].includes(input.contentType)) {
    throw new ApiError(422,'invalid_image','Select a PNG, JPEG or WebP image within the size limit.')
  }
  await rate(c,'upload-start',24,3600,actor.id)
  const table = input.projectId ? 'staged_uploads' : 'intake_uploads'
  const other = table==='staged_uploads' ? 'intake_uploads' : 'staged_uploads'
  const project = input.projectId ? [input.projectId] : []
  // Count every live reservation before admitting more bytes, including uploads awaiting review.
  const result = await c.env.DB.prepare(`INSERT OR IGNORE INTO ${table}(id,${project.length ? 'project_id,' : ''}user_id,object_key,name,purpose,content_type,size,status,expires_at)
    SELECT ?,${project.length ? '?,' : ''}?,?,?,?,?,?,'created',unixepoch()+?
    WHERE NOT EXISTS(SELECT 1 FROM ${other} WHERE id=?) AND (SELECT coalesce(sum(size),0) FROM (
      SELECT size FROM staged_uploads WHERE user_id=? AND status NOT IN ('expired','published')
      UNION ALL SELECT size FROM intake_uploads WHERE user_id=? AND status<>'expired'
    )) + ? <= ? AND
    (SELECT count(*) FROM staged_uploads WHERE status NOT IN ('expired','published')) +
    (SELECT count(*) FROM intake_uploads WHERE status<>'expired') < 400`)
    .bind(id,...project,actor.id,'pending:'+id,input.name,input.purpose,input.contentType,input.size,contentDeadline,
      id,actor.id,actor.id,input.size,64*1024*1024).run()
  if (!result.meta.changes) {
    const replay = await sameUpload()
    if (replay) return replay
    throw new ApiError(429,'staging_quota','Staging is full. Cancel unused uploads or wait for cleanup.')
  }
  return ok(c,{id,status:'created'},201)
})
uploads.put('/:id/content',async c=>{
  const {item,table} = await ownUpload(c)
  if (item.status==='received' || item.status==='ready') return ok(c,uploadView(item))
  if (c.req.header('content-type')?.split(';')[0]!==item.content_type) throw new ApiError(415,'invalid_content_type','The content type differs from the upload declaration.')
  await rate(c,'upload-content',36,3600,item.user_id)
  const lease = Date.now()
  const lock = await c.env.DB.prepare(`UPDATE ${table} SET status='receiving',receiving_at=?
    WHERE id=? AND expires_at>unixepoch() AND (status='created' OR (status='receiving' AND coalesce(receiving_at,0)<?))`)
    .bind(lease,item.id,lease-receiveLease*1000).run()
  if (!lock.meta.changes) throw new ApiError(409,'upload_busy','This upload is already receiving data. Wait a moment and retry.')
  try {
    const timeout = AbortSignal.timeout(60000)
    const bounded = c.req.raw.body?.pipeThrough(new TransformStream(),{signal:timeout}) ?? null
    const bytes = await readBounded(bounded,item.size)
    if (bytes.length!==item.size) throw new ApiError(422,'upload_size','The uploaded bytes differ from the declared size.')
    let metadata:PackagePreview|undefined
    if (item.purpose==='package') {
      metadata = await inspectPackage(bytes)
    } else if (imageType(bytes)!==item.content_type) {
      throw new ApiError(422,'invalid_image','The binary image does not match its declared format.')
    }
    const digest = await sha256(bytes)
    const pointer = await stagingStorage(c.env).put(item.id,item.content_type,bytes,digest)
    // Persist the pointer even if cancellation raced the upload so cleanup has the exact object.
    const saved = await c.env.DB.prepare(`UPDATE ${table} SET status='received',object_key=?,sha256=?,package_metadata=?,receiving_at=NULL
      WHERE id=? AND status='receiving' AND receiving_at=?`)
      .bind(pointer,digest,metadata ? JSON.stringify(metadata) : null,item.id,lease).run()
    if (!saved.meta.changes) throw new ApiError(409,'upload_busy','The upload lease has changed. Retry the upload.')
    return ok(c,{id:item.id,status:'received',sha256:digest,size:item.size,metadata})
  } catch (error) {
    await c.env.DB.prepare(`UPDATE ${table} SET status='created',receiving_at=NULL WHERE id=? AND status='receiving' AND receiving_at=?`)
      .bind(item.id,lease).run()
    throw error
  }
})
uploads.post('/:id/complete',async c=>{
  const {item,table} = await ownUpload(c)
  if (!['received','ready'].includes(item.status) || !item.sha256) throw new ApiError(409,'upload_incomplete','Upload file content before completing the upload.')
  if (item.status==='received') {
    const result = await c.env.DB.prepare(`UPDATE ${table} SET status='ready' WHERE id=? AND status IN ('received','ready') AND expires_at>unixepoch()`).bind(item.id).run()
    if (!result.meta.changes) throw new ApiError(409,'upload_incomplete','The upload was cancelled or expired.')
  }
  return ok(c,uploadView(item,'ready'))
})

const activeReferences = `NOT EXISTS(SELECT 1 FROM submissions s WHERE s.status IN
  ('pending_scan','scanning','pending_review','publishing','publish_failed','pr_open','merged') AND (
    s.upload_id=u.id OR (s.project_id=u.project_id AND u.purpose<>'package' AND
      (json_extract(s.data,'$.draft.iconUploadId')=u.id OR EXISTS(
        SELECT 1 FROM json_each(s.data,'$.draft.screenshotUploadIds') WHERE value=u.id))))
)`
uploads.delete('/:id',async c=>{
  const {item,table} = await ownUpload(c,true)
  const result = await c.env.DB.prepare(`UPDATE ${table} AS u SET expires_at=0
    WHERE id=? AND status NOT IN ('expired','published') ${table==='staged_uploads' ? 'AND '+activeReferences : ''}`).bind(item.id).run()
  if (!result.meta.changes && !['expired','published'].includes(item.status)) {
    throw new ApiError(409,'upload_in_use','This file is already part of a submission.')
  }
  return ok(c,{id:item.id,status:'cancelled'})
})

export async function maintenanceUploads(env: Ctx['env']) {
  const storage = new Map<string,ReturnType<typeof stagingStorage>>()
  function driver(pointer:string) {
    const key = pointer.split(':',1)[0]
    const existing = storage.get(key)
    if (existing) return existing
    const selected = stagingStorage(env,key==='pending' ? undefined : pointer)
    storage.set(key,selected)
    if (key==='pending') storage.set(env.STORAGE_DRIVER==='r2' ? 'r2' : 'gh',selected)
    return selected
  }
  const remove = async (table:UploadTable) => {
    const rows = await env.DB.prepare(`SELECT id,object_key,content_type FROM ${table} u WHERE expires_at<=unixepoch()
      AND status NOT IN ('expired','published') AND (status<>'receiving' OR receiving_at IS NULL OR receiving_at<?)
      ${table==='staged_uploads' ? 'AND '+activeReferences : ''}
      ORDER BY expires_at LIMIT 3`).bind(Date.now()-receiveLease*1000).all<Pick<UploadRow,'id'|'object_key'|'content_type'>>()
    for (const row of rows.results) {
      try {
        const pointer = row.object_key
        if (pointer.startsWith('pending:')) await driver(pointer).deletePending(row.id,row.content_type)
        else await driver(pointer).delete(pointer)
        await env.DB.prepare(`UPDATE ${table} SET status=${table==='staged_uploads' ? "CASE WHEN published_media IS NULL THEN 'expired' ELSE 'published' END" : "'expired'"}
          WHERE id=? AND expires_at<=unixepoch()`).bind(row.id).run()
      } catch { console.warn('An expired upload is pending storage cleanup.') }
    }
  }
  await Promise.all([remove('intake_uploads'),remove('staged_uploads')])
  await env.DB.batch([
    env.DB.prepare("DELETE FROM intake_uploads WHERE id IN (SELECT id FROM intake_uploads WHERE status='expired' LIMIT 100)"),
    env.DB.prepare(`DELETE FROM staged_uploads WHERE id IN (SELECT u.id FROM staged_uploads u
      WHERE u.status='expired' AND NOT EXISTS(SELECT 1 FROM submissions s WHERE s.upload_id=u.id) LIMIT 100)`)
  ])
}
