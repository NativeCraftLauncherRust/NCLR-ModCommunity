import { generateKeyPairSync, createHmac } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'

const secret = 'local-playwright-session-key-never-used-in-production'
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' } })
const output = '.cloudflare/output/v1/workers/default'
let asset = 0
const mf = new Miniflare(convertV4MiniflareOptions({
  host: 'localhost', port: 4193, https: true, workers: [{ name:'community', modules: true, scriptPath: output + '/bundle/index.js',
  compatibilityDate: '2026-11-25',
  assets: { directory: output + '/assets', binding: 'ASSETS', run_worker_first: true,
    assetConfig: { html_handling: 'none', not_found_handling: 'none' }, routerConfig: { has_user_worker: true } },
  d1Databases: { DB: 'publishing-browser' },
  bindings: {
    SESSION_SECRET: secret, PUBLIC_SITE_URL: 'https://localhost:4193', STORAGE_DRIVER: 'github',
    REGISTRY_ROOT_URL: 'https://raw.githubusercontent.com/Example/Registry/index/index/root.json',
    GITHUB_ORG: 'Example', GITHUB_STAGING_REPO: 'Staging', GITHUB_ASSETS_REPO: 'Assets', GITHUB_REGISTRY_REPO: 'Registry',
    GITHUB_COMMUNITY_REPO: 'Community', GITHUB_COMMUNITY_REPO_ID: '4',
    GITHUB_APP_ID: '1', GITHUB_INSTALLATION_ID: '2', GITHUB_APP_PRIVATE_KEY: privateKey,
  },
  async outboundService(request) {
    const url = new URL(request.url)
    if (url.hostname === 'uploads.github.com' && url.pathname.startsWith('/repos/Example/Staging/')) {
      return Response.json({ id: ++asset, size: (await request.arrayBuffer()).byteLength, state: 'uploaded' })
    }
    if (url.hostname !== 'api.github.com') return new Response(null, { status: 403 })
    if (url.pathname.endsWith('/access_tokens')) {
      const { permissions, repositories } = await request.json()
      return Response.json({ token: 'test-installation-token', expires_at: new Date(Date.now()+600_000).toISOString(),
        permissions: { metadata: 'read', ...permissions }, repositories: repositories.map(name=>({full_name:'Example/'+name})) })
    }
    if (url.pathname === '/repos/Example/Staging') return Response.json({ private: true, visibility: 'private', full_name: 'Example/Staging' })
    if (url.pathname.endsWith('/releases/tags/community-quarantine')) return Response.json({ id: 61 })
    if (url.pathname.endsWith('/dispatches')) return Response.json({ workflow_run_id: '100' })
    return new Response(null, { status: 404 })
  },
  }],
}))
const db = await mf.getD1Database('DB')
const migrations = new URL('../../migrations/', import.meta.url)
for (const file of (await readdir(migrations)).sort()) await db.exec((await readFile(new URL(file, migrations), 'utf8'))
  // Miniflare's D1 exec interface executes newline-delimited complete SQL statements.
  .replace(/^--.*$/gm, '').trim().replace(/\s*\n\s*/g, ' '))
await db.batch([
  db.prepare("INSERT INTO registry_revisions(revision,root_hash) VALUES(1,'browser-test')"),
  db.prepare('UPDATE registry_sync_state SET active_revision=1'),
  db.prepare("INSERT INTO registry_categories VALUES(1,'utility','Utility','工具')"),
  db.prepare("INSERT INTO users(id,username,display_name) VALUES('browser','browser-user','Browser User')"),
  db.prepare("INSERT INTO user_identities(provider,provider_id,user_id) VALUES('github','8','browser')"),
  db.prepare("INSERT INTO sessions(token_hash,user_id,csrf,expires_at) VALUES(?,'browser','csrf-test',unixepoch()+3600)")
    .bind(createHmac('sha256',secret).update('session:'+'P'.repeat(43)).digest('hex')),
])
console.log('Local production build ready')
process.on('SIGTERM', () => { void mf.dispose().then(() => process.exit(0)) })
