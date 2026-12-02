import { spawnSync } from 'node:child_process'
import { mkdtempSync,rmSync } from 'node:fs'
import { join,resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { test,expect } from 'vitest'

test('production requires HTTPS and defaults operator-controlled features to closed',()=>{
  const root=mkdtempSync(join(tmpdir(),'nclr-production-config-'))
  const env={...process.env,NODE_ENV:'production',DATA_DIR:root,PUBLIC_ORIGIN:'https://nclauncher.top'}
  const input=`const {default:app}=await import(${JSON.stringify(resolve('server/app.ts'))});const r=await app.request('https://nclauncher.top/api/v1/capabilities');console.log(JSON.stringify({status:r.status,features:(await r.json()).features,hsts:r.headers.get('strict-transport-security')}));`
  try {
    const prod=spawnSync(process.execPath,['--input-type=module','-e',input],{env,encoding:'utf8'})
    expect(prod.status,prod.stderr).toBe(0)
    const x=JSON.parse(prod.stdout.trim().split('\n').at(-1)!)
    expect(x.status).toBe(200)
    expect(x.features).toMatchObject({registration:false,comments:false,posts:false,feedback:false})
    expect(x.hsts).toContain('max-age=')
    const plain=spawnSync(process.execPath,['--input-type=module','-e',input],{env:{...env,PUBLIC_ORIGIN:'http://nclauncher.top'},encoding:'utf8'})
    expect(plain.status).not.toBe(0)
  } finally {rmSync(root,{force:true,recursive:true})}
})
