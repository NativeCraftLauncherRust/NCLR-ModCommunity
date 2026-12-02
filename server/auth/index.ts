import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { z } from 'zod'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { config } from '../config.ts'
import { all, audit, id, json, now, one, parse, run, seconds, transaction, reindex } from '../database/index.ts'
import { body, digest, enabled, fail, requireSession, router, secret, throttle, type C, type Permission, type Session } from '../http.ts'
import { checkPassword, hashPassword } from './password.ts'

export const username = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9_-]{2,31}$/)
export const password = z.string().min(12).max(256)
const label = z.string().trim().min(1).max(80).default('NCLR')
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const authCookie = config.secure ? '__Host-nclr' : 'nclr_local'
const options = { httpOnly: true, secure: config.secure, sameSite: 'Lax' as const, path: '/' }
const day = 86400
type LoginUser = { id: string; password: string | null; disabled: number }
const roles = (user: string) => all<{ role: Permission }>('SELECT role FROM roles WHERE user_id=?', user).map(r => r.role)
export const auth = router()
export function identify(c: C) {
  const authorization = c.req.header('authorization')
  const kind = authorization !== undefined ? 'app' : 'web'
  const value = authorization !== undefined ? authorization.match(/^Bearer ([a-zA-Z0-9_-]{43})$/)?.[1] : getCookie(c, authCookie)
  if (!value || !token.safeParse(value).success) return
  const session = one<Session>(`SELECT s.id,s.user_id,s.kind,s.csrf FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.access_hash=? AND s.kind=? AND s.access_expires>? AND s.expires>? AND u.disabled=0`, digest(value), kind, seconds(), seconds())
  if (session) c.set('session', { ...session, roles: roles(session.user_id) })
}
export function sameOrigin(c: C) {
  if (c.req.header('sec-fetch-site') === 'cross-site') fail(403, 'origin_mismatch', 'Cross-site requests are blocked.')
  const origin = c.req.header('origin')
  if (origin && origin !== config.origin) fail(403, 'origin_mismatch', 'The request origin is invalid.')
  const session = c.get('session')
  if (session?.kind === 'web' && (origin !== config.origin || c.req.header('x-csrf-token') !== session.csrf))
    fail(403, 'csrf_failed', 'Refresh the page and try again.')
}
function startSession(c: C, user: string, kind: 'app' | 'web', device: string) {
  const access = secret()
  const refresh = kind === 'app' ? secret() : null
  const csrf = kind === 'web' ? secret() : null
  const duration = kind === 'app' ? 900 : 14 * day
  const sessionId = id()
  run('INSERT INTO sessions(id,user_id,kind,access_hash,refresh_hash,csrf,access_expires,expires,label) VALUES(?,?,?,?,?,?,?,?,?)',
    sessionId,user,kind,digest(access),refresh ? digest(refresh) : null,csrf,seconds()+duration,seconds()+(kind === 'app' ? 60*day : duration),device)
  if (kind === 'web') {
    setCookie(c, authCookie, access, { ...options, maxAge: duration })
    return { csrf, user: profile(user), sessionId }
  }
  return { accessToken: access, refreshToken: refresh, expiresIn: duration, user: profile(user), sessionId }
}
export function profile(user: string) {
  const account = one('SELECT id,username,display_name AS displayName,bio,avatar,private,email,email_verified AS emailVerified,password IS NOT NULL AS passwordConfigured,preferences,created_at AS createdAt FROM users WHERE id=?', user)
  return account && { ...account, preferences: parse(account.preferences), roles: roles(user),
    githubBound: !!one("SELECT 1 FROM identities WHERE user_id=? AND provider='github'", user) }
}
export function recovery(user: string) {
  const codes = Array.from({ length: 8 }, () => secret(18))
  run('DELETE FROM recovery_codes WHERE user_id=?', user)
  for (const code of codes) run('INSERT INTO recovery_codes VALUES(?,?)', digest(code), user)
  return codes
}
async function captcha(response?: string) {
  if (!config.turnstile) return
  if (!response) fail(422, 'captcha_required', 'Complete the verification challenge.')
  try {
    const result = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method:'POST',
      body: new URLSearchParams({ secret: config.turnstile.secret, response }), signal: AbortSignal.timeout(4500), redirect: 'error' })
    const output = await result.json() as { success?: boolean; hostname?: string }
    if (output.success && output.hostname === new URL(config.origin).hostname) return
  } catch { fail(503, 'captcha_unavailable', 'Verification is temporarily unavailable.') }
  fail(422, 'captcha_failed', 'Verification failed. Try again.')
}
auth.get('/session', c => {
  const s = c.get('session')
  return c.json(s ? { user: profile(s.user_id), csrf: s.csrf, sessionId: s.id } : { user: null, csrf: null })
})
auth.post('/register', async c => {
  enabled('registration')
  throttle('register', c.get('ip'), 12, 3600)
  const value = await body(c, z.object({ username, password, captcha: z.string().max(2048).optional() }))
  await captcha(value.captcha)
  const hash = await hashPassword(value.password)
  const user = id()
  const result = transaction(() => {
    if (!run('INSERT INTO users(id,username,display_name,password) VALUES(?,?,?,?) ON CONFLICT(username) DO NOTHING', user,value.username,value.username,hash))
      fail(409, 'username_taken', 'This username is unavailable.')
    return { ...startSession(c,user,'web','Browser'), recoveryCodes: recovery(user) }
  })
  return c.json(result, 201)
})
auth.post('/login', async c => {
  throttle('login-ip',c.get('ip'),60,600)
  const value = await body(c,z.object({ username,password:z.string().max(256),kind:z.enum(['app','web']).default('web'),label }))
  throttle('login-account',value.username,12,600)
  const user = one<LoginUser>('SELECT id,password,disabled FROM users WHERE username=?',value.username)
  if (!await checkPassword(value.password,user?.password) || !user || user.disabled)
    fail(401,'invalid_credentials','Username or password is invalid.')
  if (!one('SELECT 1 FROM users WHERE id=? AND password=? AND disabled=0',user.id,user.password))
    fail(401,'invalid_credentials','Username or password is invalid.')
  return c.json(startSession(c,user.id,value.kind,value.kind === 'app' ? value.label : 'Browser'))
})
auth.post('/refresh', async c => {
  const { refreshToken } = await body(c,z.object({ refreshToken: token }))
  const hash = digest(refreshToken)
  const result = transaction(() => {
    const old = one<{session_id:string}>('SELECT session_id FROM refresh_history WHERE hash=?', hash)
    if (old) {
      run('DELETE FROM sessions WHERE id=?',old.session_id)
      return null
    }
    const row = one<{id:string}>('SELECT s.id FROM sessions s JOIN users u ON u.id=s.user_id WHERE refresh_hash=? AND kind=\'app\' AND expires>? AND u.disabled=0',hash,seconds())
    if (!row) return null
    const accessToken = secret(), nextRefresh = secret()
    run('INSERT INTO refresh_history VALUES(?,?)',hash,row.id)
    run('UPDATE sessions SET refresh_hash=?,access_hash=?,access_expires=? WHERE id=?',digest(nextRefresh),digest(accessToken),seconds()+900,row.id)
    return { accessToken, refreshToken: nextRefresh, expiresIn: 900 }
  })
  return c.json(result ?? fail(401,'invalid_refresh','Sign in again.'))
})
auth.post('/logout', c => {
  const session = c.get('session')
  if (session) run('DELETE FROM sessions WHERE id=?',session.id)
  deleteCookie(c,authCookie,options)
  return c.body(null,204)
})
auth.get('/sessions', c => c.json({ items: all('SELECT id,kind,label,created_at AS createdAt,expires FROM sessions WHERE user_id=? AND expires>? ORDER BY created_at DESC',requireSession(c).user_id,seconds()) }))
auth.delete('/sessions/:id', c => {
  const s = requireSession(c)
  run('DELETE FROM sessions WHERE user_id=? AND id=?',s.user_id,c.req.param('id'))
  return c.body(null,204)
})
auth.delete('/sessions', c => {
  const s = requireSession(c)
  run('DELETE FROM sessions WHERE user_id=? AND id<>?',s.user_id,s.id)
  return c.body(null,204)
})
auth.patch('/password', async c => {
  const s = requireSession(c)
  const input = await body(c,z.object({ current:z.string().max(256).default(''),password }))
  throttle('password',s.user_id,8,3600)
  const row = one<LoginUser>('SELECT id,password,disabled FROM users WHERE id=?',s.user_id)
  if (!row?.password) {
    const fresh = row && s.kind==='web' && one(`SELECT 1 FROM sessions s JOIN identities i ON i.user_id=s.user_id
      WHERE s.id=? AND i.provider='github' AND unixepoch(s.created_at)>?`,s.id,seconds()-300)
    if (!fresh) fail(401,'oauth_reauthentication_required','Sign in with GitHub again before creating a password.')
  } else if (!await checkPassword(input.current,row.password)) fail(401,'invalid_credentials','Current password is invalid.')
  const next = await hashPassword(input.password)
  transaction(() => {
    if (!run('UPDATE users SET password=? WHERE id=? AND password IS ? AND disabled=0',next,s.user_id,row?.password ?? null)) fail(409,'account_changed','Account credentials changed.')
    run('DELETE FROM sessions WHERE user_id=? AND id<>?',s.user_id,s.id)
    audit(s.user_id,'account.password',s.user_id)
  })
  return c.body(null,204)
})
auth.post('/recover', async c => {
  const input = await body(c,z.object({ username,password,code:z.string().regex(/^[A-Za-z0-9_-]{24}$/) }))
  throttle('recovery',c.get('ip'),10,3600)
  const row = one<LoginUser>('SELECT id,password,disabled FROM users WHERE username=?',input.username)
  if (!row || row.disabled || !one('SELECT 1 FROM recovery_codes WHERE hash=? AND user_id=?',digest(input.code),row.id))
    fail(401,'invalid_recovery','The recovery code is invalid.')
  const next = await hashPassword(input.password)
  transaction(() => {
    if (!run('DELETE FROM recovery_codes WHERE hash=? AND user_id=?',digest(input.code),row.id) ||
        !run('UPDATE users SET password=? WHERE id=? AND disabled=0',next,row.id))
      fail(401,'invalid_recovery','The recovery code is invalid.')
    run('DELETE FROM sessions WHERE user_id=?',row.id)
    audit(row.id,'account.recovered',row.id)
  })
  return c.body(null,204)
})
auth.post('/recovery-codes', async c => {
  const s = requireSession(c)
  const input = await body(c,z.object({ password:z.string().max(256) }))
  throttle('recovery-reset',s.user_id,6,3600)
  const user = one<LoginUser>('SELECT id,password,disabled FROM users WHERE id=?',s.user_id)
  if (!await checkPassword(input.password,user?.password)) fail(401,'invalid_credentials','Current password is invalid.')
  return c.json({ recoveryCodes: transaction(() => recovery(s.user_id)) })
})
auth.post('/email', async c => {
  const s = requireSession(c)
  const mailer = config.mailer
  if (!mailer) fail(503,'email_unavailable','Email delivery is not configured. Use a recovery code for account recovery.')
  const input = await body(c,z.object({ email:z.email().max(254) }))
  throttle('verify-email',s.user_id,4,3600)
  const email = input.email.toLowerCase()
  const code = secret()
  const hash = digest(code)
  run('INSERT INTO auth_challenges VALUES(?,?,?,?)', hash,'email',json({ email,user:s.user_id }),seconds()+1800)
  try {
    await new Promise<void>((resolve,reject) => {
      const child = execFile(mailer.command,['-t','-oi'],{ timeout:9000, env:{ PATH:process.env.PATH, HOME:process.env.HOME } },
        error => error ? reject(error) : resolve())
      child.stdin?.on('error',reject)
      child.stdin?.end('From: '+mailer.from+'\r\nTo: '+email+'\r\nSubject: NCLR Mods email verification\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nVerification code (expires in 30 minutes):\r\n'+code+'\r\n')
    })
  } catch {
    run('DELETE FROM auth_challenges WHERE hash=?',hash)
    fail(503,'email_delivery_failed','Email delivery failed.')
  }
  return c.json({ accepted: true },202)
})
auth.post('/email/verify', async c => {
  const s = requireSession(c)
  const { code } = await body(c,z.object({ code:token }))
  transaction(() => {
    const row = one<{data:string}>("SELECT data FROM auth_challenges WHERE hash=? AND kind='email' AND expires>?",digest(code),seconds())
    const value = row && parse<{email:string;user:string}>(row.data)
    if (!value || value.user !== s.user_id) fail(422,'invalid_code','The verification code is invalid.')
    if (one('SELECT 1 FROM users WHERE email=? AND id<>?',value.email,s.user_id)) fail(409,'email_taken','This email is unavailable.')
    run('UPDATE users SET email=?,email_verified=1 WHERE id=?',value.email,s.user_id)
    run('DELETE FROM auth_challenges WHERE hash=?',digest(code))
    audit(s.user_id,'account.email_verified',s.user_id)
  })
  return c.body(null,204)
})
auth.patch('/profile', async c => {
  const s = requireSession(c)
  const x = await body(c,z.object({ displayName:z.string().trim().min(1).max(80), bio:z.string().max(1000),
    private:z.boolean(),avatar:z.string().regex(/^[a-f0-9]{64}$/).nullable(), preferences:z.record(z.string().max(50),z.boolean()) }))
  if (x.avatar && !one('SELECT 1 FROM media_owners WHERE hash=? AND user_id=?',x.avatar,s.user_id)) fail(422,'invalid_media','This image is unavailable.')
  transaction(() => {
    run('UPDATE users SET display_name=?,bio=?,private=?,avatar=?,preferences=? WHERE id=?',x.displayName,x.bio,+x.private,x.avatar,json(x.preferences),s.user_id)
    for (const p of all<{id:string}>('SELECT id FROM projects WHERE owner_id=?',s.user_id)) reindex(p.id)
  })
  return c.json({ user: profile(s.user_id) })
})
auth.post('/close-account', async c => {
  const s = requireSession(c)
  const x = await body(c,z.object({ action:z.enum(['disable','request-deletion']), confirm:z.literal(true) }))
  transaction(() => {
    if (s.roles.includes('superadmin')) fail(409,'protected_account','Transfer super administrator responsibilities first.')
    run('UPDATE users SET disabled=1,deletion_requested=? WHERE id=?', x.action === 'request-deletion' ? now() : null,s.user_id)
    run('DELETE FROM sessions WHERE user_id=?',s.user_id)
    audit(s.user_id,'account.'+x.action,s.user_id)
  })
  deleteCookie(c,authCookie,options)
  return c.body(null,204)
})

type OAuthFlow = { verifier:string; browser:string | null; link:string | null; sessionId:string | null; returnPath:string; challenge:string | null }
const challenge = (value: string) => createHash('sha256').update(value).digest('base64url')
const oauthCallback = config.origin + '/api/auth/github/callback'
// eslint-disable-next-line no-control-regex -- Reject control characters before using this value.
const returnPath = (value: string | undefined) => value && /^\/mods\/(?![/\\])[^\x00-\x20\\]*$/.test(value) ? value : '/mods/'
function beginOAuth(c: C, flow: OAuthFlow) {
  if (!config.github) fail(503,'oauth_unavailable','GitHub sign-in is not configured.')
  const state = secret()
  run('INSERT INTO auth_challenges VALUES(?,?,?,?)',digest(state),'oauth',json(flow),seconds()+600)
  const query = new URLSearchParams({client_id:config.github.id,redirect_uri:oauthCallback,state,
    code_challenge:challenge(flow.verifier),code_challenge_method:'S256'})
  return 'https://github.com/login/oauth/authorize?' + query
}
auth.get('/github/start', c => {
  throttle('github-start',c.get('ip'),30,600)
  const browser = secret()
  const url = beginOAuth(c,{ verifier:secret(),browser:digest(browser),link:null,sessionId:null,returnPath:returnPath(c.req.query('return')),challenge:null })
  setCookie(c,'nclr_oauth',browser,{ ...options,maxAge:600 })
  return c.redirect(url)
})
auth.post('/github/link', c => {
  const s = requireSession(c)
  if (s.kind !== 'web') fail(422,'browser_required','Open account settings in the browser to link GitHub.')
  const browser = secret()
  const url = beginOAuth(c,{ verifier:secret(), browser:digest(browser), link:s.user_id, sessionId:s.id, returnPath:'/mods/settings',challenge:null })
  setCookie(c,'nclr_oauth',browser,{ ...options,maxAge:600 })
  return c.json({ url })
})
auth.post('/github/app', async c => {
  throttle('github-app',c.get('ip'),30,600)
  const { challenge } = await body(c,z.object({ challenge: token }))
  return c.json({ url:beginOAuth(c,{ verifier:secret(), browser:null,link:null,sessionId:null,returnPath:'/mods/',challenge }) })
})
auth.get('/github/callback', async c => {
  if (!config.github) fail(503,'oauth_unavailable','GitHub sign-in is not configured.')
  const state = c.req.query('state'), code = c.req.query('code')
  if (!state || !code || code.length > 512 || !token.safeParse(state).success) fail(400,'oauth_invalid','The GitHub authorization could not be validated.')
  const flow = transaction(() => {
    const row = one<{data:string}>("SELECT data FROM auth_challenges WHERE hash=? AND kind='oauth' AND expires>?",digest(state),seconds())
    if (!row) fail(400,'oauth_invalid','The GitHub authorization has expired.')
    const data = parse<OAuthFlow>(row.data)
    if (data.browser && data.browser !== digest(getCookie(c,'nclr_oauth') ?? '')) fail(400,'oauth_invalid','The GitHub authorization does not belong to this browser.')
    if (data.link && (data.link !== c.get('session')?.user_id || data.sessionId !== c.get('session')?.id))
      fail(403,'oauth_invalid','Sign in to the original account before linking.')
    run('DELETE FROM auth_challenges WHERE hash=?',digest(state))
    return data
  })
  let account: { id:number; login:string }
  try {
    const result = await fetch('https://github.com/login/oauth/access_token',{ method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
      headers:{ Accept:'application/json' },body:new URLSearchParams({ client_id:config.github.id,client_secret:config.github.secret,code,redirect_uri:oauthCallback,code_verifier:flow.verifier }) })
    const credential = z.object({access_token:z.string().min(1).max(4096)}).parse(await result.json())
    const response = await fetch('https://api.github.com/user',{ headers:{Authorization:'Bearer '+credential.access_token,Accept:'application/vnd.github+json','User-Agent':'NCLR-Mods'},redirect:'error',signal:AbortSignal.timeout(8000) })
    account = z.object({id:z.number().int().positive(),login:z.string().regex(/^[a-z0-9-]{1,39}$/i)}).parse(await response.json())
  } catch { fail(502,'oauth_provider','GitHub sign-in could not be completed.') }
  const user = transaction(() => {
    const subject = String(account.id)
    const identity = one<{user_id:string}>("SELECT user_id FROM identities WHERE provider='github' AND subject=?",subject)
    if (flow.link) {
      if (!one('SELECT 1 FROM sessions s JOIN users u ON s.user_id=u.id WHERE s.id=? AND s.user_id=? AND s.expires>? AND u.disabled=0',flow.sessionId,flow.link,seconds()))
        fail(403,'oauth_invalid','Sign in to the original account before linking.')
      if (identity && identity.user_id !== flow.link) fail(409,'identity_bound','This GitHub identity is already linked.')
      if (!identity && !run("INSERT INTO identities VALUES('github',?,?) ON CONFLICT DO NOTHING",subject,flow.link)) fail(409,'identity_bound','This account already has a GitHub identity.')
      audit(flow.link,'account.github_link',flow.link)
      return flow.link
    }
    if (identity) return identity.user_id
    enabled('registration')
    const name = account.login.toLowerCase().slice(0,22) + '-' + secret(5).toLowerCase()
    const user = id()
    run('INSERT INTO users(id,username,display_name) VALUES(?,?,?)',user,name,account.login)
    run("INSERT INTO identities VALUES('github',?,?)",subject,user)
    return user
  })
  if (!one('SELECT 1 FROM users WHERE id=? AND disabled=0',user)) fail(403,'account_disabled','This account is disabled.')
  deleteCookie(c,'nclr_oauth',options)
  if (flow.challenge) {
    const exchange = secret()
    run('INSERT INTO auth_challenges VALUES(?,?,?,?)',digest(exchange),'oauth-app',json({ user,challenge:flow.challenge }),seconds()+90)
    return c.redirect('nclr://mods-auth/callback?code='+exchange)
  }
  if (!flow.link) startSession(c,user,'web','Browser')
  return c.redirect(flow.returnPath)
})
auth.post('/github/exchange', async c => {
  const x = await body(c,z.object({ code:token, verifier:z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),label }))
  return transaction(() => {
    const row = one<{data:string}>("SELECT data FROM auth_challenges WHERE hash=? AND kind='oauth-app' AND expires>?",digest(x.code),seconds())
    const value = row && parse<{user:string;challenge:string}>(row.data)
    if (!value || value.challenge !== challenge(x.verifier) || !one('SELECT 1 FROM users WHERE id=? AND disabled=0',value.user))
      fail(401,'oauth_invalid','The authorization code is invalid.')
    run('DELETE FROM auth_challenges WHERE hash=?',digest(x.code))
    return c.json(startSession(c,value.user,'app',x.label))
  })
})
