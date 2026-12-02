import { auth, me, oauthEnabled, session, validateCsrf } from './auth'
import { catalog, signedProject } from './catalog'
import { ApiError, type Ctx, type Env, errorResponse, ok, parseJson, router, sha256 } from './context'
import { projects, uploads, review, backgroundSubmissions, maintenanceUploads } from './projects'
import { social } from './social'
import { syncRegistry, type Project } from './registry'
import { appEnabled, mediaLimit, packageLimit, storageEnabled } from './storage'
import { internal, webhooks } from './automation'
import specification from '../docs/openapi.ts'

export const app = router()
const brand = 'NCLR Mods'
const staticPaths = new Set(['/','/discover','/login','/settings','/library','/notifications','/dashboard','/dashboard/projects',
  '/dashboard/projects/new','/admin','/admin/reviews','/admin/reports','/admin/users','/admin/projects','/admin/audit','/docs',
  '/status','/about','/privacy','/terms','/guidelines'])
const localizedDescriptions = {
  en:'Discover Horizon mods, browse versions and find resources for NCLR on iPhone and iPad.',
  zh:'发现适用于 NCLR 和 Horizon 的模组，浏览版本、兼容信息和可信下载来源。'
}
const csp = "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self'; connect-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; worker-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
const privatePaths = /^\/api\/v1\/(?:me|projects|submissions|uploads|admin)(?:\/|$)/
const cacheable = /^\/api\/v1\/(?:mods(?:\/[a-z0-9_-]+(?:\/versions(?:\/[A-Za-z0-9.+_-]+)?)?)?|featured|categories|search)$/

app.onError(errorResponse)
app.use('*',async (c,next) => {
  const id = crypto.randomUUID()
  c.set('requestId',id)
  c.set('actor',null)
  c.header('X-Request-ID',id)
  c.header('X-Content-Type-Options','nosniff')
  c.header('Referrer-Policy','strict-origin-when-cross-origin')
  c.header('X-Frame-Options','DENY')
  c.header('Permissions-Policy','camera=(), microphone=(), geolocation=(), payment=()')
  c.header('Strict-Transport-Security','max-age=31536000')
  c.header('Content-Security-Policy',csp)
  if (c.req.url.length>3072) throw new ApiError(414,'invalid_url','The request address is too long.')
  await next()
})
app.use('/api/*',async (c,next) => {
  const shared = c.req.method==='GET' && cacheable.test(c.req.path)
  const apiV1 = c.req.path.startsWith('/api/v1/')
  if (!shared) c.header('Cache-Control','no-store')
  if (!shared && apiV1 && (!c.req.path.startsWith('/api/v1/download/') && !c.req.path.startsWith('/api/v1/media/'))) {
    c.set('actor',await session(c))
    if (!['HEAD','GET','OPTIONS'].includes(c.req.method)) validateCsrf(c)
  }
  if (privatePaths.test(c.req.path)) c.header('X-Robots-Tag','noindex')
  const cacheRequest = shared ? new Request(c.req.url) : null
  const cache = cacheRequest && typeof caches !== 'undefined'
    ? (caches as unknown as {default?: Cache}).default
    : undefined
  const cached = cache && cacheRequest ? await cache.match(cacheRequest).catch(()=>undefined) : undefined
  if (cached) {
    const headers = new Headers(cached.headers)
    headers.set('X-Request-ID',c.get('requestId'))
    if (c.req.header('If-None-Match')===headers.get('ETag')) {
      c.res = new Response(null,{status:304,headers})
    } else {
      c.res = new Response(cached.body,{status:cached.status,headers})
    }
    return
  }
  await next()
  if (shared && c.res.status===200 && c.res.headers.get('content-type')?.includes('application/json')) {
    const headers = new Headers(c.res.headers)
    const bytes = new Uint8Array(await c.res.arrayBuffer())
    const etag = 'W/"'+(await sha256(bytes)).slice(0,32)+'"'
    headers.set('ETag',etag)
    headers.set('Cache-Control','public, max-age=15, s-maxage=45')
    if (cache && cacheRequest) {
      const response = new Response(bytes,{headers})
      try { c.executionCtx.waitUntil(cache.put(cacheRequest,response).catch(()=>{})) } catch { /* unit runner without a Worker context */ }
    }
    c.res = new Response(c.req.header('If-None-Match')===etag ? null : bytes,{status:c.req.header('If-None-Match')===etag ? 304 : 200,headers})
  }
})

app.get('/api/health',async c => {
  const migration = await c.env.DB.prepare('SELECT 1 AS ok FROM registry_sync_state WHERE id=1').first()
  if (!migration) throw new ApiError(503,'database_unavailable','The database is initializing.')
  return ok(c,{status:'ok',build:c.env.BUILD_SHA ?? 'unknown'})
})
app.get('/api/v1/status',async c => {
  const db = await c.env.DB.prepare('SELECT active_revision,checked_at,synced_at,last_error FROM registry_sync_state WHERE id=1')
    .first<{active_revision:number;checked_at:string|null;synced_at:string|null;last_error:string|null}>()
  if (!db) throw new ApiError(503,'database_unavailable','The database is initializing.')
  const registryStatus = db.active_revision ? (db.last_error ? 'last_verified_snapshot' : 'operational') :
    ((c.env.REGISTRY_PUBLIC_KEY || c.env.PUBLIC_REGISTRY_PUBLIC_KEY) ? 'awaiting_index' : 'awaiting_trust_configuration')
  return ok(c,{status:db.active_revision && !db.last_error && oauthEnabled(c) && storageEnabled(c.env)?'operational':'partial',
    build:c.env.BUILD_SHA ?? 'unknown',services:{database:'operational',githubOAuth:oauthEnabled(c)?'configured':'awaiting_credentials',
      staging:storageEnabled(c.env)?(c.env.STORAGE_DRIVER || 'github'):'awaiting_credentials',githubApp:appEnabled(c.env)?'configured':'awaiting_credentials'},
    registry:{revision:db.active_revision,checkedAt:db.checked_at,syncedAt:db.synced_at,status:registryStatus,indexUrl:c.env.REGISTRY_ROOT_URL}})
})
app.get('/api/v1/config',c => ok(c,{
  brandName:brand,publicSiteUrl:c.env.PUBLIC_SITE_URL,openApiUrl:'/api/v1/openapi.json',registryIndexUrl:c.env.REGISTRY_ROOT_URL,
  registryUrl:`https://github.com/${c.env.GITHUB_ORG}/${c.env.GITHUB_REGISTRY_REPO}`,
  oauthEnabled:oauthEnabled(c),githubOauthConfigured:oauthEnabled(c),uploadEnabled:storageEnabled(c.env),uploadMaxBytes:packageLimit,mediaMaxBytes:mediaLimit,
  turnstileSiteKey:c.env.TURNSTILE_SITE_KEY,clientDeepLinkEnabled:false,
  filters:{type:['mod'],platform:['ios','ipados','macos','windows','linux','android'],channel:['stable','beta','alpha'],compatibility:['compatible','incompatible']}
}))
app.get('/api/v1/openapi.json',c=>c.json(specification))
app.get('/api/v1/media/:path',async c=>{
  const path = c.req.param('path')
  if (!c.env.MEDIA || !/^[a-f0-9]{64}\.(?:png|jpg|webp)$/.test(path)) throw new ApiError(404,'media_missing','This media file is unavailable.')
  const media = await c.env.MEDIA.get('media/'+path)
  if (!media) throw new ApiError(404,'media_missing','This media file is unavailable.')
  const headers = new Headers({'Cache-Control':'public, max-age=31536000, immutable',ETag:media.httpEtag})
  media.writeHttpMetadata(headers)
  headers.set('Cache-Control','public, max-age=31536000, immutable')
  return new Response(media.body,{headers})
})
app.route('/api/auth',auth)
app.route('/api/v1/me',me)
app.route('/api/v1',catalog)
app.route('/api/v1',social)
app.route('/api/v1',projects)
app.route('/api/v1/uploads',uploads)
app.route('/api/v1/admin',review)
app.route('/api/webhooks',webhooks)
app.route('/api/internal',internal)
app.all('/api',()=>{throw new ApiError(404,'api_not_found','This API endpoint does not exist.')})
app.all('/api/*',()=>{throw new ApiError(404,'api_not_found','This API endpoint does not exist.')})

const xml = (text: string) => text.replace(/[<>&"']/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;'})[c]!)
app.get('/robots.txt',c=>c.text(`User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /admin\nDisallow: /dashboard\nDisallow: /settings\nDisallow: /notifications\nDisallow: /library\nSitemap: ${new URL('/sitemap.xml',c.env.PUBLIC_SITE_URL)}\n`,200,{'Cache-Control':'public, max-age=600'}))
app.get('/sitemap.xml',async c=>{
  const urls = ['/','/discover','/docs','/about','/privacy','/terms','/guidelines','/status']
  const rows = await c.env.DB.prepare(`SELECT p.id FROM registry_projects p WHERE p.revision=(SELECT active_revision FROM registry_sync_state WHERE id=1)
    AND p.status='published' AND NOT EXISTS(SELECT 1 FROM registry_revocations r WHERE r.revision=p.revision AND r.project_id=p.id AND r.version='')
    ORDER BY p.id LIMIT 5000`).all<{id:string}>()
  for (const row of rows.results) urls.push('/mods/'+row.id)
  return c.body('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+
    urls.map(path=>'<url><loc>'+xml(new URL(path,c.env.PUBLIC_SITE_URL).href)+'</loc></url>').join('')+'</urlset>',
    200,{'Content-Type':'application/xml; charset=utf-8','Cache-Control':'public, max-age=300'})
})

async function document(c: Ctx) {
  const path = c.req.path === '/index.html' ? '/' : c.req.path.replace(/\/$/,'') || '/'
  const locale = /^zh/i.test(c.req.header('accept-language') ?? '') ? 'zh' : 'en'
  const site = c.env.PUBLIC_SITE_URL
  const source = c.env.ASSETS
  if (!source) return c.text('Static assets unavailable.',503)
  if (/^\/(?:assets|brand)\//.test(path)) return source.fetch(c.req.raw)
  if (/\.[a-z0-9]{2,8}$/i.test(path)) return c.text('Not found.',404)
  const mod = /^\/mods\/([a-z0-9][a-z0-9_-]{0,63})(?:\/(?:versions|gallery|comments|changelog))?$/.exec(path)
  const routeFound = staticPaths.has(path) || /^\/(?:users\/[A-Za-z0-9-]+|collections\/[A-Za-z0-9_-]+|dashboard\/projects\/[a-z0-9_-]+(?:\/(?:versions\/new|analytics))?)$/.test(path)
  const project = mod ? await signedProject(c.env.DB,mod[1]) : null
  const metadata = project ? parseJson<Project>(project.data) : null
  const found = mod ? Boolean(project) : routeFound
  const asset = await source.fetch(new Request(new URL('/index.html',c.req.url),{method:'GET'}))
  if (!asset.ok) return c.text('Static assets unavailable.',503)
  const headers = new Headers(asset.headers)
  headers.delete('ETag')
  headers.delete('content-length')
  headers.set('Vary','Accept-Language')
  headers.set('Cache-Control',found ? 'public, max-age=30' : 'no-cache')
  if (!found || metadata?.status==='unlisted' || /^\/(?:dashboard|admin|settings|library|notifications|login)/.test(path)) headers.set('X-Robots-Tag','noindex')
  const title = metadata ? metadata.name+' · '+brand : found ? brand : (locale==='zh'?'页面未找到':'Page not found')+' · '+brand
  const description = metadata?.summary || localizedDescriptions[locale]
  const url = new URL(path,site).href
  return new HTMLRewriter()
    .on('html',{element(element){element.setAttribute('lang',locale==='zh'?'zh-CN':'en')}})
    .on('title',{element(element){element.setInnerContent(title)}})
    .on('meta[name="description"],meta[property="og:description"]',{element(element){element.setAttribute('content',description)}})
    .on('meta[property="og:title"]',{element(element){element.setAttribute('content',title)}})
    .on('meta[property="og:url"]',{element(element){element.setAttribute('content',url)}})
    .on('link[rel="canonical"]',{element(element){element.setAttribute('href',url)}})
    .transform(new Response(asset.body,{status:found?200:404,headers}))
}
app.get('*',document)
app.notFound(c=>c.text('Not found.',404))

async function maintenance(env: Env) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at<=unixepoch()'),
    env.DB.prepare('DELETE FROM oauth_flows WHERE expires_at<=unixepoch()'),
    env.DB.prepare('DELETE FROM rate_limits WHERE window<unixepoch()-86400'),
    env.DB.prepare("DELETE FROM download_events WHERE rowid IN(SELECT rowid FROM download_events WHERE day<date('now','-2 days') LIMIT 1000)"),
    env.DB.prepare("DELETE FROM webhook_deliveries WHERE rowid IN(SELECT rowid FROM webhook_deliveries WHERE processed_at<datetime('now','-30 days') LIMIT 1000)")
  ])
  await maintenanceUploads(env)
}
export default {
  fetch:app.fetch,
  scheduled(_controller:ScheduledController,env:Env,ctx:ExecutionContext) {
    ctx.waitUntil(Promise.allSettled([syncRegistry(env),maintenance(env),backgroundSubmissions(env)]).then(results=>{
      results.forEach((result,index)=>{if(result.status==='rejected') console.error(JSON.stringify({component:'scheduled',job:index,result:'failed'}))})
    }))
  }
} satisfies ExportedHandler<Env>
