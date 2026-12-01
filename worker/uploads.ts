import { z } from 'zod'
import { ApiError, type Ctx, body, ok, projectIdSchema, rate, readBounded, requireActor, router, sha256 } from './context'
import { HMOD_MIME_TYPES } from './github/releases'
import { HMOD_NAME } from './github/client'
import { imageType, mediaLimit, packageLimit, stagingStorage, storageEnabled } from './storage'

export type UploadRow = {
  id:string;project_id:string;user_id:string;object_key:string;name:string;purpose:'package'|'icon'|'screenshot'
  content_type:string;size:number;sha256:string|null;status:string;expires_at:number
}
const upload = z.object({
  projectId:projectIdSchema,name:z.string().min(1).max(120).refine(value=>!/[\\/\u0000-\u001f]/.test(value)), // eslint-disable-line no-control-regex
  size:z.number().int().min(1).max(packageLimit),purpose:z.enum(['package','icon','screenshot']),
  contentType:z.string().min(1).max(100)
}).strict()
const contentDeadline = 7 * 86400
export const uploads = router()

export async function canEdit(c: Ctx,id:string) {
  const actor = requireActor(c)
  const member = await c.env.DB.prepare("SELECT role FROM project_members WHERE project_id=? AND user_id=? AND role IN('owner','maintainer')")
    .bind(id,actor.id).first<{role:string}>()
  if (!member) throw new ApiError(404,'project_missing','This draft project is unavailable.')
  return {actor,role:member.role}
}

async function ownUpload(c: Ctx) {
  const actor = requireActor(c)
  const id = c.req.param('id') ?? ''
  if (!/^[a-z0-9-]{36}$/.test(id)) throw new ApiError(404,'upload_missing','The upload does not exist.')
  const item = await c.env.DB.prepare('SELECT * FROM staged_uploads WHERE id=? AND user_id=?').bind(id,actor.id).first<UploadRow>()
  if (!item || item.expires_at<=Math.floor(Date.now()/1000)) throw new ApiError(404,'upload_missing','The upload is unavailable or expired.')
  await canEdit(c,item.project_id)
  return item
}
uploads.post('/',async c=>{
  if (!storageEnabled(c.env)) throw new ApiError(503,'storage_unavailable','Upload storage has not been configured.')
  const input = await body(c,upload)
  const {actor} = await canEdit(c,input.projectId)
  await rate(c,'upload-start',12,3600,actor.id)
  const packageFile = input.purpose==='package'
  if (packageFile && (!HMOD_NAME.test(input.name) || input.size<22 || !HMOD_MIME_TYPES.has(input.contentType))) {
    throw new ApiError(422,'invalid_package','Select a Horizon .hmod package.')
  }
  if (!packageFile && (input.size>mediaLimit || !['image/png','image/jpeg','image/webp'].includes(input.contentType))) {
    throw new ApiError(422,'invalid_image','Select a PNG, JPEG or WebP image within the size limit.')
  }
  const id = crypto.randomUUID()
  await c.env.DB.prepare(`INSERT INTO staged_uploads(id,project_id,user_id,object_key,name,purpose,content_type,size,status,expires_at)
    VALUES(?,?,?,?,?,?,?,?,'created',unixepoch()+?)`).bind(id,input.projectId,actor.id,'pending:'+id,input.name,input.purpose,input.contentType,input.size,contentDeadline).run()
  return ok(c,{id,status:'created'},201)
})
uploads.put('/:id/content',async c=>{
  const item = await ownUpload(c)
  if (item.status==='received' || item.status==='ready') return ok(c,{id:item.id,status:item.status})
  if (item.status!=='created') throw new ApiError(409,'upload_busy','This upload is already receiving data.')
  if (c.req.header('content-type')?.split(';')[0]!==item.content_type) throw new ApiError(415,'invalid_content_type','The content type differs from the upload declaration.')
  const lock = await c.env.DB.prepare("UPDATE staged_uploads SET status='receiving' WHERE id=? AND status='created'").bind(item.id).run()
  if (!lock.meta.changes) throw new ApiError(409,'upload_busy','This upload is already receiving data.')
  let pointer: string | undefined
  try {
    const bytes = await readBounded(c.req.raw.body,item.size)
    if (bytes.length!==item.size) throw new ApiError(422,'upload_size','The uploaded bytes differ from the declared size.')
    if (item.purpose==='package') {
      if (bytes[0]!==80 || bytes[1]!==75 || bytes[2]!==3 || bytes[3]!==4) throw new ApiError(422,'invalid_package','The file is not a Horizon package archive.')
    } else if (imageType(bytes)!==item.content_type) {
      throw new ApiError(422,'invalid_image','The binary image does not match its declared format.')
    }
    const digest = await sha256(bytes)
    pointer = await stagingStorage(c.env).put(item.id,item.content_type,bytes,digest)
    await c.env.DB.prepare("UPDATE staged_uploads SET status='received',object_key=?,sha256=? WHERE id=? AND status='receiving'")
      .bind(pointer,digest,item.id).run()
    return ok(c,{id:item.id,status:'received',sha256:digest})
  } catch (error) {
    if (pointer) await stagingStorage(c.env,pointer).delete(pointer).catch(()=>{})
    await c.env.DB.prepare("UPDATE staged_uploads SET status='created' WHERE id=? AND status='receiving'").bind(item.id).run()
    throw error
  }
})
uploads.post('/:id/complete',async c=>{
  const item = await ownUpload(c)
  if (!['received','ready'].includes(item.status) || !item.sha256) throw new ApiError(409,'upload_incomplete','Upload file content before completing the upload.')
  await c.env.DB.prepare("UPDATE staged_uploads SET status='ready' WHERE id=? AND status='received'").bind(item.id).run()
  return ok(c,{id:item.id,status:'ready',sha256:item.sha256})
})
export async function maintenanceUploads(env: Ctx['env']) {
  const rows=await env.DB.prepare(`SELECT id,object_key FROM staged_uploads u WHERE expires_at<=unixepoch() AND status NOT IN ('expired','published')
    AND NOT EXISTS(SELECT 1 FROM submissions s WHERE s.upload_id=u.id AND s.status IN ('pending_scan','scanning','pending_review','publishing','publish_failed'))
    ORDER BY expires_at LIMIT 10`).all<{id:string;object_key:string}>()
  for (const row of rows.results) {
    try {
      if (!row.object_key.startsWith('pending:')) await stagingStorage(env,row.object_key).delete(row.object_key)
      await env.DB.prepare("UPDATE staged_uploads SET status='expired' WHERE id=? AND expires_at<=unixepoch()").bind(row.id).run()
    } catch { console.warn('An expired upload is pending storage cleanup.') }
  }
}
