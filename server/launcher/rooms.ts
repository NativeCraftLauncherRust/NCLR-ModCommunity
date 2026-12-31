import { randomInt, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { audit, json, parse, run, seconds, transaction } from '../database/index.ts'
import { all, one } from '../database/index.ts'
import { body, digest, fail, paged, page, requireSession, router, secret, throttle, type C, type Session } from '../http.ts'
import { checkPassword, hashPassword } from '../auth/password.ts'

export const rooms = router()

const START_TTL = 15 * 60
const ACTIVE_TTL = 3 * 60
const ROOM_CAPACITY = 8
const MAX_REQUIRED_MODS = 1024

export type RequiredMod = { id: string; version: string; side: 'both' | 'server' }
type RoomRow = {
  id: string
  hostId: string
  hostUsername: string
  hostDisplayName: string
  passwordHash: string | null
  gameVersion: string | null
  capacity: number
  tokenHash: string
  status: 'starting' | 'open' | 'closed' | 'failed'
  code: string | null
  requiredMods: string
  createdAt: number
  updatedAt: number
  expiresAt: number
}
type PublicRoomRow = Omit<RoomRow, 'passwordHash' | 'tokenHash' | 'code'> & {
  passwordProtected: number
  memberCount: number
  isHost: number
  joined: number
}

// Reject control characters in identifiers, versions and displayed game
// versions while still allowing normal punctuation used by mod versions.
// eslint-disable-next-line no-control-regex
const displayText = (max: number) => z.string().min(1).max(max).refine(value => !/[\x00-\x1f\x7f]/.test(value), 'Control characters are not allowed.')
const modToken = displayText(64)
const requiredMod = z.object({
  id: modToken,
  version: modToken,
  side: z.enum(['both', 'server']),
}).strict()
const requiredMods = z.array(requiredMod).max(MAX_REQUIRED_MODS).superRefine((items, ctx) => {
  const seen = new Set<string>()
  for (const [index, item] of items.entries()) {
    if (seen.has(item.id)) {
      ctx.addIssue({ code: 'custom', path: [index], message: 'Duplicate required mod.' })
      return
    }
    seen.add(item.id)
  }
})
const createSchema = z.object({
  password: z.string().max(64).nullable().optional(),
  gameVersion: displayText(64).nullable().optional(),
}).strict()
const joinSchema = z.object({
  password: z.string().max(64).optional(),
}).strict()
const reportSchema = z.object({
  status: z.enum(['open', 'closed', 'failed']),
  code: z.string().regex(/^\d{6}$/).nullable().optional(),
  requiredMods: requiredMods.optional(),
}).strict().superRefine((value, ctx) => {
  if (value.status === 'open' && (!value.code || !value.requiredMods)) {
    ctx.addIssue({ code: 'custom', path: ['code'], message: 'Open rooms require a six-digit code and requiredMods.' })
  }
  if (value.status !== 'open' && value.code) {
    ctx.addIssue({ code: 'custom', path: ['code'], message: 'Only open rooms carry a signaling code.' })
  }
})

function sameDigest(left: string, right: string) {
  const a = Buffer.from(left, 'hex')
  const b = Buffer.from(right, 'hex')
  return a.length === b.length && timingSafeEqual(a, b)
}

function expireRooms(at: number) {
  transaction(() => {
    run(`DELETE FROM launcher_room_members WHERE room_id IN (
      SELECT id FROM launcher_rooms WHERE status IN ('starting','open') AND expires_at<=?)`, at)
    run(`UPDATE launcher_rooms SET status='closed',code=NULL,updated_at=?
      WHERE status IN ('starting','open') AND expires_at<=?`, at, at)
  })
}

function roomRow(id: string) {
  return one<RoomRow>(`SELECT r.id,r.host_id AS hostId,u.username AS hostUsername,u.display_name AS hostDisplayName,
      r.password_hash AS passwordHash,r.game_version AS gameVersion,r.capacity,r.token_hash AS tokenHash,
      r.status,r.code,r.required_mods AS requiredMods,r.created_at AS createdAt,r.updated_at AS updatedAt,r.expires_at AS expiresAt
    FROM launcher_rooms r JOIN users u ON u.id=r.host_id WHERE r.id=?`, id)
}

function publicRoom(row: RoomRow, session: Session) {
  const memberCount = one<{ count: number }>('SELECT count(*) AS count FROM launcher_room_members WHERE room_id=?', row.id)?.count ?? 0
  return {
    id: row.id,
    host: { username: row.hostUsername, displayName: row.hostDisplayName },
    gameVersion: row.gameVersion,
    status: row.status,
    passwordProtected: !!row.passwordHash,
    capacity: row.capacity,
    memberCount,
    requiredMods: parse<RequiredMod[]>(row.requiredMods),
    isHost: row.hostId === session.user_id,
    joined: !!one('SELECT 1 FROM launcher_room_members WHERE room_id=? AND user_id=?', row.id, session.user_id),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    expiresAt: row.expiresAt,
  }
}

function authorizeRoom(c: C, at: number) {
  const token = c.req.header('x-nclr-room-token') ?? ''
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) fail(401, 'room_token_required', 'A valid room token is required.')
  const id = c.req.param('id') ?? ''
  const room = roomRow(id)
  if (!room) fail(404, 'room_not_found', 'Room not found.')
  if (!sameDigest(digest(token), room.tokenHash)) fail(403, 'invalid_room_token', 'The room token is invalid.')
  expireRooms(at)
  const current = roomRow(id)
  if (!current) fail(404, 'room_not_found', 'Room not found.')
  return current
}

rooms.get('/rooms', c => {
  const session = requireSession(c)
  const at = seconds()
  expireRooms(at)
  const p = page(c)
  const rows = all<PublicRoomRow>(`SELECT r.id,r.host_id AS hostId,u.username AS hostUsername,u.display_name AS hostDisplayName,
      NULL AS passwordHash,r.game_version AS gameVersion,r.capacity,NULL AS tokenHash,r.status,NULL AS code,
      r.required_mods AS requiredMods,r.created_at AS createdAt,r.updated_at AS updatedAt,r.expires_at AS expiresAt,
      (r.password_hash IS NOT NULL) AS passwordProtected,
      (SELECT count(*) FROM launcher_room_members m WHERE m.room_id=r.id) AS memberCount,
      (r.host_id=?) AS isHost,
      EXISTS(SELECT 1 FROM launcher_room_members m WHERE m.room_id=r.id AND m.user_id=?) AS joined
    FROM launcher_rooms r JOIN users u ON u.id=r.host_id
    WHERE r.status IN ('starting','open') AND r.expires_at>?
    ORDER BY CASE r.status WHEN 'open' THEN 0 ELSE 1 END,r.created_at DESC,r.id
    LIMIT ? OFFSET ?`, session.user_id, session.user_id, at, p.limit + 1, p.offset)
  const items = rows.slice(0, p.limit).map(row => ({
    id: row.id,
    host: { username: row.hostUsername, displayName: row.hostDisplayName },
    gameVersion: row.gameVersion,
    status: row.status,
    passwordProtected: !!row.passwordProtected,
    capacity: row.capacity,
    memberCount: row.memberCount,
    requiredMods: parse<RequiredMod[]>(row.requiredMods),
    isHost: !!row.isHost,
    joined: !!row.joined,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    expiresAt: row.expiresAt,
  }))
  return c.json({ version: 1, ...paged(items, p), serverTime: at })
})

rooms.post('/rooms', async c => {
  const session = requireSession(c)
  throttle('room-create', session.user_id, 20, 3600)
  const input = await body(c, createSchema)
  const passwordHash = input.password ? await hashPassword(input.password) : null
  const at = seconds()
  const token = secret()
  expireRooms(at)
  const room = transaction(() => {
    let roomId = ''
    for (let attempt = 0; attempt < 16; attempt++) {
      const candidate = String(randomInt(10_000_000, 100_000_000))
      if (!one('SELECT 1 FROM launcher_rooms WHERE id=?', candidate)) {
        roomId = candidate
        break
      }
    }
    if (!roomId) fail(503, 'room_id_unavailable', 'Could not allocate a room ID. Try again.')
    run(`INSERT INTO launcher_rooms(id,host_id,password_hash,game_version,capacity,token_hash,status,required_mods,created_at,updated_at,expires_at)
      VALUES(?,?,?,?,?,?,'starting','[]',?,?,?)`, roomId, session.user_id, passwordHash, input.gameVersion ?? null,
      ROOM_CAPACITY, digest(token), at, at, at + START_TTL)
    run("INSERT INTO launcher_room_members(room_id,user_id,role,joined_at) VALUES(?,?,'host',?)", roomId, session.user_id, at)
    audit(session.user_id, 'room.create', roomId, { gameVersion: input.gameVersion ?? null, passwordProtected: !!passwordHash })
    return roomRow(roomId)!
  })
  return c.json({ room: publicRoom(room, session), roomToken: token }, 201)
})

rooms.post('/rooms/:id/join', async c => {
  const session = requireSession(c)
  const id = c.req.param('id') ?? ''
  if (!/^\d{8}$/.test(id)) fail(404, 'room_not_found', 'Room not found.')
  const input = await body(c, joinSchema)
  throttle('room-join', session.user_id, 120, 600)
  const at = seconds()
  expireRooms(at)
  const room = roomRow(id)
  if (!room) fail(404, 'room_not_found', 'Room not found.')
  if (room.hostId === session.user_id) fail(409, 'room_owner', 'You already own this room.')
  if (room.status === 'closed') fail(410, 'room_closed', 'This room is closed.')
  if (room.status === 'failed') fail(409, 'room_failed', 'The host could not start this room.')
  if (room.status !== 'open' || !room.code) fail(409, 'room_not_ready', 'The host is still starting the game. Try again shortly.')

  const superadmin = session.roles.includes('superadmin')
  let passwordBypassed = false
  if (room.passwordHash && !superadmin) {
    if (!input.password) fail(403, 'room_password_required', 'This room requires a password.')
    throttle('room-password', `${session.user_id}:${room.id}`, 12, 600)
    if (!await checkPassword(input.password, room.passwordHash)) fail(403, 'invalid_room_password', 'The room password is invalid.')
  } else if (room.passwordHash && superadmin) {
    passwordBypassed = true
  }

  const joined = transaction(() => {
    const existing = !!one('SELECT 1 FROM launcher_room_members WHERE room_id=? AND user_id=?', room.id, session.user_id)
    const members = one<{ count: number }>('SELECT count(*) AS count FROM launcher_room_members WHERE room_id=?', room.id)?.count ?? 0
    if (!existing && members >= room.capacity) fail(409, 'room_full', 'This room is full.')
    run(`INSERT INTO launcher_room_members(room_id,user_id,role,joined_at) VALUES(?,?,'member',?)
      ON CONFLICT(room_id,user_id) DO UPDATE SET joined_at=excluded.joined_at`, room.id, session.user_id, at)
    if (!existing) audit(session.user_id, 'room.join', room.id, { passwordBypassed })
    return publicRoom(room, session)
  })
  return c.json({
    room: joined,
    code: room.code,
    passwordBypassed,
    requiredMods: parse<RequiredMod[]>(room.requiredMods),
  })
})

rooms.post('/rooms/:id/close', c => {
  const session = requireSession(c)
  const at = seconds()
  expireRooms(at)
  const id = c.req.param('id')
  if (!/^\d{8}$/.test(id)) fail(404, 'room_not_found', 'Room not found.')
  const room = roomRow(id)
  if (!room) fail(404, 'room_not_found', 'Room not found.')
  if (room.hostId !== session.user_id && !session.roles.includes('superadmin'))
    fail(403, 'forbidden', 'Only the room owner or a super administrator can close this room.')
  transaction(() => {
    run("UPDATE launcher_rooms SET status='closed',code=NULL,updated_at=?,expires_at=? WHERE id=?", at, at, room.id)
    run('DELETE FROM launcher_room_members WHERE room_id=?', room.id)
    audit(session.user_id, 'room.close', room.id)
  })
  return c.body(null, 204)
})

rooms.post('/rooms/:id/report', async c => {
  const at = seconds()
  if (!/^\d{8}$/.test(c.req.param('id'))) fail(404, 'room_not_found', 'Room not found.')
  const room = authorizeRoom(c, at)
  const input = await body(c, reportSchema, 512 * 1024)
  if (room.status === 'closed' || room.status === 'failed') {
    if (input.status === 'closed') return c.json({ roomId: room.id, status: 'closed', expiresAt: room.expiresAt })
    fail(410, 'room_closed', 'This room is closed.')
  }
  if (input.status === 'closed' || input.status === 'failed') {
    transaction(() => {
      run('UPDATE launcher_rooms SET status=?,code=NULL,required_mods=?,updated_at=?,expires_at=? WHERE id=?',
        input.status, json(input.requiredMods ?? []), at, at, room.id)
      run('DELETE FROM launcher_room_members WHERE room_id=?', room.id)
      audit(room.hostId, 'room.engine.' + input.status, room.id)
    })
    return c.json({ roomId: room.id, status: input.status, expiresAt: at })
  }
  const expiresAt = at + ACTIVE_TTL
  run(`UPDATE launcher_rooms SET status='open',code=?,required_mods=?,updated_at=?,expires_at=? WHERE id=?`,
    input.code!, json(input.requiredMods!), at, expiresAt, room.id)
  return c.json({ roomId: room.id, status: 'open', expiresAt })
})
