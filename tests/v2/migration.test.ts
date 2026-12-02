import { spawnSync } from 'node:child_process'
import { mkdtempSync,rmSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join,resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test,expect } from 'vitest'

test('offline D1 migration preserves stable identity, ownership, relationships and roles',()=>{
  const root=mkdtempSync(join(tmpdir(),'nclr-migration-'))
  const data=join(root,'data')
  const exportFile=join(root,'export.json')
  const date='2026-12-02T00:00:00.000Z'
  writeFileSync(exportFile,JSON.stringify({
    schemaVersion:1,exportedAt:date,tables:{
      users:[
        {id:'old-user-1',username:'old-creator',display_name:'Creator',disabled:0,bio:'Mod author',created_at:date},
        {id:'old-user-2',username:'old-reader',display_name:'Reader',disabled:0,bio:'',created_at:date},
      ],
      user_identities:[{provider:'github',provider_id:'87654321',user_id:'old-user-1'}],
      user_roles:[{user_id:'old-user-1',role:'developer'}],
      registry_sync_state:[{id:1,active_revision:1}],
      projects:[{id:'archive-draft',owner_id:'old-user-1',internal_id:'archive_draft',created_at:date,updated_at:date,
        draft:JSON.stringify({name:'Draft',summary:'A legacy draft',license:'MIT',categories:['utility']})}],
      project_members:[{project_id:'archive-draft',user_id:'old-user-2',role:'maintainer'}],
      favorites:[{user_id:'old-user-2',project_id:'archive-draft',created_at:date}],
      follows:[{user_id:'old-user-2',followed_id:'old-user-1'}],
      comments:[{id:'old-comment',project_id:'archive-draft',user_id:'old-user-2',body:'Legacy message',status:'visible',created_at:date}],
      notifications:[{id:'old-notification',user_id:'old-user-1',type:'submission',data:'{}',read_at:null,created_at:date}],
    },
  }),{mode:0o600})
  const args=[resolve('scripts/v2/import-d1.ts'),exportFile]
  const options={env:{...process.env,NODE_ENV:'test',DATA_DIR:data},encoding:'utf8' as const}
  try {
    const first=spawnSync(process.execPath,args,options)
    expect(first.status,first.stderr).toBe(0)
    const second=spawnSync(process.execPath,args,options)
    expect(second.status,second.stderr).toBe(0)
    expect(JSON.parse(second.stdout).alreadyImported).toBe(true)
    const db=new DatabaseSync(join(data,'database/community.sqlite'),{readOnly:true})
    try {
      expect(db.prepare('SELECT user_id FROM identities WHERE subject=?').get('87654321')?.user_id).toBe('old-user-1')
      expect(db.prepare('SELECT owner_id FROM projects').get()?.owner_id).toBe('old-user-1')
      expect(db.prepare('SELECT user_id FROM members').get()?.user_id).toBe('old-user-2')
      expect(db.prepare('SELECT role FROM roles').get()?.role).toBe('creator')
      expect(db.prepare('SELECT status FROM comments').get()?.status).toBe('visible')
      expect(db.prepare('SELECT count(*) n FROM sessions').get()?.n).toBe(0)
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    } finally {db.close()}
  } finally {rmSync(root,{force:true,recursive:true})}
})
