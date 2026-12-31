import { createHash, randomBytes } from 'node:crypto'
import { Hono, type Context } from 'hono'
import { requestId } from 'hono/request-id'
import type { z } from 'zod'
import { config, type Feature } from './config.ts'
import { feature, run, seconds } from './database/index.ts'

export type Permission = 'creator' | 'reviewer' | 'admin' | 'superadmin'
export type Session = { id: string; user_id: string; kind: 'web' | 'app'; csrf: string | null; roles: Permission[] }
export type Env = { Variables: { requestId: string; ip: string; session: Session | undefined } }
export type C = Context<Env>
export const router = () => new Hono<Env>()
export const secret = (bytes = 32) => randomBytes(bytes).toString('base64url')
export const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
export class ApiError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}
export function fail(status: number, code: string, message: string): never {
  throw new ApiError(status, code, message)
}
export function found<T>(value: T | undefined | null, message = 'Resource not found.'): T {
  if (value == null) fail(404, 'not_found', message)
  return value
}
export function requireSession(c: C): Session {
  return c.get('session') ?? fail(401, 'login_required', 'Sign in to continue.')
}
export function permits(session: Session | undefined, permission: Permission) {
  return !!session && (session.roles.includes('superadmin') ||
    session.roles.includes(permission) ||
    (permission !== 'superadmin' && session.roles.includes('admin')))
}
export function requireRole(c: C, role: Permission) {
  const session = requireSession(c)
  if (!permits(session, role)) fail(403, 'forbidden', 'This action requires additional permissions.')
  return session
}
export function enabled(key: Feature) {
  if (!feature(key)) fail(403, 'feature_disabled', 'This feature is currently closed.')
}
export function throttle(scope: string, subject: string, count: number, period: number) {
  const window = Math.floor(seconds() / period) * period
  if (!run(`INSERT INTO rate_limits VALUES(?,?,?,1) ON CONFLICT(scope,subject,window)
      DO UPDATE SET hits=hits+1 WHERE hits<?`, scope, digest(subject), window, count))
    fail(429, 'rate_limited', 'Too many requests. Try again later.')
}
export async function body<T extends z.ZodType>(c: C, schema: T, maxBytes = 128 * 1024): Promise<z.infer<T>> {
  if (!/^application\/json(?:\s*;|$)/i.test(c.req.header('content-type') ?? ''))
    fail(415, 'content_type', 'Use application/json.')
  const raw = c.req.raw.body?.getReader()
  if (!raw) fail(400, 'invalid_json', 'A JSON body is required.')
  const parts: Uint8Array[] = []
  let size = 0
  while (true) {
    const item = await raw.read()
    if (item.done) break
    size += item.value.byteLength
    if (size > maxBytes) {
      void raw.cancel().catch(() => {})
      fail(413, 'payload_too_large', `JSON exceeds ${Math.round(maxBytes / 1024)} KiB.`)
    }
    parts.push(item.value)
  }
  let input: unknown
  try { input = JSON.parse(Buffer.concat(parts).toString('utf8')) } catch { fail(400, 'invalid_json', 'Invalid JSON body.') }
  const parsed = schema.safeParse(input)
  if (!parsed.success) {
    const path = parsed.error.issues[0]?.path.join('.')
    fail(422, 'invalid_input', path ? 'Invalid field: ' + path : 'Invalid input.')
  }
  return parsed.data
}
export function page(c: C) {
  const p = Number(c.req.query('page') ?? 1)
  const limit = Number(c.req.query('limit') ?? 24)
  if (!Number.isSafeInteger(p) || p < 1 || p > 5000 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
    fail(422, 'invalid_pagination', 'Invalid page or limit.')
  return { page: p, limit, offset: (p - 1) * limit }
}
export function paged<T>(items: T[], p: ReturnType<typeof page>) {
  return { items: items.slice(0, p.limit), page: p.page, limit: p.limit, hasMore: items.length > p.limit }
}
export function cached(c: C, data: unknown, policy = 'public, max-age=0, must-revalidate') {
  const text = JSON.stringify(data)
  const etag = '"' + digest(text) + '"'
  c.header('Cache-Control', policy)
  c.header('ETag', etag)
  if (c.req.header('if-none-match')?.split(',').map(x => x.trim().replace(/^W\//, '')).some(x => x === etag || x === '*'))
    return c.body(null, 304)
  return c.body(text, 200, { 'Content-Type': 'application/json; charset=utf-8' })
}
export function base() {
  const app = router()
  app.use('*', requestId())
  app.use('*', async (c, next) => {
    const started = performance.now()
    const method = c.req.method
    const forward = config.trustedProxy ? c.req.header('x-nclr-client') : undefined
    c.set('ip', forward?.match(/^[0-9a-f:.]{3,48}$/i) ? forward : 'local')
    c.header('X-Content-Type-Options','nosniff')
    c.header('Referrer-Policy','no-referrer')
    c.header('X-Frame-Options','DENY')
    c.header('Permissions-Policy','camera=(), microphone=(), geolocation=()')
    if (config.secure) c.header('Strict-Transport-Security','max-age=31536000')
    const captcha = config.turnstile ? ' https://challenges.cloudflare.com' : ''
    c.header('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'self'; script-src 'self'" + captcha +
      "; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'" + captcha + '; frame-src' + (captcha || " 'none'"))
    if (c.req.path.startsWith('/api/') || c.req.path.startsWith('/files/')) c.header('Cache-Control','no-store')
    await next()
    if (process.env.NODE_ENV !== 'test' && (c.req.path.startsWith('/api/') || c.res.status >= 500)) {
      console.log(JSON.stringify({ event: 'http', requestId: c.get('requestId'), method,
        route: c.req.routePath.replace(/[^\w/:*.-]/g, ''), status: c.res.status, ms: Math.round(performance.now() - started) }))
    }
  })
  app.onError((error, c) => {
    const publicError = error instanceof ApiError ? error : new ApiError(500, 'internal_error', 'The request could not be completed.')
    return c.json({ error: { code: publicError.code, message: publicError.message, requestId: c.get('requestId') } },
      publicError.status as 400)
  })
  app.notFound(c => c.json({ error: { code: 'not_found', message: 'Resource not found.', requestId: c.get('requestId') } }, 404))
  return app
}
