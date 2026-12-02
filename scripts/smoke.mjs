const base = new URL(process.argv[2] ?? 'https://mods.nclr.cc.cd')
const publishing = process.argv.includes('--publishing')
const checks = [
  ['/', ['html'], 200],
  ['/discover', ['html'], 200],
  ['/dashboard/projects', ['html'], 200],
  ['/robots.txt', ['text'], 200],
  ['/sitemap.xml', ['xml'], 200],
  ['/api/health', ['json'], 200],
  ['/api/v1/status', ['json'], 200],
  ...(publishing ? [['/api/v1/config', ['json'], 200]] : []),
  ['/api/v1/categories', ['json'], 200],
  ['/api/v1/mods', ['json'], 200],
  ['/api/v1/not-an-endpoint', ['json'], 404]
]
for (const [path, types, expected] of checks) {
  const response = await fetch(new URL(path, base), {headers:{Accept:'text/html,application/json'},redirect:'follow'})
  const contentType = response.headers.get('content-type') ?? ''
  if (response.status !== expected) throw new Error(`${path}: expected ${expected}, got ${response.status}`)
  const expectedType = types[0] === 'json' ? 'application/json' : types[0] === 'xml' ? 'xml' : types[0]
  if (!contentType.includes(expectedType)) throw new Error(`${path}: unexpected content type ${contentType}`)
  if (path.startsWith('/api/')) {
    const body = await response.json()
    if (path === '/api/health' && body.data?.status !== 'ok') throw new Error('/api/health did not return status ok')
    if (publishing && path === '/api/v1/status' && (body.data?.registry?.status !== 'operational' ||
        body.data.registry.revision < 1 || body.data?.services?.staging !== 'github' || body.data?.services?.githubApp !== 'configured')) {
      throw new Error('Publishing needs GitHub staging and an active verified Registry revision')
    }
    if (publishing && path === '/api/v1/config' && (body.data?.uploadEnabled !== true || body.data?.uploadMaxBytes !== 16 * 1024 * 1024)) {
      throw new Error('Direct package uploads are unavailable or have an unexpected size limit')
    }
    if (path.includes('not-an-endpoint') && !body.error?.code) throw new Error('API 404 did not use JSON error shape')
  }
  console.log(`${path} ${response.status} ${contentType}`)
}

const homepage = await fetch(base, {redirect:'error'})
const html = await homepage.text()
const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="(\/assets\/[^"]+\.js)"/g)].map(match => match[1])
const styles = [...html.matchAll(/<link\b[^>]*\bhref="(\/assets\/[^"]+\.css)"/g)].map(match => match[1])
if (!scripts.length || !styles.length) throw new Error('Production homepage has no compiled JS/CSS assets')
for (const path of [...scripts, ...styles, '/brand/nclr-light.webp', '/brand/nclr-dark.webp', '/brand/apple-touch-icon.png']) {
  const response = await fetch(new URL(path, base), {redirect:'error'})
  const type = response.headers.get('content-type') ?? ''
  const expected = path.endsWith('.js') ? /javascript/ : path.endsWith('.css') ? /text\/css/ : /image\//
  if (!response.ok || !expected.test(type) || !(await response.arrayBuffer()).byteLength) {
    throw new Error(`Static asset ${path}: unexpected response ${response.status} ${type}`)
  }
  console.log(`${path} ${response.status} ${type}`)
}
