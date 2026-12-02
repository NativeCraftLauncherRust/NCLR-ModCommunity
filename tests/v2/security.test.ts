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

test('the disk reserve rejects new uploads before writing a staging row',()=>{
  const root=mkdtempSync(join(tmpdir(),'nclr-capacity-'))
  const env={...process.env,NODE_ENV:'test',DATA_DIR:root,PUBLIC_ORIGIN:'http://localhost:8080',DISK_RESERVE_BYTES:String(Number.MAX_SAFE_INTEGER),
    ENABLE_REGISTRATION:'1',TURNSTILE_SITE_KEY:'',TURNSTILE_SECRET:''}
  const input=`
    import {randomBytes} from 'node:crypto';
    const {default:app}=await import(${JSON.stringify(resolve('server/app.ts'))});
    const {one}=await import(${JSON.stringify(resolve('server/database/index.ts'))});
    const registration=await app.request('http://localhost:8080/api/auth/register',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'capacity-test',password:randomBytes(24).toString('base64url')})});
    const {csrf}=await registration.json();
    const file=Buffer.alloc(64);
    const response=await app.request('http://localhost:8080/api/v1/uploads',{
      method:'POST',headers:{origin:'http://localhost:8080',cookie:registration.headers.get('set-cookie').split(';')[0],
        'x-csrf-token':csrf,'content-length':String(file.length),'x-file-name':'cap.hmod','idempotency-key':'capacity-regression'},
      body:file});
    console.log(JSON.stringify({status:response.status,code:(await response.json()).error.code,uploads:one('SELECT count(*) AS n FROM uploads').n}));
  `
  try {
    const result=spawnSync(process.execPath,['--input-type=module','-e',input],{env,encoding:'utf8'})
    expect(result.status,result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({status:507,code:'disk_capacity',uploads:0})
  } finally {rmSync(root,{force:true,recursive:true})}
})

test('an expired worker lease resumes a durable Registry job',()=>{
  const root=mkdtempSync(join(tmpdir(),'nclr-job-recovery-'))
  const env={...process.env,NODE_ENV:'test',DATA_DIR:root,PUBLIC_ORIGIN:'http://localhost:8080',REGISTRY_SIGNING_KEY_FILE:''}
  const input=`
    const {enqueue,one,run}=await import(${JSON.stringify(resolve('server/database/index.ts'))});
    const {jobOnce}=await import(${JSON.stringify(resolve('server/jobs/runner.ts'))});
    enqueue('registry','snapshot');
    run("UPDATE jobs SET state='running',attempts=1,lease=unixepoch()-1");
    const claimed=await jobOnce();
    console.log(JSON.stringify({claimed,job:one('SELECT state,attempts FROM jobs'),revision:one("SELECT value FROM settings WHERE key='v2_revision'").value}));
  `
  try {
    const result=spawnSync(process.execPath,['--input-type=module','-e',input],{env,encoding:'utf8'})
    expect(result.status,result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({claimed:true,job:{state:'done',attempts:2},revision:'1'})
  } finally {rmSync(root,{force:true,recursive:true})}
})
