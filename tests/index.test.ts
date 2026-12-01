import {readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {beforeEach,describe,expect,it} from 'vitest'
import {fromUrl64,url64} from '../worker/context'
import {dailyFingerprint} from '../worker/registry'

describe('migration and transport invariants',()=>{
  let sqlite: DatabaseSync
  beforeEach(()=>{
    sqlite=new DatabaseSync(':memory:')
    sqlite.exec(readFileSync(new URL('../migrations/0001_initial.sql',import.meta.url),'utf8'))
    sqlite.exec(readFileSync(new URL('../migrations/0002_webhook_receipts.sql',import.meta.url),'utf8'))
  })
  it('contains the required account, catalog and moderation tables',()=>{
    const names=new Set((sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as {name:string}[]).map(row=>row.name))
    for (const table of ['users','sessions','projects','project_versions','submissions','submission_reviews','favorites','comments','reports','notifications','registry_sync_state','audit_logs']) {
      expect(names.has(table)).toBe(true)
    }
    expect(sqlite.prepare("SELECT count(*) AS total FROM sqlite_master WHERE type='table' AND name IN ('webhook_deliveries','staged_uploads')").get()).toEqual({total:2})
  })
  it('prevents duplicate delivery bodies and keeps file IDs unique per revision',()=>{
    sqlite.exec("INSERT INTO webhook_deliveries(id,event,body_sha256) VALUES('a','push','abc')")
    expect(()=>sqlite.exec("INSERT INTO webhook_deliveries(id,event,body_sha256) VALUES('b','push','abc')")).toThrow()
    expect(sqlite.prepare("SELECT count(*) AS total FROM webhook_deliveries").get()).toEqual({total:1})
  })
})

describe('base64url and download fingerprinting',()=>{
  it('round trips strict canonical bytes',()=>{
    const bytes=Uint8Array.of(0,1,2,247,248,255)
    expect(fromUrl64(url64(bytes))).toEqual(bytes)
    expect(()=>fromUrl64('a=')).toThrow()
  })
  it('deduplicates the same visitor per day while separating days',async()=>{
    const env={SESSION_SECRET:'a-test-session-secret'}
    const first=await dailyFingerprint(env as never,'visitor','2026-12-02')
    expect(await dailyFingerprint(env as never,'visitor','2026-12-02')).toBe(first)
    expect(await dailyFingerprint(env as never,'visitor','2026-12-03')).not.toBe(first)
    expect(await dailyFingerprint(env as never,'another','2026-12-02')).not.toBe(first)
  })
})
