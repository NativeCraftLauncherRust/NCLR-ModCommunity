import { translation } from './projects/translate.ts'
import { existsSync,readFileSync,statSync } from 'node:fs'
import { resolve,extname,sep } from 'node:path'
import { config,defaults,root } from './config.ts'
import { base,fail,cached,digest,router } from './http.ts'
import { all,feature,one } from './database/index.ts'
import { auth,identify,sameOrigin } from './auth/index.ts'
import { projects,moderation,files } from './projects/index.ts'
import { uploads } from './storage/uploads.ts'
import { mediaApi,mediaFiles } from './storage/media.ts'
import { community } from './community/index.ts'
import { admin } from './admin/index.ts'
import { launcher } from './launcher/index.ts'
import { registry } from './registry/index.ts'
import { fileResponse } from './storage/transfer.ts'
import { openapi } from './openapi.ts'

const app=base(),api=router()
app.get('/api/v1/',c=>cached(c,{ version:1,openapi:'/docs/community/openapi.json' }))
app.use('*',async(c,next)=>{
  const path=c.req.path
  if (/^\/(api|files|media)\//.test(path)) identify(c)
  if (path.startsWith('/api/') && !['GET','HEAD','OPTIONS'].includes(c.req.method)) {
    sameOrigin(c)
    if (feature('maintenance') && !path.startsWith('/api/v1/admin/') && !path.startsWith('/api/auth/'))
      fail(503,'maintenance','The community is in maintenance mode.')
    // Accounts registered since email became mandatory carry an address from
    // creation. Until that address is verified they may browse, verify or
    // resend the code, sign out, manage sessions, or close the account — but
    // cannot participate, upload, publish, comment, follow or otherwise write.
    const session=c.get('session')
    if (session) {
      const account=one<{email:string|null;email_verified:number}>('SELECT email,email_verified FROM users WHERE id=?',session.user_id)
      const emailFlow=path==='/api/auth/email'||path==='/api/auth/email/verify'||path==='/api/auth/logout'||path==='/api/auth/close-account'||path.startsWith('/api/auth/sessions')
      if (account?.email && account.email_verified!==1 && !emailFlow)
        fail(403,'email_verification_required','Verify your email address to continue.')
    }
  }
  await next()
})
app.get('/healthz',c=>c.json({status:one('SELECT 1')?'ok':'unavailable'}))
app.route('/api/auth',auth)
api.get('/',c=>cached(c,{ version:1,openapi:'/docs/community/openapi.json' }))
api.get('/capabilities',c=>cached(c,{
  features:Object.fromEntries((Object.keys(defaults) as (keyof typeof defaults)[]).map(x=>[x,feature(x)])),
  oauth:!!config.github,email:!!config.mailer,turnstile:config.turnstile?.siteKey??null,
  maxUploadBytes:config.uploadMax,registrySchema:2,operator:config.operator??null,contact:config.contact??null,
  apiBase:'/api/v1/', docs:'/docs/community/',
  registryRoot:'/api/v1/registry/root.json',
},'no-cache'))
api.get('/translations/:id/:lang/:field',translation)
api.route('/',projects)
api.route('/',community)
api.route('/',mediaApi)
api.route('/launcher',launcher)
api.route('/uploads',uploads)
api.route('/admin',moderation)
api.route('/admin',admin)
api.route('/registry',registry)
app.route('/api/v1',api)
app.route('/files',files)
app.route('/media',mediaFiles)
app.get('/mods',c=>c.redirect('/mods/',308))
const escapeXml=(value:string)=>value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
app.get('/robots.txt',c=>{
  const fallback='User-agent: *\nAllow: /\n'
  const generated=resolve(config.website,'robots.txt')
  const rules=existsSync(generated)?readFileSync(generated,'utf8'):fallback
  return c.text(rules.trimEnd()+'\nSitemap: '+config.origin+'/mods/sitemap.xml\n')
})
app.get('/mods/sitemap.xml',c=>{
  const urls=['/mods/','/mods/discover','/mods/collections','/mods/community',...all<{slug:string}>("SELECT slug FROM projects WHERE status='published' ORDER BY slug").map(p=>'/mods/project/'+p.slug)]
  c.header('Cache-Control','no-cache')
  return c.body('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+urls.map(url=>'<url><loc>'+escapeXml(config.origin+url)+'</loc></url>').join('')+'</urlset>',
    200,{'Content-Type':'application/xml; charset=utf-8'})
})
// Chat clients can append a slash or include punctuation in a shared URL.
const communityDocs=['publish.md','nclr-submit.yml','app.md','launcher-notices.md','openapi.json']
app.use('/docs/community/*',async(c,next)=>{
  if (['GET','HEAD'].includes(c.req.method)) {
    const tail=c.req.path.slice('/docs/community/'.length)
    let name=tail
    try { name=decodeURIComponent(tail) } catch { /* malformed URLs remain 404 */ }
    name=name.replace(/[\s/。，、！？）】.,!]+$/u,'')
    if (['publish','publish.html','publish.md'].includes(name) && tail!=='publish/')
      return c.redirect('/docs/community/publish/',302)
    if (name==='nclr-submit.yaml') name='nclr-submit.yml'
    if (communityDocs.includes(name)&&name!==tail) return c.redirect('/docs/community/'+name,302)
  }
  await next()
  if (c.res.status===404 && process.env.NODE_ENV!=='test') {
    const file=c.req.path.split('/')[3]??''
    console.log(JSON.stringify({event:'docs_not_found',requestId:c.get('requestId'),
      file:/^(publish|nclr-submit|openapi|app)(\.[a-z]{1,5})?$/.test(file)?file:'other'}))
  }
})
app.get('/docs/community/openapi.json',c=>cached(c,openapi(app)))
app.get('/docs/community',c=>c.redirect('/docs/community/',308))
app.get('/docs/community/',c=>c.html(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>NCLR Mods API</title>
<body><main><h1>NCLR Mods API</h1><ul><li><a href="/docs/community/openapi.json">OpenAPI 3.1</a></li>
<li><a href="/docs/community/publish/">GitHub Actions · 自动提交模组新版本</a></li><li><a href="/docs/community/app.md">NCLR App integration guide</a></li><li><a href="/docs/community/launcher-notices.md">Launcher notice API</a></li><li><a href="/api/v1/capabilities">Capabilities</a></li></ul></main></body></html>`))
app.get('/docs/community/nclr-submit.yml',c=>{
  const guide=resolve(root,'docs/nclr-submit.yml')
  return fileResponse(c,guide,{type:'text/plain; charset=utf-8',etag:digest(readFileSync(guide)),cache:'public, no-cache'})
})
app.get('/docs/community/app.md',c=>{
  const guide=resolve(root,'docs/app-v2.md')
  return fileResponse(c,guide,{type:'text/plain; charset=utf-8',etag:digest(readFileSync(guide)),cache:'public, no-cache'})
})
app.get('/docs/community/launcher-notices.md',c=>{
  const guide=resolve(root,'docs/launcher-notices.md')
  return fileResponse(c,guide,{type:'text/markdown; charset=utf-8',etag:digest(readFileSync(guide)),cache:'public, no-cache'})
})
const types: Record<string,string>={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8',
  '.mjs':'text/javascript; charset=utf-8','.json':'application/json','.xml':'application/xml','.txt':'text/plain; charset=utf-8','.webp':'image/webp',
  '.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.svg':'image/svg+xml','.woff2':'font/woff2','.mp4':'video/mp4','.ico':'image/x-icon','.avif':'image/avif'}
app.get('*',c=>{
  if (/^\/(api|files)\//.test(c.req.path)) fail(404,'not_found','Resource not found.')
  const communityPath=c.req.path.startsWith('/mods/')
  const base=communityPath?config.spa:config.website
  let path:string
  try { path=decodeURIComponent(communityPath?c.req.path.slice(6):c.req.path.slice(1)) }
  catch { fail(404,'not_found','Page not found.') }
  if (path.includes('\0')||path.includes('\\')||path.split('/').some(p=>p.startsWith('.'))) fail(404,'not_found','Page not found.')
  let file=resolve(base,path)
  if (file!==base&&!file.startsWith(base+sep)) fail(404,'not_found','Page not found.')
  if (existsSync(file)&&statSync(file).isDirectory()) file=resolve(file,'index.html')
  if (!existsSync(file)&&!extname(path)) {
    const directory=resolve(base,path,'index.html')
    file=communityPath?resolve(base,'index.html'):directory
  }
  if (!existsSync(file)) fail(404,'not_found','Page not found.')
  const info=statSync(file)
  if (!info.isFile()) fail(404,'not_found','Page not found.')
  if (communityPath&&extname(file)==='.html') {
    const pagePath=new URL(config.origin+c.req.path).pathname
    const project=/^\/mods\/project\/([^/]+)\/?$/.exec(pagePath)
    const isPublicProject=!project||!!one("SELECT 1 FROM projects WHERE slug=? AND status='published'",project[1])
    c.header('Link','<'+config.origin+pagePath+'>; rel="canonical"')
    if (!isPublicProject||/^\/mods\/(admin|dashboard|login|register|recover|settings|library|notifications)(?:\/|$)/.test(pagePath))
      c.header('X-Robots-Tag','noindex')
  }
  // The existing Astro theme bootstrap runs before paint and is inlined in its generated pages.
  if (!communityPath&&extname(file)==='.html')
    c.header('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://support-api.nclr.cc.cd; connect-src 'self' https://support-api.nclr.cc.cd; media-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'")
  return fileResponse(c,file,{type:types[extname(file)]??'application/octet-stream',
    etag:info.size.toString(16)+'-'+Math.round(info.mtimeMs).toString(16),
    cache:(path.startsWith('assets/')||path.startsWith('_astro/'))?'public, max-age=31536000, immutable':'public, no-cache'})
})
export default app
