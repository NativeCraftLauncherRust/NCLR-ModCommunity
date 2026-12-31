import { z } from 'zod'
import type { SQLInputValue } from 'node:sqlite'
import { all,audit,enqueue,feature,id,notify,now,one,putSetting,reindex,run,transaction,type Row } from '../database/index.ts'
import { defaults,config } from '../config.ts'
import { body,fail,found,page,paged,requireRole,router,throttle } from '../http.ts'
import { getProject } from '../projects/index.ts'
import { storage } from '../storage/local.ts'
import { imageInfo,storeImage } from '../storage/media.ts'

export const admin=router()
const reason=z.string().trim().min(3).max(1000)
const confirmed=z.literal(true)
type LauncherNoticeRow={
  id:string;title:string;body:string;level:string;pinned:number;priority:number
  actionLabel:string|null;actionUrl:string|null;status:string
  startsAt:string|null;expiresAt:string|null;createdAt:string;updatedAt:string;publishedAt:string|null
  createdBy:string|null;updatedBy:string|null;publishedBy:string|null
}
const launcherNoticeInput=z.object({
  title:z.string().trim().min(1).max(80),body:z.string().trim().min(1).max(4000),
  level:z.enum(['normal','important']).default('normal'),pinned:z.boolean().default(false),
  priority:z.number().int().min(0).max(999).default(0),
  actionLabel:z.string().trim().max(40).nullable().optional(),actionUrl:z.string().trim().max(2048).nullable().optional(),
  startsAt:z.string().nullable().optional(),expiresAt:z.string().nullable().optional(),
  images:z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(9).default([]),
})
const launcherNoticeQuery=`SELECT n.id,n.title,n.body,n.level,n.pinned,n.priority,
  n.action_label AS actionLabel,n.action_url AS actionUrl,n.status,n.starts_at AS startsAt,n.expires_at AS expiresAt,
  n.created_at AS createdAt,n.updated_at AS updatedAt,n.published_at AS publishedAt,
  cu.username AS createdBy,uu.username AS updatedBy,pu.username AS publishedBy
  FROM launcher_notices n LEFT JOIN users cu ON cu.id=n.created_by
  LEFT JOIN users uu ON uu.id=n.updated_by LEFT JOIN users pu ON pu.id=n.published_by`
const launcherNoticeById=(noticeId:string)=>found(one<LauncherNoticeRow>(launcherNoticeQuery+' WHERE n.id=?',noticeId))
function launcherNoticeDate(value:string|null|undefined,name:string){
  if(value===undefined||value===null||value==='')return null
  const timestamp=Date.parse(value)
  if(!Number.isFinite(timestamp))fail(422,'invalid_date','Invalid '+name+' date.')
  return new Date(timestamp).toISOString()
}
function launcherNoticeFields(input:z.infer<typeof launcherNoticeInput>){
  const actionLabel=input.actionLabel||null,actionUrl=input.actionUrl||null
  if(!!actionLabel!==!!actionUrl)fail(422,'invalid_action','Provide both an action label and URL, or neither.')
  if(actionUrl&&!/^https?:\/\//i.test(actionUrl))fail(422,'invalid_action_url','Use an http:// or https:// action URL.')
  const startsAt=launcherNoticeDate(input.startsAt,'start'),expiresAt=launcherNoticeDate(input.expiresAt,'expiry')
  if(startsAt&&expiresAt&&Date.parse(startsAt)>=Date.parse(expiresAt))fail(422,'invalid_schedule','The expiry time must be after the start time.')
  return {...input,actionLabel,actionUrl,startsAt,expiresAt}
}
async function launcherNoticeImages(s: {user_id:string},hashes:string[],noticeId?:string){
  if(new Set(hashes).size!==hashes.length)fail(422,'duplicate_image','Each image may appear only once.')
  const result:{hash:string;width:number;height:number}[]=[]
  for(const hash of hashes){
    const owned=one(`SELECT 1 FROM media_owners mo JOIN roles r ON r.user_id=mo.user_id
      WHERE mo.hash=? AND r.role IN ('admin','superadmin') LIMIT 1`,hash)
    const attached=noticeId?one('SELECT 1 FROM launcher_notice_images WHERE notice_id=? AND hash=?',noticeId,hash):null
    if(!owned&&!attached)fail(422,'invalid_image','This image is unavailable.')
    const info=await imageInfo(hash)
    if(!info)fail(422,'invalid_image','This image is unavailable.')
    result.push({hash,...info})
  }
  return result
}
function launcherNoticeView(row:LauncherNoticeRow){
  const at=now()
  const state=row.status==='draft'?'draft':row.status==='withdrawn'?'withdrawn':
    row.expiresAt&&row.expiresAt<=at?'expired':row.startsAt&&row.startsAt>at?'scheduled':'active'
  const images=all<{hash:string;width:number;height:number}>('SELECT hash,width,height FROM launcher_notice_images WHERE notice_id=? ORDER BY position',row.id)
    .map(image=>({...image,url:'/media/'+image.hash+'.webp'}))
  return {...row,pinned:!!row.pinned,state,images}
}
function saveLauncherNoticeImages(noticeId:string,images:{hash:string;width:number;height:number}[]){
  run('DELETE FROM launcher_notice_images WHERE notice_id=?',noticeId)
  const at=now()
  images.forEach((image,index)=>run('INSERT INTO launcher_notice_images(id,notice_id,hash,position,width,height,created_at) VALUES(?,?,?,?,?,?,?)',
    id(),noticeId,image.hash,index,image.width,image.height,at))
}
admin.get('/launcher-notices',c=>{
  requireRole(c,'admin')
  const p=page(c),status=c.req.query('status')?.trim()||'all'
  if(!['all','draft','published','withdrawn'].includes(status))fail(422,'invalid_status','Choose a valid notice status.')
  const rows=all<LauncherNoticeRow>(launcherNoticeQuery+(status==='all'?'':' WHERE n.status=?')+' ORDER BY n.pinned DESC,n.priority DESC,n.updated_at DESC,n.id LIMIT ? OFFSET ?',
    ...(status==='all'?[]:[status]),p.limit+1,p.offset)
  const counts:{[key:string]:number}={all:0,draft:0,published:0,withdrawn:0}
  for(const row of all<{status:string;count:number}>('SELECT status,count(*) AS count FROM launcher_notices GROUP BY status')){counts[row.status]=row.count;counts.all+=row.count}
  return c.json({items:rows.slice(0,p.limit).map(launcherNoticeView),page:p.page,limit:p.limit,hasMore:rows.length>p.limit,counts})
})
admin.post('/launcher-notices/images',async c=>{
  const s=requireRole(c,'admin')
  throttle('launcher-notice-media',s.user_id,120,3600)
  const limit=5*1024**2,input=c.req.raw.body?.getReader()
  if(!input)fail(400,'invalid_image','Select an image.')
  let size=0;const blocks:Uint8Array[]=[]
  while(true){
    const part=await input.read()
    if(part.done)break
    size+=part.value.length
    if(size>limit){void input.cancel().catch(()=>{});fail(413,'image_too_large','Images must be at most 5 MiB.')}
    blocks.push(part.value)
  }
  const hash=await storeImage(Buffer.concat(blocks),s.user_id)
  const info=await imageInfo(hash)
  if(!info)fail(422,'invalid_image','This image is unavailable.')
  return c.json({hash,url:'/media/'+hash+'.webp',width:info.width,height:info.height},201)
})
admin.post('/launcher-notices',async c=>{
  const s=requireRole(c,'admin')
  const input=launcherNoticeFields(await body(c,launcherNoticeInput))
  const images=await launcherNoticeImages(s,input.images)
  const noticeId=id(),at=now()
  transaction(()=>{
    run(`INSERT INTO launcher_notices(id,title,body,level,pinned,priority,action_label,action_url,status,starts_at,expires_at,created_by,updated_by,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,'draft',?,?,?,?,?,?)`,noticeId,input.title,input.body,input.level,+input.pinned,input.priority,input.actionLabel,input.actionUrl,
      input.startsAt,input.expiresAt,s.user_id,s.user_id,at,at)
    saveLauncherNoticeImages(noticeId,images)
    audit(s.user_id,'launcher_notice.create',noticeId,{title:input.title})
  })
  return c.json(launcherNoticeView(launcherNoticeById(noticeId)),201)
})
admin.patch('/launcher-notices/:id',async c=>{
  const s=requireRole(c,'admin'),noticeId=c.req.param('id')
  const old=launcherNoticeById(noticeId)
  const input=launcherNoticeFields(await body(c,launcherNoticeInput))
  const images=await launcherNoticeImages(s,input.images,noticeId)
  const at=now()
  transaction(()=>{
    run('UPDATE launcher_notices SET title=?,body=?,level=?,pinned=?,priority=?,action_label=?,action_url=?,starts_at=?,expires_at=?,updated_by=?,updated_at=? WHERE id=?',
      input.title,input.body,input.level,+input.pinned,input.priority,input.actionLabel,input.actionUrl,input.startsAt,input.expiresAt,s.user_id,at,noticeId)
    saveLauncherNoticeImages(noticeId,images)
    audit(s.user_id,'launcher_notice.update',noticeId,{title:input.title,previousStatus:old.status})
  })
  return c.json(launcherNoticeView(launcherNoticeById(noticeId)))
})
admin.post('/launcher-notices/:id/publish',async c=>{
  const s=requireRole(c,'admin'),noticeId=c.req.param('id')
  await body(c,z.object({confirm:confirmed}))
  const old=launcherNoticeById(noticeId),at=now()
  if(old.expiresAt&&old.expiresAt<=at)fail(422,'notice_expired','Update the expiry time before publishing this notice.')
  if(old.startsAt&&old.expiresAt&&old.startsAt>=old.expiresAt)fail(422,'invalid_schedule','The expiry time must be after the start time.')
  if(old.status!=='published'){
    transaction(()=>{
      run("UPDATE launcher_notices SET status='published',published_at=?,published_by=?,updated_at=? WHERE id=?",at,s.user_id,at,noticeId)
      audit(s.user_id,'launcher_notice.publish',noticeId,{title:old.title,startsAt:old.startsAt,expiresAt:old.expiresAt})
    })
  }
  return c.json(launcherNoticeView(launcherNoticeById(noticeId)))
})
admin.post('/launcher-notices/:id/withdraw',async c=>{
  const s=requireRole(c,'admin'),noticeId=c.req.param('id')
  await body(c,z.object({confirm:confirmed}))
  const old=launcherNoticeById(noticeId)
  if(old.status!=='published')fail(409,'not_published','Only a published notice can be withdrawn.')
  const at=now()
  transaction(()=>{
    run("UPDATE launcher_notices SET status='withdrawn',updated_by=?,updated_at=? WHERE id=?",s.user_id,at,noticeId)
    audit(s.user_id,'launcher_notice.withdraw',noticeId,{title:old.title})
  })
  return c.json(launcherNoticeView(launcherNoticeById(noticeId)))
})
admin.delete('/launcher-notices/:id',async c=>{
  const s=requireRole(c,'admin'),noticeId=c.req.param('id')
  await body(c,z.object({confirm:confirmed}))
  const old=launcherNoticeById(noticeId)
  transaction(()=>{
    run('DELETE FROM launcher_notices WHERE id=?',noticeId)
    audit(s.user_id,'launcher_notice.delete',noticeId,{title:old.title})
  })
  return c.body(null,204)
})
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
admin.get('/profile-images',c=>{
  requireRole(c,'admin')
  const p=page(c),status=c.req.query('status')?.trim()||'pending'
  if(!['pending','approved','rejected','all'].includes(status)) fail(422,'invalid_status','Choose a valid image review status.')
  const filter=status==='all'?'':'WHERE i.status=?'
  const args=status==='all'?[]:[status]
  const rows=all(`SELECT i.id,i.user_id AS userId,u.username,u.display_name AS displayName,i.kind,i.hash,i.status,i.decision_note AS note,i.created_at AS createdAt,i.reviewed_at AS reviewedAt,rv.username AS reviewer,CASE WHEN i.kind='avatar' THEN u.avatar ELSE u.profile_background END AS currentHash FROM profile_image_submissions i JOIN users u ON u.id=i.user_id LEFT JOIN users rv ON rv.id=i.reviewed_by ${filter} ORDER BY i.created_at DESC,i.id LIMIT ? OFFSET ?`,...args,p.limit+1,p.offset)
  const counts=Object.fromEntries(all<{status:string;count:number}>('SELECT status,count(*) AS count FROM profile_image_submissions GROUP BY status').map(r=>[r.status,r.count]))
  return c.json({...paged(rows,p),counts:{pending:0,approved:0,rejected:0,...counts}})
})
admin.post('/profile-images/:id/review',async c=>{
  const s=requireRole(c,'admin')
  const x=await body(c,z.object({decision:z.enum(['approve','reject']),note:z.string().trim().min(1).max(2000),confirm:z.literal(true)}))
  const key=c.req.param('id')
  transaction(()=>{
    const image=found(one<{id:string;user_id:string;kind:string;hash:string;status:string}>('SELECT id,user_id,kind,hash,status FROM profile_image_submissions WHERE id=?',key))
    if(image.status!=='pending') fail(409,'review_complete','This image has already been reviewed.')
    if(image.user_id===s.user_id) fail(403,'self_review','A separate administrator must review this image.')
    const approved=x.decision==='approve'
    if(approved) run(`UPDATE users SET ${image.kind==='avatar'?'avatar':'profile_background'}=? WHERE id=?`,image.hash,image.user_id)
    run('UPDATE profile_image_submissions SET status=?,decision_note=?,reviewed_by=?,reviewed_at=? WHERE id=?',approved?'approved':'rejected',x.note,s.user_id,now(),key)
    audit(s.user_id,'profile_image.review',key,{decision:x.decision,note:x.note,userId:image.user_id,kind:image.kind,hash:image.hash})
    notify(image.user_id,'profile_image_result',{kind:image.kind,decision:x.decision,note:x.note})
  })
  return c.body(null,204)
})
admin.get('/developer-applications',c=>{
  requireRole(c,'admin')
  const p=page(c),status=c.req.query('status')?.trim()||'pending'
  if(!['pending','approved','rejected','all'].includes(status)) fail(422,'invalid_status','Choose a valid application status.')
  const filter=status==='all'?'':'WHERE a.status=?'
  const args=status==='all'?[]:[status]
  const rows=all(`SELECT a.id,a.user_id AS userId,u.username,u.display_name AS displayName,u.avatar,a.motivation,a.experience,a.plan,a.status,a.decision_note AS note,a.created_at AS createdAt,a.reviewed_at AS reviewedAt,rv.username AS reviewer FROM developer_applications a JOIN users u ON u.id=a.user_id LEFT JOIN users rv ON rv.id=a.reviewed_by ${filter} ORDER BY a.created_at DESC,a.id LIMIT ? OFFSET ?`,...args,p.limit+1,p.offset)
  const counts=Object.fromEntries(all<{status:string;count:number}>('SELECT status,count(*) AS count FROM developer_applications GROUP BY status').map(r=>[r.status,r.count]))
  return c.json({...paged(rows,p),counts:{pending:0,approved:0,rejected:0,...counts}})
})
admin.post('/developer-applications/:id/review',async c=>{
  const s=requireRole(c,'admin')
  const x=await body(c,z.object({decision:z.enum(['approve','reject']),note:z.string().trim().min(1).max(2000),confirm:z.literal(true)}))
  const key=c.req.param('id')
  transaction(()=>{
    const a=found(one<{id:string;user_id:string;status:string}>('SELECT id,user_id,status FROM developer_applications WHERE id=?',key))
    if (a.status!=='pending') fail(409,'application_complete','This application has already been reviewed.')
    if (a.user_id===s.user_id) fail(403,'self_review','A separate administrator must review this application.')
    const target=found(one<{disabled:number}>('SELECT disabled FROM users WHERE id=?',a.user_id))
    if (x.decision==='approve'&&target.disabled) fail(409,'account_disabled','This account is disabled and cannot become a developer.')
    const approved=x.decision==='approve'
    run('UPDATE developer_applications SET status=?,decision_note=?,reviewed_by=?,reviewed_at=? WHERE id=?',approved?'approved':'rejected',x.note,s.user_id,now(),key)
    if(approved) run("INSERT INTO roles VALUES(?,'creator') ON CONFLICT DO NOTHING",a.user_id)
    audit(s.user_id,'developer_application.review',key,{decision:x.decision,note:x.note,userId:a.user_id})
    notify(a.user_id,'developer_application_result',{decision:x.decision,note:x.note})
  })
  return c.body(null,204)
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
    featured:z.number().int().min(0).max(1000).nullable().optional(),official:z.boolean().optional(),reason,confirm:confirmed }))
  transaction(()=>{
    const p=getProject(c.req.param('id'))
    if (p.status==='revoked' || (x.status && !p.published_at && x.status!=='revoked')) fail(409,'approval_required','This project cannot change to the requested status.')
    if (x.status && ['published','unlisted'].includes(x.status) && !one('SELECT 1 FROM versions v JOIN uploads u ON u.id=v.upload_id WHERE v.project_id=? AND v.status NOT IN (\'rejected\',\'changes\') AND u.embedded_icon IS NOT NULL LIMIT 1',p.id))
      fail(422,'project_icon_required','A game-effective icon.png inside an .hmod package is required before this project can be made public.')
    if (x.status==='revoked') {
      run("INSERT INTO revocations VALUES(?,'',?,?)",p.id,x.reason,now())
      run("UPDATE versions SET status='revoked',note=? WHERE project_id=? AND status IN ('published','archived')",x.reason,p.id)
    }
    run('UPDATE projects SET status=?,featured=?,official=?,updated_at=? WHERE id=?',x.status??p.status,x.featured===undefined?p.featured:x.featured,
      x.official===undefined?p.official:+x.official,now(),p.id)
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
