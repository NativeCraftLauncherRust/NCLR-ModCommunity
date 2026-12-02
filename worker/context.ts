import { Hono, type Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { GitHubAutomationError } from './github/client'

export interface Env {
  DB: D1Database
  ASSETS?: Fetcher
  UPLOADS?: R2Bucket
  MEDIA?: R2Bucket
  PUBLIC_SITE_URL: string
  BUILD_SHA?: string
  GITHUB_ORG: string
  GITHUB_REGISTRY_REPO: string
  GITHUB_ASSETS_REPO: string
  GITHUB_COMMUNITY_REPO?: string
  GITHUB_COMMUNITY_REPO_ID?: string
  GITHUB_STAGING_REPO?: string
  STORAGE_DRIVER?: string
  GITHUB_OAUTH_CLIENT_ID?: string
  GITHUB_OAUTH_CLIENT_SECRET?: string
  GITHUB_APP_ID?: string
  GITHUB_APP_PRIVATE_KEY?: string
  GITHUB_INSTALLATION_ID?: string
  GITHUB_WEBHOOK_SECRET?: string
  SESSION_SECRET?: string
  ADMIN_GITHUB_USER_IDS?: string
  REGISTRY_ROOT_URL: string
  REGISTRY_PUBLIC_KEY?: string
  PUBLIC_REGISTRY_PUBLIC_KEY?: string
  REGISTRY_MIRROR_HOSTS?: string
  TURNSTILE_SITE_KEY?: string
  TURNSTILE_SECRET_KEY?: string
}

export interface Actor {
  id: string
  username: string
  displayName: string
  avatarUrl: string | null
  bio: string
  roles: string[]
  csrfToken: string
  githubId: string
  sessionHash: string
}
export type AppEnv = { Bindings: Env; Variables: {requestId: string; actor: Actor | null} }
export type Ctx = Context<AppEnv>
export const router = () => new Hono<AppEnv>()
export const idPattern = /^[a-z0-9][a-z0-9_-]{0,63}$/
export const githubName = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
export const projectIdSchema = z.string().regex(idPattern)
export const versionSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.+_-]{0,95}$/)
export const shaSchema = z.string().regex(/^[a-f0-9]{64}$/)
export const httpsUrlSchema = z.string().max(512).url().refine(text => {
  try {
    const url = new URL(text)
    return url.protocol === 'https:' && !url.username && !url.password && !url.port
  } catch { return false }
}, 'A public HTTPS URL is required')

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message) }
}

export const ok = <T>(c: Ctx, data: T, status: 200 | 201 | 202 = 200) => c.json({ data }, status)
export function requireActor(c: Ctx) {
  const actor = c.get('actor')
  if (!actor) throw new ApiError(401, 'login_required', 'Sign in with GitHub to continue.')
  return actor
}
export function requireRole(c: Ctx, ...allowed: string[]) {
  const actor = requireActor(c)
  if (!actor.roles.includes('superadmin') && !allowed.some(role => actor.roles.includes(role))) {
    throw new ApiError(403, 'forbidden', 'Your role does not allow this operation.')
  }
  return actor
}
export async function readBounded(body: ReadableStream<Uint8Array> | null, limit: number) {
  if (!body) return new Uint8Array()
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        await reader.cancel()
        throw new ApiError(413, 'body_too_large', 'The request exceeds the size limit.')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const result = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength }
  return result
}
export async function body<T>(c: Ctx, schema: z.ZodType<T>, limit = 65536): Promise<T> {
  if (c.req.header('content-type')?.split(';')[0]?.trim() !== 'application/json') {
    throw new ApiError(415, 'invalid_content_type', 'Send an application/json body.')
  }
  const bytes = await readBounded(c.req.raw.body, limit)
  let input: unknown
  try { input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
  catch { throw new ApiError(400, 'invalid_json', 'The request body is not valid JSON.') }
  const result = schema.safeParse(input)
  if (!result.success) {
    const issue = result.error.issues[0]
    throw new ApiError(400, 'invalid_input', (issue?.path?.length ? issue.path.join('.') + ' — ' : '') + (issue?.message ?? 'Invalid input.'))
  }
  return result.data
}
export function page(c: Ctx, maximum = 50) {
  const schema = z.object({
    page: z.coerce.number().int().min(1).max(1000).default(1),
    pageSize: z.coerce.number().int().min(1).max(maximum).default(Math.min(20, maximum))
  })
  const values = schema.safeParse(c.req.query())
  if (!values.success) throw new ApiError(400, 'invalid_page', 'Invalid paging parameters.')
  return { ...values.data, offset: (values.data.page - 1) * values.data.pageSize }
}
export function list<T>(c: Ctx, data: T[], current: {page: number; pageSize: number}, total: number) {
  return c.json({ data, pagination: { page: current.page, pageSize: current.pageSize, total } })
}
export function parseJson<T>(data: string): T { return JSON.parse(data) as T }

const encoding = new TextEncoder()
export function url64(bytes: Uint8Array) {
  return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
export function fromUrl64(value: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) throw new Error('Invalid Base64url')
  const bytes = Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0))
  if (url64(bytes) !== value) throw new Error('Noncanonical Base64url')
  return bytes
}
export function secretToken() {
  return url64(crypto.getRandomValues(new Uint8Array(32)))
}
export async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
}
export function hex(bytes: Uint8Array) { return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('') }
export async function hmac(secret: string, text: string) {
  const key = await crypto.subtle.importKey('raw', encoding.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return hex(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoding.encode(text))))
}
export function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false
  let differences = 0
  for (let index = 0; index < a.length; index++) differences |= a.charCodeAt(index) ^ b.charCodeAt(index)
  return differences === 0
}
export function audit(db: D1Database, actor: string | null, action: string, targetId: string, data: object = {}) {
  return db.prepare('INSERT INTO audit_logs(id,actor_id,action,target_id,data) VALUES(?,?,?,?,?)')
    .bind(crypto.randomUUID(), actor, action, targetId, JSON.stringify(data))
}
export async function rate(c: Ctx, scope: string, max: number, seconds = 60, subject?: string) {
  const env = c.env
  const client = subject ?? c.req.header('cf-connecting-ip') ?? 'local'
  const window = Math.floor(Date.now() / (seconds * 1000)) * seconds
  const key = await hmac(env.SESSION_SECRET ?? 'nclr-operational-rate', scope + ':' + client)
  const hits = await env.DB.prepare(`INSERT INTO rate_limits(scope,subject,window) VALUES(?,?,?)
    ON CONFLICT(scope,subject,window) DO UPDATE SET hits=hits+1 RETURNING hits`).bind(scope, key, window).first<number>('hits')
  if ((hits ?? 0) > max) {
    c.header('Retry-After', String(window + seconds - Math.floor(Date.now() / 1000)))
    throw new ApiError(429, 'rate_limited', 'Too many requests. Try again shortly.')
  }
}
export const errorResponse = (error: unknown, c: Ctx) => {
  if (error instanceof ApiError || error instanceof GitHubAutomationError) {
    if (error instanceof GitHubAutomationError && error.retryAfterSeconds) c.header('Retry-After',String(error.retryAfterSeconds))
    return c.json({ error: {code: error.code, message: error.message, requestId: c.get('requestId')} }, error.status as 400)
  }
  if (error instanceof HTTPException && error.status < 500) {
    return c.json({ error: {code:'http_error', message:error.message, requestId:c.get('requestId')} }, error.status as 400)
  }
  console.error(JSON.stringify({ level: 'error', requestId: c.get('requestId'), path: c.req.path, type: error instanceof Error ? error.name : 'unknown' }))
  return c.json({ error: {code:'internal_error', message:'The service could not complete this request.', requestId:c.get('requestId')} }, 500)
}
