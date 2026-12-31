import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'

export const root = fileURLToPath(new URL('..', import.meta.url))
export const maxPackageBytes = 512 * 1024 ** 2
const env = process.env
const production = env.NODE_ENV === 'production'
const bool = (name: string, fallback = false) => env[name] === undefined ? fallback : z.enum(['0','1']).parse(env[name]) === '1'
const number = (name: string, fallback: number, max = Number.MAX_SAFE_INTEGER) =>
  z.coerce.number().int().min(1).max(max).parse(env[name] ?? fallback)
const origin = new URL(env.PUBLIC_ORIGIN ?? 'http://localhost:8080')
if (origin.href !== origin.origin + '/' || !['https:', 'http:'].includes(origin.protocol) ||
    (production && origin.protocol !== 'https:') ||
    (origin.protocol === 'http:' && !['localhost','127.0.0.1','[::1]'].includes(origin.hostname))) {
  throw new Error('PUBLIC_ORIGIN must be an HTTPS origin or a loopback development origin.')
}
const registryDir = resolve(env.REGISTRY_SOURCE ?? resolve(root, '../NCLR-ModRegistry'))
const python = resolve(registryDir, '.venv/bin/python')
const hostname = env.BIND_HOST ?? '127.0.0.1'
if (!['127.0.0.1','::1'].includes(hostname)) throw new Error('The application binds to loopback. Use a reverse proxy.')
export const config = {
  production, origin: origin.origin, secure: origin.protocol === 'https:',
  hostname, port: number('PORT', 8080, 65535),
  data: resolve(env.DATA_DIR ?? resolve(root, '.v2-local')),
  website: resolve(env.WEBSITE_DIST ?? resolve(root, '../dist')),
  spa: resolve(env.COMMUNITY_DIST ?? resolve(root, 'apps/community/dist')),
  uploadMax: number('UPLOAD_MAX_BYTES', maxPackageBytes, maxPackageBytes),
  stageMax: number('STAGING_MAX_BYTES', 1024 ** 3),
  stageUser: number('STAGING_USER_BYTES', 512 * 1024 ** 2),
  objectsMax: number('OBJECTS_MAX_BYTES', 14 * 1024 ** 3),
  diskFree: number('DISK_RESERVE_BYTES', 5 * 1024 ** 3),
  mediaMax: number('MEDIA_MAX_BYTES', 256 * 1024 ** 2),
  objectGroup: env.OBJECTS_GROUP_GID ? number('OBJECTS_GROUP_GID', 1, 2147483647) : undefined,
  transferLog: env.NGINX_TRANSFER_LOG ? resolve(env.NGINX_TRANSFER_LOG) : undefined,
  accel: bool('NGINX_ACCEL', production), trustedProxy: bool('TRUST_LOCAL_PROXY', production),
  registryDir, scanner: process.env.REGISTRY_VALIDATOR ?? resolve(registryDir, 'tools/validator/target/debug/nclr-registry-validator'),
  python: env.PYTHON ?? (existsSync(python) ? python : 'python3'),
  registryFloor: env.REGISTRY_MIN_REVISION ? number('REGISTRY_MIN_REVISION',1) : 0,
  registryKey: env.REGISTRY_SIGNING_KEY_FILE ? resolve(env.REGISTRY_SIGNING_KEY_FILE) : undefined,
  github: env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET ? { id: env.GITHUB_CLIENT_ID, secret: env.GITHUB_CLIENT_SECRET } : undefined,
  mailer: env.MAIL_COMMAND && env.MAIL_FROM ? { command: resolve(env.MAIL_COMMAND), from: z.email().parse(env.MAIL_FROM) } : undefined,
  turnstile: env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET ? { siteKey: env.TURNSTILE_SITE_KEY, secret: env.TURNSTILE_SECRET } : undefined,
  operator: env.OPERATOR_NAME || undefined, contact: env.OPERATOR_CONTACT || undefined,
}
export const defaults = {
  registration: bool('ENABLE_REGISTRATION', !production), comments: bool('ENABLE_COMMENTS', !production),
  posts: bool('ENABLE_POSTS', !production), feedback: bool('ENABLE_FEEDBACK', !production), maintenance: false,
}
export type Feature = keyof typeof defaults
