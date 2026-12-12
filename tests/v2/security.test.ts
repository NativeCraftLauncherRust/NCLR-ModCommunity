import { spawnSync } from 'node:child_process'
import { mkdtempSync,rmSync } from 'node:fs'
import { join,resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { test,expect } from 'vitest'

test('administrators publish their own mods while other creators still wait for review',()=>{
  const root=mkdtempSync(join(tmpdir(),'nclr-auto-publish-'))
  const env={...process.env,NODE_ENV:'test',DATA_DIR:root,PUBLIC_ORIGIN:'http://localhost:8080',ENABLE_REGISTRATION:'1',
    TURNSTILE_SITE_KEY:'',TURNSTILE_SECRET:'',REGISTRY_VALIDATOR:'/nonexistent-validator'}
  const input=`
    import {createHash,randomBytes} from 'node:crypto';
    const {default:app}=await import(${JSON.stringify(resolve('server/app.ts'))});
    const {one,run}=await import(${JSON.stringify(resolve('server/database/index.ts'))});
    const {storage}=await import(${JSON.stringify(resolve('server/storage/local.ts'))});
    import {writeFileSync,mkdirSync} from 'node:fs';
    import {dirname} from 'node:path';
    const base='http://localhost:8080';
    async function account(name){
      const password=randomBytes(24).toString('base64url');
      const r=await app.request(base+'/api/auth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:name,password})});
      const {csrf}=await r.json();
      return {cookie:r.headers.get('set-cookie').split(';')[0],csrf};
    }
    const creator=await account('plain-creator'),admin=await account('publishing-admin');
    const adminId=one("SELECT id FROM users WHERE username='publishing-admin'").id;
    run("INSERT INTO roles VALUES(?,'admin')",adminId);
    const manifest=(id,version)=>({internalId:id,name:id,version,authors:['Fixture'],description:'',license:'MIT',apiVersion:'0.2',capabilities:[],
      wasm:{side:'client',sha512:'x'.repeat(64),toolchain:'fixture'},dependencies:[],conflicts:[],file:{sha256:'pending',size:0}});
    function upload(account,id,version){
      const bytes=Buffer.concat([Buffer.from([0x50,0x4b,0x03,0x04]),randomBytes(56)]);
      const rowId=crypto.randomUUID(),m=manifest(id,version);
      m.file={sha256:createHash('sha256').update(bytes).digest('hex'),size:bytes.length};
      mkdirSync(dirname(storage.stage(rowId)),{recursive:true});
      writeFileSync(storage.stage(rowId),bytes);
      run("INSERT INTO uploads(id,user_id,idem,filename,size,hash,status,metadata,created,expires) VALUES(?,?,?,?,?,?,'ready',?,unixepoch(),unixepoch()+3600)",
        rowId,one('SELECT id FROM users WHERE username=?',id==='plain_mod'?'plain-creator':'publishing-admin').id,rowId,'fixture.hmod',bytes.length,m.file.sha256,JSON.stringify(m));
      return rowId;
    }
    const project={slug:'plain-mod',name:'Plain mod',summary:'Creates content',description:'',category:'utility',license:'MIT'};
    const other={slug:'admin-mod',name:'Admin mod',summary:'Published directly',description:'',category:'utility',license:'MIT'};
    const version={channel:'stable',platforms:['ios']};
    const pending=await app.request(base+'/api/v1/workspace/projects',{method:'POST',headers:{origin:base,cookie:creator.cookie,'x-csrf-token':creator.csrf,'content-type':'application/json'},
      body:JSON.stringify({project,version:{...version,uploadId:upload(creator,'plain_mod','1.0.0')}})});
    const direct=await app.request(base+'/api/v1/workspace/projects',{method:'POST',headers:{origin:base,cookie:admin.cookie,'x-csrf-token':admin.csrf,'content-type':'application/json'},
      body:JSON.stringify({project:other,version:{...version,uploadId:upload(admin,'admin_mod','1.0.0')}})});
    const pendingBody=await pending.json(),directBody=await direct.json();
    const pendingVersion=one('SELECT * FROM versions WHERE id=?',pendingBody.versionId);
    const directVersion=one('SELECT * FROM versions WHERE id=?',directBody.versionId);
    const pendingProject=one('SELECT * FROM projects WHERE id=?',pendingBody.id);
    const directProject=one('SELECT * FROM projects WHERE id=?',directBody.id);
    const file=await app.request(base+'/files/'+directVersion.id);
    const decision=one('SELECT decision FROM review_history WHERE version_id=?',directVersion.id);
    const upgrade=await app.request(base+'/api/v1/workspace/projects/admin-mod/versions',{method:'POST',headers:{origin:base,cookie:admin.cookie,'x-csrf-token':admin.csrf,'content-type':'application/json'},
      body:JSON.stringify({...version,uploadId:upload(admin,'admin_mod','1.0.1')})});
    const upgradeBody=await upgrade.json();
    const creatorUpgrade=await app.request(base+'/api/v1/workspace/projects/plain-mod/versions',{method:'POST',headers:{origin:base,cookie:creator.cookie,'x-csrf-token':creator.csrf,'content-type':'application/json'},
      body:JSON.stringify({...version,uploadId:upload(creator,'plain_mod','1.0.1')})});
    const creatorBody=await creatorUpgrade.json();
    const upgradeRow=one('SELECT * FROM versions WHERE id=?',upgradeBody.id);
    const creatorRow=one('SELECT * FROM versions WHERE id=?',creatorBody.id);
    const outcome={statuses:[pending.status,direct.status,directBody.published,pendingVersion.status,directVersion.status],
      projectStatuses:[pendingProject.status,directProject.status],file:file.status,object:!!directVersion.object_hash,
      review:decision?.decision??null,pendingReview:!!one('SELECT 1 FROM review_history WHERE version_id=?',pendingVersion.id),
      upgrades:[upgrade.status,upgradeBody.published,upgradeRow.status,creatorUpgrade.status,creatorRow.status]};
    console.log(JSON.stringify(outcome));
`
  try {
    const result=spawnSync(process.execPath,['--input-type=module','-e',input],{env,encoding:'utf8'})
    expect(result.status,result.stderr).toBe(0)
    expect(JSON.parse(result.stdout.trim().split('\n').at(-1)!)).toEqual({statuses:[201,201,true,'pending','published'],
      projectStatuses:['pending','published'],file:200,object:true,review:'approve',pendingReview:false,
      upgrades:[201,true,'published',201,'pending']})
  } finally {rmSync(root,{force:true,recursive:true})}
})

test('administrators can search and filter every admin list without losing other rows',()=>{
  const root=mkdtempSync(join(tmpdir(),'nclr-admin-search-'))
  const env={...process.env,NODE_ENV:'test',DATA_DIR:root,PUBLIC_ORIGIN:'http://localhost:8080',ENABLE_REGISTRATION:'1',
    TURNSTILE_SITE_KEY:'',TURNSTILE_SECRET:'',REGISTRY_VALIDATOR:'/nonexistent-validator'}
  const input=`
    import {randomBytes} from 'node:crypto';
    const {default:app}=await import(${JSON.stringify(resolve('server/app.ts'))});
    const {one,run}=await import(${JSON.stringify(resolve('server/database/index.ts'))});
    const base='http://localhost:8080';
    const password=randomBytes(24).toString('base64url');
    const registration=await app.request(base+'/api/auth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'list-admin',password})});
    const cookie=registration.headers.get('set-cookie').split(';')[0],adminId=one("SELECT id FROM users WHERE username='list-admin'").id;
    run("INSERT INTO roles VALUES(?,'admin')",adminId);
    const rows=[['farmer-delight','Farmer Delight','published'],['mvs-tools','MVS Tools','archived'],['shader-pack','Shader Pack','published']];
    for (const [slug,name,status] of rows)
      run("INSERT INTO projects(id,slug,internal_id,owner_id,name,summary,description,category,tags,license,status,published_at,created_at,updated_at) VALUES(?,?,?,?,?,'','','utility','[]','MIT',?,datetime(),datetime(),datetime())",
        crypto.randomUUID(),slug,slug,adminId,name,status);
    const get=async path=>{const r=await app.request(base+'/api/v1'+path,{headers:{cookie}});return {status:r.status,items:(await r.json()).items?.map(x=>x.slug??x.username??x.action)}};
    const outcome={search:await get('/admin/projects?q=FARMER'),filter:await get('/admin/projects?status=archived'),
      combined:await get('/admin/projects?q=mvs&status=archived'),none:await get('/admin/projects?q=missing'),
      users:await get('/admin/users?q=LIST'),all:await get('/admin/projects')};
    console.log(JSON.stringify(outcome));
  `
  try {
    const result=spawnSync(process.execPath,['--input-type=module','-e',input],{env,encoding:'utf8'})
    expect(result.status,result.stderr).toBe(0)
    const outcome=JSON.parse(result.stdout.trim().split('\n').at(-1)!)
    expect(outcome.search).toEqual({status:200,items:['farmer-delight']})
    expect(outcome.filter).toEqual({status:200,items:['mvs-tools']})
    expect(outcome.combined).toEqual({status:200,items:['mvs-tools']})
    expect(outcome.none).toEqual({status:200,items:[]})
    expect(outcome.users).toEqual({status:200,items:['list-admin']})
    expect(outcome.all.items.sort()).toEqual(['farmer-delight','mvs-tools','shader-pack'])
  } finally {rmSync(root,{force:true,recursive:true})}
})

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

test('avatar uploads are limited to 150 KiB and shrink to a 512-pixel WebP',()=>{
  const root=mkdtempSync(join(tmpdir(),'nclr-avatar-limit-'))
  const env={...process.env,NODE_ENV:'test',DATA_DIR:root,PUBLIC_ORIGIN:'http://localhost:8080',ENABLE_REGISTRATION:'1',TURNSTILE_SITE_KEY:'',TURNSTILE_SECRET:''}
  const input=`
    import {randomBytes} from 'node:crypto';
    import sharp from 'sharp';
    const {default:app}=await import(${JSON.stringify(resolve('server/app.ts'))});
    const registration=await app.request('http://localhost:8080/api/auth/register',{method:'POST',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'avatar-test',password:randomBytes(24).toString('base64url')})});
    const {csrf}=await registration.json();
    const headers={origin:'http://localhost:8080',cookie:registration.headers.get('set-cookie').split(';')[0],'x-csrf-token':csrf,'content-type':'image/png'};
    const large=await sharp({create:{width:2048,height:2048,channels:3,background:'#00a0ff'}}).png().toBuffer();
    const accepted=await app.request('http://localhost:8080/api/v1/media/avatar',{method:'POST',headers,body:large});
    const result=await accepted.json();
    const bytes=await app.request('http://localhost:8080'+result.url,{headers:{cookie:headers.cookie}});
    const metadata=await sharp(Buffer.from(await bytes.arrayBuffer())).metadata();
    const rejected=await app.request('http://localhost:8080/api/v1/media/avatar',{method:'POST',headers,body:randomBytes(150*1024+1)});
    console.log(JSON.stringify({status:accepted.status,url:result.url,format:metadata.format,width:metadata.width,rejected:rejected.status,
      code:(await rejected.json()).error.code}));
  `
  try {
    const result=spawnSync(process.execPath,['--input-type=module','-e',input],{env,encoding:'utf8'})
    expect(result.status,result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({status:201,url:/^\/media\/[a-f0-9]{64}\.webp$/,format:'webp',width:512,
      rejected:413,code:'avatar_too_large'})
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

test('exact releases expose a native link and share file revocation rules',()=>{
  const root=mkdtempSync(join(tmpdir(),'nclr-release-lookup-'))
  const env={...process.env,NODE_ENV:'test',DATA_DIR:root,PUBLIC_ORIGIN:'http://localhost:8080'}
  const input=`
    import assert from 'node:assert/strict';
    const {default:app}=await import('./server/app.ts');
    const {run}=await import('./server/database/index.ts');
    const hash='a'.repeat(64);
    run("INSERT INTO users(id,username,display_name) VALUES('user','creator','Creator')");
    run("INSERT INTO projects(id,slug,internal_id,owner_id,name,summary,description,license,status,created_at,updated_at) VALUES('project-id','example','example','user','Example','','','MIT','published','2026-12-05','2026-12-05')");
    run("INSERT INTO objects VALUES(?,100,'2026-12-05')",hash);
    run("INSERT INTO versions(id,project_id,submitter,version,name,changelog,channel,api,game_versions,nclr_versions,platforms,manifest,filename,size,hash,object_hash,status,published_at,created_at) VALUES('release-id','project-id','user','1.0.0+ios','Example','','stable','0.2','[]','[]',?,'{}','example.hmod',100,?,?,'published','2026-12-05','2026-12-05')",JSON.stringify(['ios']),hash,hash);
    const endpoint='/api/v1/projects/example/versions/1.0.0%2Bios';
    const response=await app.request(endpoint+'?platform=ios');
    assert.equal(response.status,200);
    const value=await response.json();
    assert.equal(value.appUrl,'nclr://mods/project-id?version=1.0.0%2Bios');
    assert.equal(value.file.url,'/files/release-id');
    assert.equal(value.file.sha256,hash);
    assert.equal((await app.request(endpoint+'?platform=linux')).status,404);
    assert.equal((await app.request(endpoint+'?platform=ios',{headers:{'If-None-Match':response.headers.get('etag')}})).status,304);
    run("INSERT INTO revocations VALUES('project-id','1.0.0+ios','Withdrawn','2026-12-05')");
    assert.equal((await app.request(endpoint)).status,404);
    assert.equal((await app.request(value.file.url)).status,404);
  `
  try {
    const result=spawnSync(process.execPath,['--input-type=module','-e',input],{env,encoding:'utf8'})
    expect(result.status,result.stderr).toBe(0)
  } finally {rmSync(root,{force:true,recursive:true})}
})
