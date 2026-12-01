import { z } from 'zod'
import { ApiError, type Ctx, list, ok, page, parseJson, projectIdSchema, router, versionSchema } from './context'
import { apiVersion, channels, dailyFingerprint, gameVersion, platforms, searchable, type Project, type Version } from './registry'

const active = '(SELECT active_revision FROM registry_sync_state WHERE id=1)'
export const liveProject = `p.revision=${active} AND NOT EXISTS
 (SELECT 1 FROM registry_revocations r WHERE r.revision=p.revision AND r.project_id=p.id AND r.version='')`
const projectFields = `p.id,p.data,
 (SELECT count(*) FROM favorites f WHERE f.project_id=p.id) AS favoriteCount,
 COALESCE((SELECT sum(link_requests) FROM download_daily_stats d WHERE d.project_id=p.id),0) AS downloadRequests`
type Row = {id:string;data:string;favoriteCount:number;downloadRequests:number}
type VisibleVersion = Version & {revoked?: {reason:string}}

const querySchema = z.object({
  q:z.string().trim().max(96).optional(),type:z.literal('mod').optional(),category:projectIdSchema.optional(),
  tag:z.string().trim().min(1).max(64).optional(),gameVersion:gameVersion.optional(),apiVersion:apiVersion.optional(),
  platform:platforms.optional(),compatibility:z.enum(['compatible','incompatible']).optional(),
  license:z.string().trim().min(1).max(128).optional(),channel:channels.optional(),
  sort:z.enum(['relevance','updated','newest','downloads','favorites','trending']).default('updated')
})
const fileIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/)

export function projectParam(c: Ctx) {
  const parsed = projectIdSchema.safeParse(c.req.param('id'))
  if (!parsed.success) throw new ApiError(404,'project_missing','This project is unavailable.')
  return parsed.data
}
export async function signedProject(db: D1Database, id: string) {
  return db.prepare(`SELECT ${projectFields} FROM registry_projects p WHERE ${liveProject} AND p.id=?`).bind(id).first<Row>()
}
export async function requirePublished(c: Ctx, id = projectParam(c)) {
  const row = await signedProject(c.env.DB,id)
  if (!row) throw new ApiError(404,'project_missing','This project is unavailable.')
  return row
}
const hydrate = (row: Row, compact = false) => {
  const data = parseJson<Omit<Project,'versions'>>(row.data)
  return {...data,...(compact ? {description:'',screenshots:[]} : {}),favoriteCount:row.favoriteCount,downloadRequests:row.downloadRequests}
}
const hydrateVersion = (row: {data:string;revoked_reason:string|null}): VisibleVersion =>
  ({...parseJson<Version>(row.data),...(row.revoked_reason ? {revoked:{reason:row.revoked_reason}} : {})})

export const catalog = router()
catalog.get('/categories', async c => {
  const rows = await c.env.DB.prepare(`SELECT id,name,name_zh AS nameZh FROM registry_categories WHERE revision=${active} ORDER BY id`).all()
  return ok(c,rows.results)
})
catalog.get('/featured', async c => {
  const rows = await c.env.DB.prepare(`SELECT ${projectFields} FROM featured_projects f JOIN registry_projects p ON p.id=f.project_id
    WHERE ${liveProject} AND p.status='published' ORDER BY f.position,p.id LIMIT 12`).all<Row>()
  return ok(c,rows.results.map(row=>hydrate(row,true)))
})
async function discover(c: Ctx) {
  const parsed = querySchema.safeParse(c.req.query())
  if (!parsed.success) throw new ApiError(400,'invalid_search','One or more search parameters are invalid.')
  const query = parsed.data
  const paging = page(c)
  const constraints = [liveProject, "p.status='published'"]
  const args: (string|number)[] = []
  const terms = [...new Set(searchable(query.q ?? '').split(/\s+/).filter(Boolean))].slice(0,6)
  for (const term of terms) {
    constraints.push('instr(p.search_text,?)>0')
    args.push(term)
  }
  if (query.type) {constraints.push('p.project_type=?'); args.push(query.type)}
  if (query.license) {constraints.push('p.license=?'); args.push(searchable(query.license))}
  if (query.category) {
    constraints.push('EXISTS(SELECT 1 FROM project_categories c WHERE c.revision=p.revision AND c.project_id=p.id AND c.category_id=?)')
    args.push(query.category)
  }
  if (query.tag) {
    constraints.push('EXISTS(SELECT 1 FROM project_tags t WHERE t.revision=p.revision AND t.project_id=p.id AND t.tag=?)')
    args.push(searchable(query.tag))
  }
  if (query.gameVersion || query.platform || query.channel || query.apiVersion || query.compatibility) {
    const clauses = ['v.revision=p.revision','v.project_id=p.id','v.revoked_reason IS NULL']
    if (query.gameVersion) {clauses.push("EXISTS(SELECT 1 FROM json_each(v.data,'$.gameVersions') j WHERE j.value=?)"); args.push(query.gameVersion)}
    if (query.platform) {clauses.push("EXISTS(SELECT 1 FROM json_each(v.data,'$.platforms') j WHERE j.value=?)"); args.push(query.platform)}
    if (query.apiVersion) {clauses.push('v.api_version=?'); args.push(query.apiVersion)}
    if (query.channel) {clauses.push('v.channel=?'); args.push(query.channel)}
    constraints.push(`${query.compatibility==='incompatible' ? 'NOT ' : ''}EXISTS(SELECT 1 FROM project_versions v WHERE ${clauses.join(' AND ')})`)
  }
  const sortArgs: string[] = []
  const sortOrder = {
    updated:'p.updated_at DESC',
    newest:'p.created_at DESC',
    downloads:'downloadRequests DESC,p.updated_at DESC',
    favorites:'favoriteCount DESC,p.updated_at DESC',
    trending:`COALESCE((SELECT sum(link_requests) FROM download_daily_stats d WHERE d.project_id=p.id AND d.day>=date('now','-6 days')),0) DESC,p.updated_at DESC`,
    relevance:'p.updated_at DESC'
  }
  if (query.sort==='relevance' && terms.length) {
    sortOrder.relevance = 'CASE WHEN p.id=? THEN 0 WHEN instr(p.search_text,?)>0 AND instr(lower(p.name),?)>0 THEN 1 ELSE 2 END,p.updated_at DESC'
    const phrase = searchable(query.q ?? '')
    sortArgs.push(phrase,phrase,terms[0])
  }
  const where = constraints.join(' AND ')
  // The read statements execute against the same D1 snapshot.
  const [data,count] = await c.env.DB.batch([
    c.env.DB.prepare(`SELECT ${projectFields} FROM registry_projects p WHERE ${where} ORDER BY ${sortOrder[query.sort]},p.id LIMIT ? OFFSET ?`)
      .bind(...args,...sortArgs,paging.pageSize,paging.offset),
    c.env.DB.prepare(`SELECT count(*) AS total FROM registry_projects p WHERE ${where}`).bind(...args)
  ])
  const total = (count.results[0] as {total?: number} | undefined)?.total ?? 0
  return list(c,(data.results as Row[]).map(row=>hydrate(row,true)),paging,Number(total))
}
catalog.get('/mods',discover)
catalog.get('/search',discover)
catalog.get('/mods/:id',async c => ok(c,hydrate(await requirePublished(c))))
catalog.get('/mods/:id/versions',async c => {
  const project = await requirePublished(c)
  const paging = page(c)
  const where = `revision=${active} AND project_id=?`
  const [versions,count] = await c.env.DB.batch([
    c.env.DB.prepare(`SELECT data,revoked_reason FROM project_versions WHERE ${where} ORDER BY published_at DESC,version LIMIT ? OFFSET ?`)
      .bind(project.id,paging.pageSize,paging.offset),
    c.env.DB.prepare(`SELECT count(*) AS total FROM project_versions WHERE ${where}`).bind(project.id)
  ])
  const total = (count.results[0] as {total?: number} | undefined)?.total ?? 0
  return list(c,(versions.results as {data:string;revoked_reason:string|null}[]).map(hydrateVersion),paging,Number(total))
})
catalog.get('/mods/:id/versions/:version',async c => {
  const project = await requirePublished(c)
  const version = versionSchema.safeParse(c.req.param('version'))
  if (!version.success) throw new ApiError(404,'version_missing','This version is unavailable.')
  const row = await c.env.DB.prepare(`SELECT data,revoked_reason FROM project_versions WHERE revision=${active} AND project_id=? AND version=?`)
    .bind(project.id,version.data).first<{data:string;revoked_reason:string|null}>()
  if (!row) throw new ApiError(404,'version_missing','This version is unavailable.')
  return ok(c,hydrateVersion(row))
})
catalog.get('/download/:fileId',async c => {
  c.header('Cache-Control','no-store')
  const fileId = fileIdSchema.safeParse(c.req.param('fileId'))
  if (!fileId.success) throw new ApiError(404,'file_missing','This file is unavailable.')
  const row = await c.env.DB.prepare(`SELECT v.project_id,v.data,v.revoked_reason FROM project_versions v
     WHERE v.revision=${active} AND v.file_id=?`).bind(fileId.data).first<{project_id:string;data:string;revoked_reason:string|null}>()
  if (!row) throw new ApiError(404,'file_missing','This file is unavailable.')
  if (row.revoked_reason) throw new ApiError(410,'version_revoked','This version was revoked and is no longer available through the registry.')
  const file = parseJson<Version>(row.data).file
  const mirror = c.req.query('mirror')
  if (mirror !== undefined && !/^[0-7]$/.test(mirror)) throw new ApiError(400,'invalid_mirror','Select a verified mirror.')
  const location = mirror === undefined ? file.url : file.mirrors[Number(mirror)]?.url
  if (!location) throw new ApiError(404,'mirror_missing','No verified mirror is available for this selection.')
  const clientIp = c.req.header('cf-connecting-ip')
  if (c.env.SESSION_SECRET && clientIp && c.req.method === 'GET') {
    const day = new Date().toISOString().slice(0,10)
    const task = (async () => {
      const fingerprint = await dailyFingerprint(c.env,clientIp,day)
      await c.env.DB.prepare('INSERT OR IGNORE INTO download_events(file_id,project_id,day,fingerprint) VALUES(?,?,?,?)')
        .bind(file.id,row.project_id,day,fingerprint).run()
    })()
    if (c.executionCtx) c.executionCtx.waitUntil(task.catch(()=>{console.warn('Download aggregation write failed')}))
  }
  return c.redirect(location,302)
})
