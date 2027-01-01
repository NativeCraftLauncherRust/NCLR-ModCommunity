import { z } from 'zod'
import type { SQLInputValue } from 'node:sqlite'
import { config } from '../config.ts'
import { all, audit, enqueue, id, json, notify, notifyReviewers, now, one, parse, reindex, run, transaction, type Row } from '../database/index.ts'
import { body, cached, fail, found, page, paged, permits, requireRole, requireSession, router, throttle, type C } from '../http.ts'
import { fileDigest, hashPattern, remove, storage } from '../storage/local.ts'
import { portablePackageFilename } from '../storage/filename.ts'
import { fileResponse } from '../storage/transfer.ts'
import { publishIdentity,tokens } from './tokens.ts'
import { receiveUpload,uploadView,type Manifest, type Upload } from '../storage/uploads.ts'
import { syncProjectIcon } from './icons.ts'
import { record } from './stats.ts'
import { sortVersionsNewestFirst } from './version-order.ts'

const slug = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/)
const media = z.string().regex(hashPattern)
const webUrl = z.url({protocol:/^https?$/}).refine(x => {const u=new URL(x);return !u.username && !u.password}).max(2048)
const projectInput = z.object({
  slug,name:z.string().trim().min(1).max(120),summary:z.string().trim().min(1).max(240),description:z.string().max(24000),
  category:z.string().min(1).max(64), license:z.string().trim().min(1).max(200),tags:z.array(z.string().trim().min(1).max(40)).max(16).default([]),
  icon:media.nullable().optional(),screenshots:z.array(media).max(8).default([]),sourceUrl:webUrl.nullable().optional(),issuesUrl:webUrl.nullable().optional(),
})
// The official flag is accepted on creation only so the route can enforce admin
// permission explicitly; ordinary project edits use the base projectInput.
const newProjectInput = projectInput.extend({ official:z.boolean().optional() })
const versionInput = z.object({
  uploadId:z.uuid(), name:z.string().trim().min(1).max(120).optional(),changelog:z.string().max(24000).default(''),
  channel:z.enum(['stable','beta','alpha']).default('stable'),
  platforms:z.array(z.enum(['ios','ipados','macos','linux','windows','android'])).min(1).max(6),
  gameVersions:z.array(z.string().trim().min(1).max(40)).max(12).default([]),
  nclrVersions:z.array(z.string().trim().min(1).max(40)).max(12).default([]),
})
export type Project = {
  id:string; slug:string; internal_id:string; owner_id:string; name:string; summary:string; description:string; category:string;
  tags:string; license:string; icon:string|null; screenshots:string; source_url:string|null; issues_url:string|null; authors:string;
  status:string; featured:number|null; official:number; published_at:string|null; created_at:string; updated_at:string;
  username?:string; display_name?:string; favorites?:number; likes?:number; download_requests?:number; transfers?:number; api?:string; platforms?:string; nclr_versions?:string;
}
export type Version = {
  id:string; project_id:string; upload_id:string|null; submitter:string; version:string; name:string; changelog:string; channel:string;
  api:string; game_versions:string; nclr_versions:string; platforms:string; manifest:string; filename:string; size:number;
  hash:string; object_hash:string|null; status:string; note:string|null; published_at:string|null; created_at:string;
}
export const publicStatus = (status:string) => ['published','unlisted'].includes(status)
export const projectLikes = "(SELECT count(*) FROM reactions r WHERE r.kind='project' AND r.target=p.id) likes"
const projectBasics = `p.*,u.username,u.display_name,${projectLikes},
  (SELECT count(*) FROM favorites f WHERE f.project_id=p.id) favorites,
  (SELECT coalesce(sum(requests),0) FROM analytics a WHERE a.project_id=p.id) download_requests,
  (SELECT coalesce(sum(transfers),0) FROM analytics a WHERE a.project_id=p.id) transfers,
  (SELECT api FROM versions v WHERE v.project_id=p.id AND v.status='published' ORDER BY (v.channel='stable') DESC,v.published_at DESC LIMIT 1) api,
  (SELECT platforms FROM versions v WHERE v.project_id=p.id AND v.status='published' ORDER BY (v.channel='stable') DESC,v.published_at DESC LIMIT 1) platforms,
  (SELECT nclr_versions FROM versions v WHERE v.project_id=p.id AND v.status='published' ORDER BY (v.channel='stable') DESC,v.published_at DESC LIMIT 1) nclr_versions`
export function projectView(x:Project) {
  return {
    id:x.id,slug:x.slug,internalId:x.internal_id,name:x.name,summary:x.summary,description:x.description,
    category:x.category,tags:parse<string[]>(x.tags),license:x.license,icon:x.icon,screenshots:parse<string[]>(x.screenshots),
    sourceUrl:x.source_url,issuesUrl:x.issues_url,authors:parse<string[]>(x.authors),titleAuthor:x.display_name,
    username:x.username,status:x.status,featured:x.featured,official:x.official===1,createdAt:x.created_at,updatedAt:x.updated_at,publishedAt:x.published_at,
    favorites:x.favorites ?? 0,likes:x.likes ?? 0,downloadRequests:x.download_requests ?? 0,transfers:x.transfers ?? 0,api:x.api,
    platforms:x.platforms ? parse<string[]>(x.platforms) : [],nclrVersions:x.nclr_versions ? parse<string[]>(x.nclr_versions) : [],
  }
}
export function versionView(x:Version, owner = false) {
  const manifest = parse<Manifest>(x.manifest)
  return { id:x.id,version:x.version,name:x.name,changelog:x.changelog,channel:x.channel,api:x.api,
    gameVersions:parse<string[]>(x.game_versions),nclrVersions:parse<string[]>(x.nclr_versions),platforms:parse<string[]>(x.platforms),
    side:manifest.wasm?.side ?? manifest.side ?? 'client',
    dependencies:manifest.dependencies,conflicts:manifest.conflicts,
    file:{name:x.filename,size:x.size,sha256:x.hash,url:x.status === 'published' ? '/files/'+x.id : null},
    status:x.status,note:owner || x.status === 'revoked' ? x.note : null,publishedAt:x.published_at,createdAt:x.created_at,
    ...(owner ? { uploadId:x.upload_id, manifest } : {}),
  }
}
export function getProject(value:string) {
  return found(one<Project>(`SELECT ${projectBasics} FROM projects p JOIN users u ON u.id=p.owner_id WHERE p.slug=? OR p.id=?`,value,value))
}
export function canEdit(c:C,p:Project) {
  const u = c.get('session')?.user_id
  return !!u && (p.owner_id === u || !!one('SELECT 1 FROM members WHERE user_id=? AND project_id=?',u,p.id))
}
export function manageable(c:C,p:Project) {
  if (!canEdit(c,p) && !permits(c.get('session'),'admin')) fail(403,'project_forbidden','This project requires maintainer permission.')
}
export function visible(c:C,value:string,allowWorkspace=false) {
  const p = getProject(value)
  if (!publicStatus(p.status) && !(allowWorkspace && (canEdit(c,p) || permits(c.get('session'),'reviewer'))))
    fail(404,'not_found','Project not found.')
  return p
}
export function filterProjects(c:C,{featured=false,sort:defaultSort,owner,official=false,unbounded=false}: {featured?:boolean;sort?:string;owner?:string;official?:boolean;unbounded?:boolean} = {}) {
  const p=page(c), q=(c.req.query('q') ?? '').trim().slice(0,120), bits=['p.status=\'published\'']
  const values:SQLInputValue[]=[]
  const add = (clause:string,...args:SQLInputValue[]) => { bits.push(clause);values.push(...args) }
  if (featured) bits.push('p.featured IS NOT NULL')
  if (official) bits.push('p.official=1')
  const officialQuery=c.req.query('official')
  if (officialQuery!==undefined) {
    if (!['0','1'].includes(officialQuery)) fail(422,'invalid_official','Use 1 or 0 for the official filter.')
    add('p.official=?',Number(officialQuery))
  }
  if (owner) add('p.owner_id=?',owner)
  const author=c.req.query('author'),category=c.req.query('category'),tag=c.req.query('tag')
  if (author) add('u.username=?',author)
  if (category) add('p.category=?',category)
  if (tag) add('EXISTS(SELECT 1 FROM json_each(p.tags) WHERE value=?)',tag)
  if (q) {
    if ([...q].length >= 3) add('p.id IN (SELECT id FROM project_search WHERE project_search MATCH ?)','"'+q.replaceAll('"','""')+'"')
    else add('p.id IN (SELECT id FROM project_search WHERE instr(lower(body),lower(?))>0)',q)
  }
  const date = c.req.query('since')
  if (date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail(422,'invalid_date','Use YYYY-MM-DD.')
    add('p.published_at>=?',date)
  }
  const v = ['v.project_id=p.id',"v.status='published'"], vArgs:string[]=[]
  for (const [param,column] of [['platform','platforms'],['nclr','nclr_versions'],['game','game_versions'],['api','api']] as const) {
    const query=c.req.query(param)
    if (!query) continue
    v.push(column === 'api' ? 'v.api=?' : 'EXISTS(SELECT 1 FROM json_each(v.'+column+') WHERE value=?)')
    vArgs.push(query)
  }
  if (vArgs.length) add('EXISTS(SELECT 1 FROM versions v WHERE '+v.join(' AND ')+')',...vArgs)
  const ordering:Record<string,string> = {
    updated:'p.updated_at DESC',new:'p.published_at DESC',downloads:'transfers DESC',favorites:'favorites DESC',
    relevance:q ? 'CASE WHEN lower(p.name)=lower(?) OR lower(p.internal_id)=lower(?) THEN 0 WHEN instr(lower(p.name),lower(?))>0 THEN 1 ELSE 2 END,p.updated_at DESC' : 'p.updated_at DESC',
    trending:`((SELECT coalesce(sum(a.transfers),0) FROM analytics a WHERE a.project_id=p.id AND a.day>=date('now','-7 day'))
    + 2*(SELECT count(*) FROM favorites f WHERE f.project_id=p.id AND f.created_at>=date('now','-7 day'))) DESC,p.updated_at DESC`,
  }
  const sort=c.req.query('sort') ?? defaultSort ?? (q ? 'relevance' : 'updated')
  const order=featured ? 'p.featured ASC' : Object.hasOwn(ordering,sort) ? ordering[sort] : fail(422,'invalid_sort','Unsupported sort order.')
  if (!featured && sort==='relevance' && q) values.push(q,q,q)
  const items=all<Project>(`SELECT ${projectBasics} FROM projects p JOIN users u ON u.id=p.owner_id
    WHERE ${bits.join(' AND ')} ORDER BY ${order},p.id LIMIT ? OFFSET ?`,...values,unbounded?-1:p.limit+1,unbounded?0:p.offset)
  return unbounded?{items:items.map(projectView),page:1,limit:items.length,hasMore:false}:paged(items.map(projectView),p)
}
const workspaces = router()
// Publishing is a developer capability. Administrators keep staff access via permits().
workspaces.use('*',async(c,next)=>{requireRole(c,'creator');await next()})
export const projects = router()
export const files = router()
projects.get('/projects',c=>cached(c,filterProjects(c)))
projects.get('/categories',c=>cached(c,{ items:all('SELECT id,name,name_zh AS nameZh FROM categories ORDER BY name'),tags:all('SELECT * FROM tags ORDER BY id') }))
projects.get('/home',c=>cached(c,{
  featured:filterProjects(c,{featured:true}).items.slice(0,5), trending:filterProjects(c,{sort:'trending'}).items.slice(0,6),
  recent:filterProjects(c,{sort:'updated'}).items.slice(0,6), newest:filterProjects(c,{sort:'new'}).items.slice(0,6),
  official:filterProjects(c,{official:true,sort:'new'}).items.slice(0,6),
  categories:all('SELECT id,name,name_zh AS nameZh FROM categories ORDER BY id'),
  announcements:all('SELECT id,title,body,created_at AS createdAt FROM announcements WHERE active=1 ORDER BY created_at DESC LIMIT 5'),
}))
projects.get('/projects/:slug',c=>{
  const x=visible(c,c.req.param('slug'))
  const versions=sortVersionsNewestFirst(all<Version>("SELECT * FROM versions WHERE project_id=? AND status='published'",x.id)).slice(0,150)
  const members=all('SELECT u.username,u.display_name AS displayName FROM members m JOIN users u ON u.id=m.user_id WHERE m.project_id=? AND u.disabled=0 ORDER BY u.username',x.id)
  const stable=versions.find(v=>v.channel==='stable')
  if (!c.req.header('if-none-match')) record(x.id,'','views')
  return cached(c,{project:projectView(x),maintainers:members,latestStable:stable ? versionView(stable) : null})
})
function compatible(c:C,v:Version) {
  const checks = [[c.req.query('api'),v.api],[c.req.query('platform'),parse<string[]>(v.platforms)],
    [c.req.query('nclr'),parse<string[]>(v.nclr_versions)],[c.req.query('game'),parse<string[]>(v.game_versions)]] as const
  return checks.every(([wanted,value])=>!wanted || (typeof value === 'string' ? value === wanted : value.includes(wanted)))
}
projects.get('/projects/:slug/versions',c=>{
  const x=visible(c,c.req.param('slug')), p=page(c), channel=c.req.query('channel')
  const versions=sortVersionsNewestFirst(all<Version>("SELECT * FROM versions WHERE project_id=? AND status IN ('published','revoked','archived')",x.id))
  const filtered=versions.filter(v=>compatible(c,v) && (!channel || v.channel===channel))
  return cached(c,paged(filtered.slice(p.offset,p.offset+p.limit+1).map(v=>versionView(v)),p))
})
const downloadable = `v.status='published' AND p.status IN ('published','unlisted')
  AND v.object_hash IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM revocations r WHERE r.project_id=p.id AND (r.version='' OR r.version=v.version))`

projects.get('/projects/:slug/versions/:version',c=>{
  const p=visible(c,c.req.param('slug'))
  const version=found(one<Version>(`SELECT v.* FROM versions v JOIN projects p ON p.id=v.project_id
    WHERE p.id=? AND v.version=? AND ${downloadable}`,p.id,c.req.param('version')))
  if (!compatible(c,version)) fail(404,'not_found','No downloadable release matches the requested compatibility.')
  return cached(c,{...versionView(version),projectId:p.id,slug:p.slug,
    appUrl:p.status==='published'?`nclr://mods/${p.id}?version=${encodeURIComponent(version.version)}`:null})
})
projects.get('/projects/:slug/related',c=>{
  const x=visible(c,c.req.param('slug'))
  return cached(c,{items:all<Project>(`SELECT ${projectBasics} FROM projects p JOIN users u ON u.id=p.owner_id
    WHERE p.category=? AND p.id<>? AND p.status='published' ORDER BY p.updated_at DESC LIMIT 6`,x.category,x.id).map(projectView)})
})
projects.get('/projects/:slug/dependencies',c=>{
  const x=visible(c,c.req.param('slug'))
  const wanted=c.req.query('version')
  const rows=sortVersionsNewestFirst(all<Version>("SELECT * FROM versions WHERE project_id=? AND status='published'",x.id))
    .sort((a,b)=>Number(b.channel==='stable')-Number(a.channel==='stable'))
  const version=found(rows.find(v=>(!wanted || v.version===wanted)&&compatible(c,v)))
  const value=versionView(version)
  const resolve = (r:Manifest['dependencies'][number])=>{
    const dep=one<{id:string;slug:string}>("SELECT id,slug FROM projects WHERE internal_id=? AND status='published'",r.internalId)
    return { ...r, projectId:dep?.id ?? null, slug:dep?.slug ?? null }
  }
  return cached(c,{ dependencies:value.dependencies.map(resolve),conflicts:value.conflicts.map(resolve) })
})
projects.post('/updates',async c=>{
  const x=await body(c,z.object({installed:z.array(z.object({ project:z.string().max(100),version:z.string().max(96) })).max(100)}))
  return c.json({items:x.installed.map(current=>{
    const project=one<{id:string;status:string}>('SELECT id,status FROM projects WHERE slug=? OR id=?',current.project,current.project)
    if (!project) return {...current,available:null,revoked:false}
    const revoked=!!one("SELECT 1 FROM revocations WHERE project_id=? AND (version='' OR version=?)",project.id,current.version)
    if (!publicStatus(project.status)) return {...current,available:null,revoked}
    const versions=all<Version>("SELECT * FROM versions WHERE project_id=? AND status='published' AND channel='stable' ORDER BY published_at DESC",project.id)
    const latest=versions.find(v=>compatible(c,v))
    const installed=one<{published_at:string|null}>('SELECT published_at FROM versions WHERE project_id=? AND version=? AND published_at IS NOT NULL ORDER BY published_at DESC',project.id,current.version)
    return {...current,available:latest && installed?.published_at && latest.published_at && latest.published_at > installed.published_at &&
      latest.version!==current.version ? versionView(latest) : null,revoked}
  })})
})

function checkMedia(user:string,fields:z.infer<typeof projectInput>,previous?:Project) {
  if (!one('SELECT 1 FROM categories WHERE id=?',fields.category)) fail(422,'invalid_category','Select a valid category.')
  const prior = previous ? [previous.icon,...parse<string[]>(previous.screenshots)] : []
  for (const image of [fields.icon,...fields.screenshots])
    if (image && !prior.includes(image) && !one('SELECT 1 FROM media_owners WHERE user_id=? AND hash=?',user,image))
      fail(422,'invalid_media','Image is unavailable.')
}
/** A real icon comes from an explicit image upload or icon.png inside the package, never the generated letter fallback. */
function projectIcon(selected:string|null|undefined,upload:Upload) {
  return selected && selected!==upload.icon ? selected : upload.embedded_icon
}
function prepared(user:string,x:z.infer<typeof versionInput>) {
  const upload=found(one<Upload>('SELECT * FROM uploads WHERE id=? AND user_id=?',x.uploadId,user))
  if (upload.status !== 'ready' || !upload.metadata || !upload.hash) fail(409,'upload_not_ready','Wait for successful package checks.')
  return { upload, manifest:parse<Manifest>(upload.metadata) }
}
function submit(project:string,user:string,x:z.infer<typeof versionInput>,validated:ReturnType<typeof prepared>,publish=false) {
  const {upload, manifest} = validated
  if (!upload.embedded_icon)
    fail(422,'project_icon_required','请在 .hmod 包根目录提供 icon.png（游戏内实际显示的图标）。')
  if (one("SELECT 1 FROM versions WHERE project_id=? AND version=? AND status NOT IN ('rejected','changes')",project,manifest.version))
    fail(409,'duplicate_version','This version already exists.')
  if (!run("UPDATE uploads SET status='consumed',expires=? WHERE id=? AND status='ready'",Math.floor(Date.now()/1000)+30*86400,upload.id))
    fail(409,'upload_used','This upload has already been submitted.')
  const v=id()
  const filename=portablePackageFilename(upload.filename)
  run(`INSERT INTO versions(id,project_id,upload_id,submitter,version,name,changelog,channel,api,game_versions,nclr_versions,platforms,manifest,filename,size,hash,status,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?)`,v,project,upload.id,user,manifest.version,x.name ?? manifest.version,x.changelog,x.channel,
  manifest.apiVersion,json([...new Set(x.gameVersions)]),json([...new Set(x.nclrVersions)]),json([...new Set(x.platforms)]),json(manifest),filename,upload.size,upload.hash,now())
  audit(user,'version.submit',v,{project})
  if (publish) publishPending(v,user,'Published by administrator without review.')
  return v
}

/** Publish a validated pending version and its project, mirroring an approved review. */
function publishPending(versionId:string,actor:string,note:string) {
  const v=found(one<Version>('SELECT * FROM versions WHERE id=?',versionId))
  if (v.status!=='pending') fail(409,'review_complete','This submission has already been reviewed.')
  const p=getProject(v.project_id), time=now()
  if (!one<{embedded_icon:string|null}>('SELECT embedded_icon FROM uploads WHERE id=?',v.upload_id ?? '')?.embedded_icon)
    fail(422,'project_icon_required','This submission needs a game-effective icon.png inside its .hmod package before it can be published.')
  if (p.status==='revoked') fail(409,'project_revoked','This project was revoked.')
  if (one("SELECT 1 FROM revocations WHERE project_id=? AND (version='' OR version=?)",p.id,v.version)) fail(409,'version_revoked','This version has been revoked.')
  if (!one('SELECT 1 FROM objects WHERE hash=?',v.hash)) {
    const used=one<{bytes:number}>('SELECT coalesce(sum(size),0) bytes FROM objects')?.bytes ?? 0
    if (used+v.size>config.objectsMax || storage.free()<config.diskFree) fail(507,'storage_capacity','Published file storage is full.')
  }
  storage.promote(v.upload_id as string,v.hash)
  run('INSERT INTO objects VALUES(?,?,?) ON CONFLICT DO NOTHING',v.hash,v.size,time)
  run("UPDATE versions SET status='published',note=?,object_hash=?,published_at=? WHERE id=?",note,v.hash,time,versionId)
  run(`UPDATE projects SET status=CASE WHEN published_at IS NULL THEN 'published' ELSE status END,
    published_at=coalesce(published_at,?),updated_at=? WHERE id=?`,time,time,p.id)
  syncProjectIcon(p.id)
  if (!p.published_at || p.status==='published') {
    run('INSERT INTO posts(id,user_id,project_id,version_id,kind,body,created_at) VALUES(?,?,?,?,?,?,?)',
      id(),p.owner_id,p.id,v.id,p.published_at?'version':'release',v.changelog,time)
    for (const f of all<{user_id:string}>('SELECT user_id FROM follows WHERE followed_id=? UNION SELECT user_id FROM favorites WHERE project_id=?',p.owner_id,p.id))
      notify(f.user_id,'version_update',{project:p.slug,version:v.version})
  }
  run('INSERT INTO review_history VALUES(?,?,?,?,?,?)',id(),v.id,actor,'approve',note,time)
  audit(actor,'version.review',v.id,{decision:'approve',automatic:true,note})
  notify(v.submitter,'published',{project:p.slug,version:v.version})
  reindex(p.id)
  enqueue('registry','snapshot')
  if (v.upload_id) remove(storage.stage(v.upload_id))
  return v.id
}

const isAdmin = (c:C) => permits(c.get('session'),'admin')
async function verifyPackage(uploadId:string,user:string) {
  const upload=found(one<Upload>('SELECT * FROM uploads WHERE id=? AND user_id=?',uploadId,user))
  if (!upload.hash || await fileDigest(storage.stage(upload.id)).catch(()=>null)!==upload.hash)
    fail(409,'file_integrity','The upload could not be verified.')
}
workspaces.get('/overview',c=>{
  const u=requireSession(c).user_id
  const owns=`(p.owner_id=? OR EXISTS(SELECT 1 FROM members m WHERE m.project_id=p.id AND m.user_id=?))`
  return c.json({
    metrics:one(`SELECT
      coalesce(sum(CASE WHEN p.status='published' THEN 1 ELSE 0 END),0) AS published,
      coalesce(sum((SELECT coalesce(sum(transfers),0) FROM analytics a WHERE a.project_id=p.id)),0) AS transfers,
      coalesce(sum((SELECT count(*) FROM favorites f WHERE f.project_id=p.id)),0) AS favorites,
      coalesce(sum((SELECT count(*) FROM versions v WHERE v.project_id=p.id AND v.status='pending')),0) AS pending
      FROM projects p WHERE ${owns}`,u,u),
    feedback:all(`SELECT f.id,f.category,f.status,f.body,f.created_at AS createdAt,p.slug,p.name
      FROM feedback f JOIN projects p ON p.id=f.project_id WHERE ${owns} ORDER BY f.created_at DESC,f.id LIMIT 8`,u,u),
  })
})
workspaces.get('/projects',c=>{
  const u=requireSession(c).user_id,p=page(c)
  const rows=all<Project>(`SELECT ${projectBasics} FROM projects p JOIN users u ON u.id=p.owner_id WHERE p.owner_id=? OR
    EXISTS(SELECT 1 FROM members m WHERE m.project_id=p.id AND m.user_id=?) ORDER BY p.updated_at DESC,p.id LIMIT ? OFFSET ?`,u,u,p.limit+1,p.offset)
  return c.json(paged(rows.map(projectView),p))
})
function createProject(user:string,p:z.infer<typeof newProjectInput>,validated:ReturnType<typeof prepared>,status:'draft'|'pending'|'published') {
  const {upload,manifest}=validated
  const icon=projectIcon(p.icon,upload)
  const project=id()
  checkMedia(user,p)
  if (one('SELECT 1 FROM projects WHERE internal_id=? OR slug=?',manifest.internalId,p.slug))
    fail(409,'project_conflict','The mod ID or slug is already registered. Manage an existing project from the creator center.')
  run(`INSERT INTO projects(id,slug,internal_id,owner_id,name,summary,description,category,tags,license,icon,screenshots,source_url,issues_url,
    authors,official,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,project,p.slug,manifest.internalId,user,p.name,p.summary,p.description,
    p.category,json(p.tags),p.license,icon,json(p.screenshots),p.sourceUrl ?? null,p.issuesUrl ?? null,json(manifest.authors),p.official?1:0,status,now(),now())
  return project
}
workspaces.post('/projects',async c=>{
  const u=requireSession(c).user_id
  throttle('submit',u,32,3600)
  const x=await body(c,z.object({project:newProjectInput,version:versionInput}))
  const publish=isAdmin(c)
  if (x.project.official && !publish) fail(403,'official_forbidden','Only administrators can publish Horizon official mods.')
  if (publish) await verifyPackage(x.version.uploadId,u)
  return c.json(transaction(()=>{
    const prior=one<{project_id:string;id:string}>('SELECT project_id,id FROM versions WHERE upload_id=? AND submitter=?',x.version.uploadId,u)
    if (prior) return {id:prior.project_id,versionId:prior.id}
    const validated=prepared(u,x.version)
    // The public upload form is also the entry point creators use for updates.
    // If this package belongs to a project they already maintain, add the
    // version there instead of reporting a duplicate internal mod ID.
    const existing=one<Project>('SELECT * FROM projects WHERE internal_id=?',validated.manifest.internalId)
    if (existing && canEdit(c,existing)) {
      if (existing.status==='revoked') fail(409,'project_revoked','This project was revoked.')
      if (x.project.official) run('UPDATE projects SET official=1 WHERE id=?',existing.id)
      if (['rejected','draft'].includes(existing.status)) run('UPDATE projects SET status=? WHERE id=?',publish?'published':'pending',existing.id)
      const versionId=submit(existing.id,u,x.version,validated,publish)
      if (!publish) notifyReviewers(u,{ project:existing.slug,projectName:existing.name,version:validated.manifest.version,newProject:false })
      return { id:existing.id, versionId, published:publish }
    }
    const project=createProject(u,x.project,validated,publish?'published':'pending')
    const versionId=submit(project,u,x.version,validated,publish)
    if (!publish) notifyReviewers(u,{ project:x.project.slug,projectName:x.project.name,version:validated.manifest.version,newProject:true })
    return { id:project,versionId,published:publish }
  }),201)
})
workspaces.post('/projects/draft',async c=>{
  const u=requireSession(c).user_id
  throttle('submit',u,32,3600)
  const x=await body(c,z.object({project:newProjectInput,version:versionInput}))
  if (x.project.official && !isAdmin(c)) fail(403,'official_forbidden','Only administrators can publish Horizon official mods.')
  const project=transaction(()=>{
    const draft=createProject(u,x.project,prepared(u,x.version),'draft')
    audit(u,'project.draft',draft)
    return draft
  })
  return c.json({id:project},201)
})
workspaces.get('/projects/:slug',c=>{
  const p=getProject(c.req.param('slug'))
  manageable(c,p)
  const versions=sortVersionsNewestFirst(all<Version>('SELECT * FROM versions WHERE project_id=?',p.id)).slice(0,200)
  return c.json({project:projectView(p),versions:versions.map(v=>versionView(v,true)),
    members:all('SELECT u.username,u.display_name AS displayName FROM members m JOIN users u ON m.user_id=u.id WHERE m.project_id=? ORDER BY u.username',p.id),
    analytics:all('SELECT day,version_id AS versionId,requests,transfers,views FROM analytics WHERE project_id=? AND day>=date(\'now\',\'-90 day\') ORDER BY day ASC',p.id),
    favoriteHistory:all("SELECT day,added,removed FROM favorite_history WHERE project_id=? AND day>=date('now','-90 day') ORDER BY day",p.id),
    reviews:all('SELECT h.version_id AS versionId,h.decision,h.note,h.created_at AS createdAt FROM review_history h JOIN versions v ON v.id=h.version_id WHERE v.project_id=? ORDER BY h.created_at DESC LIMIT 100',p.id)})
})
workspaces.patch('/projects/:slug',async c=>{
  const s=requireSession(c),x=await body(c,projectInput)
  const p=getProject(c.req.param('slug'))
  manageable(c,p)
  transaction(()=>{
    checkMedia(s.user_id,x,p)
    if (p.icon && !x.icon && !['draft','rejected'].includes(p.status))
      fail(422,'project_icon_required','已发布的模组必须保留模组图标。')
    if (one('SELECT 1 FROM projects WHERE slug=? AND id<>?',x.slug,p.id)) fail(409,'slug_taken','This slug is already in use.')
    run('UPDATE projects SET slug=?,name=?,summary=?,description=?,category=?,tags=?,license=?,icon=?,screenshots=?,source_url=?,issues_url=?,updated_at=? WHERE id=?',
      x.slug,x.name,x.summary,x.description,x.category,json(x.tags),x.license,x.icon ?? null,json(x.screenshots),x.sourceUrl ?? null,x.issuesUrl ?? null,now(),p.id)
    reindex(p.id)
    enqueue('registry','snapshot')
    audit(s.user_id,'project.edit',p.id)
  })
  return c.json(projectView(getProject(p.id)))
})
function submitUpdate(p:Project,user:string,x:z.infer<typeof versionInput>,publish:boolean) {
  const validated=prepared(user,x)
  if (p.status==='revoked') fail(409,'project_revoked','This project was revoked.')
  if (p.internal_id!==validated.manifest.internalId) fail(409,'mod_id_mismatch','The package mod ID differs from the project.')
  if (['rejected','draft'].includes(p.status)) run("UPDATE projects SET status=? WHERE id=?",publish?'published':'pending',p.id)
  return submit(p.id,user,x,validated,publish)
}
workspaces.post('/projects/:slug/versions',async c=>{
  const s=requireSession(c),x=await body(c,versionInput)
  throttle('submit',s.user_id,32,3600)
  const p=getProject(c.req.param('slug'))
  manageable(c,p)
  const publish=isAdmin(c)&&canEdit(c,p)
  if (publish) await verifyPackage(x.uploadId,s.user_id)
  return c.json(transaction(()=>{
    const prior=one<{id:string}>('SELECT id FROM versions WHERE project_id=? AND upload_id=? AND submitter=?',p.id,x.uploadId,s.user_id)
    if (prior) return { id:prior.id }
    const versionId=submitUpdate(p,s.user_id,x,publish)
    if (!publish) {
      const submitted=one<{version:string}>('SELECT version FROM versions WHERE id=?',versionId)?.version ?? x.name ?? ''
      notifyReviewers(s.user_id,{ project:p.slug,projectName:p.name,version:submitted,newProject:false })
    }
    return { id:versionId,published:publish }
  }),201)
})
workspaces.put('/projects/:slug/members/:username',async c=>{
  const s=requireSession(c),p=getProject(c.req.param('slug')),username=c.req.param('username')
  if (p.owner_id!==s.user_id&&!permits(s,'admin')) fail(403,'owner_required','Project ownership is required.')
  const x=await body(c,z.object({maintainer:z.boolean()}))
  const user=found(one<{id:string}>('SELECT id FROM users WHERE username=? AND disabled=0',username))
  if (p.owner_id===user.id) fail(409,'owner_immutable','The project owner already has access.')
  transaction(()=>{
    if (x.maintainer) run('INSERT INTO members VALUES(?,?) ON CONFLICT DO NOTHING',p.id,user.id)
    else run('DELETE FROM members WHERE project_id=? AND user_id=?',p.id,user.id)
    audit(s.user_id,'project.member',p.id,{user:user.id,maintainer:x.maintainer})
  })
  return c.body(null,204)
})
workspaces.patch('/projects/:slug/status',async c=>{
  const s=requireSession(c),x=await body(c,z.object({ status:z.enum(['published','unlisted','archived']) }))
  const p=getProject(c.req.param('slug'))
  manageable(c,p)
  transaction(()=>{
    if (!['published','unlisted','archived'].includes(p.status) || !p.published_at) fail(409,'approval_required','Only previously approved projects can change visibility.')
    if (['published','unlisted'].includes(x.status) && !one('SELECT 1 FROM versions v JOIN uploads u ON u.id=v.upload_id WHERE v.project_id=? AND v.status NOT IN (\'rejected\',\'changes\') AND u.embedded_icon IS NOT NULL LIMIT 1',p.id))
      fail(422,'project_icon_required','发布模组前必须在 .hmod 包内提供游戏内生效的 icon.png。')
    run('UPDATE projects SET status=?,updated_at=? WHERE id=?',x.status,now(),p.id)
    reindex(p.id);enqueue('registry','snapshot');audit(s.user_id,'project.status',p.id,x)
  })
  return c.body(null,204)
})
export const moderation = router()
const cleanFilename = (filename:string) => filename.replace(/[^a-zA-Z0-9_.-]/g,'_')
const attachment = (filename:string) =>
  `attachment; filename="${cleanFilename(filename)}"; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g,ch=>'%'+ch.charCodeAt(0).toString(16))}`
moderation.get('/reviews',c=>{
  requireRole(c,'reviewer')
  const p=page(c), state=c.req.query('status') ?? 'pending'
  const q=(c.req.query('q') ?? '').trim().slice(0,120)
  const match=q?` AND (instr(lower(p.slug),lower(?))>0 OR instr(lower(p.name),lower(?))>0 OR instr(lower(v.version),lower(?))>0
    OR instr(lower(p.internal_id),lower(?))>0 OR instr(lower(s.username),lower(?))>0)`:'',
    args=q?[q,q,q,q,q]:[]
  const rows=all<Version & {slug:string;project_name:string;username:string;submitter_name:string;internal_id:string}>(`SELECT v.*,p.slug,p.name project_name,p.internal_id,u.username,s.username submitter_name
    FROM versions v JOIN projects p ON p.id=v.project_id JOIN users u ON u.id=p.owner_id JOIN users s ON s.id=v.submitter
    WHERE v.status=?${match} ORDER BY v.created_at,v.id LIMIT ? OFFSET ?`,state,...args,p.limit+1,p.offset)
  return c.json(paged(rows.map(v=>({ ...versionView(v,true),slug:v.slug,projectName:v.project_name,internalId:v.internal_id,username:v.username,
    submitter:v.submitter_name,downloadUrl:v.status==='pending' ? '/api/v1/admin/reviews/'+v.id+'/download' : null })),p))
})
moderation.get('/reviews/:id/download',c=>{
  const s=requireRole(c,'reviewer')
  const v=found(one<Version>('SELECT * FROM versions WHERE id=?',c.req.param('id')))
  if (v.status!=='pending') fail(409,'review_complete','This submission has already been reviewed.')
  if (!v.upload_id) fail(404,'package_unavailable','The pending package is unavailable.')
  throttle('review-download',s.user_id,120,60)
  return fileResponse(c,storage.stage(v.upload_id),{type:'application/octet-stream',etag:v.hash,disposition:attachment(v.filename)})
})
moderation.post('/reviews/:id',async c=>{
  const s=requireRole(c,'reviewer')
  const x=await body(c,z.object({ decision:z.enum(['approve','reject','changes']),note:z.string().trim().min(1).max(2000),confirm:z.literal(true) }))
  const key=c.req.param('id')
  const v=found(one<Version>('SELECT * FROM versions WHERE id=?',key))
  if (v.status!=='pending') fail(409,'review_complete','This submission has already been reviewed.')
  if (v.submitter===s.user_id) fail(403,'self_review','A separate reviewer must review this submission.')
  if (x.decision==='approve') {
    if (!v.upload_id || await fileDigest(storage.stage(v.upload_id)).catch(()=>null)!==v.hash)
      fail(409,'file_integrity','The upload could not be verified.')
  }
  transaction(()=>{
    const current=found(one<Version>('SELECT * FROM versions WHERE id=?',key))
    if (current.status!=='pending') fail(409,'review_complete','This submission has already been reviewed.')
    const p=getProject(v.project_id), time=now()
    if (x.decision==='approve') {
      publishPending(key,s.user_id,x.note)
      return
    }
    run('UPDATE versions SET status=?,note=? WHERE id=?',x.decision==='reject'?'rejected':'changes',x.note,key)
    if (!p.published_at && !one("SELECT 1 FROM versions WHERE project_id=? AND status='pending'",p.id))
      run("UPDATE projects SET status='rejected',updated_at=? WHERE id=?",time,p.id)
    run('INSERT INTO review_history VALUES(?,?,?,?,?,?)',id(),key,s.user_id,x.decision,x.note,time)
    audit(s.user_id,'version.review',key,x)
    notify(v.submitter,'review_result',{project:p.slug,version:v.version,decision:x.decision,note:x.note})
    reindex(p.id)
  })
  if (v.upload_id) remove(storage.stage(v.upload_id))
  return c.body(null,204)
})
moderation.post('/versions/:id/revoke',async c=>{
  const s=requireRole(c,'admin')
  const x=await body(c,z.object({ reason:z.string().trim().min(3).max(1000),confirm:z.literal(true) }))
  transaction(()=>{
    const v=found(one<Version>('SELECT * FROM versions WHERE id=?',c.req.param('id')))
    if (!['published','archived'].includes(v.status)) fail(409,'version_not_published','This version is unavailable for revocation.')
    run('INSERT INTO revocations VALUES(?,?,?,?)',v.project_id,v.version,x.reason,now())
    run("UPDATE versions SET status='revoked',note=? WHERE id=?",x.reason,v.id)
    syncProjectIcon(v.project_id)
    audit(s.user_id,'version.revoke',v.id,x)
    notify(v.submitter,'version_revoked',{project:getProject(v.project_id).slug,version:v.version,reason:x.reason})
    enqueue('registry','snapshot')
  })
  return c.body(null,204)
})
workspaces.post('/versions/:id/archive',c=>{
  const s=requireSession(c)
  transaction(()=>{
    const v=found(one<Version>('SELECT * FROM versions WHERE id=?',c.req.param('id')))
    const p=getProject(v.project_id)
    manageable(c,p)
    if (v.status!=='published') fail(409,'version_not_published','This version is unavailable for archival.')
    run("UPDATE versions SET status='archived' WHERE id=?",v.id)
    syncProjectIcon(p.id)
    audit(s.user_id,'version.archive',v.id);enqueue('registry','snapshot')
  })
  return c.body(null,204)
})
files.get('/:id',c=>{
  const v=found(one<Version & Pick<Row,'project_status'>>(`SELECT v.*,p.status project_status FROM versions v JOIN projects p ON p.id=v.project_id
    WHERE v.id=? AND ${downloadable}`,c.req.param('id')))
  const hash=v.object_hash as string
  throttle('download',c.get('ip'),600,60)
  if (c.req.method==='GET') record(v.project_id,v.id,'requests')
  const response=fileResponse(c,storage.object(hash),{ type:'application/octet-stream',etag:hash,
    disposition:attachment(v.filename),
    accel:config.accel ? `/__nclr_objects/${hash.slice(0,2)}/${hash.slice(2,4)}/${hash}.hmod` : undefined })
  if (response.status===200 && !config.accel && c.req.method==='GET')
    response.headers.set('X-NCLR-Internal-Transfer',v.project_id+':'+v.id)
  return response
})

workspaces.route('/',tokens)
projects.route('/workspace',workspaces)

const ci='/ci/projects/:slug'
projects.post(ci+'/uploads',c=>{
  const actor=publishIdentity(c)
  return receiveUpload(c,actor.user,actor.id)
})
projects.get(ci+'/uploads/:id',c=>{
  const actor=publishIdentity(c)
  return c.json(uploadView(found(one<Upload>('SELECT * FROM uploads WHERE id=? AND publish_token_id=? AND user_id=?',
    c.req.param('id')!,actor.id,actor.user))))
})
projects.post(ci+'/versions',async c=>{
  const actor=publishIdentity(c)
  throttle('submit',actor.user,32,3600)
  const x=await body(c,versionInput.strict())
  return c.json(transaction(()=>{
    // Recheck after reading the request body, inside the same transaction as submission.
    const current=publishIdentity(c)
    const p=getProject(current.project)
    found(one('SELECT 1 FROM uploads WHERE id=? AND publish_token_id=? AND user_id=?',x.uploadId,current.id,current.user))
    const prior=one<{id:string;status:string}>('SELECT id,status FROM versions WHERE project_id=? AND upload_id=? AND submitter=?',p.id,x.uploadId,current.user)
    if (prior) return prior
    const version=submitUpdate(p,current.user,x,false)
    audit(current.user,'publish_token.submit',version,{project:p.id,tokenId:current.id})
    return {id:version,status:'pending'}
  }),201)
})
