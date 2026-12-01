import { z } from 'zod'
import { returnPath } from './auth'
import { liveProject } from './catalog'
import {
  ApiError, audit, body, githubName, list, ok, page, parseJson, projectIdSchema, rate,
  requireActor, requireRole, router, type Actor, type Ctx,
} from './context'

const usernameSchema = z.string().regex(githubName)
const recordIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/)
const text = (limit: number) => z.string().trim().max(limit).refine(
  // eslint-disable-next-line no-control-regex -- Permit tabs and line breaks in plain text.
  value => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value),
  'Use plain text without control characters.',
)
const requiredText = (limit: number) => text(limit).refine(Boolean, 'Enter some text.')
const projectBody = z.object({ projectId: projectIdSchema }).strict()
const collectionFields = z.object({
  name: requiredText(80),
  description: text(1000),
  visibility: z.enum(['public', 'private']),
}).strict()
const createCollection = collectionFields.extend({
  description: collectionFields.shape.description.default(''),
  visibility: collectionFields.shape.visibility.default('private'),
})
const editCollection = collectionFields.partial().refine(input => Object.keys(input).length > 0, 'Enter a change.')
const reportInput = z.object({
  targetType: z.enum(['project', 'version', 'comment', 'user']),
  targetId: recordIdSchema,
  category: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/),
  reason: requiredText(2000),
}).strict()
const resolveReport = z.object({
  status: z.enum(['resolved', 'dismissed']),
  resolution: requiredText(2000),
  hideComment: z.boolean().default(false),
}).strict()
const managedRoles = z.enum(['developer', 'reviewer', 'admin'])
const roleUpdate = z.object({
  roles: z.array(managedRoles).max(3).refine(values => new Set(values).size === values.length, 'Choose each role once.'),
  reason: requiredText(500),
}).strict()
const accessUpdate = z.object({ disabled: z.boolean(), reason: requiredText(500) }).strict()
const featuredInput = projectBody.extend({ position: z.number().int().min(0).max(49) }).strict()
const readNotification = z.object({ read: z.boolean() }).strict()

const maxCollections = 100
const maxCollectionItems = 250
const maxFeatured = 50
type Bindings = (string | number | null)[]
type PublicUser = {username: string | null; displayName: string; avatarUrl: string | null}

// A stale OAuth username is temporarily stored as `former-` plus its internal account ID.
const publicUsername = (alias: string) => `nullif(${alias}.username,'former-'||${alias}.id)`

function publicAvatar(username: string | null, avatarUrl: string | null) {
  if (!username || !avatarUrl) return null
  // Public GitHub avatar links can use the login and keep the provider ID out of the response.
  return /^https:\/\/avatars\.githubusercontent\.com\/u\/[0-9]+(?:[/?#]|$)/i.test(avatarUrl)
    ? `https://github.com/${encodeURIComponent(username)}.png`
    : avatarUrl
}

function profileSummary({username, displayName, avatarUrl}: PublicUser): PublicUser {
  return {username, displayName, avatarUrl: publicAvatar(username, avatarUrl)}
}

function actorSummary(actor: Actor) {
  return profileSummary({...actor, username: actor.username === 'former-' + actor.id ? null : actor.username})
}

function collectionOwner(actor: Actor) {
  const {username, displayName} = actorSummary(actor)
  return {username: username ?? undefined, name: displayName}
}

function param(c: Ctx, name: string, schema = recordIdSchema) {
  const value = schema.safeParse(c.req.param(name))
  if (!value.success) throw new ApiError(400, 'invalid_parameter', `Invalid ${name}.`)
  return value.data
}

function query<T>(c: Ctx, name: string, schema: z.ZodType<T>) {
  const value = schema.safeParse(c.req.query(name))
  if (!value.success) throw new ApiError(400, 'invalid_parameter', `Invalid ${name}.`)
  return value.data
}

function noStore(c: Ctx) {
  c.header('Cache-Control', 'private, no-store')
}

async function accountWrite(c: Ctx, scope: string, limit: number, seconds = 60) {
  noStore(c)
  const actor = requireActor(c)
  await rate(c, scope, limit, seconds, actor.id)
  return actor
}

async function adminWrite(c: Ctx, scope: string, role = 'admin') {
  noStore(c)
  const actor = requireRole(c, role)
  await rate(c, scope, 30, 60, actor.id)
  return actor
}

async function paged<T>(c: Ctx, select: string, from: string, order: string, values: Bindings, current = page(c)) {
  const db = c.env.DB
  const [items, count] = await db.batch([
    db.prepare(`SELECT ${select} ${from} ORDER BY ${order} LIMIT ? OFFSET ?`).bind(...values, current.pageSize, current.offset),
    db.prepare(`SELECT COUNT(*) AS total ${from}`).bind(...values),
  ])
  return { items: items.results as T[], total: countTotal(count), current }
}

const countTotal = (result: D1Result<unknown>) => Number((result.results as {total: number}[])[0]?.total ?? 0)

// All project joins use p so visibility and revocation come from the same active revision.
function activeProject(unlisted = false) {
  return `${liveProject} AND p.status ${unlisted ? "IN ('published','unlisted')" : "='published'"}`
}

function projectMissing(): never {
  throw new ApiError(404, 'project_not_found', 'This project could not be found.')
}

async function requireVisibleProject(c: Ctx, id: string) {
  const found = await c.env.DB.prepare(`SELECT p.id FROM registry_projects p WHERE p.id=? AND ${activeProject(true)}`)
    .bind(id).first('id')
  if (!found) projectMissing()
}

type Person = {name: string; username?: string; githubId?: string}
type ProjectCard = {
  id: string; internalId: string; name: string; summary: string; type: string;
  authors: Person[]; maintainers: Person[]; categories: string[]; tags: string[];
  license: string; icon?: {url: string; sha256: string}; status: string; createdAt: string; updatedAt: string;
}
const cardColumns = "json_remove(p.data,'$.versions','$.description','$.screenshots') AS project"
type CardRow = {project: string}

function projectCard(row: CardRow): ProjectCard {
  const {id, internalId, name, summary, type, authors, maintainers, categories, tags, license, icon, status, createdAt, updatedAt} =
    parseJson<ProjectCard>(row.project)
  const people = (entries: Person[] = []) => entries.map(({name, username, githubId}) => ({name,
    username: githubId && username === `former-gh-${githubId}` ? undefined : username}))
  return {id, internalId, name, summary, type, authors: people(authors), maintainers: people(maintainers), categories, tags,
    license, icon: icon && {url: icon.url, sha256: icon.sha256}, status, createdAt, updatedAt}
}

type CollectionRow = {
  id: string; name: string; description: string; isPublic: number;
  ownerUsername: string | null; ownerName: string; createdAt: string; itemCount: number;
}
const collectionColumns = `co.id,co.name,co.description,co.is_public AS isPublic,
  ${publicUsername('u')} AS ownerUsername,u.display_name AS ownerName,co.created_at AS createdAt`

function collectionCount(owner: boolean) {
  return `(SELECT COUNT(*) FROM collection_items ci JOIN registry_projects p ON p.id=ci.project_id
    WHERE ci.collection_id=co.id AND ${activeProject(owner)}) AS itemCount`
}

function collectionSummary(row: CollectionRow) {
  return {
    id: row.id, name: row.name, description: row.description, visibility: row.isPublic ? 'public' : 'private',
    owner: {username: row.ownerUsername ?? undefined, name: row.ownerName}, createdAt: row.createdAt, itemCount: row.itemCount,
  }
}

async function collectionOwned(c: Ctx, id: string, user: string) {
  const result = await c.env.DB.prepare('SELECT id FROM collections WHERE id=? AND user_id=?').bind(id, user).first('id')
  if (!result) throw new ApiError(404, 'collection_not_found', 'This collection could not be found.')
}

// Used directly after a guarded write in the same D1 batch.
function auditChange(db: D1Database, id: string, actor: string, action: string, target: string, data: object) {
  return db.prepare(`INSERT INTO audit_logs(id,actor_id,action,target_id,data)
    SELECT ?,?,?,?,? WHERE changes()>0`).bind(id, actor, action, target, JSON.stringify(data))
}

export const social = router()

social.get('/me/favorites', async c => {
  noStore(c)
  const actor = requireActor(c)
  const projectId = query(c, 'projectId', projectIdSchema.optional())
  const result = await paged<CardRow>(c, cardColumns, `FROM favorites f JOIN registry_projects p ON p.id=f.project_id
    WHERE f.user_id=? AND ${activeProject(true)} ${projectId ? 'AND f.project_id=?' : ''}`, 'f.created_at DESC,f.project_id',
  projectId ? [actor.id, projectId] : [actor.id])
  return list(c, result.items.map(projectCard), result.current, result.total)
})

social.post('/me/favorites', async c => {
  const actor = await accountWrite(c, 'favorites', 40)
  const {projectId} = await body(c, projectBody, 1024)
  const saved = await c.env.DB.prepare(`INSERT INTO favorites(user_id,project_id)
    SELECT ?,p.id FROM registry_projects p WHERE p.id=? AND ${activeProject(true)}
    ON CONFLICT(user_id,project_id) DO UPDATE SET project_id=excluded.project_id RETURNING project_id`)
    .bind(actor.id, projectId).first('project_id')
  if (!saved) projectMissing()
  return ok(c, {projectId, favorited: true})
})

social.delete('/me/favorites/:id', async c => {
  const actor = await accountWrite(c, 'favorites', 40)
  const projectId = param(c, 'id', projectIdSchema)
  await c.env.DB.prepare('DELETE FROM favorites WHERE user_id=? AND project_id=?').bind(actor.id, projectId).run()
  return ok(c, {projectId, favorited: false})
})

social.get('/me/collections', async c => {
  noStore(c)
  const actor = requireActor(c)
  const result = await paged<CollectionRow>(c, `${collectionColumns},${collectionCount(true)}`,
    'FROM collections co JOIN users u ON u.id=co.user_id WHERE co.user_id=?', 'co.created_at DESC,co.id', [actor.id])
  return list(c, result.items.map(collectionSummary), result.current, result.total)
})

social.post('/me/collections', async c => {
  const actor = await accountWrite(c, 'collections', 30)
  const input = await body(c, createCollection, 8192)
  const id = crypto.randomUUID()
  const row = await c.env.DB.prepare(`INSERT INTO collections(id,user_id,name,description,is_public)
    SELECT ?,?,?,?,? WHERE (SELECT COUNT(*) FROM collections WHERE user_id=?)<?
    RETURNING created_at AS createdAt`).bind(id, actor.id, input.name, input.description, Number(input.visibility === 'public'), actor.id, maxCollections)
    .first<{createdAt: string}>()
  if (!row) throw new ApiError(409, 'collection_limit', 'Your account has reached the collection limit.')
  return ok(c, {id, ...input, owner: collectionOwner(actor), createdAt: row.createdAt, itemCount: 0}, 201)
})

social.get('/collections/:id', async c => {
  noStore(c)
  const id = param(c, 'id')
  const viewer = c.get('actor')?.id ?? null
  const current = page(c)
  const db = c.env.DB
  const collection = 'FROM collections co JOIN users u ON u.id=co.user_id WHERE co.id=? AND u.disabled=0 AND (co.is_public=1 OR co.user_id=?)'
  const items = `FROM collections co JOIN users u ON u.id=co.user_id JOIN collection_items ci ON ci.collection_id=co.id
    JOIN registry_projects p ON p.id=ci.project_id
    WHERE co.id=? AND u.disabled=0 AND (co.is_public=1 OR co.user_id=?) AND ${activeProject(true)}
    AND (p.status='published' OR co.user_id=?)`
  const [info, rows, count] = await db.batch([
    db.prepare(`SELECT ${collectionColumns} ${collection}`).bind(id, viewer),
    db.prepare(`SELECT ${cardColumns} ${items} ORDER BY ci.created_at DESC,ci.project_id LIMIT ? OFFSET ?`)
      .bind(id, viewer, viewer, current.pageSize, current.offset),
    db.prepare(`SELECT COUNT(*) AS total ${items}`).bind(id, viewer, viewer),
  ])
  const row = info.results[0] as Omit<CollectionRow, 'itemCount'> | undefined
  if (!row) throw new ApiError(404, 'collection_not_found', 'This collection could not be found.')
  const total = countTotal(count)
  return c.json({
    data: {...collectionSummary({...row, itemCount: total}), projects: (rows.results as CardRow[]).map(projectCard)},
    pagination: {page: current.page, pageSize: current.pageSize, total},
  })
})

social.patch('/collections/:id', async c => {
  const actor = await accountWrite(c, 'collections', 30)
  const id = param(c, 'id')
  const input = await body(c, editCollection, 8192)
  const result = await c.env.DB.prepare(`UPDATE collections SET name=coalesce(?,name),description=coalesce(?,description),
    is_public=coalesce(?,is_public) WHERE id=? AND user_id=?
    RETURNING id,name,description,is_public AS isPublic,created_at AS createdAt`)
    .bind(input.name ?? null, input.description ?? null, input.visibility === undefined ? null : Number(input.visibility === 'public'), id, actor.id)
    .first<Omit<CollectionRow, 'ownerUsername' | 'ownerName' | 'itemCount'>>()
  if (!result) throw new ApiError(404, 'collection_not_found', 'This collection could not be found.')
  const {isPublic, ...fields} = result
  return ok(c, {...fields, visibility: isPublic ? 'public' : 'private', owner: collectionOwner(actor)})
})

social.delete('/collections/:id', async c => {
  const actor = await accountWrite(c, 'collections', 30)
  const id = param(c, 'id')
  const removed = await c.env.DB.prepare('DELETE FROM collections WHERE id=? AND user_id=? RETURNING id').bind(id, actor.id).first('id')
  if (!removed) throw new ApiError(404, 'collection_not_found', 'This collection could not be found.')
  return ok(c, {id, deleted: true})
})

social.post('/collections/:id/items', async c => {
  const actor = await accountWrite(c, 'collection-items', 40)
  const id = param(c, 'id')
  const {projectId} = await body(c, projectBody, 1024)
  await collectionOwned(c, id, actor.id)
  const saved = await c.env.DB.prepare(`INSERT INTO collection_items(collection_id,project_id)
    SELECT co.id,p.id FROM collections co JOIN registry_projects p ON p.id=?
    WHERE co.id=? AND co.user_id=? AND ${activeProject(true)}
    AND (EXISTS (SELECT 1 FROM collection_items ci WHERE ci.collection_id=co.id AND ci.project_id=p.id)
      OR (SELECT COUNT(*) FROM collection_items ci WHERE ci.collection_id=co.id)<?)
    ON CONFLICT(collection_id,project_id) DO UPDATE SET project_id=excluded.project_id RETURNING project_id`)
    .bind(projectId, id, actor.id, maxCollectionItems).first('project_id')
  if (!saved) {
    await collectionOwned(c, id, actor.id)
    await requireVisibleProject(c, projectId)
    throw new ApiError(409, 'collection_item_limit', 'This collection has reached its item limit.')
  }
  return ok(c, {collectionId: id, projectId, saved: true})
})

social.delete('/collections/:id/items/:projectId', async c => {
  const actor = await accountWrite(c, 'collection-items', 40)
  const id = param(c, 'id')
  const projectId = param(c, 'projectId', projectIdSchema)
  await collectionOwned(c, id, actor.id)
  await c.env.DB.prepare(`DELETE FROM collection_items WHERE project_id=? AND collection_id IN
    (SELECT id FROM collections WHERE id=? AND user_id=?)`).bind(projectId, id, actor.id).run()
  return ok(c, {collectionId: id, projectId, saved: false})
})

const userColumns = `${publicUsername('u')} AS username,u.display_name AS displayName,u.avatar_url AS avatarUrl`
type Profile = PublicUser & {id: string; username: string; bio: string; githubId: string | null; followerCount: number; following: number}

social.get('/users/:username', async c => {
  noStore(c)
  const username = param(c, 'username', usernameSchema)
  const viewer = c.get('actor')?.id ?? null
  const db = c.env.DB
  const current = page(c)
  const profile = await db.prepare(`SELECT ${userColumns},u.id,u.bio,i.provider_id AS githubId,
    (SELECT COUNT(*) FROM follows f JOIN users follower ON follower.id=f.user_id AND follower.disabled=0 WHERE f.followed_id=u.id) AS followerCount,
    EXISTS (SELECT 1 FROM follows f WHERE f.user_id=? AND f.followed_id=u.id) AS following
    FROM users u LEFT JOIN user_identities i ON i.user_id=u.id AND i.provider='github'
    WHERE u.username=? AND u.disabled=0 AND ${publicUsername('u')} IS NOT NULL`)
    .bind(viewer, username).first<Profile>()
  if (!profile) throw new ApiError(404, 'user_not_found', 'This user could not be found.')
  const memberMatch = (field: 'authors' | 'maintainers') => `EXISTS (SELECT 1 FROM json_each(p.data,'$.${field}') author
    WHERE json_extract(author.value,'$.githubId')=? OR (json_extract(author.value,'$.githubId') IS NULL
      AND json_extract(author.value,'$.username')=? COLLATE NOCASE))`
  const [projects, collections] = await Promise.all([
    paged<CardRow>(c, cardColumns, `FROM registry_projects p WHERE ${activeProject()}
      AND (${memberMatch('authors')} OR ${memberMatch('maintainers')})`, 'p.updated_at DESC,p.id',
    [profile.githubId, profile.username, profile.githubId, profile.username], current),
    paged<CollectionRow>(c, `${collectionColumns},${collectionCount(false)}`, `FROM collections co
      JOIN users u ON u.id=co.user_id WHERE co.user_id=? AND u.disabled=0 AND co.is_public=1`, 'co.created_at DESC,co.id', [profile.id], current),
  ])
  const {bio, followerCount, following} = profile
  return ok(c, {...profileSummary(profile), bio, followerCount, following: Boolean(following),
    projects: projects.items.map(projectCard), projectCount: projects.total,
    collections: collections.items.map(collectionSummary), collectionCount: collections.total})
})

social.get('/me/follows', async c => {
  noStore(c)
  const actor = requireActor(c)
  const result = await paged<PublicUser>(c, userColumns, `FROM follows f JOIN users u ON u.id=f.followed_id
    WHERE f.user_id=? AND u.disabled=0 AND ${publicUsername('u')} IS NOT NULL`, 'u.username', [actor.id])
  return list(c, result.items.map(profileSummary), result.current, result.total)
})

social.post('/users/:username/follow', async c => {
  const actor = await accountWrite(c, 'follows', 30)
  const username = param(c, 'username', usernameSchema)
  if (username.toLowerCase() === actor.username.toLowerCase()) throw new ApiError(400, 'self_follow', 'You cannot follow your own account.')
  const db = c.env.DB
  const follower = actorSummary(actor).username
  const payload = JSON.stringify({title: 'New follower', body: follower ? `@${follower} followed you.` : 'Someone followed you.',
    url: follower ? `/users/${follower}` : undefined})
  const target = `u.username=? AND u.id<>? AND u.disabled=0 AND ${publicUsername('u')} IS NOT NULL`
  const [, result] = await db.batch([
    db.prepare(`INSERT INTO notifications(id,user_id,type,data)
      SELECT ?,u.id,'follow',? FROM users u WHERE ${target}
      AND NOT EXISTS (SELECT 1 FROM follows f WHERE f.followed_id=u.id AND f.user_id=?)`)
      .bind(crypto.randomUUID(), payload, username, actor.id, actor.id),
    db.prepare(`INSERT INTO follows(user_id,followed_id)
      SELECT ?,u.id FROM users u WHERE ${target}
      ON CONFLICT(user_id,followed_id) DO UPDATE SET followed_id=excluded.followed_id RETURNING followed_id`)
      .bind(actor.id, username, actor.id),
  ])
  if (!result.results.length) throw new ApiError(404, 'user_not_found', 'This user could not be found.')
  return ok(c, {following: true})
})

social.delete('/users/:username/follow', async c => {
  const actor = await accountWrite(c, 'follows', 30)
  const username = param(c, 'username', usernameSchema)
  await c.env.DB.prepare('DELETE FROM follows WHERE user_id=? AND followed_id=(SELECT id FROM users WHERE username=?)')
    .bind(actor.id, username).run()
  return ok(c, {following: false})
})

const commentInput = z.object({body: requiredText(4000)}).strict()
const canModerate = (roles: string[]) => roles.some(role => role === 'reviewer' || role === 'admin' || role === 'superadmin')
type CommentRow = PublicUser & {id: string; body: string; createdAt: string; isAuthor: number}

social.get('/mods/:id/comments', async c => {
  noStore(c)
  const id = param(c, 'id', projectIdSchema)
  const viewer = c.get('actor')
  const current = page(c)
  const db = c.env.DB
  const comments = `FROM comments m JOIN users u ON u.id=m.user_id JOIN registry_projects p ON p.id=m.project_id
    WHERE m.project_id=? AND m.status='visible' AND u.disabled=0 AND ${activeProject(true)}`
  const [project, rows, count] = await db.batch([
    db.prepare(`SELECT p.id FROM registry_projects p WHERE p.id=? AND ${activeProject(true)}`).bind(id),
    db.prepare(`SELECT m.id,m.body,m.created_at AS createdAt,m.user_id=? AS isAuthor,${userColumns} ${comments}
      ORDER BY m.created_at DESC,m.id DESC LIMIT ? OFFSET ?`).bind(viewer?.id ?? null, id, current.pageSize, current.offset),
    db.prepare(`SELECT COUNT(*) AS total ${comments}`).bind(id),
  ])
  if (!project.results.length) projectMissing()
  const moderator = viewer && canModerate(viewer.roles)
  const items = (rows.results as CommentRow[]).map(({id, body, createdAt, username, displayName, avatarUrl, isAuthor}) => ({
    id, body, createdAt, author: profileSummary({username, displayName, avatarUrl}), canDelete: Boolean(isAuthor || moderator),
  }))
  return list(c, items, current, countTotal(count))
})

social.post('/mods/:id/comments', async c => {
  const actor = await accountWrite(c, 'comments', 8, 300)
  const projectId = param(c, 'id', projectIdSchema)
  const input = await body(c, commentInput, 32768)
  const id = crypto.randomUUID()
  const comment = await c.env.DB.prepare(`INSERT INTO comments(id,project_id,user_id,body)
    SELECT ?,p.id,?,? FROM registry_projects p WHERE p.id=? AND ${activeProject(true)} RETURNING created_at AS createdAt`)
    .bind(id, actor.id, input.body, projectId).first<{createdAt: string}>()
  if (!comment) projectMissing()
  return ok(c, {id, body: input.body, createdAt: comment.createdAt, author: actorSummary(actor), canDelete: true}, 201)
})

social.delete('/comments/:id', async c => {
  const actor = await accountWrite(c, 'comment-removal', 20)
  const id = param(c, 'id')
  const db = c.env.DB
  const comment = await db.prepare(`SELECT m.user_id AS author FROM comments m JOIN registry_projects p ON p.id=m.project_id
    WHERE m.id=? AND m.status='visible' AND ${activeProject(true)}`).bind(id).first<{author: string}>()
  if (!comment) throw new ApiError(404, 'comment_not_found', 'This comment could not be found.')
  const own = comment.author === actor.id
  if (!own && !canModerate(actor.roles)) throw new ApiError(403, 'forbidden', 'You cannot remove this comment.')
  const update = db.prepare(`UPDATE comments SET status=?,body=CASE WHEN ? THEN '' ELSE body END
    WHERE id=? AND status='visible' AND user_id=? AND EXISTS
      (SELECT 1 FROM registry_projects p WHERE p.id=comments.project_id AND ${activeProject(true)}) RETURNING id`)
    .bind(own ? 'deleted' : 'hidden', Number(own), id, comment.author)
  const [result] = await db.batch([update, auditChange(db, crypto.randomUUID(), actor.id, own ? 'comment.delete' : 'comment.hide', id, {})])
  if (!result.results.length) throw new ApiError(404, 'comment_not_found', 'This comment could not be found.')
  return ok(c, {id, deleted: true})
})

function reportTarget({targetType, targetId}: z.infer<typeof reportInput>) {
  switch (targetType) {
    case 'project':
      return `SELECT p.id FROM registry_projects p WHERE p.id=? AND ${activeProject(true)}`
    case 'version':
      // Version report references use the public, immutable file ID.
      return `SELECT v.file_id AS id FROM project_versions v JOIN registry_projects p ON p.id=v.project_id AND p.revision=v.revision
        WHERE v.file_id=? AND v.revoked_reason IS NULL AND ${activeProject(true)} AND NOT EXISTS
          (SELECT 1 FROM registry_revocations r WHERE r.revision=v.revision AND r.project_id=v.project_id AND r.version=v.version)`
    case 'comment':
      return `SELECT m.id FROM comments m JOIN users u ON u.id=m.user_id AND u.disabled=0 JOIN registry_projects p ON p.id=m.project_id
        WHERE m.id=? AND m.status='visible' AND ${activeProject(true)}`
    case 'user':
      if (!usernameSchema.safeParse(targetId).success) throw new ApiError(400, 'invalid_target', 'Invalid user name.')
      return `SELECT u.id FROM users u WHERE u.username=? AND u.disabled=0 AND ${publicUsername('u')} IS NOT NULL`
  }
}

social.post('/reports', async c => {
  const actor = await accountWrite(c, 'reports', 5, 3600)
  const input = await body(c, reportInput, 16384)
  const db = c.env.DB
  const id = crypto.randomUUID()
  const reported = await db.prepare(`INSERT INTO reports(id,user_id,target_type,target_id,category,reason)
    SELECT ?,?,?,target.id,?,? FROM (${reportTarget(input)}) target WHERE 1
    ON CONFLICT(user_id,target_type,target_id) WHERE status='open' DO UPDATE SET id=reports.id
    RETURNING id,status`).bind(id, actor.id, input.targetType, input.category, input.reason, input.targetId)
    .first<{id: string; status: string}>()
  if (!reported) throw new ApiError(404, 'report_target_not_found', 'This report target could not be found.')
  return ok(c, reported, reported.id === id ? 201 : 200)
})

const notificationPayload = z.object({title: z.string().max(250).optional(), body: z.string().max(2000).optional(),
  message: z.string().max(2000).optional(), url: z.string().max(512).optional()})
type NotificationRow = {id: string; type: string; data: string; readAt: string | null; createdAt: string}

function notification(row: NotificationRow) {
  const {data, ...fields} = row
  const payload = notificationPayload.safeParse(parseJson<unknown>(data))
  const {title, body, message, url} = payload.success ? payload.data : {}
  const path = returnPath(url)
  const link = path !== '/' || url === '/' ? path : undefined
  return {...fields, read: Boolean(fields.readAt), title, body, message, url: link}
}

social.get('/me/notifications', async c => {
  noStore(c)
  const actor = requireActor(c)
  const unread = query(c, 'unread', z.enum(['true', 'false']).optional())
  const result = await paged<NotificationRow>(c, 'id,type,data,read_at AS readAt,created_at AS createdAt',
    `FROM notifications WHERE user_id=? ${unread === 'true' ? 'AND read_at IS NULL' : ''}`, 'created_at DESC,id DESC', [actor.id])
  return list(c, result.items.map(notification), result.current, result.total)
})

social.patch('/me/notifications/:id', async c => {
  const actor = await accountWrite(c, 'notifications', 60)
  const id = param(c, 'id')
  const {read} = await body(c, readNotification, 1024)
  const result = await c.env.DB.prepare(`UPDATE notifications SET read_at=CASE WHEN ? THEN coalesce(read_at,CURRENT_TIMESTAMP) ELSE NULL END
    WHERE id=? AND user_id=? RETURNING read_at AS readAt`).bind(Number(read), id, actor.id).first<{readAt: string | null}>()
  if (!result) throw new ApiError(404, 'notification_not_found', 'This notification could not be found.')
  return ok(c, {id, read, readAt: result.readAt})
})

social.post('/me/notifications/read-all', async c => {
  const actor = await accountWrite(c, 'notifications', 60)
  const db = c.env.DB
  const [updated, remaining] = await db.batch([
    db.prepare(`UPDATE notifications SET read_at=CURRENT_TIMESTAMP WHERE id IN (SELECT id FROM notifications WHERE user_id=?
      AND read_at IS NULL ORDER BY created_at DESC,id DESC LIMIT 50)`).bind(actor.id),
    db.prepare('SELECT 1 FROM notifications WHERE user_id=? AND read_at IS NULL LIMIT 1').bind(actor.id),
  ])
  return ok(c, {updated: updated.meta.changes, hasMore: remaining.results.length > 0})
})

const reportStatuses = z.enum(['open', 'resolved', 'dismissed', 'all'])

social.get('/admin/reports', async c => {
  noStore(c)
  requireRole(c, 'reviewer', 'admin')
  const status = query(c, 'status', reportStatuses.default('open'))
  const result = await paged<{
    id: string; targetType: string; targetId: string | null; category: string; reason: string; status: string;
    resolution: string | null; reporterUsername: string | null; createdAt: string; resolvedAt: string | null;
    targetProjectId: string | null; commentBody: string | null;
  }>(c, `r.id,r.target_type AS targetType,CASE WHEN r.target_type='user' THEN ${publicUsername('target')} ELSE r.target_id END AS targetId,
    r.category,r.reason,r.status,r.resolution,${publicUsername('reporter')} AS reporterUsername,r.created_at AS createdAt,r.resolved_at AS resolvedAt,
    p.id AS targetProjectId,CASE WHEN p.id IS NOT NULL THEN m.body END AS commentBody`,
  `FROM reports r JOIN users reporter ON reporter.id=r.user_id LEFT JOIN users target ON r.target_type='user' AND target.id=r.target_id
    LEFT JOIN comments m ON r.target_type='comment' AND m.id=r.target_id
    LEFT JOIN project_versions v ON r.target_type='version' AND v.file_id=r.target_id
      AND v.revision=(SELECT active_revision FROM registry_sync_state WHERE id=1)
    LEFT JOIN registry_projects p ON ${activeProject(true)} AND p.id=CASE r.target_type
      WHEN 'project' THEN r.target_id WHEN 'comment' THEN m.project_id WHEN 'version' THEN v.project_id END
    ${status === 'all' ? '' : 'WHERE r.status=?'}`, 'r.created_at DESC,r.id DESC', status === 'all' ? [] : [status])
  return list(c, result.items, result.current, result.total)
})

social.patch('/admin/reports/:id', async c => {
  noStore(c)
  const actor = requireRole(c, 'reviewer', 'admin')
  await rate(c, 'report-moderation', 30, 60, actor.id)
  const id = param(c, 'id')
  const input = await body(c, resolveReport, 16384)
  const db = c.env.DB
  const report = await db.prepare('SELECT target_type AS targetType,target_id AS targetId,user_id AS reporter,status FROM reports WHERE id=?')
    .bind(id).first<{targetType: string; targetId: string; reporter: string; status: string}>()
  if (!report) throw new ApiError(404, 'report_not_found', 'This report could not be found.')
  if (report.status !== 'open') throw new ApiError(409, 'report_closed', 'This report has already been closed.')
  if (input.hideComment && (report.targetType !== 'comment' || input.status !== 'resolved')) {
    throw new ApiError(400, 'invalid_resolution', 'Only a resolved comment report can hide its target.')
  }
  const auditId = crypto.randomUUID()
  const statements = [
    db.prepare(`UPDATE reports SET status=?,resolution=?,resolved_at=CURRENT_TIMESTAMP WHERE id=? AND status='open'
      RETURNING resolved_at AS resolvedAt`).bind(input.status, input.resolution, id),
    auditChange(db, auditId, actor.id, `report.${input.status}`, id, {reason: input.resolution, hideComment: input.hideComment}),
    db.prepare(`INSERT INTO notifications(id,user_id,type,data) SELECT ?,u.id,'report_closed',? FROM users u
      WHERE u.id=? AND u.disabled=0 AND EXISTS (SELECT 1 FROM audit_logs WHERE id=?)`).bind(crypto.randomUUID(),
      JSON.stringify({title: 'Report reviewed', body: 'The moderation team has completed its review.'}), report.reporter, auditId),
  ]
  if (input.hideComment) {
    statements.push(db.prepare(`UPDATE comments SET status='hidden' WHERE id=? AND status='visible'
      AND EXISTS (SELECT 1 FROM audit_logs WHERE id=?)`).bind(report.targetId, auditId))
  }
  const [changed] = await db.batch<{resolvedAt: string}>(statements)
  if (!changed.results.length) throw new ApiError(409, 'report_closed', 'This report has already been closed.')
  return ok(c, {id, status: input.status, resolvedAt: changed.results[0].resolvedAt})
})

const publicRoles = `(SELECT coalesce(json_group_array(role),'[]') FROM user_roles r WHERE r.user_id=u.id AND r.role<>'superadmin') AS roles`
type AdminUserRow = PublicUser & {disabled: number; roles: string; createdAt: string}

social.get('/admin/users', async c => {
  noStore(c)
  requireRole(c, 'admin')
  const search = query(c, 'q', z.string().trim().max(80).default(''))
  const status = query(c, 'status', z.enum(['active', 'disabled', 'all']).default('all'))
  const where = [`${publicUsername('u')} IS NOT NULL`]
  const values: Bindings = []
  if (search) {
    where.push('(instr(lower(u.username),lower(?))>0 OR instr(lower(u.display_name),lower(?))>0)')
    values.push(search, search)
  }
  if (status !== 'all') {
    where.push('u.disabled=?')
    values.push(Number(status === 'disabled'))
  }
  const result = await paged<AdminUserRow>(c, `${userColumns},u.disabled,u.created_at AS createdAt,${publicRoles}`,
    `FROM users u WHERE ${where.join(' AND ')}`, 'u.username', values)
  return list(c, result.items.map(row => ({...profileSummary(row), createdAt: row.createdAt,
    disabled: Boolean(row.disabled), roles: parseJson<string[]>(row.roles)})), result.current, result.total)
})

async function managedUser(c: Ctx, username: string, actorId: string) {
  const target = await c.env.DB.prepare(`SELECT u.id,u.username,i.provider_id AS githubId FROM users u
    LEFT JOIN user_identities i ON i.user_id=u.id AND i.provider='github'
    WHERE u.username=? AND ${publicUsername('u')} IS NOT NULL`).bind(username)
    .first<{id: string; username: string; githubId: string | null}>()
  if (!target) throw new ApiError(404, 'user_not_found', 'This user could not be found.')
  if (target.id === actorId || (target.githubId && c.env.ADMIN_GITHUB_USER_IDS?.split(',').some(id => id.trim() === target.githubId))) {
    throw new ApiError(403, 'protected_account', 'You cannot change this account here.')
  }
  return target
}

social.patch('/admin/users/:username', async c => {
  const actor = await adminWrite(c, 'user-access')
  const username = param(c, 'username', usernameSchema)
  const input = await body(c, accessUpdate, 8192)
  const target = await managedUser(c, username, actor.id)
  const db = c.env.DB
  const isSuperadmin = actor.roles.includes('superadmin')
  const auditId = crypto.randomUUID()
  const allowed = `id=? AND (? OR NOT EXISTS (SELECT 1 FROM user_roles WHERE user_id=users.id AND role='admin'))`
  const targetArgs = [target.id, Number(isSuperadmin)]
  const [,,, account] = await db.batch<{username: string | null}>([
    db.prepare(`UPDATE users SET disabled=? WHERE disabled<>? AND ${allowed}`)
      .bind(Number(input.disabled), Number(input.disabled), ...targetArgs),
    auditChange(db, auditId, actor.id, 'user.access', target.id, input),
    db.prepare('DELETE FROM sessions WHERE user_id=? AND EXISTS (SELECT 1 FROM audit_logs WHERE id=?)').bind(target.id, auditId),
    db.prepare(`SELECT ${publicUsername('users')} AS username FROM users WHERE ${allowed}`).bind(...targetArgs),
  ])
  if (!account.results.length) throw new ApiError(403, 'protected_account', 'You cannot change this account here.')
  return ok(c, {username: account.results[0].username, disabled: input.disabled})
})

social.patch('/admin/users/:username/roles', async c => {
  const actor = await adminWrite(c, 'user-roles', 'superadmin')
  const username = param(c, 'username', usernameSchema)
  const input = await body(c, roleUpdate, 8192)
  const target = await managedUser(c, username, actor.id)
  const db = c.env.DB
  await db.batch([
    db.prepare("DELETE FROM user_roles WHERE user_id=? AND role IN ('developer','reviewer','admin')").bind(target.id),
    db.prepare('INSERT INTO user_roles(user_id,role) SELECT ?,value FROM json_each(?)').bind(target.id, JSON.stringify(input.roles)),
    audit(db, actor.id, 'user.roles', target.id, input),
  ])
  return ok(c, {username: target.username, roles: input.roles})
})

social.get('/admin/featured', async c => {
  noStore(c)
  requireRole(c, 'admin')
  const result = await paged<{projectId: string; position: number; project: string | null}>(c,
    `f.project_id AS projectId,f.position,${cardColumns}`, `FROM featured_projects f
      LEFT JOIN registry_projects p ON p.id=f.project_id AND ${activeProject()}`, 'f.position,f.project_id', [])
  return list(c, result.items.map(({projectId, position, project}) => ({projectId, position,
    project: project === null ? null : projectCard({project})})), result.current, result.total)
})

social.post('/admin/featured', async c => {
  const actor = await adminWrite(c, 'featured')
  const input = await body(c, featuredInput, 1024)
  const db = c.env.DB
  const [changed] = await db.batch([
    db.prepare(`INSERT INTO featured_projects(project_id,position)
      SELECT p.id,? FROM registry_projects p WHERE p.id=? AND ${activeProject()}
      AND (EXISTS (SELECT 1 FROM featured_projects WHERE project_id=p.id) OR (SELECT COUNT(*) FROM featured_projects)<?)
      ON CONFLICT(project_id) DO UPDATE SET position=excluded.position RETURNING project_id`)
      .bind(input.position, input.projectId, maxFeatured),
    auditChange(db, crypto.randomUUID(), actor.id, 'featured.set', input.projectId, {position: input.position}),
  ])
  if (!changed.results.length) {
    const visible = await db.prepare(`SELECT p.id FROM registry_projects p WHERE p.id=? AND ${activeProject()}`).bind(input.projectId).first('id')
    if (!visible) projectMissing()
    throw new ApiError(409, 'featured_limit', 'The featured list is full.')
  }
  return ok(c, input)
})

social.delete('/admin/featured/:id', async c => {
  const actor = await adminWrite(c, 'featured')
  const id = param(c, 'id', projectIdSchema)
  const db = c.env.DB
  await db.batch([
    db.prepare('DELETE FROM featured_projects WHERE project_id=?').bind(id),
    auditChange(db, crypto.randomUUID(), actor.id, 'featured.remove', id, {}),
  ])
  return ok(c, {projectId: id, removed: true})
})

const auditDetails = z.object({
  reason: z.string().max(2000).optional(), disabled: z.boolean().optional(), hideComment: z.boolean().optional(),
  position: z.number().optional(), roles: z.array(managedRoles).max(3).optional(),
  status: z.string().max(48).optional(), kind: z.string().max(48).optional(),
  version: z.string().max(96).optional(), prNumber: z.number().int().positive().optional(),
  projectId: projectIdSchema.optional(), submissionId: recordIdSchema.optional(), ok: z.boolean().optional(),
  githubRunId: z.union([z.number().int().positive(), z.string().regex(/^[0-9]{1,20}$/)]).optional(),
  code: z.string().regex(/^[a-z0-9_-]{1,64}$/).optional(),
})

social.get('/admin/audit', async c => {
  noStore(c)
  requireRole(c, 'admin')
  const action = query(c, 'action', z.string().regex(/^[a-z0-9_.-]{1,64}$/).optional())
  const result = await paged<{
    id: string; actorUsername: string | null; action: string; targetId: string | null; data: string; createdAt: string;
  }>(c, `a.id,${publicUsername('u')} AS actorUsername,a.action,CASE WHEN a.action LIKE 'user.%' THEN ${publicUsername('target')}
      WHEN a.target_id GLOB 'gh-[0-9]*' THEN NULL ELSE a.target_id END AS targetId,a.data,a.created_at AS createdAt`,
  `FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_id
    LEFT JOIN users target ON a.action LIKE 'user.%' AND target.id=a.target_id ${action ? 'WHERE a.action=?' : ''}`,
  'a.created_at DESC,a.id DESC', action ? [action] : [])
  return list(c, result.items.map(({data, ...row}) => {
    const details = auditDetails.safeParse(parseJson<unknown>(data))
    return {...row, data: details.success ? details.data : {}}
  }), result.current, result.total)
})
