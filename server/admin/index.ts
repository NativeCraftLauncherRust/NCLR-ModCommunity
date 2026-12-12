import { z } from 'zod'
import type { SQLInputValue } from 'node:sqlite'
import { all,audit,enqueue,feature,id,now,one,putSetting,reindex,run,transaction,type Row } from '../database/index.ts'
import { defaults,config } from '../config.ts'
import { body,fail,found,page,paged,requireRole,router } from '../http.ts'
import { getProject } from '../projects/index.ts'
import { storage } from '../storage/local.ts'

export const admin=router()
const reason=z.string().trim().min(3).max(1000)
const confirmed=z.literal(true)
admin.get('/overview',c=>{
  requireRole(c,'reviewer')
  const metrics=one(`SELECT (SELECT count(*) FROM users) users,(SELECT count(*) FROM projects WHERE status='published') projects,
    (SELECT count(*) FROM versions WHERE status='pending') pending,(SELECT count(*) FROM reports WHERE status='open') reports,
    (SELECT coalesce(sum(size),0) FROM objects) objects,(SELECT coalesce(sum(size),0) FROM media) media,
    (SELECT coalesce(sum(size),0) FROM uploads WHERE status IN ('receiving','ready','received','consumed')) stagingReservations`)
  return c.json({ metrics,free:storage.free(),reserve:config.diskFree,objectLimit:config.objectsMax,stageLimit:config.stageMax,
    worker:one<{value:string}>("SELECT value FROM settings WHERE key='worker_heartbeat'")?.value??null,
    backup:one<{value:string}>("SELECT value FROM settings WHERE key='backup_verified'")?.value??null,
    integrity:one<{value:string}>("SELECT value FROM settings WHERE key='integrity'")?.value??null,
    features:Object.fromEntries((Object.keys(defaults) as (keyof typeof defaults)[]).map(k=>[k,feature(k)])) })
})
admin.get('/:section{users|projects|versions|reports|comments|posts|jobs|audit|announcements|storage|collections}',c=>{
  const section=c.req.param('section')
  requireRole(c,['reports','comments','posts'].includes(section)?'reviewer':'admin')
  const p=page(c)
  const q=(c.req.query('q') ?? '').trim().slice(0,120)
  const status=c.req.query('status')?.trim() ?? ''
  const where:string[]=[],args:SQLInputValue[]=[]
  const like=(columns:string[],table='') => {
    if (!q) return
    where.push('(' + columns.map(x=>`instr(lower(${table}${x}),lower(?))>0`).join(' OR ') + ')')
    for (const _ of columns) args.push(q)
  }
  const eq=(column:string,value=status) => { if (value) { where.push(column+'=?'); args.push(value) } }
  const yes=(column:string) => { if(status) where.push(column+'='+(status==='active'?'1':'0')) }
  const queries:Record<string,string>={
    users:`SELECT u.id,u.username,u.display_name AS displayName,u.disabled,u.deletion_requested AS deletionRequested,
      (SELECT group_concat(role) FROM roles WHERE user_id=u.id) roles,u.created_at AS createdAt FROM users u ORDER BY u.created_at DESC,u.id`,
    projects:'SELECT id,slug,name,status,featured,published_at AS publishedAt,updated_at AS updatedAt FROM projects p ORDER BY updated_at DESC,id',
    versions:`SELECT v.id,p.slug,v.version,v.status,v.published_at AS publishedAt FROM versions v JOIN projects p ON p.id=v.project_id
      ORDER BY v.created_at DESC,v.id`,
    reports:'SELECT r.id,r.kind,r.target,r.reason,r.status,r.resolution,u.username,r.created_at AS createdAt FROM reports r JOIN users u ON u.id=r.author ORDER BY r.created_at DESC,r.id',
    collections:'SELECT c.id,c.name AS title,c.public AS active,c.featured,u.username FROM collections c JOIN users u ON u.id=c.user_id ORDER BY c.created_at DESC,c.id',
    comments:'SELECT m.id,m.body,m.status,m.project_id AS projectId,m.post_id AS postId,u.username,m.created_at AS createdAt FROM comments m JOIN users u ON u.id=m.author ORDER BY m.created_at DESC,m.id',
    posts:'SELECT f.id,f.kind,f.body,f.status,u.username,f.created_at AS createdAt FROM posts f LEFT JOIN users u ON u.id=f.user_id ORDER BY f.created_at DESC,f.id',
    jobs:'SELECT j.id,j.kind,j.target,j.state,j.attempts,j.available,j.error FROM jobs j ORDER BY j.available DESC,j.id',
    audit:'SELECT a.id,a.actor,a.action,a.target,a.data,a.created_at AS createdAt FROM audit a ORDER BY a.id DESC',
    announcements:'SELECT n.id,n.title,n.body,n.active,n.created_at AS createdAt FROM announcements n ORDER BY n.created_at DESC,n.id',
    storage:`SELECT o.hash,o.size,o.created_at AS createdAt,(SELECT count(*) FROM versions v WHERE v.object_hash=o.hash) referencesCount
      FROM objects o ORDER BY o.created_at DESC,o.hash`,
  }
  const filters:Record<string,()=>void>={
    users:()=>{like(['username','display_name'],'u.');if(status==='disabled')where.push('u.disabled=1');else if(status==='active')where.push('u.disabled=0')},
    projects:()=>{like(['slug','name','internal_id'],'p.');eq('p.status')},
    versions:()=>{like(['slug','name'],'p.');like(['version'],'v.');eq('v.status')},
    reports:()=>{like(['target','reason'],'r.');like(['username'],'u.');eq('r.status')},
    comments:()=>{like(['body'],'m.');like(['username'],'u.');eq('m.status')},
    posts:()=>{like(['body'],'f.');like(['username'],'u.');eq('f.status')},
    jobs:()=>{like(['id','kind','target','error'],'j.');eq('j.state')},
    audit:()=>{like(['action','actor','target','data'],'a.');eq('a.action')},
    announcements:()=>{like(['title','body'],'n.');yes('n.active')},
    storage:()=>{like(['hash'],'o.')},
    collections:()=>{like(['name'],'c.');like(['username'],'u.');yes('c.public')},
  }
  filters[section]()
  // Insert the filters before each statement's own ORDER BY so table aliases stay usable.
  const [select,order]=queries[section].split(/ ORDER BY /i)
  const sql=select+(where.length?' WHERE '+where.join(' AND '):'')+' ORDER BY '+order+' LIMIT ? OFFSET ?'
  return c.json(paged(all(sql,...args,p.limit+1,p.offset),p))
})
admin.patch('/features',async c=>{
  const s=requireRole(c,'admin')
  const x=await body(c,z.object({ key:z.enum(['registration','comments','posts','feedback','maintenance']),enabled:z.boolean(),confirm:confirmed }))
  transaction(()=>{putSetting(x.key,x.enabled?'1':'0');audit(s.user_id,'feature.change',x.key,{enabled:x.enabled})})
  return c.body(null,204)
})
admin.patch('/users/:id',async c=>{
  const s=requireRole(c,'superadmin')
  const x=await body(c,z.object({ roles:z.array(z.enum(['creator','reviewer','admin'])).max(3).optional(),disabled:z.boolean().optional(),reason,confirm:confirmed }))
  const target=c.req.param('id')
  transaction(()=>{
    found(one('SELECT id FROM users WHERE id=?',target))
    if (one("SELECT 1 FROM roles WHERE user_id=? AND role='superadmin'",target)) fail(409,'protected_account','Super administrator changes require controlled local administration.')
    if (x.roles) {
      run('DELETE FROM roles WHERE user_id=?',target)
      for (const role of new Set(x.roles)) run('INSERT INTO roles VALUES(?,?)',target,role)
    }
    if (x.disabled!==undefined) {
      run('UPDATE users SET disabled=? WHERE id=?',+x.disabled,target)
      if (x.disabled) run('DELETE FROM sessions WHERE user_id=?',target)
    }
    audit(s.user_id,'user.moderate',target,x)
  })
  return c.body(null,204)
})
admin.patch('/collections/:id',async c=>{
  const s=requireRole(c,'admin'),x=await body(c,z.object({featured:z.number().int().min(0).max(1000).nullable(),reason,confirm:confirmed}))
  const key=c.req.param('id')
  transaction(()=>{
    if(!run('UPDATE collections SET featured=? WHERE id=? AND (? IS NULL OR public=1)',x.featured,key,x.featured))
      fail(404,'not_found','Only public collections can be featured.')
    audit(s.user_id,'collection.featured',key,x)
  })
  return c.body(null,204)
})
admin.patch('/projects/:id',async c=>{
  const s=requireRole(c,'admin'),x=await body(c,z.object({status:z.enum(['published','unlisted','archived','revoked']).optional(),
    featured:z.number().int().min(0).max(1000).nullable().optional(),reason,confirm:confirmed }))
  transaction(()=>{
    const p=getProject(c.req.param('id'))
    if (p.status==='revoked' || (x.status && !p.published_at && x.status!=='revoked')) fail(409,'approval_required','This project cannot change to the requested status.')
    if (x.status==='revoked') {
      run("INSERT INTO revocations VALUES(?,'',?,?)",p.id,x.reason,now())
      run("UPDATE versions SET status='revoked',note=? WHERE project_id=? AND status IN ('published','archived')",x.reason,p.id)
    }
    run('UPDATE projects SET status=?,featured=?,updated_at=? WHERE id=?',x.status??p.status,x.featured===undefined?p.featured:x.featured,now(),p.id)
    reindex(p.id);enqueue('registry','snapshot');audit(s.user_id,'project.moderate',p.id,x)
  })
  return c.body(null,204)
})
admin.patch('/:target{comments|posts|reports}/:id',async c=>{
  const s=requireRole(c,'reviewer'),target=c.req.param('target'),key=c.req.param('id')
  const x=await body(c,z.object({ status:z.enum(['hidden','visible','resolved','dismissed']),reason,confirm:confirmed }))
  transaction(()=>{
    if (target==='reports') {
      if (!['resolved','dismissed'].includes(x.status)) fail(422,'invalid_status','Choose resolved or dismissed.')
      if (!run('UPDATE reports SET status=?,resolution=? WHERE id=?',x.status,x.reason,key)) fail(404,'not_found','Report not found.')
    } else {
      if (!['hidden','visible'].includes(x.status)) fail(422,'invalid_status','Choose hidden or visible.')
      if (!run('UPDATE '+target+" SET status=? WHERE id=? AND status<>'deleted'",x.status,key)) fail(404,'not_found','Content not found.')
    }
    audit(s.user_id,target+'.moderate',key,x)
  })
  return c.body(null,204)
})
admin.post('/jobs',async c=>{
  const s=requireRole(c,'admin'),x=await body(c,z.object({kind:z.enum(['integrity','registry']),confirm:confirmed}))
  transaction(()=>{
    if (!one("SELECT 1 FROM jobs WHERE kind=? AND state IN ('queued','running')",x.kind)) enqueue(x.kind,x.kind==='registry'?'snapshot':'storage')
    audit(s.user_id,'job.enqueue',x.kind)
  })
  return c.body(null,204)
})
admin.post('/jobs/:id/retry',async c=>{
  const s=requireRole(c,'admin'),key=c.req.param('id')
  await body(c,z.object({confirm:confirmed}))
  transaction(()=>{
    const item=found(one<{kind:string;target:string;state:string}>('SELECT kind,target,state FROM jobs WHERE id=?',key))
    if (item.state!=='failed') fail(409,'job_not_failed','Only failed jobs can be retried.')
    if (item.kind==='scan' && !run("UPDATE uploads SET status='received',error=NULL WHERE id=? AND status='failed' AND error='scan_unavailable' AND expires>unixepoch()",item.target))
      fail(409,'upload_not_retryable','The associated upload needs to be sent again.')
    run("UPDATE jobs SET state='queued',attempts=0,available=unixepoch(),error=NULL WHERE id=?",key)
    audit(s.user_id,'job.retry',key)
  })
  return c.body(null,204)
})
admin.put('/taxonomy/:kind{categories|tags}/:id',async c=>{
  const s=requireRole(c,'admin')
  const x=await body(c,z.object({name:z.string().trim().min(1).max(80),nameZh:z.string().trim().min(1).max(80).optional(),confirm:confirmed}))
  const key=c.req.param('id'),kind=c.req.param('kind')
  if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(key)) fail(422,'invalid_taxonomy_id','Enter a valid taxonomy ID.')
  transaction(()=>{
    if (kind==='categories') run('INSERT INTO categories VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,name_zh=excluded.name_zh',key,x.name,x.nameZh??x.name)
    else run('INSERT INTO tags VALUES(?,?) ON CONFLICT(id) DO UPDATE SET label=excluded.label',key,x.name)
    enqueue('registry','snapshot')
    audit(s.user_id,'taxonomy.'+kind,key)
  })
  return c.body(null,204)
})
admin.put('/announcements/:id',async c=>{
  const s=requireRole(c,'admin')
  const x=await body(c,z.object({title:z.string().trim().min(1).max(100),body:z.string().trim().min(1).max(8000),active:z.boolean(),notify:z.boolean().optional(),confirm:confirmed}))
  const key=c.req.param('id')==='new'?id():z.uuid().safeParse(c.req.param('id'))
  const valid=typeof key==='string'?key:key.success?key.data:fail(422,'invalid_id','Invalid announcement ID.')
  transaction(()=>{
    run('INSERT INTO announcements VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,body=excluded.body,active=excluded.active',valid,x.title,x.body,+x.active,now())
    if (x.active&&x.notify) enqueue('announcement',valid)
    audit(s.user_id,'announcement.edit',valid,{active:x.active,notify:!!x.notify})
  })
  return c.json({ id:valid })
})
admin.get('/health',c=>{
  requireRole(c,'admin')
  return c.json({database:one('PRAGMA quick_check'),migrations:all<Row>('SELECT name,applied_at AS appliedAt FROM migrations'),node:process.version,
    memory:process.memoryUsage().rss,uptime:process.uptime()})
})
