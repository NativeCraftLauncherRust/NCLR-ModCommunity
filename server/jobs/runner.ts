import { execFile } from 'node:child_process'
import { readFileSync, existsSync, mkdirSync, readdirSync, statSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { config,maxPackageBytes,root } from '../config.ts'
import { all,audit,enqueue,one,run,notify,seconds,transaction,putSetting,json,now,parse } from '../database/index.ts'
import { fileDigest,remove,storage } from '../storage/local.ts'
import { storeImage } from '../storage/media.ts'
import { type Manifest, type Upload } from '../storage/uploads.ts'
import { ingestTransfers } from '../projects/log-import.ts'
import { syncProjectIcon } from '../projects/icons.ts'
import { snapshot } from '../registry/index.ts'
import { sendTemplatedMail } from '../mail.ts'

const execute=promisify(execFile)
type Job={id:string;kind:string;target:string;attempts:number}
async function scan(key:string) {
  const u=one<Upload>("SELECT * FROM uploads WHERE id=? AND status='received'",key)
  if (!u) return
  if (!existsSync(config.scanner)) throw new Error('scanner_unavailable')
  const icon=storage.stage(key)+'.icon'
  try {
    const {stdout}=await execute(config.python,[join(root,'scripts/v2/inspect-hmod.py'),config.registryDir,config.scanner,storage.stage(key),icon,String(maxPackageBytes)],
      { timeout:120000,maxBuffer:256*1024,env:{ PATH:process.env.PATH,LANG:'C.UTF-8',PYTHONDONTWRITEBYTECODE:'1' } })
    const result=JSON.parse(stdout) as { ok:boolean;metadata:Manifest;reason?:string }
    if (!result.ok || result.metadata.file.sha256!==u.hash || result.metadata.file.size!==u.size) {
      if (run("UPDATE uploads SET status='failed',error=? WHERE id=? AND status='received'",
        result.reason ? 'invalid_package: '+result.reason : 'invalid_package',key)) {
        renameSync(storage.stage(key),join(storage.root,'quarantine',key+'.hmod'))
      }
      return
    }
    let embedded:string|null=null
    if (existsSync(icon)) embedded=await storeImage(readFileSync(icon),u.user_id).catch(()=>null)
    let image=embedded
    if (!image) image=await fallbackIcon(result.metadata.internalId,u.user_id).catch(()=>null)
    run("UPDATE uploads SET status='ready',metadata=?,icon=?,embedded_icon=? WHERE id=? AND status='received'",json(result.metadata),image,embedded,key)
  } finally { remove(icon) }
}
async function fallbackIcon(name:string,owner:string) {
  const palette=['#6f7c8c','#7d6b8a','#8a7c6b','#6b8a7d','#8a6b6b','#6b7d8a']
  let value=0
  for (const char of name) value=(value*31+char.charCodeAt(0))>>>0
  const initial=(name.match(/[a-z]/i)?.[0] ?? 'M').toUpperCase()
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="${palette[value%palette.length]}"/><text x="128" y="164" font-family="Arial,Helvetica,sans-serif" font-size="112" font-weight="700" fill="#ffffff" text-anchor="middle">${initial}</text></svg>`
  return storeImage(Buffer.from(svg),owner)
}
function clean() {
  transaction(()=>{
    for (const u of all<{id:string;status:string}>(`SELECT id,status FROM uploads WHERE expires<? AND status IN ('receiving','received','ready','failed','cancelled')
      AND NOT EXISTS(SELECT 1 FROM versions v WHERE v.upload_id=uploads.id)`,seconds())) {
      remove(storage.stage(u.id));remove(storage.stage(u.id)+'.part');remove(storage.stage(u.id)+'.icon')
      remove(join(storage.root,'quarantine',u.id+'.hmod'))
      run('DELETE FROM uploads WHERE id=?',u.id)
    }
    for (const u of all<{id:string}>(`SELECT u.id FROM uploads u JOIN versions v ON v.upload_id=u.id
      WHERE u.status='consumed' AND v.status<>'pending'`)) remove(storage.stage(u.id))
    run('DELETE FROM sessions WHERE expires<?',seconds())
    run('DELETE FROM auth_challenges WHERE expires<?',seconds())
    run('DELETE FROM rate_limits WHERE window<?',seconds()-172800)
    run("DELETE FROM jobs WHERE state='done' AND available<?",seconds()-604800)
    for (const first of readdirSync(join(storage.root,'objects')).filter(x=>/^[a-f0-9]{2}$/.test(x))) {
      const parent=join(storage.root,'objects',first)
      for (const second of readdirSync(parent).filter(x=>/^[a-f0-9]{2}$/.test(x))) {
        for (const filename of readdirSync(join(parent,second))) {
          const hash=filename.match(/^([a-f0-9]{64})\.hmod$/)?.[1]
          if (!hash || hash.slice(0,4)!==first+second) continue
          const file=storage.object(hash)
          if (statSync(file).mtimeMs > Date.now()-86400000) continue
          if (!one('SELECT 1 FROM versions WHERE object_hash=?',hash)) {
            run('DELETE FROM objects WHERE hash=?',hash)
            remove(file)
          }
        }
      }
    }
    for (const names of [['staging',/^([a-f0-9-]{36})\.hmod(?:\.part|\.icon)?$/],['quarantine',/^([a-f0-9-]{36})\.hmod$/]] as const) {
      const dir=join(storage.root,names[0])
      for (const file of readdirSync(dir)) {
        const key=names[1].exec(file)?.[1],path=join(dir,file)
        if (key && !one('SELECT 1 FROM uploads WHERE id=?',key) && statSync(path).mtimeMs < Date.now()-86400000) remove(path)
      }
    }
  })
}
async function integrity() {
  const files=all<{hash:string}>('SELECT DISTINCT object_hash AS hash FROM versions WHERE object_hash IS NOT NULL ORDER BY object_hash')
  let broken=0
  for (const x of files) {
    if (await fileDigest(storage.object(x.hash)).catch(()=>null)!==x.hash) {
      broken++
      transaction(()=>{
        const versions=all<{id:string;project_id:string;version:string}>("SELECT id,project_id,version FROM versions WHERE object_hash=? AND status IN ('published','archived')",x.hash)
        for (const v of versions) {
          run("UPDATE versions SET status='revoked',note='Storage integrity check failed.' WHERE id=?",v.id)
          run('INSERT INTO revocations VALUES(?,?,?,?) ON CONFLICT DO NOTHING',v.project_id,v.version,'Storage integrity check failed.',now())
          audit(null,'version.integrity_revoked',v.id)
        }
        if (versions.length) {
          for (const project of new Set(versions.map(v=>v.project_id))) syncProjectIcon(project)
          enqueue('registry','snapshot')
        }
      })
    }
  }
  putSetting('integrity',json({at:now(),checked:files.length,broken}))
}
function announce(key:string) {
  transaction(()=>{
    const post=one<{title:string}>('SELECT title FROM announcements WHERE id=? AND active=1',key)
    const cursorKey='announce:'+key
    const previous=one<{value:string}>('SELECT value FROM settings WHERE key=?',cursorKey)?.value??''
    if (!post || previous==='sent') return
    const recipients=all<{id:string}>('SELECT id FROM users WHERE disabled=0 AND id>? ORDER BY id LIMIT 250',previous)
    for (const user of recipients) notify(user.id,'admin',{message:post.title,announcement:key})
    if (recipients.length===250) {
      putSetting(cursorKey,recipients.at(-1)!.id)
      enqueue('announcement',key)
    } else putSetting(cursorKey,'sent')
  })
}
type Outbox={id:string;event:'notification'|'review';recipient:string;user_id:string|null;data:string;status:string}
async function deliverEmail(key:string) {
  const mail=one<Outbox>('SELECT id,event,recipient,user_id,data,status FROM email_outbox WHERE id=?',key)
  if (!mail || ['sent','skipped'].includes(mail.status)) return
  const payload=parse<Record<string,unknown>>(mail.data)
  if (mail.user_id) {
    const user=one<{email:string|null;email_verified:number;disabled:number;display_name:string;username:string;preferences:string}>(
      'SELECT email,email_verified,disabled,display_name,username,preferences FROM users WHERE id=?',mail.user_id)
    if (!user || user.disabled || user.email_verified!==1 || !user.email || user.email.toLowerCase()!==mail.recipient.toLowerCase()) {
      run("UPDATE email_outbox SET status='skipped',attempts=attempts+1,last_error='recipient_unavailable',sent_at=NULL WHERE id=?",key)
      return
    }
    payload.recipientName=user.display_name || user.username
    if (mail.event==='notification' && parse<Record<string,boolean>>(user.preferences)[String(payload.kind)]===false) {
      run("UPDATE email_outbox SET status='skipped',attempts=attempts+1,last_error='preference_disabled',sent_at=NULL WHERE id=?",key)
      return
    }
  }
  const notificationData=mail.event==='notification' && payload.data && typeof payload.data==='object' ? payload.data as Record<string,unknown> : undefined
  const slug=String((notificationData?.project ?? payload.project) ?? '')
  if (slug) {
    const project=one<{name:string}>('SELECT name FROM projects WHERE slug=?',slug)
    if (project) payload.projectName=project.name
    else if (!payload.projectName) payload.projectName=slug
  }
  try {
    await sendTemplatedMail(mail.recipient,mail.event,payload)
  } catch (error) {
    run("UPDATE email_outbox SET status='failed',attempts=attempts+1,last_error=? WHERE id=?",String((error as Error)?.message ?? 'smtp_delivery_failed').slice(0,700),key)
    throw error
  }
  run("UPDATE email_outbox SET status='sent',attempts=attempts+1,last_error=NULL,sent_at=? WHERE id=?",now(),key)
}
export async function jobOnce() {
  const job=transaction(()=>{
    const current=one<Job>(`SELECT id,kind,target,attempts FROM jobs
      WHERE (state='queued' AND available<=?) OR (state='running' AND lease<?) ORDER BY available,id LIMIT 1`,seconds(),seconds())
    if (current) run("UPDATE jobs SET state='running',attempts=attempts+1,lease=? WHERE id=?",seconds()+900,current.id)
    return current
  })
  if (!job) return false
  try {
    switch(job.kind) {
      case 'scan': await scan(job.target);break
      case 'registry': snapshot();break
      case 'integrity': await integrity();break
      case 'announcement': announce(job.target);break
      case 'email': await deliverEmail(job.target);break
      default: throw new Error('job_kind')
    }
    run("UPDATE jobs SET state='done',lease=NULL,error=NULL,available=? WHERE id=?",seconds(),job.id)
  } catch {
    const attempts=job.attempts+1
    run('UPDATE jobs SET state=?,lease=NULL,error=?,available=? WHERE id=?',
      attempts>=5?'failed':'queued',job.kind+'_failed',seconds()+Math.min(900,5*2**attempts),job.id)
    if (attempts>=5 && job.kind==='scan') run("UPDATE uploads SET status='failed',error='scan_unavailable' WHERE id=? AND status='received'",job.target)
    if (process.env.NODE_ENV!=='test') console.log(json({event:'job_failed',id:job.id,kind:job.kind,attempt:attempts}))
  }
  return true
}
export async function worker(signal:AbortSignal) {
  mkdirSync(join(config.data,'jobs'),{recursive:true,mode:0o700})
  transaction(()=>{
    if (!existsSync(join(config.data,'registry/root.json')) && !one("SELECT 1 FROM jobs WHERE kind='registry' AND state IN ('queued','running')"))
      enqueue('registry','snapshot')
  })
  let lastClean=0
  if (!one("SELECT value FROM settings WHERE key='worker_integrity_next'")) putSetting('worker_integrity_next',String(seconds()+86400))
  while (!signal.aborted) {
    try {
      if (seconds()-lastClean>=60) {
        clean();ingestTransfers();lastClean=seconds()
        putSetting('worker_heartbeat',now())
        transaction(()=>{
          const next=Number(one<{value:string}>("SELECT value FROM settings WHERE key='worker_integrity_next'")?.value ?? 0)
          if (next<seconds()) {
            enqueue('integrity','storage')
            putSetting('worker_integrity_next',String(seconds()+86400))
          }
        })
      }
      if (await jobOnce()) continue
    } catch { console.log(json({event:'worker_cycle_failed'})) }
    await new Promise<void>(resolve=>setTimeout(resolve,700))
  }
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const stop=new AbortController()
  process.on('SIGTERM',()=>stop.abort())
  process.on('SIGINT',()=>stop.abort())
  await worker(stop.signal)
}
