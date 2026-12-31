import { readFileSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { auth, session } from '../worker/auth'
import { catalog } from '../worker/catalog'
import { errorResponse, hmac, router, type Env } from '../worker/context'
import { social } from '../worker/social'

function d1For(sqlite: DatabaseSync) {
  // Use real SQLite statements and transactional batches in environments without a Worker listener.
  function prepare(sql: string, values: SQLInputValue[] = []) {
    function execute() {
      const previous = Number(sqlite.prepare('SELECT total_changes() AS total').get()?.total)
      const results = sqlite.prepare(sql).all(...values)
      const changes = Number(sqlite.prepare('SELECT total_changes() AS total').get()?.total) - previous
      return {success: true, results, meta: {changes}}
    }
    return {
      bind: (...next: SQLInputValue[]) => prepare(sql, next),
      execute,
      all: async () => execute(),
      run: async () => execute(),
      first: async (key?: string) => {
        const row = execute().results[0]
        return key === undefined ? row ?? null : row?.[key] ?? null
      },
    }
  }
  return {
    prepare,
    batch: async (statements: ReturnType<typeof prepare>[]) => {
      sqlite.exec('BEGIN')
      try {
        const results = statements.map(statement => statement.execute())
        sqlite.exec('COMMIT')
        return results
      } catch (error) {
        sqlite.exec('ROLLBACK')
        throw error
      }
    },
  } as unknown as D1Database
}

const migration = readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8')
const stamp = '2026-12-01T00:00:00Z'
const site = 'https://mods.example.test'
const secret = 'social-integration-test-session-secret'
const identities = {
  alice: '731001', bob: '731002', reviewer: '731003', admin: '731004', owner: '731005', peer: '731006',
}
type User = keyof typeof identities
const idOf = (user: User) => 'gh-' + identities[user]
const tokens = Object.fromEntries(Object.keys(identities).map((user, index) => [user, String(index + 1).repeat(43)]))

function appFor() {
  const app = router()
  app.use('*', async (c, next) => {
    c.set('requestId', 'social-test')
    c.set('actor', await session(c))
    await next()
  })
  app.onError(errorResponse)
  app.route('/api/auth', auth)
  app.route('/api/v1', social)
  app.route('/api/v1', catalog)
  return app
}

let sqlite: DatabaseSync
let env: Env
const app = appFor()

type ApiPayload<T> = {data: T; pagination: {page: number; pageSize: number; total: number}; error: {code: string; requestId: string}}
type WithId = {id: string}
type Collection = WithId & {visibility: string; owner: {username: string}; projects: WithId[]; itemCount: number}
type Profile = {username: string; projects: WithId[]; collections: WithId[]}
type Comment = WithId & {createdAt: string; canDelete: boolean}
type Notice = WithId & {type: string; readAt: string | null}

async function call<T = unknown>(path: string, user?: User, method = 'GET', json?: object) {
  const headers = new Headers()
  if (user) headers.set('Cookie', '__Host-nclr_session=' + tokens[user])
  if (json) headers.set('Content-Type', 'application/json')
  const response = await app.request(`${site}/api/v1${path}`, {method, headers, body: json && JSON.stringify(json)}, env)
  return {status: response.status, headers: response.headers, ...(await response.json<ApiPayload<T>>())}
}

function seedProject(id: string, revision = 2, status = 'published', githubId = identities.alice, username = 'a-former-name') {
  const metadata = {id, internalId: id.replaceAll('-', '_'), type: 'mod', status, name: id, summary: id, description: 'Long content',
    authors: [{name: 'Fixture author', username, githubId}], maintainers: [], categories: [], tags: [], license: 'MIT', screenshots: [],
    createdAt: stamp, updatedAt: stamp}
  sqlite.prepare(`INSERT INTO registry_projects(revision,id,internal_id,data,project_type,status,name,search_text,license,created_at,updated_at)
    VALUES(?,?,?,?,'mod',?,?,?,'mit',?,?)`).run(revision, id, metadata.internalId, JSON.stringify(metadata), status, id, id, stamp, stamp)
  sqlite.prepare(`INSERT INTO project_versions (revision,project_id,version,file_id,data,api_version,channel,published_at)
    VALUES(?,?,'1.0.0',?,'{}','1.0','stable',?)`).run(revision, id, id + '-file', stamp)
}

function revoke(id: string, revision = 2, version = '') {
  sqlite.prepare('INSERT INTO registry_revocations(revision,project_id,version,reason,revoked_at) VALUES(?,?,?,?,?)')
    .run(revision, id, version, 'Test withdrawal', stamp)
}

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(migration)
  env = {DB: d1For(sqlite), PUBLIC_SITE_URL: site, SESSION_SECRET: secret, GITHUB_ORG: 'test', GITHUB_REGISTRY_REPO: 'registry',
    GITHUB_ASSETS_REPO: 'assets', REGISTRY_ROOT_URL: site + '/root.json', ADMIN_GITHUB_USER_IDS: identities.owner}
  for (const [user, githubId] of Object.entries(identities) as [User, string][]) {
    const id = idOf(user)
    sqlite.prepare('INSERT INTO users(id,username,display_name) VALUES(?,?,?)').run(id, user, user.toUpperCase())
    sqlite.prepare("INSERT INTO user_identities(provider,provider_id,user_id) VALUES('github',?,?)").run(githubId, id)
    sqlite.prepare("INSERT INTO sessions(token_hash,user_id,csrf,expires_at) VALUES(?,?,?,unixepoch()+3600)")
      .run(await hmac(secret, 'session:' + tokens[user]), id, 'fixture-csrf')
  }
  sqlite.prepare("INSERT INTO user_roles(user_id,role) VALUES(?,'reviewer'),(?,'admin'),(?,'admin'),(?,'superadmin')")
    .run(idOf('reviewer'), idOf('admin'), idOf('peer'), idOf('bob'))
  sqlite.exec("INSERT INTO registry_revisions(revision,root_hash) VALUES(1,'prior'),(2,'active'); UPDATE registry_sync_state SET active_revision=2")
  seedProject('published')
  seedProject('unlisted', 2, 'unlisted')
  seedProject('withdrawn')
  seedProject('version-revoked')
  seedProject('old-only', 1)
  seedProject('wrong-owner', 2, 'published', identities.bob, 'alice')
  revoke('withdrawn')
  revoke('version-revoked', 2, '1.0.0')
  revoke('published', 1)
})

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); sqlite.close() })

describe('social authorization and registry visibility', () => {
  it('checks the current actor on public interactions and protects private and staff lists', async () => {
    const writes = [
      ['POST', '/me/favorites'], ['DELETE', '/me/favorites/published'], ['POST', '/me/collections'],
      ['PATCH', '/collections/test'], ['DELETE', '/collections/test'], ['POST', '/collections/test/items'],
      ['DELETE', '/collections/test/items/published'], ['POST', '/users/alice/follow'], ['DELETE', '/users/alice/follow'],
      ['POST', '/mods/published/comments'], ['DELETE', '/comments/test'], ['POST', '/reports'],
      ['PATCH', '/me/notifications/test'], ['POST', '/me/notifications/read-all'], ['PATCH', '/admin/reports/test'],
      ['PATCH', '/admin/users/bob'], ['PATCH', '/admin/users/bob/roles'], ['POST', '/admin/featured'], ['DELETE', '/admin/featured/published'],
    ]
    for (const [method, path] of writes) {
      const response = await call(path, undefined, method)
      expect(response.status, `${method} ${path}`).toBe(401)
      expect(response.error).toMatchObject({code: 'login_required', requestId: 'social-test'})
    }
    for (const path of ['/me/favorites', '/me/collections', '/me/follows', '/me/notifications']) {
      expect((await call(path)).status, path).toBe(401)
    }
    for (const path of ['/admin/reports', '/admin/audit', '/admin/users', '/admin/featured']) {
      expect((await call(path, 'bob')).status, path).toBe(403)
    }
    expect((await call('/admin/reports', 'reviewer')).status).toBe(200)
    expect((await call('/admin/users', 'reviewer')).status).toBe(403)
    expect((await call('/mods/unlisted/comments')).status).toBe(200)
    expect((await call('/mods/withdrawn/comments')).status).toBe(404)
    expect((await call('/mods/old-only/comments')).status).toBe(404)
  })

  it('saves direct projects idempotently and only lists active favorites for the caller', async () => {
    for (const projectId of ['old-only', 'withdrawn']) {
      expect((await call('/me/favorites', 'alice', 'POST', {projectId})).status).toBe(404)
    }
    for (const projectId of ['published', 'published', 'unlisted']) {
      expect((await call('/me/favorites', 'alice', 'POST', {projectId})).data).toEqual({projectId, favorited: true})
    }
    const filtered = await call<WithId[]>('/me/favorites?projectId=unlisted', 'alice')
    expect(filtered.pagination).toEqual({page: 1, pageSize: 20, total: 1})
    expect(filtered.data[0]).toMatchObject({id: 'unlisted', authors: [{name: 'Fixture author', username: 'a-former-name'}]})
    expect(filtered.headers.get('Cache-Control')).toBe('private, no-store')
    expect(JSON.stringify(filtered.data)).not.toContain(identities.alice)
    expect((await call('/me/favorites', 'bob')).pagination.total).toBe(0)
    expect((await call('/me/favorites?pageSize=51', 'alice')).status).toBe(400)
    revoke('unlisted')
    expect((await call<WithId[]>('/me/favorites', 'alice')).data.map(row => row.id)).toEqual(['published'])
    expect((await call('/me/favorites/unlisted', 'alice', 'DELETE')).data).toMatchObject({favorited: false})
    expect(sqlite.prepare("SELECT 1 FROM favorites WHERE project_id='unlisted'").get()).toBeUndefined()
  })

  it('separates private collections, protects writes and hides unlisted and revoked projects from public lists', async () => {
    const privateCollection = await call<Collection>('/me/collections', 'alice', 'POST', {name: 'Private set'})
    const id = privateCollection.data.id
    expect(privateCollection.data.visibility).toBe('private')
    expect((await call(`/collections/${id}`)).status).toBe(404)
    expect((await call(`/collections/${id}`, 'bob', 'PATCH', {visibility: 'public'})).status).toBe(404)
    expect((await call(`/collections/${id}/items`, 'bob', 'POST', {projectId: 'published'})).status).toBe(404)
    expect((await call(`/collections/${id}`, 'alice')).data).toMatchObject({owner: {username: 'alice'}})
    expect((await call(`/collections/${id}`, 'alice', 'PATCH', {visibility: 'public'})).data).toMatchObject({visibility: 'public'})
    for (const projectId of ['published', 'unlisted', 'published']) {
      expect((await call(`/collections/${id}/items`, 'alice', 'POST', {projectId})).status).toBe(200)
    }
    expect((await call(`/collections/${id}/items`, 'alice', 'POST', {projectId: 'withdrawn'})).status).toBe(404)
    const guest = await call<Collection>(`/collections/${id}?pageSize=1`)
    expect(guest.pagination.total).toBe(1)
    expect(guest.data.projects.map(project => project.id)).toEqual(['published'])
    expect((await call(`/collections/${id}`, 'alice')).pagination.total).toBe(2)
    expect((await call<Collection[]>('/me/collections', 'alice')).data[0].itemCount).toBe(2)
    const user = await call<Profile>('/users/ALICE')
    expect(user.data.username).toBe('alice')
    expect(user.data.projects.map(project => project.id).sort()).toEqual(['published', 'version-revoked'])
    expect(user.data.collections.map(entry => entry.id)).toEqual([id])
    expect(Object.keys(user.data)).not.toContain('id')
    expect(JSON.stringify(user.data)).not.toContain(identities.alice)
    revoke('published')
    expect((await call(`/collections/${id}`)).pagination.total).toBe(0)
    expect((await call(`/collections/${id}/items/unlisted`, 'bob', 'DELETE')).status).toBe(404)
    expect((await call(`/collections/${id}`, 'alice', 'DELETE')).status).toBe(200)
    expect(sqlite.prepare('SELECT 1 FROM collection_items WHERE collection_id=?').get(id)).toBeUndefined()
  })

  it('keeps provider IDs out of avatar URLs, former aliases and audit payloads', async () => {
    sqlite.prepare('UPDATE users SET avatar_url=? WHERE id=?')
      .run(`https://avatars.githubusercontent.com/u/${identities.alice}?v=4`, idOf('alice'))
    const profile = await call('/users/alice')
    expect(profile.data).toMatchObject({avatarUrl: 'https://github.com/alice.png'})
    const former = 'former-' + idOf('alice')
    sqlite.prepare('UPDATE users SET username=? WHERE id=?').run(former, idOf('alice'))
    expect((await call('/users/' + former)).status).toBe(404)
    const posted = await call('/mods/published/comments', 'alice', 'POST', {body: 'After a username change'})
    expect(posted.data).toMatchObject({author: {username: null, displayName: 'ALICE', avatarUrl: null}})
    const comments = await call('/mods/published/comments')
    expect(JSON.stringify(comments.data)).not.toContain(identities.alice)
    const collection = await call('/me/collections', 'alice', 'POST', {name: 'My collection'})
    expect(collection.data).toMatchObject({owner: {name: 'ALICE'}})
    expect(JSON.stringify(collection.data)).not.toContain(identities.alice)
    sqlite.prepare('INSERT INTO audit_logs(id,actor_id,action,target_id,data) VALUES(?,?,?,?,?)')
      .run('private-audit', idOf('alice'), 'user.private', idOf('alice'), JSON.stringify({githubId: identities.alice, token: secret}))
    const audit = await call('/admin/audit?action=user.private', 'admin')
    expect(audit.data).toEqual([expect.objectContaining({targetId: null, actorUsername: null, data: {}})])
  })
})

describe('community interactions and moderation', () => {
  it('sends one follow notification and keeps the inbox private and bounded', async () => {
    expect((await call('/users/ALICE/follow', 'alice', 'POST')).status).toBe(400)
    expect((await call('/users/no-profile/follow', 'alice', 'POST')).status).toBe(404)
    await Promise.all([call('/users/bob/follow', 'alice', 'POST'), call('/users/BOB/follow', 'alice', 'POST')])
    expect((await call('/users/bob', 'alice')).data).toMatchObject({following: true, followerCount: 1})
    expect((await call('/me/follows', 'alice')).data).toEqual([{username: 'bob', displayName: 'BOB', avatarUrl: null}])
    const inbox = await call<Notice[]>('/me/notifications', 'bob')
    expect(inbox.pagination.total).toBe(1)
    expect(inbox.data[0]).toMatchObject({type: 'follow', read: false, url: '/users/alice'})
    const id = inbox.data[0].id
    expect((await call(`/me/notifications/${id}`, 'alice', 'PATCH', {read: true})).status).toBe(404)
    expect((await call<Notice>(`/me/notifications/${id}`, 'bob', 'PATCH', {read: true})).data.readAt).toBeTruthy()
    expect((await call('/me/notifications?unread=true', 'bob')).pagination.total).toBe(0)
    expect((await call(`/me/notifications/${id}`, 'bob', 'PATCH', {read: false})).data).toMatchObject({readAt: null})
    for (let index = 0; index < 50; index++) {
      sqlite.prepare("INSERT INTO notifications(id,user_id,type,data) VALUES(?,?,'fixture',?)").run('notice-' + index, idOf('bob'),
        JSON.stringify({title: 'Test', url: '/anything/../api/private', githubId: identities.bob, secret: secret}))
    }
    const notices = await call<Notice[]>('/me/notifications?pageSize=50', 'bob')
    expect(notices.data.find(item => item.type === 'fixture')).not.toHaveProperty('url')
    expect(JSON.stringify(notices.data)).not.toContain(secret)
    expect((await call('/me/notifications/read-all', 'bob', 'POST')).data).toEqual({updated: 50, hasMore: true})
    expect((await call('/me/notifications/read-all', 'bob', 'POST')).data).toEqual({updated: 1, hasMore: false})
    expect((await call('/users/bob/follow', 'alice', 'DELETE')).data).toMatchObject({following: false})
  })

  it('returns comment text as JSON and authorizes removal by ownership or moderation role', async () => {
    const maliciousMarkup = '<img src=x onerror=alert(1)>\nplain text comment'
    expect((await call('/mods/published/comments', 'alice', 'POST', {body: ' \n '})).status).toBe(400)
    expect((await call('/mods/withdrawn/comments', 'alice', 'POST', {body: 'withdrawn'})).status).toBe(404)
    const posted = await call<Comment>('/mods/unlisted/comments', 'alice', 'POST', {body: maliciousMarkup})
    expect(posted.status).toBe(201)
    const guest = await call<Comment[]>('/mods/unlisted/comments')
    expect(guest.data[0]).toEqual({id: posted.data.id, body: maliciousMarkup, author: {username: 'alice', displayName: 'ALICE', avatarUrl: null},
      canDelete: false, createdAt: posted.data.createdAt})
    expect(guest.headers.get('Content-Type')).toContain('application/json')
    expect((await call<Comment[]>('/mods/unlisted/comments', 'alice')).data[0].canDelete).toBe(true)
    expect((await call(`/comments/${posted.data.id}`, 'bob', 'DELETE')).status).toBe(403)
    expect((await call(`/comments/${posted.data.id}`, 'alice', 'DELETE')).status).toBe(200)
    expect(sqlite.prepare('SELECT status,body FROM comments WHERE id=?').get(posted.data.id)).toMatchObject({status: 'deleted', body: ''})
    const second = await call<Comment>('/mods/unlisted/comments', 'bob', 'POST', {body: 'Second comment'})
    expect((await call(`/comments/${second.data.id}`, 'reviewer', 'DELETE')).status).toBe(200)
    expect((await call('/mods/unlisted/comments')).pagination.total).toBe(0)
    expect((await call('/admin/audit?action=comment.hide', 'admin')).pagination.total).toBe(1)
  })

  it('validates report targets and resolves a comment report atomically with one audit entry', async () => {
    const posted = await call<Comment>('/mods/published/comments', 'alice', 'POST', {body: 'A reported comment'})
    const reason = 'This is a test report.'
    const report = (targetType: string, targetId: string) => call<WithId>('/reports', 'bob', 'POST', {targetType, targetId, category: 'abuse', reason})
    expect((await report('version', 'version-revoked-file')).status).toBe(404)
    expect((await report('project', 'withdrawn')).status).toBe(404)
    expect((await report('user', 'ALICE')).status).toBe(201)
    const created = await report('comment', posted.data.id)
    expect(created.status).toBe(201)
    const duplicate = await report('comment', posted.data.id)
    expect(duplicate.status).toBe(200)
    expect(duplicate.data.id).toBe(created.data.id)
    const queue = await call<{targetType: string}[]>('/admin/reports', 'reviewer')
    expect(queue.data.find(item => item.targetType === 'user')).toMatchObject({targetId: 'alice', reporterUsername: 'bob'})
    expect(queue.data.find(item => item.targetType === 'comment')).toMatchObject({targetProjectId: 'published', commentBody: 'A reported comment'})
    expect(JSON.stringify(queue.data)).not.toContain(identities.alice)
    const resolution = {status: 'resolved', resolution: 'Test moderation decision', hideComment: true}
    const path = `/admin/reports/${created.data.id}`
    expect((await call(path, 'bob', 'PATCH', resolution)).status).toBe(403)
    const settled = await Promise.all([call(path, 'reviewer', 'PATCH', resolution), call(path, 'admin', 'PATCH', resolution)])
    expect(settled.map(response => response.status).sort()).toEqual([200, 409])
    expect((await call('/mods/published/comments')).pagination.total).toBe(0)
    expect((await call('/me/notifications', 'bob')).data).toEqual([expect.objectContaining({type: 'report_closed'})])
    expect((await call('/admin/audit?action=report.resolved', 'admin')).pagination.total).toBe(1)
  })

  it('rate limits repeated reports and preserves request tracing', async () => {
    const payload = {targetType: 'project', targetId: 'published', category: 'spam', reason: 'Repeated request fixture'}
    for (let count = 0; count < 5; count++) {
      expect((await call('/reports', 'alice', 'POST', payload)).status).toBe(count === 0 ? 201 : 200)
    }
    const limited = await call('/reports', 'alice', 'POST', payload)
    expect(limited.status).toBe(429)
    expect(limited.headers.get('Retry-After')).toBeTruthy()
    expect(limited.error).toMatchObject({code: 'rate_limited', requestId: 'social-test'})
  })
})

describe('administration', () => {
  it('protects superadmin configuration, revokes disabled-user sessions and redacts audit results', async () => {
    const state = {disabled: true, reason: 'Moderation test'}
    const roles = {roles: ['reviewer'], reason: 'Role assignment test'}
    expect((await call('/admin/users/bob', 'reviewer', 'PATCH', state)).status).toBe(403)
    expect((await call('/admin/users/admin', 'admin', 'PATCH', state)).status).toBe(403)
    expect((await call('/admin/users/peer', 'admin', 'PATCH', state)).status).toBe(403)
    expect((await call('/admin/users/owner', 'admin', 'PATCH', state)).status).toBe(403)
    expect((await call('/admin/users/bob/roles', 'admin', 'PATCH', roles)).status).toBe(403)
    expect((await call('/admin/users/bob/roles', 'owner', 'PATCH', {...roles, roles: ['superadmin']})).status).toBe(400)
    expect((await call('/admin/users/bob/roles', 'owner', 'PATCH', roles)).data).toMatchObject({roles: ['reviewer']})
    expect((await call('/admin/reports', 'bob')).status).toBe(200)
    const disable = await call('/admin/users/bob', 'admin', 'PATCH', state)
    expect(disable.status, JSON.stringify(disable.error)).toBe(200)
    expect(disable.data).toMatchObject({disabled: true})
    expect((await call('/admin/users/bob', 'admin', 'PATCH', state)).status).toBe(200)
    expect((await call('/users/bob')).status).toBe(404)
    expect((await call('/me/follows', 'bob')).status).toBe(401)
    expect(sqlite.prepare('SELECT 1 FROM sessions WHERE user_id=?').get(idOf('bob'))).toBeUndefined()
    const users = await call('/admin/users?q=BOB&status=disabled', 'admin')
    expect(users.data).toEqual([expect.objectContaining({username: 'bob', disabled: true, roles: ['reviewer']})])
    const events = await call('/admin/audit?action=user.access', 'admin')
    expect(events.data).toEqual([expect.objectContaining({actorUsername: 'admin', targetId: 'bob', data: state})])
    const roleEvent = await call('/admin/audit?action=user.roles', 'admin')
    expect(roleEvent.data).toEqual([expect.objectContaining({actorUsername: 'owner', targetId: 'bob', data: roles})])
    expect(JSON.stringify({users: users.data, events: events.data, roles: roleEvent.data})).not.toContain(identities.bob)
  })

  it('curates published projects and drops a revoked selection from the public feed', async () => {
    const entry = {projectId: 'published', position: 5}
    expect((await call('/admin/featured', 'reviewer', 'POST', entry)).status).toBe(403)
    expect((await call('/admin/featured', 'admin', 'POST', {...entry, projectId: 'unlisted'})).status).toBe(404)
    expect((await call('/admin/featured', 'admin', 'POST', entry)).data).toEqual(entry)
    expect((await call('/admin/featured', 'admin', 'POST', {...entry, position: 1})).status).toBe(200)
    expect((await call<WithId[]>('/featured')).data[0].id).toBe('published')
    expect((await call('/admin/featured', 'admin')).data).toEqual([expect.objectContaining({projectId: 'published', position: 1})])
    revoke('published')
    expect((await call('/featured')).data).toEqual([])
    expect((await call('/admin/featured', 'admin')).data).toEqual([expect.objectContaining({project: null})])
    expect((await call('/admin/featured/published', 'admin', 'DELETE')).data).toMatchObject({removed: true})
    expect((await call('/admin/audit?action=featured.remove', 'admin')).pagination.total).toBe(1)
  })
})


describe('GitHub OAuth callback', () => {
  const state = 'a'.repeat(43)
  const verifier = 'b'.repeat(43)
  async function callback() {
    env.GITHUB_OAUTH_CLIENT_ID = 'fixture-client'
    env.GITHUB_OAUTH_CLIENT_SECRET = 'fixture-secret'
    sqlite.prepare('INSERT INTO oauth_flows(state_hash,verifier,return_path,expires_at) VALUES(?,?,?,unixepoch()+600)')
      .run(await hmac(secret, 'state:' + state), verifier, '/dashboard')
    return app.request(site + '/api/auth/github/callback?code=fixture-code&state=' + state,
      {headers:{Cookie:'__Host-nclr_oauth=' + state}}, env)
  }
  it('creates a user and a session after a successful token exchange', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({access_token:'fixture-access-token',token_type:'bearer'}))
      .mockResolvedValueOnce(Response.json({id:900001,login:'new-account',name:'New account',avatar_url:null}))
    vi.stubGlobal('fetch', fetchMock)
    const response = await callback()
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe('/dashboard')
    expect(response.headers.get('set-cookie')).toContain('__Host-nclr_session=')
    expect(sqlite.prepare('SELECT username FROM users WHERE id=?').get('gh-900001')).toMatchObject({username:'new-account'})
    expect(sqlite.prepare('SELECT user_id FROM sessions WHERE user_id=?').get('gh-900001')).toBeDefined()
    expect(sqlite.prepare('SELECT count(*) AS count FROM oauth_flows').get()).toMatchObject({count:0})
  })
  it('returns a stage-specific error on upstream transport failure without leaking credentials', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fixture-secret')))
    const log = vi.spyOn(console,'error').mockImplementation(() => {})
    const response = await callback()
    expect(response.status).toBe(502)
    expect(await response.json()).toMatchObject({error:{code:'oauth_token_exchange',requestId:'social-test'}})
    expect(JSON.stringify(log.mock.calls)).not.toContain('fixture-secret')
    expect(sqlite.prepare('SELECT count(*) AS count FROM oauth_flows').get()).toMatchObject({count:0})
  })
  it('identifies malformed profile responses separately', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({access_token:'fixture-access-token',token_type:'bearer'}))
      .mockResolvedValueOnce(new Response('not JSON')))
    vi.spyOn(console,'error').mockImplementation(() => {})
    const response = await callback()
    expect(response.status).toBe(502)
    expect(await response.json()).toMatchObject({error:{code:'oauth_profile_fetch'}})
  })
})
