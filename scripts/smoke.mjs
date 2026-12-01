const base = new URL(process.argv[2] ?? 'https://mods.nclr.cc.cd')
const checks = [
  ['/', ['html'], 200],
  ['/discover', ['html'], 200],
  ['/dashboard/projects', ['html'], 200],
  ['/robots.txt', ['text'], 200],
  ['/sitemap.xml', ['xml'], 200],
  ['/api/health', ['json'], 200],
  ['/api/v1/status', ['json'], 200],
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
    if (path.includes('not-an-endpoint') && !body.error?.code) throw new Error('API 404 did not use JSON error shape')
  }
  console.log(`${path} ${response.status} ${contentType}`)
}
