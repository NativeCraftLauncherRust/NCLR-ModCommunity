import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { audit, json, parse, run, seconds, transaction } from '../database/index.ts'
import { all, one } from '../database/index.ts'
import { body, digest, fail, paged, page, requireSession, router, secret, throttle, type C, type Session } from '../http.ts'
import { checkPassword, hashPassword } from '../auth/password.ts'

export const rooms = router()

const START_TTL = 15 * 60
const SEAT_TTL = 5 * 60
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
  lobby: number
  hidden: number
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
const modToken = displayText(64).refine(value => Buffer.byteLength(value) <= 64)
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
const secretSeat = () => randomBytes(16).toString('hex')
const seat = z.string().regex(/^[a-f0-9]{32}$/)
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const seatSchema = z.object({ seat }).strict()
const lobbySchema = seatSchema.extend({ after: z.number().int().nonnegative().optional(), knownMods: hash.optional() })
const accessSchema = z.object({
  code: z.string().regex(/^\d{6}$/),
  connected: z.array(hash).max(7),
  kick: hash.optional(),
}).strict()
const createSchema = z.object({
  hidden: z.boolean().optional(),
  lobby: z.boolean().optional(),
  requiredMods: requiredMods.optional(),
  password: z.string().max(64).nullable().optional(),
  gameVersion: displayText(64).nullable().optional(),
}).strict()
const joinSchema = z.object({
  lobby: z.boolean().optional(),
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
    run('DELETE FROM launcher_room_members WHERE lease_until IS NOT NULL AND lease_until<=?', at)
    run(`UPDATE launcher_rooms SET status='closed',code=NULL,updated_at=?
      WHERE status IN ('starting','open') AND expires_at<=?`, at, at)
  })
}

function roomRow(id: string) {
  return one<RoomRow>(`SELECT r.id,r.host_id AS hostId,u.username AS hostUsername,u.display_name AS hostDisplayName,
      r.password_hash AS passwordHash,r.game_version AS gameVersion,r.capacity,r.lobby,r.hidden,r.token_hash AS tokenHash,
      r.status,r.code,r.required_mods AS requiredMods,r.created_at AS createdAt,r.updated_at AS updatedAt,r.expires_at AS expiresAt
    FROM launcher_rooms r JOIN users u ON u.id=r.host_id WHERE r.id=?`, id)
}

function publicRoom(row: RoomRow, session: Session, omitMods = false) {
  const memberCount = one<{ count: number }>('SELECT count(*) AS count FROM launcher_room_members WHERE room_id=?', row.id)?.count ?? 0
  return {
    id: row.id,
    host: { username: row.hostUsername, displayName: row.hostDisplayName },
    gameVersion: row.gameVersion,
    status: row.status,
    passwordProtected: !!row.passwordHash,
    lobby: !!row.lobby,
    hidden: !!row.hidden,
    capacity: row.capacity,
    memberCount,
    requiredMods: omitMods ? undefined : parse<RequiredMod[]>(row.requiredMods),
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
      NULL AS passwordHash,r.game_version AS gameVersion,r.capacity,r.lobby,r.hidden,NULL AS tokenHash,r.status,NULL AS code,
      r.required_mods AS requiredMods,r.created_at AS createdAt,r.updated_at AS updatedAt,r.expires_at AS expiresAt,
      (r.password_hash IS NOT NULL) AS passwordProtected,
      (SELECT count(*) FROM launcher_room_members m WHERE m.room_id=r.id) AS memberCount,
      (r.host_id=?) AS isHost,
      EXISTS(SELECT 1 FROM launcher_room_members m WHERE m.room_id=r.id AND m.user_id=?) AS joined
    FROM launcher_rooms r JOIN users u ON u.id=r.host_id
    WHERE r.hidden=0 AND r.status IN ('starting','open') AND r.expires_at>?
    ORDER BY CASE r.status WHEN 'open' THEN 0 ELSE 1 END,r.created_at DESC,r.id
    LIMIT ? OFFSET ?`, session.user_id, session.user_id, at, p.limit + 1, p.offset)
  const items = rows.slice(0, p.limit).map(row => ({
    id: row.id,
    host: { username: row.hostUsername, displayName: row.hostDisplayName },
    gameVersion: row.gameVersion,
    status: row.status,
    passwordProtected: !!row.passwordProtected,
    lobby: !!row.lobby,
    hidden: !!row.hidden,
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

rooms.get('/rooms/:id', c => {
  const session = requireSession(c)
  throttle('room-lookup', session.user_id, 60, 600)
  const id = c.req.param('id') ?? ''
  if (!/^\d{8}$/.test(id)) fail(404, 'room_not_found', 'Room not found.')
  expireRooms(seconds())
  const room = liveRoom(id)
  checkKick(id, session.user_id)
  c.header('Cache-Control', 'private, no-store')
  return c.json({ room: publicRoom(room, session) })
})

rooms.post('/rooms', async c => {
  const session = requireSession(c)
  throttle('room-create', session.user_id, 20, 3600)
  const input = await body(c, createSchema, 512 * 1024)
  const passwordHash = input.password ? await hashPassword(input.password) : null
  const at = seconds()
  const token = secret()
  const hostSeat = secretSeat()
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
    run(`INSERT INTO launcher_rooms(id,host_id,password_hash,game_version,capacity,token_hash,status,lobby,hidden,required_mods,created_at,updated_at,expires_at)
      VALUES(?,?,?,?,?,?,'starting',?,?,?,?,?,?)`, roomId, session.user_id, passwordHash, input.gameVersion ?? null,
      ROOM_CAPACITY, digest(token), input.lobby ? 1 : 0, input.hidden ? 1 : 0, json(input.requiredMods ?? []), at, at, at + START_TTL)
    run("INSERT INTO launcher_room_members(room_id,user_id,role,joined_at,seat) VALUES(?,?,'host',?,?)", roomId, session.user_id, at, hostSeat)
    audit(session.user_id, 'room.create', roomId, { gameVersion: input.gameVersion ?? null, passwordProtected: !!passwordHash })
    return roomRow(roomId)!
  })
  return c.json({ room: publicRoom(room, session), roomToken: token, seat: hostSeat }, 201)
})

rooms.post('/rooms/:id/join', async c => {
  const session = requireSession(c)
  const id = c.req.param('id') ?? ''
  if (!/^\d{8}$/.test(id)) fail(404, 'room_not_found', 'Room not found.')
  const input = await body(c, joinSchema)
  throttle('room-join', session.user_id, 120, 600)
  const at = seconds()
  expireRooms(at)
  const room = liveRoom(id)
  if (room.hostId === session.user_id) fail(409, 'room_owner', 'You already own this room.')
  if (room.lobby && !input.lobby) fail(409, 'room_update_required', 'Update your launcher for lobby admission.')
  if (room.status !== 'open' && !room.lobby) fail(409, 'room_not_ready', 'The host is still starting the game.')

  const superadmin = session.roles.includes('superadmin')
  let passwordBypassed = false
  if (room.passwordHash && !superadmin) {
    if (!input.password) fail(403, 'room_password_required', 'This room requires a password.')
    throttle('room-password', `${session.user_id}:${room.id}`, 12, 600)
    if (!await checkPassword(input.password, room.passwordHash)) fail(403, 'invalid_room_password', 'The room password is invalid.')
  } else if (room.passwordHash && superadmin) {
    passwordBypassed = true
  }

  // Password verification yields. Re-read status, bans, and capacity under the write lock.
  const now = seconds()
  expireRooms(now)
  const joined = transaction(() => {
    const current = liveRoom(id)
    checkKick(id, session.user_id)
    const existing = membership(id, session.user_id)
    const count = one<{ n: number }>('SELECT count(*) AS n FROM launcher_room_members WHERE room_id=?', id)!.n
    if (!existing && count >= current.capacity) fail(409, 'room_full', 'This room is full.')
    const seat = existing?.seat ?? secretSeat()
    run(`INSERT INTO launcher_room_members(room_id,user_id,role,joined_at,seat,lease_until) VALUES(?,?,'member',?,?,?)
      ON CONFLICT(room_id,user_id) DO UPDATE SET lease_until=excluded.lease_until`,
      id, session.user_id, now, seat, input.lobby ? now + SEAT_TTL : null)
    if (!existing) audit(session.user_id, 'room.join', id, { passwordBypassed })
    const info = publicRoom(current, session)
    return { room: info, seat, code: current.lobby ? null : current.code, passwordBypassed, requiredMods: info.requiredMods }
  })
  return c.json(joined)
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
    audit(session.user_id, 'room.close', room.id)
  })
  return c.body(null, 204)
})

rooms.post('/rooms/:id/report', async c => {
  if (!/^\d{8}$/.test(c.req.param('id'))) fail(404, 'room_not_found', 'Room not found.')
  if (!c.req.header('x-nclr-room-token')) fail(401, 'room_token_required', 'A valid room token is required.')
  const input = await body(c, reportSchema, 512 * 1024)
  const at = seconds()
  const room = authorizeRoom(c, at)
  if (room.status === 'closed' || room.status === 'failed') {
    if (input.status === 'closed') return c.json({ roomId: room.id, status: 'closed', expiresAt: room.expiresAt })
    fail(410, 'room_closed', 'This room is closed.')
  }
  if (input.status === 'closed' || input.status === 'failed') {
    transaction(() => {
      run('UPDATE launcher_rooms SET status=?,code=NULL,required_mods=?,updated_at=?,expires_at=? WHERE id=?',
        input.status, json(input.requiredMods ?? []), at, at, room.id)
      audit(room.hostId, 'room.engine.' + input.status, room.id)
    })
    return c.json({ roomId: room.id, status: input.status, expiresAt: at })
  }
  const expiresAt = at + ACTIVE_TTL
  run(`UPDATE launcher_rooms SET status='open',code=?,required_mods=?,updated_at=?,expires_at=? WHERE id=?`,
    input.code!, json(input.requiredMods!), at, expiresAt, room.id)
  return c.json({ roomId: room.id, status: 'open', expiresAt })
})

function liveRoom(id: string) {
  const room = roomRow(id)
  if (!room) fail(404, 'room_not_found', 'Room not found.')
  if (room.status === 'failed') fail(409, 'room_failed', 'The host could not start this room.')
  if (room.status === 'closed' || room.expiresAt <= seconds()) fail(410, 'room_closed', 'This room is closed.')
  return room
}

function checkKick(id: string, user: string) {
  if (one('SELECT 1 FROM launcher_room_kicks WHERE room_id=? AND user_id=?', id, user))
    fail(403, 'room_kicked', 'The host removed you from this room.')
}

function membership(id: string, user: string) {
  return one<{seat: string; role: 'host'|'member'; lease: number|null}>(
    'SELECT seat,role,lease_until AS lease FROM launcher_room_members WHERE room_id=? AND user_id=?', id, user)
}

function requireSeat(id: string, user: string, seat: string) {
  const at = seconds()
  expireRooms(at)
  const room = liveRoom(id)
  checkKick(id, user)
  const member = membership(id, user)
  if (member?.seat !== seat) fail(403, 'room_membership_lost', 'This admission has expired.')
  // Coalesce lease renewals to avoid writing on every lobby refresh.
  if (member.role === 'host') {
    if (room.status === 'starting' && room.expiresAt < at + START_TTL - 60)
      run("UPDATE launcher_rooms SET expires_at=? WHERE id=? AND status='starting'", at + START_TTL, id)
  } else if (member.lease && member.lease < at + SEAT_TTL - 60) {
    run('UPDATE launcher_room_members SET lease_until=? WHERE seat=?', at + SEAT_TTL, seat)
  }
  return room
}

rooms.post('/rooms/:id/lobby', async c => {
  const session = requireSession(c)
  const input = await body(c, lobbySchema, 1024)
  const room = requireSeat(c.req.param('id'), session.user_id, input.seat)
  const members = all<{seat: string; username: string; displayName: string; avatar: string|null; role: string; ready: number}>(
    `SELECT m.seat,u.username,u.display_name AS displayName,u.avatar,m.role,m.ready
     FROM launcher_room_members m JOIN users u ON u.id=m.user_id WHERE m.room_id=?
     ORDER BY m.role,(m.user_id=?) DESC,m.joined_at,m.rowid`, room.id, session.user_id).map(m => ({ ...m, ready: !!m.ready }))
  const messages = all(`SELECT t.id,t.text,t.sent_at AS sentAt,u.username,u.display_name AS displayName,u.avatar
    FROM launcher_room_chat t JOIN users u ON u.id=t.user_id
    WHERE t.room_id=? AND t.id>? ORDER BY t.id DESC LIMIT 80`, room.id, input.after ?? 0).reverse()
  const modRevision = digest(room.requiredMods)
  return c.json({ room: publicRoom(room, session, input.knownMods === modRevision), modRevision, members, messages })
})

rooms.post('/rooms/:id/chat', async c => {
  const session = requireSession(c)
  const input = await body(c, seatSchema.extend({
    text: z.string().trim().min(1).max(300).refine(text => !/[\p{Cc}\u2028\u2029]/u.test(text)),
  }), 2048)
  const room = requireSeat(c.req.param('id'), session.user_id, input.seat)
  throttle('room-chat', session.user_id, 8, 10)
  transaction(() => {
    run('INSERT INTO launcher_room_chat(room_id,user_id,text,sent_at) VALUES(?,?,?,?)',
      room.id, session.user_id, input.text, seconds())
    run(`DELETE FROM launcher_room_chat WHERE room_id=? AND id <=
      (SELECT id FROM launcher_room_chat WHERE room_id=? ORDER BY id DESC LIMIT 1 OFFSET 80)`, room.id, room.id)
  })
  return c.body(null, 204)
})

rooms.post('/rooms/:id/ready', async c => {
  const session = requireSession(c)
  const input = await body(c, seatSchema.extend({ ready: z.boolean() }), 1024)
  requireSeat(c.req.param('id'), session.user_id, input.seat)
  run('UPDATE launcher_room_members SET ready=? WHERE seat=? AND user_id=?', input.ready ? 1 : 0, input.seat, session.user_id)
  return c.body(null, 204)
})

function kick(room: RoomRow, user: string) {
  if (room.hostId === user) fail(409, 'room_kick_self', 'The host must close the room to leave.')
  run('INSERT OR IGNORE INTO launcher_room_kicks(room_id,user_id) VALUES(?,?)', room.id, user)
  run('DELETE FROM launcher_room_members WHERE room_id=? AND user_id=?', room.id, user)
  audit(room.hostId, 'room.kick', room.id, { user })
}

rooms.post('/rooms/:id/kick', async c => {
  const session = requireSession(c)
  const input = await body(c, seatSchema.extend({ target: seat }), 1024)
  const room = requireSeat(c.req.param('id'), session.user_id, input.seat)
  if (room.hostId !== session.user_id) fail(403, 'room_host_required', 'Only the host may remove a member.')
  transaction(() => {
    const target = one<{user_id:string}>('SELECT user_id FROM launcher_room_members WHERE room_id=? AND seat=?',
      room.id, input.target)
    if (!target) fail(404, 'room_member_gone', 'The member has already left.')
    kick(room, target.user_id)
  })
  return c.body(null, 204)
})

rooms.post('/rooms/:id/leave', async c => {
  const session = requireSession(c)
  const id = c.req.param('id')
  const input = await body(c, seatSchema, 1024)
  transaction(() => {
    const member = membership(id, session.user_id)
    // Retrying a lost response must never release a subsequent admission.
    if (member?.seat !== input.seat) return
    if (member.role === 'host') {
      const at = seconds()
      run("UPDATE launcher_rooms SET status='closed',code=NULL,updated_at=?,expires_at=? WHERE id=? AND host_id=?",
        at, at, id, session.user_id)
      audit(session.user_id, 'room.close', id)
    } else {
      run('DELETE FROM launcher_room_members WHERE room_id=? AND seat=? AND user_id=?', id, input.seat, session.user_id)
      audit(session.user_id, 'room.leave', id)
    }
  })
  return c.body(null, 204)
})

// Only a current guest can mint a game admission. The hash is bound to the
// seat, so removing the seat also invalidates a previously issued credential.
rooms.post('/rooms/:id/launch', async c => {
  const session = requireSession(c)
  const input = await body(c, seatSchema, 1024)
  const room = requireSeat(c.req.param('id'), session.user_id, input.seat)
  if (room.hostId === session.user_id) return c.json({ room: publicRoom(room, session) })
  if (room.status !== 'open' || !room.code) fail(409, 'room_not_ready', 'The host has not opened the world yet.')
  const ticket = room.lobby ? secret() : null
  run('UPDATE launcher_room_members SET ticket_hash=?,lease_until=? WHERE seat=?',
    ticket ? digest(ticket) : null, room.lobby ? seconds() + START_TTL : null, input.seat)
  return c.json({ room: publicRoom(room, session), code: room.code, ticket })
})

// The host engine renews connected seats and checks revocations independently
// of the launcher's UI. It never receives account tokens or chat history.
rooms.post('/rooms/:id/access', async c => {
  if (!c.req.header('x-nclr-room-token')) fail(401, 'room_token_required', 'A valid room token is required.')
  const input = await body(c, accessSchema, 2048)
  const at = seconds()
  const room = authorizeRoom(c, at)
  if (!room.lobby || room.status !== 'open' || room.code !== input.code)
    fail(410, 'room_closed', 'This signaling session is no longer active.')
  const allowed = transaction(() => {
    const members = all<{user_id:string; ticket_hash:string; lease_until:number}>(
      `SELECT m.user_id,m.ticket_hash,m.lease_until FROM launcher_room_members m JOIN users u ON u.id=m.user_id
       WHERE m.room_id=? AND m.role='member' AND m.ticket_hash IS NOT NULL AND u.disabled=0`, room.id)
    const allowed = []
    for (const member of members) {
      if (input.kick === member.ticket_hash) {
        kick(room, member.user_id)
        continue
      }
      if (member.lease_until < at + SEAT_TTL - 60 && input.connected.includes(member.ticket_hash))
        run('UPDATE launcher_room_members SET lease_until=? WHERE room_id=? AND user_id=?',
          at + SEAT_TTL, room.id, member.user_id)
      allowed.push(member.ticket_hash)
    }
    return allowed
  })
  return c.json({ allowed })
})
