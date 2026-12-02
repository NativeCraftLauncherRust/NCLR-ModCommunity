import { fetchNoRedirect } from './fetch-no-redirect'
import { z } from 'zod'
import { type Env, fromUrl64, hex, httpsUrlSchema, projectIdSchema, readBounded, sha256, shaSchema, versionSchema } from './context'

const rootLimit = 768 * 1024
const catalogLimit = 4 * 1024 * 1024
const revocationsLimit = 768 * 1024
const isoDate = z.iso.datetime()
const hash512 = z.string().regex(/^[a-f0-9]{128}$/)
const side = z.enum(['client','server','both'])
const reference = z.object({path:z.string().max(180),sha256:shaSchema,size:z.number().int().min(1).max(16 * 1024 * 1024)}).strict()
const rootSchema = z.object({
  schemaVersion:z.literal(1), revision:z.number().int().min(1).max(Number.MAX_SAFE_INTEGER), generatedAt:isoDate,
  catalog:reference,catalogJson:reference,revocations:reference,mods:z.record(projectIdSchema,reference)
}).strict()
const envelopeSchema = z.object({payload:z.string().max(rootLimit),signature:z.string().length(86)}).strict()
const optionalHashUrl = z.object({url:httpsUrlSchema,sha256:shaSchema}).strict()
const person = z.object({githubId:z.string().regex(/^[1-9][0-9]{0,18}$/).optional(),name:z.string().min(1).max(160),username:z.string().min(1).max(39).optional()}).strict()
const link = z.object({projectId:projectIdSchema,version:z.string().min(1).max(128).optional(),side:side.optional()})
export const channels = z.enum(['stable','beta','alpha'])
export const platforms = z.enum(['ios','ipados','macos','windows','linux','android'])
export const gameVersion = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/)
export const apiVersion = z.string().regex(/^[0-9]+\.[0-9]+$/).max(16)
export const registryVersion = z.object({
  version:versionSchema,gameVersions:z.array(gameVersion).min(1).max(32),apiVersion,
  wasm:z.object({sha512:hash512,toolchain:z.string().min(1).max(240),side,builtWith:z.string().max(200).optional(),
    memoryMiB:z.number().int().min(1).max(4096).optional(),linked:z.record(z.string().max(64),hash512).optional()}).strict(),
  platforms:z.array(platforms).min(1).max(6),capabilities:z.array(z.literal('registries')).max(1),
  dependencies:z.array(link.extend({kind:z.enum(['required','optional']).optional()}).strict()).max(64),
  conflicts:z.array(link.extend({kind:z.enum(['incompatible','discouraged']).optional()}).strict()).max(64),
  channel:channels,changelog:z.string().max(16000),
  file:z.object({id:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/),name:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,114}\.hmod$/),
    size:z.number().int().min(22).max(32 * 1024 * 1024),sha256:shaSchema,url:httpsUrlSchema,mirrors:z.array(optionalHashUrl).max(8)}).strict(),
  publishedAt:isoDate
}).strict()
export const registryProject = z.object({
  schemaVersion:z.literal(1).optional(), id:projectIdSchema,internalId:z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  name:z.string().min(1).max(160),summary:z.string().min(1).max(600),description:z.string().max(50000),
  type:z.literal('mod'), authors:z.array(person).min(1).max(32),maintainers:z.array(person).max(64),
  categories:z.array(projectIdSchema).max(16),tags:z.array(z.string().min(1).max(64)).max(32),
  license:z.string().min(1).max(128),icon:optionalHashUrl.optional(),
  screenshots:z.array(optionalHashUrl.extend({alt:z.string().max(300)}).strict()).max(16),sourceUrl:httpsUrlSchema.optional(),
  issuesUrl:httpsUrlSchema.optional(),status:z.enum(['published','unlisted']), createdAt:isoDate,updatedAt:isoDate,
  versions:z.array(registryVersion).max(400)
}).strict()
const category = z.object({id:projectIdSchema,name:z.string().min(1).max(100),nameZh:z.string().min(1).max(100).optional()}).strict()
const revocation = z.object({projectId:projectIdSchema,version:versionSchema.optional(),reason:z.string().min(1).max(1200),revokedAt:isoDate}).strict()
const catalogSchema = z.object({schemaVersion:z.literal(1),revision:z.number().int().min(1),categories:z.array(category).max(100),
  mods:z.array(registryProject).max(5000)}).strict()
const revocationsSchema = z.object({schemaVersion:z.literal(1),revocations:z.array(revocation).max(8000)}).strict()

export type Project = z.infer<typeof registryProject>
export type Version = z.infer<typeof registryVersion>
type Revocation = z.infer<typeof revocation>
type State = {active_revision:number;root_hash:string|null;root_etag:string|null}
const decodeJson = (bytes: Uint8Array) => JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)) as unknown

export function fixedGitHubAsset(address: string, fileName?: string) {
  const url = new URL(address)
  const path = url.pathname.split('/')
  if (url.origin !== 'https://github.com' || url.search || url.hash || path.length !== 7 ||
      path[3] !== 'releases' || path[4] !== 'download' ||
      !/^[A-Za-z0-9_.-]+$/.test(path[1]) || !/^[A-Za-z0-9_.-]+$/.test(path[2]) || !path[5] ||
      path[5].includes('%2f') || path[5].includes('%5c') || path[5].toLowerCase() === 'latest') return false
  try {
    return !fileName || decodeURIComponent(path[6]) === fileName
  } catch {return false}
}

async function verifiedRoot(raw: Uint8Array<ArrayBuffer>, publicKey: string) {
  const envelope = envelopeSchema.parse(decodeJson(raw))
  const bytes = fromUrl64(envelope.payload)
  const signature = fromUrl64(envelope.signature)
  const keyBytes = fromUrl64(publicKey.trim())
  if (keyBytes.length !== 32 || signature.length !== 64) throw new Error('invalid_index_key')
  const key = await crypto.subtle.importKey('raw',keyBytes,{name:'Ed25519'},false,['verify'])
  if (!await crypto.subtle.verify('Ed25519',key,signature,bytes)) throw new Error('invalid_index_signature')
  const root = rootSchema.parse(decodeJson(bytes))
  const prefix = 'snapshots/' + root.revision + '/'
  if (root.catalog.path !== prefix+'catalog.json.zst' || root.catalogJson.path !== prefix+'catalog.json' ||
      root.revocations.path !== prefix+'revocations.json' || Object.keys(root.mods).length > 5000 ||
      Object.entries(root.mods).some(([id, ref]) => ref.path !== prefix+'mods/'+id+'.json.zst')) throw new Error('invalid_index_path')
  return {root,hash:await sha256(bytes)}
}

async function remote(url: URL, limit: number, request: typeof fetch, etag?: string | null) {
  const headers = new Headers({Accept:'application/json'})
  if (etag) headers.set('If-None-Match',etag)
  const result = await fetchNoRedirect(url,{headers,signal:AbortSignal.timeout(9000)},request)
  if (result.status === 304 && etag) return {bytes:null,etag}
  if (!result.ok || Number(result.headers.get('content-length') ?? 0) > limit) throw new Error('index_fetch_failed')
  return {bytes:await readBounded(result.body,limit),etag:result.headers.get('etag')}
}

function indexUrl(address: string) {
  const url = new URL(address)
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash ||
      !url.pathname.endsWith('/root.json')) throw new Error('invalid_index_origin')
  return url
}

async function verifiedDocument(base: URL, ref: z.infer<typeof reference>, limit: number, request: typeof fetch) {
  if (ref.size > limit) throw new Error('index_size_limit')
  const downloaded = await remote(new URL(ref.path,base),ref.size,request)
  if (!downloaded.bytes || downloaded.bytes.length !== ref.size || await sha256(downloaded.bytes) !== ref.sha256) {
    throw new Error('index_hash_mismatch')
  }
  return decodeJson(downloaded.bytes)
}

function validateProjection(catalog: z.infer<typeof catalogSchema>, root: z.infer<typeof rootSchema>, env: Env) {
  if (catalog.revision !== root.revision || catalog.mods.length !== Object.keys(root.mods).length) throw new Error('index_revision_mismatch')
  const ids = new Set<string>()
  const internalIds = new Set<string>()
  const fileIds = new Set<string>()
  const categories = new Set(catalog.categories.map(category => category.id))
  if (categories.size !== catalog.categories.length) throw new Error('duplicate_category')
  const mirrorHosts = new Set((env.REGISTRY_MIRROR_HOSTS ?? '').split(',').map(host => host.trim().toLowerCase()).filter(Boolean))
  for (const project of catalog.mods) {
    if (!Object.hasOwn(root.mods,project.id) || ids.has(project.id) || internalIds.has(project.internalId) ||
        project.categories.some(id => !categories.has(id)) || new Set(project.categories).size !== project.categories.length) throw new Error('invalid_project')
    ids.add(project.id)
    internalIds.add(project.internalId)
    const versions = new Set<string>()
    for (const entry of project.versions) {
      if (versions.has(entry.version) || fileIds.has(entry.file.id) || !fixedGitHubAsset(entry.file.url,entry.file.name) ||
          entry.file.mirrors.some(mirror => mirror.sha256 !== entry.file.sha256 || !mirrorHosts.has(new URL(mirror.url).hostname))) {
        throw new Error('invalid_release')
      }
      versions.add(entry.version)
      fileIds.add(entry.file.id)
    }
  }
}

export function searchable(value: string) {
  return value.normalize('NFKC').toLowerCase()
}

async function installSnapshot(db: D1Database, catalog: z.infer<typeof catalogSchema>, rows: Revocation[], hash: string, etag: string | null, activeRevision: number) {
  const revision = catalog.revision
  await db.prepare('INSERT OR IGNORE INTO registry_revisions(revision,root_hash) VALUES(?,?)').bind(revision,hash).run()
  const claimed = await db.prepare('SELECT root_hash FROM registry_revisions WHERE revision=?').bind(revision).first<string>('root_hash')
  if (claimed !== hash) throw new Error('index_equivocation')
  const key = (id:string, version?:string) => id + ':' + (version ?? '')
  const revoked = new Map(rows.map(row => [key(row.projectId,row.version),row]))
  if (revoked.size !== rows.length) throw new Error('duplicate_revocation')
  const previous = await db.prepare('SELECT project_id,version,reason,revoked_at FROM registry_revocations WHERE revision=?')
    .bind(activeRevision).all<{project_id:string; version:string; reason:string; revoked_at:string}>()
  for (const row of previous.results) {
    const incoming = revoked.get(key(row.project_id,row.version))
    if (!incoming || incoming.reason !== row.reason || incoming.revokedAt !== row.revoked_at) throw new Error('revocation_not_append_only')
  }
  const pending: D1PreparedStatement[] = []
  async function flush() {
    if (pending.length) await db.batch(pending.splice(0))
  }
  async function add(sql: string, ...values: Array<number|string|null>) {
    pending.push(db.prepare(sql).bind(...values))
    if (pending.length === 40) await flush()
  }
  for (const entry of catalog.categories) await add(
    'INSERT OR IGNORE INTO registry_categories(revision,id,name,name_zh) VALUES(?,?,?,?)',revision,entry.id,entry.name,entry.nameZh ?? null)
  for (const entry of rows) await add(
    'INSERT OR IGNORE INTO registry_revocations(revision,project_id,version,reason,revoked_at) VALUES(?,?,?,?,?)',revision,entry.projectId,entry.version ?? '',entry.reason,entry.revokedAt)
  for (const entry of catalog.mods) {
    const { versions, ...project } = entry
    await add(`INSERT OR IGNORE INTO registry_projects
      (revision,id,internal_id,data,project_type,status,name,search_text,license,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      revision,entry.id,entry.internalId,JSON.stringify(project),entry.type,entry.status,entry.name,
      searchable([entry.id,entry.internalId,entry.name,entry.summary,entry.description,...entry.tags,...entry.authors.map(author=>author.name)].join(' ')),
      searchable(entry.license),entry.createdAt,entry.updatedAt)
    for (const id of entry.categories) await add('INSERT OR IGNORE INTO project_categories(revision,project_id,category_id) VALUES(?,?,?)',revision,entry.id,id)
    for (const tag of new Set(entry.tags.map(searchable))) await add('INSERT OR IGNORE INTO project_tags(revision,project_id,tag) VALUES(?,?,?)',revision,entry.id,tag)
    for (const version of versions) await add(
      'INSERT OR IGNORE INTO project_versions(revision,project_id,version,file_id,data,api_version,channel,published_at,revoked_reason) VALUES(?,?,?,?,?,?,?,?,?)',
      revision,entry.id,version.version,version.file.id,JSON.stringify(version),version.apiVersion,version.channel,version.publishedAt,
      revoked.get(key(entry.id))?.reason ?? revoked.get(key(entry.id,version.version))?.reason ?? null)
  }
  await flush()
  // Only move the active pointer after all rows exist. If a concurrent sync advances the
  // pointer, recheck its revocations on the next run before attempting another activation.
  const now = new Date().toISOString()
  const result = await db.batch([
    db.prepare('UPDATE registry_revisions SET loaded_at=? WHERE revision=? AND root_hash=?').bind(now,revision,hash),
    db.prepare(`UPDATE registry_sync_state SET active_revision=?,root_hash=?,root_etag=?,checked_at=?,synced_at=?,last_error=NULL
      WHERE id=1 AND active_revision=? AND active_revision<?`).bind(revision,hash,etag,now,now,activeRevision,revision),
    reconcileSubmissions(db,revision)
  ])
  return Boolean(result[1]?.meta.changes)
}

function reconcileSubmissions(db:D1Database,revision:number) {
  return db.prepare(`UPDATE submissions SET status='published',updated_at=CURRENT_TIMESTAMP
      WHERE (status IN ('pr_open','merged') OR (kind='version' AND status='publish_failed' AND json_extract(data,'$.approvedAt') IS NOT NULL)) AND (SELECT active_revision FROM registry_sync_state WHERE id=1)=? AND (
       (kind='version' AND EXISTS(SELECT 1 FROM project_versions v WHERE v.revision=? AND v.project_id=submissions.project_id
         AND EXISTS(SELECT 1 FROM registry_projects r JOIN projects p ON p.id=r.id AND p.internal_id=r.internal_id
           WHERE r.revision=v.revision AND p.id=v.project_id)
         AND v.version=submissions.version AND v.revoked_reason IS NULL AND json_extract(v.data,'$.file.sha256')=json_extract(submissions.checks,'$.sha256')))
       OR (kind='project' AND EXISTS(SELECT 1 FROM registry_projects p WHERE p.revision=? AND p.id=submissions.project_id
         AND p.internal_id=(SELECT internal_id FROM projects WHERE id=submissions.project_id)
         AND p.name=json_extract(submissions.data,'$.draft.name') AND json_extract(p.data,'$.summary')=json_extract(submissions.data,'$.draft.summary')
         AND json_extract(p.data,'$.description')=json_extract(submissions.data,'$.draft.description')
         AND NOT EXISTS(SELECT 1 FROM registry_revocations r WHERE r.revision=p.revision AND r.project_id=p.id AND r.version='')))
       OR (kind='revocation' AND EXISTS(SELECT 1 FROM registry_revocations r WHERE r.revision=? AND r.project_id=submissions.project_id
         AND r.version=coalesce(submissions.version,'')))
      )`).bind(revision,revision,revision,revision)
}

export async function syncRegistry(env: Env, request: typeof fetch = fetch) {
  const publicKey = env.REGISTRY_PUBLIC_KEY || env.PUBLIC_REGISTRY_PUBLIC_KEY
  if (!publicKey || !env.REGISTRY_ROOT_URL) return {status:'unconfigured' as const}
  const state = await env.DB.prepare('SELECT active_revision,root_hash,root_etag FROM registry_sync_state WHERE id=1').first<State>()
  if (!state) throw new Error('registry_migration_required')
  try {
    const base = indexUrl(env.REGISTRY_ROOT_URL)
    const initial = await remote(base,rootLimit,request,state.root_etag)
    if (initial.bytes) {
      const {root,hash} = await verifiedRoot(initial.bytes,publicKey)
      if (root.revision < state.active_revision) throw new Error('index_rollback')
      if (root.revision === state.active_revision && hash !== state.root_hash) throw new Error('index_equivocation')
      if (root.revision > state.active_revision) {
        const [catalogBytes,revocationBytes] = await Promise.all([
          verifiedDocument(base,root.catalogJson,catalogLimit,request),verifiedDocument(base,root.revocations,revocationsLimit,request)
        ])
        const catalog = catalogSchema.parse(catalogBytes)
        validateProjection(catalog,root,env)
        const revoked = revocationsSchema.parse(revocationBytes)
        const updated = await installSnapshot(env.DB,catalog,revoked.revocations,hash,initial.etag,state.active_revision)
        return {status:updated ? 'updated' as const : 'raced' as const,revision:root.revision}
      }
    }
    await env.DB.batch([
      env.DB.prepare('UPDATE registry_sync_state SET checked_at=?,last_error=NULL WHERE id=1 AND active_revision=?')
        .bind(new Date().toISOString(),state.active_revision),
      reconcileSubmissions(env.DB,state.active_revision)
    ])
    return {status:'unchanged' as const,revision:state.active_revision}
  } catch (error) {
    const code = error instanceof Error && /^[a-z_]{3,40}$/.test(error.message) ? error.message : 'index_verification_failed'
    await env.DB.prepare('UPDATE registry_sync_state SET checked_at=?,last_error=? WHERE id=1 AND active_revision=?')
      .bind(new Date().toISOString(),code,state.active_revision).run()
    console.warn(JSON.stringify({level:'warn',component:'registry-sync',code}))
    return {status:'failed' as const,revision:state.active_revision,code}
  }
}

export async function dailyFingerprint(env: Env, input: string, day: string) {
  const value = new TextEncoder().encode([env.SESSION_SECRET ?? 'nclr-download-op',day,input].join(':'))
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256',value)))
}
