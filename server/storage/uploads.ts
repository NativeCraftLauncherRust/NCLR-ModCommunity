import { Readable } from 'node:stream'
import { config } from '../config.ts'
import { enqueue, id, one, parse, run, seconds, transaction } from '../database/index.ts'
import { type C, fail, found, requireRole, requireSession, router, throttle } from '../http.ts'
import { portablePackageFilename } from './filename.ts'
import { remove, storage } from './local.ts'

export type Manifest = {
  internalId:string; name:string; version:string; authors:string[]; description:string; license:string; apiVersion:string;
  capabilities:string[]; side?:string; wasm?:{ side:string;sha512:string;toolchain:string;linked?:Record<string,string> } | null;
  dependencies:Rule[]; conflicts:Rule[]; file:{ sha256:string;size:number }
}
type Rule = { internalId:string;version:string;side:string;kind:string }
export type Upload = {
  id:string; user_id:string; idem:string; filename:string; size:number; hash:string; status:string; metadata:string | null;
  error:string | null; icon:string | null; embedded_icon:string | null; expires:number
}
export function uploadView(row:Upload) {
  return { id:row.id,name:row.filename,size:row.size,sha256:row.hash,status:row.status,error:row.error,
    icon:row.icon,embeddedIcon:row.embedded_icon,metadata:row.metadata ? parse<Manifest>(row.metadata) : null, expires:row.expires }
}
let inFlight = 0
export const uploads = router()
uploads.post('/',c=>{const s=requireRole(c,'creator');return receiveUpload(c,s.user_id)})
export async function receiveUpload(c:C,user:string,tokenId:string|null=null) {
  throttle('upload',user,32,3600)
  const size = Number(c.req.header('content-length'))
  const key = c.req.header('idempotency-key') ?? ''
  const file = c.req.header('x-file-name') ?? ''
  if (!/^[a-zA-Z0-9_-]{12,100}$/.test(key)) fail(422,'idempotency_required','Supply an Idempotency-Key.')
  const idem=tokenId ? tokenId+':'+key : key
  let requestedName:string
  try { requestedName=decodeURIComponent(file) } catch { fail(422,'invalid_filename','The filename is invalid.') }
  // eslint-disable-next-line no-control-regex -- Reject control characters before using this value.
  if (!/^[^/\\\x00-\x1f\x7f"]{1,120}\.hmod$/i.test(requestedName)) fail(422,'invalid_filename','Select an .hmod file.')
  const name=portablePackageFilename(requestedName)
  if (!Number.isSafeInteger(size) || size < 22) fail(411,'length_required','A valid Content-Length is required.')
  if (size > config.uploadMax) fail(413,'upload_too_large','The package exceeds the upload limit.')
  const incoming = c.req.raw.body
  if (!incoming) fail(400,'empty_upload','The file body is required.')
  if (inFlight >= 3) fail(429,'upload_busy','Upload capacity is busy.')
  const result = transaction(() => {
    const existing = one<Upload>('SELECT * FROM uploads WHERE user_id=? AND idem=?',user,idem)
    if (existing) {
      if (existing.size !== size || existing.filename !== name) fail(409,'idempotency_conflict','This key was used for a different file.')
      if (existing.status === 'receiving') fail(409,'upload_in_progress','This upload is still being received.')
      if (!['failed','cancelled'].includes(existing.status)) return { row:existing, newId:null }
      if (existing.error?.startsWith('invalid_package')) return { row:existing,newId:null }
      run('DELETE FROM uploads WHERE id=?',existing.id)
    }
    const totals = one<{total:number;mine:number}>(`SELECT coalesce(sum(size),0) total,coalesce(sum(CASE WHEN user_id=? THEN size ELSE 0 END),0) mine
      FROM uploads WHERE status IN ('receiving','received','ready')
        OR (status='failed' AND error LIKE 'invalid_package%') OR (status='consumed' AND EXISTS(SELECT 1 FROM versions WHERE upload_id=uploads.id AND status='pending'))`,user)
    if ((totals?.total ?? 0)+size > config.stageMax || storage.free() < config.diskFree + size + (totals?.total ?? 0))
      fail(507,'disk_capacity','Staging space is temporarily limited.')
    if ((totals?.mine ?? 0)+size > config.stageUser) fail(429,'staging_quota','Remove unused uploads before sending another file.')
    const newId = id()
    run("INSERT INTO uploads(id,user_id,idem,filename,size,status,created,expires,publish_token_id) VALUES(?,?,?,?,?,'receiving',?,?,?)",
      newId,user,idem,name,size,seconds(),seconds()+240,tokenId)
    return { row:null,newId }
  })
  if (!result.newId) {
    void incoming.cancel().catch(() => {})
    return c.json(uploadView(result.row as Upload))
  }
  const uploadId = result.newId
  inFlight++
  try {
    const hash = await storage.receive(uploadId,Readable.fromWeb(incoming as import('node:stream/web').ReadableStream),size,
      AbortSignal.any([c.req.raw.signal,AbortSignal.timeout(180_000)]))
    transaction(() => {
      if (!run("UPDATE uploads SET hash=?,status='received',expires=? WHERE id=? AND status='receiving'",hash,seconds()+86400,uploadId))
        fail(409,'upload_cancelled','The upload was cancelled.')
      enqueue('scan',uploadId)
    })
    return c.json(uploadView(found(one<Upload>('SELECT * FROM uploads WHERE id=?',uploadId))),202)
  } catch {
    remove(storage.stage(uploadId))
    run("UPDATE uploads SET status='failed',error='transfer_failed' WHERE id=? AND status='receiving'",uploadId)
    fail(400,'upload_interrupted','The transfer did not complete. Retry the upload.')
  } finally { inFlight-- }
}
uploads.get('/:id',c => c.json(uploadView(found(one<Upload>('SELECT * FROM uploads WHERE id=? AND user_id=?',c.req.param('id'),requireSession(c).user_id)))))
uploads.delete('/:id',c => {
  const row = found(one<Upload>('SELECT * FROM uploads WHERE id=? AND user_id=?',c.req.param('id'),requireSession(c).user_id))
  if (row.status === 'consumed') fail(409,'upload_used','The file is attached to a submission.')
  run("UPDATE uploads SET status='cancelled' WHERE id=? AND status<>'consumed'",row.id)
  remove(storage.stage(row.id))
  return c.body(null,204)
})
