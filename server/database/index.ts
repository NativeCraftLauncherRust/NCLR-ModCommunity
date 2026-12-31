import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { config, defaults, type Feature } from '../config.ts'

export type Row = Record<string, string | number | null>
export const now = () => new Date().toISOString()
export const seconds = () => Math.floor(Date.now() / 1000)
export const id = () => randomUUID()
export const json = (data: unknown) => JSON.stringify(data)
export const parse = <T>(value: unknown): T => JSON.parse(String(value)) as T
export const dbPath = join(config.data, 'database/community.sqlite')
mkdirSync(join(config.data, 'database'), { recursive: true, mode: 0o700 })
process.umask(0o077)
export const db = new DatabaseSync(dbPath, { timeout: 6000 })
db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS migrations(name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)')
export const one = <T = Row>(sql: string, ...args: SQLInputValue[]) => db.prepare(sql).get(...args) as T | undefined
export const all = <T = Row>(sql: string, ...args: SQLInputValue[]) => db.prepare(sql).all(...args) as T[]
export const run = (sql: string, ...args: SQLInputValue[]) => Number(db.prepare(sql).run(...args).changes)
export function transaction<T>(action: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = action()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
const migrations = new URL('.', import.meta.url)
for (const name of readdirSync(migrations).filter(name => /^\d+\.sql$/.test(name)).sort()) {
  transaction(() => {
    if (one('SELECT 1 FROM migrations WHERE name=?', name)) return
    db.exec(readFileSync(new URL(name, migrations), 'utf8'))
    run('INSERT INTO migrations VALUES(?,?)', name, now())
  })
}
export function feature(key: Feature) {
  const saved = one<{ value: string }>('SELECT value FROM settings WHERE key=?', key)
  return saved ? saved.value === '1' : defaults[key]
}
export const putSetting = (key: string, value: string) => run('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, value)
export const audit = (actor: string | null, action: string, target: string, data: unknown = {}) =>
  run('INSERT INTO audit(actor,action,target,data,created_at) VALUES(?,?,?,?,?)', actor, action, target, json(data), now())
export function queueEmail(event: 'notification' | 'review', recipient: string, user: string, data: unknown) {
  const mail = id()
  run('INSERT INTO email_outbox(id,event,recipient,user_id,data,created_at) VALUES(?,?,?,?,?,?)',
    mail, event, recipient.toLowerCase(), user, json(data), now())
  enqueue('email', mail)
  return mail
}
export function notify(user: string, kind: string, data: unknown) {
  const setting = one<{ preferences: string; email: string | null; email_verified: number }>(
    'SELECT preferences,email,email_verified FROM users WHERE id=? AND disabled=0', user)
  if (setting && parse<Record<string,boolean>>(setting.preferences)[kind] !== false) {
    const notification = id(), createdAt = now()
    run('INSERT INTO notifications VALUES(?,?,?,?,NULL,?)', notification, user, kind, json(data), createdAt)
    if (setting.email && setting.email_verified === 1)
      queueEmail('notification', setting.email, user, { notificationId: notification, kind, data, createdAt })
  }
}
export function notifyReviewers(submitter: string, data: { project: string; projectName: string; version: string; newProject: boolean }) {
  const recipients = all<{ id: string; email: string }>(`SELECT DISTINCT u.id,u.email FROM users u JOIN roles r ON r.user_id=u.id
    WHERE u.disabled=0 AND u.email IS NOT NULL AND u.email_verified=1 AND u.id<>?
      AND r.role IN ('reviewer','admin','superadmin') ORDER BY u.id`, submitter)
  const username = one<{ username: string }>('SELECT username FROM users WHERE id=?', submitter)?.username ?? ''
  const sentTo = new Set<string>()
  for (const user of recipients) {
    const address = user.email.toLowerCase()
    if (sentTo.has(address)) continue
    sentTo.add(address)
    queueEmail('review', user.email, user.id, { ...data, submitter: username, submittedAt: now() })
  }
}
export function enqueue(kind: string, target: string) {
  run('INSERT INTO jobs(id,kind,target,available) VALUES(?,?,?,?)', id(), kind, target, seconds())
}
export function reindex(project: string) {
  run('DELETE FROM project_search WHERE id=?', project)
  run(`INSERT INTO project_search SELECT p.id,p.name||' '||p.internal_id||' '||p.summary||' '||p.description||' '||
    p.tags||' '||p.authors||' '||u.username||' '||u.display_name FROM projects p JOIN users u ON u.id=p.owner_id
    WHERE p.id=? AND p.status='published'`, project)
}
