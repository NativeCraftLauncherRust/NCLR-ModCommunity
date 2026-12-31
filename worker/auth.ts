import { fetchNoRedirect } from './fetch-no-redirect'
import { getCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'
import { ApiError, type Actor, type Ctx, body, hmac, ok, rate, requireActor, router, safeEqual, secretToken, url64 } from './context'

const sessionCookie = '__Host-nclr_session'
const stateCookie = '__Host-nclr_oauth'
const cookie = { path: '/', secure: true, httpOnly: true, sameSite: 'Lax' as const }
const stateSeconds = 600
const sessionSeconds = 60 * 60 * 24 * 14
const origin = (c: Ctx) => new URL(c.env.PUBLIC_SITE_URL).origin
const callbackUrl = (c: Ctx) => origin(c) + '/api/auth/github/callback'
export const oauthEnabled = (c: Ctx) => Boolean(c.env.GITHUB_OAUTH_CLIENT_ID && c.env.GITHUB_OAUTH_CLIENT_SECRET && (c.env.SESSION_SECRET?.length ?? 0) >= 32)

export function returnPath(value: string | undefined) {
  if (!value || value.length > 1024 || !value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(value)) return '/' // eslint-disable-line no-control-regex
  const base = 'https://station.invalid'
  const checked = new URL(value, base)
  if (checked.origin !== base || /^(?:\/api(?:\/|$)|\/login(?:\/|$))/.test(checked.pathname) || /^\/%(?:2f|5c)/i.test(checked.pathname)) return '/'
  return checked.pathname + checked.search + checked.hash
}

export async function session(c: Ctx): Promise<Actor | null> {
  const bearer = getCookie(c, sessionCookie)
  const secret = c.env.SESSION_SECRET
  if (!secret || !bearer || !/^[A-Za-z0-9_-]{43}$/.test(bearer)) return null
  const sessionHash = await hmac(secret, 'session:' + bearer)
  const row = await c.env.DB.prepare(`SELECT u.id,u.username,u.display_name AS displayName,u.avatar_url AS avatarUrl,u.bio,s.csrf AS csrfToken,i.provider_id AS githubId,
    coalesce((SELECT json_group_array(role) FROM user_roles r WHERE r.user_id=u.id AND r.role<>'superadmin'),'[]') AS roles
    FROM sessions s JOIN users u ON u.id=s.user_id JOIN user_identities i ON i.user_id=u.id AND i.provider='github'
    WHERE s.token_hash=? AND s.expires_at>unixepoch() AND u.disabled=0`).bind(sessionHash).first<Omit<Actor, 'roles' | 'sessionHash'> & {roles: string}>()
  if (!row) return null
  const roles: string[] = JSON.parse(row.roles)
  if (c.env.ADMIN_GITHUB_USER_IDS?.split(',').some(id => id.trim() === row.githubId)) roles.push('superadmin')
  return { ...row, roles, sessionHash }
}
export function publicActor(actor: Actor) {
  const {id,username,displayName,avatarUrl,bio,roles,csrfToken} = actor
  return {id,username,displayName,avatarUrl,bio,roles,csrfToken}
}
export function validateCsrf(c: Ctx) {
  const actor = requireActor(c)
  if (c.req.header('origin') !== new URL(c.req.url).origin || !safeEqual(actor.csrfToken, c.req.header('x-csrf-token') ?? '')) {
    throw new ApiError(403, 'csrf', 'This request failed the origin or session security check.')
  }
  return actor
}
export async function challenge(c: Ctx, token?: string, action?: string) {
  const {TURNSTILE_SITE_KEY, TURNSTILE_SECRET_KEY} = c.env
  if (!TURNSTILE_SITE_KEY && !TURNSTILE_SECRET_KEY) return
  if (!TURNSTILE_SECRET_KEY || !TURNSTILE_SITE_KEY) throw new ApiError(503, 'challenge_unavailable', 'Bot protection is temporarily unavailable.')
  if (!token) throw new ApiError(400, 'challenge_required', 'Complete the bot protection check.')
  const params = new URLSearchParams({secret: TURNSTILE_SECRET_KEY, response: token})
  const ip = c.req.header('cf-connecting-ip')
  if (ip) params.set('remoteip', ip)
  const response = await fetchNoRedirect('https://challenges.cloudflare.com/turnstile/v0/siteverify', {method: 'POST', body: params, signal: AbortSignal.timeout(4000)})
  const result = await response.json<{success: boolean; hostname: string; action?: string}>()
  if (!response.ok || !result.success || result.hostname !== new URL(c.req.url).hostname || (action && result.action !== action)) {
    throw new ApiError(400, 'challenge_failed', 'Bot protection could not validate this request.')
  }
}

const profileSchema = z.object({
  id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  login: z.string().min(1).max(39),
  name: z.string().max(160).nullish(),
  avatar_url: z.string().url().refine(value => new URL(value).origin === 'https://avatars.githubusercontent.com').nullish()
})
const githubApiHeaders = {Accept: 'application/vnd.github+json', 'User-Agent': 'NCLR-Mod-Community', 'X-GitHub-Api-Version': '2022-11-28'}

// Only log a fixed stage and error class. Never log OAuth URLs, code, state,
// response bodies, credentials or access tokens.
async function oauthStage<T>(c: Ctx, stage: string, operation: () => Promise<T>): Promise<T> {
  try { return await operation() }
  catch (error) {
    if (error instanceof ApiError) throw error
    console.error(JSON.stringify({component:'oauth', stage, requestId:c.get('requestId'),
      type:error instanceof Error ? error.name : 'unknown'}))
    const upstream = stage === 'token_exchange' || stage === 'profile_fetch'
    throw new ApiError(upstream ? 502 : 503, 'oauth_' + stage,
      upstream ? 'GitHub sign-in could not be completed. Start sign-in again.' : 'Sign-in storage is temporarily unavailable. Start sign-in again.')
  }
}

export const auth = router()
auth.use('*', async (c, next) => { c.header('Cache-Control','no-store'); await next() })
auth.get('/github/start', async c => {
  if (!oauthEnabled(c)) throw new ApiError(503, 'oauth_unavailable', 'GitHub sign-in is not configured.')
  if (new URL(c.req.url).origin !== origin(c)) return c.redirect(origin(c) + c.req.path + new URL(c.req.url).search, 302)
  await rate(c, 'oauth-start', 10, 300)
  const state = secretToken()
  const verifier = secretToken()
  const stateHash = await hmac(c.env.SESSION_SECRET!, 'state:' + state)
  const encoded = new TextEncoder().encode(verifier)
  const codeChallenge = url64(new Uint8Array(await crypto.subtle.digest('SHA-256', encoded)))
  await c.env.DB.prepare('INSERT INTO oauth_flows(state_hash,verifier,return_path,expires_at) VALUES(?,?,?,unixepoch()+?)')
    .bind(stateHash, verifier, returnPath(c.req.query('returnTo')), stateSeconds).run()
  setCookie(c, stateCookie, state, { ...cookie, maxAge: stateSeconds })
  const authorize = new URL('https://github.com/login/oauth/authorize')
  authorize.search = new URLSearchParams({
    client_id: c.env.GITHUB_OAUTH_CLIENT_ID!, redirect_uri: callbackUrl(c), state, code_challenge: codeChallenge, code_challenge_method: 'S256'
  }).toString()
  return c.redirect(authorize.toString())
})
auth.get('/github/callback', async c => {
  if (!oauthEnabled(c) || new URL(c.req.url).origin !== origin(c)) throw new ApiError(503, 'oauth_unavailable', 'GitHub sign-in is not configured here.')
  await rate(c, 'oauth-callback', 20, 300)
  const state = c.req.query('state') ?? ''
  const code = c.req.query('code') ?? ''
  const received = getCookie(c, stateCookie) ?? ''
  setCookie(c, stateCookie, '', { ...cookie, maxAge: 0 })
  if (!/^[A-Za-z0-9_-]{43}$/.test(state) || !safeEqual(state, received)) throw new ApiError(400, 'oauth_state', 'The sign-in state has expired. Start sign-in again.')
  const hash = await hmac(c.env.SESSION_SECRET!, 'state:' + state)
  const flow = await oauthStage(c, 'state_consume', () => c.env.DB.prepare('DELETE FROM oauth_flows WHERE state_hash=? AND expires_at>unixepoch() RETURNING verifier,return_path')
    .bind(hash).first<{verifier: string; return_path: string}>())
  if (!flow) throw new ApiError(400, 'oauth_state', 'The sign-in state has expired. Start sign-in again.')
  if (c.req.query('error') || !/^[A-Za-z0-9_-]{1,256}$/.test(code)) return c.redirect('/login?error=github_denied', 303)
  const token = await oauthStage(c, 'token_exchange', async () => {
    const tokenResponse = await fetchNoRedirect('https://github.com/login/oauth/access_token', {
    method:'POST', headers: {Accept:'application/json','User-Agent':'NCLR-Mod-Community','Content-Type':'application/x-www-form-urlencoded'}, signal:AbortSignal.timeout(15000),
    body: new URLSearchParams({client_id:c.env.GITHUB_OAUTH_CLIENT_ID!,client_secret:c.env.GITHUB_OAUTH_CLIENT_SECRET!,code,
      redirect_uri:callbackUrl(c),code_verifier:flow.verifier})
  })
    const token = z.object({access_token:z.string().min(12).max(4096),token_type:z.string().toLowerCase().refine(t=>t==='bearer')}).safeParse(await tokenResponse.json())
    if (!tokenResponse.ok || !token.success) throw new ApiError(502,'oauth_exchange','GitHub could not verify this sign-in.')
    return token.data
  })
  const profile = await oauthStage(c, 'profile_fetch', async () => {
    const profileResponse = await fetchNoRedirect('https://api.github.com/user', {
    headers:{...githubApiHeaders,Authorization:'Bearer '+token.access_token},signal:AbortSignal.timeout(15000)
  })
    const profile = profileSchema.safeParse(await profileResponse.json())
    if (!profileResponse.ok || !profile.success) throw new ApiError(502,'oauth_identity','GitHub could not provide the account identity.')
    return profile.data
  })
  const githubId = String(profile.id)
  const ownerId = 'gh-' + githubId
  const database = c.env.DB
  // Clear a former account's stale URL name before assigning a renamed GitHub account.
  await oauthStage(c, 'user_write', () => database.batch([
    database.prepare('UPDATE users SET username=?||id WHERE username=? COLLATE NOCASE AND id<>?')
      .bind('former-',profile.login,ownerId),
    database.prepare(`INSERT INTO users(id,username,display_name,avatar_url) VALUES(?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET username=excluded.username,avatar_url=excluded.avatar_url`)
      .bind(ownerId,profile.login,profile.name || profile.login,profile.avatar_url ?? null),
    database.prepare("INSERT OR IGNORE INTO user_identities(provider,provider_id,user_id) VALUES('github',?,?)").bind(githubId,ownerId)
  ]))
  const user = await oauthStage(c, 'user_read', () => database.prepare('SELECT disabled FROM users WHERE id=?').bind(ownerId).first<{disabled: number}>())
  if (!user || user.disabled) throw new ApiError(403,'account_disabled','This account cannot sign in to NCLR Mods.')
  const previous = await oauthStage(c, 'session_read', () => session(c))
  const bearer = secretToken()
  const bearerHash = await hmac(c.env.SESSION_SECRET!,'session:'+bearer)
  await oauthStage(c, 'session_write', async () => {
    const statements = [database.prepare('INSERT INTO sessions(token_hash,user_id,csrf,expires_at) VALUES(?,?,?,unixepoch()+?)')
      .bind(bearerHash,ownerId,secretToken(),sessionSeconds)]
    if (previous) statements.unshift(database.prepare('DELETE FROM sessions WHERE token_hash=?').bind(previous.sessionHash))
    await database.batch(statements)
  })
  setCookie(c,sessionCookie,bearer,{...cookie,maxAge:sessionSeconds})
  return c.redirect(returnPath(flow.return_path),303)
})
auth.post('/logout', async c => {
  const actor = validateCsrf(c)
  await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(actor.sessionHash).run()
  setCookie(c,sessionCookie,'',{...cookie,maxAge:0})
  return ok(c,{ signedOut: true })
})

const profileUpdate = z.object({displayName:z.string().trim().min(1).max(80).optional(),bio:z.string().max(800).optional()}).strict()
export const me = router()
me.get('/', c => {const actor = c.get('actor'); return ok(c,actor ? publicActor(actor) : null)})
me.patch('/', async c => {
  const actor = requireActor(c)
  const input = await body(c,profileUpdate)
  const displayName = input.displayName ?? actor.displayName
  const bio = input.bio ?? actor.bio
  await c.env.DB.prepare('UPDATE users SET display_name=?,bio=? WHERE id=?').bind(displayName,bio,actor.id).run()
  return ok(c,publicActor({...actor,displayName,bio}))
})
