import { test,expect,type Page,type APIRequestContext } from '@playwright/test'
import { createHash,createPublicKey,verify,randomBytes } from 'node:crypto'
import { readFile,stat,writeFile } from 'node:fs/promises'
import { execFile,spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { join,resolve } from 'node:path'
import { request as httpRequest } from 'node:http'
import sharp from 'sharp'

const shell=promisify(execFile)
const fixture=resolve(process.env.NCLR_TEST_FIXTURE??'../../NCLR/fixtures/wasm-smoke/wasm_smoke.hmod')
const data=process.env.NCLR_TEST_DATA!
const password=randomBytes(18).toString('base64url')
const slug='wasm-smoke'
const makeHash=(data:Buffer)=>createHash('sha256').update(data).digest('hex')
async function signIn(page:Page,user:string,password:string) {
  await page.goto('/mods/login')
  await page.getByLabel('Username',{exact:true}).fill(user)
  await page.getByLabel('Password',{exact:true}).fill(password)
  await page.getByRole('button',{name:'Sign in',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Discover NCLR mods'})).toBeVisible()
}
async function register(page:Page,user:string) {
  await page.goto('/mods/register')
  await page.getByLabel('Username',{exact:true}).fill(user)
  await page.getByLabel('Password',{exact:true}).fill(password)
  await page.getByRole('button',{name:'Register',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Save your recovery codes'})).toBeVisible()
  await page.getByRole('button',{name:'I saved my recovery codes'}).click()
  await expect(page.getByRole('heading',{name:'Discover NCLR mods'})).toBeVisible()
}
async function webHeaders(request:APIRequestContext,baseURL:string){
  const session=await request.get('/api/auth/session').then(x=>x.json()) as {csrf:string}
  return {origin:baseURL,'x-csrf-token':session.csrf}
}
test.beforeEach(async({page})=>{await page.addInitScript(()=>localStorage.setItem('nclr-mods-language','en'))})
test('same-origin website, English and Chinese, theme and deep refresh',async({page},info)=>{
  const root=await page.goto('/')
  expect(root?.status()).toBe(200)
  expect((await page.request.get('/download/')).ok()).toBeTruthy()
  expect((await page.request.get('/media/icon-dark-64.webp')).headers()['content-type']).toContain('image/webp')
  const errors:string[]=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto('/mods/discover?platform=ios')
  await expect(page.getByRole('heading',{name:'Discover mods',exact:true})).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading',{name:'Discover mods',exact:true})).toBeVisible()
  if(info.project.name==='iPhone WebKit'){
    const filters=page.getByRole('button',{name:'Filters',exact:true})
    await expect(filters).toHaveAttribute('aria-expanded','false')
    await filters.click()
    await expect(page.getByRole('complementary',{name:'Filters'})).toBeVisible()
    await page.getByRole('button',{name:'Done'}).click()
    await expect(filters).toBeFocused()
    await page.getByText('More',{exact:true}).click()
  }else{
    await expect(page.getByRole('navigation',{name:'Community navigation'}).getByRole('link',{name:'Discover',exact:true})).toHaveAttribute('aria-current','page')
  }
  await page.getByLabel('Appearance').filter({visible:true}).selectOption('dark')
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark')
  await page.getByLabel('Language').filter({visible:true}).selectOption('zh')
  await expect(page.getByRole('heading',{name:'发现模组',exact:true})).toBeVisible()
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBeTruthy()
  expect(errors).toEqual([])
})
test('real package, review, download, versions, community, revocation and recovery',async({page,browser,baseURL},info)=>{
  test.skip(info.project.name!=='Desktop Chromium','The full workflow runs on desktop. Mobile browsers cover navigation and layout.')
  await stat(fixture)
  const origin=baseURL!
  const original=await readFile(fixture),hash=makeHash(original)
  const reviewerContext=await browser.newContext(),readerContext=await browser.newContext()
  await reviewerContext.addInitScript(()=>localStorage.setItem('nclr-mods-language','en'))
  await readerContext.addInitScript(()=>localStorage.setItem('nclr-mods-language','en'))
  const reviewer=await reviewerContext.newPage(),reader=await readerContext.newPage()
  const version2=join(data,'second-version.hmod')
  await shell('python3',['-c',`
import sys, zipfile, re
with zipfile.ZipFile(sys.argv[1]) as source, zipfile.ZipFile(sys.argv[2], "w") as target:
    for entry in source.infolist():
        data = source.read(entry)
        if entry.filename == "horizon-mod.toml":
            data, count = re.subn(rb'(?m)^version\\s*=\\s*"[^"\\r\\n]+"', b'version = "0.1.1"', data, count=1)
            assert count == 1
        target.writestr(entry, data)
`,fixture,version2])
  await register(page,'e2e-creator')
  await signIn(reviewer,'e2e-reviewer',process.env.NCLR_E2E_ADMIN_PASSWORD!)
  await register(reader,'e2e-reader')
  const authorHeaders=await webHeaders(page.request,origin),reviewHeaders=await webHeaders(reviewer.request,origin),readerHeaders=await webHeaders(reader.request,origin)
  const denied=await reader.request.get('/api/v1/admin/reviews')
  expect(denied.status()).toBe(403)
  await reader.goto('/mods/settings')
  const portrait=await sharp({create:{width:2048,height:2048,channels:4,background:{r:20,g:120,b:210,alpha:0.7}}}).png().toBuffer()
  const portraitFile=join(data,'large-avatar.png')
  await writeFile(portraitFile,portrait)
  await reader.getByLabel('Avatar',{exact:true}).setInputFiles(portraitFile)
  await expect(reader.getByText(/Compressed to \d+\.?\d* KiB/)).toBeVisible()
  await reader.getByRole('button',{name:'Save profile',exact:true}).click()
  await expect(reader.getByText('Saved',{exact:true})).toBeVisible()
  const current=await reader.request.get('/api/auth/session').then(x=>x.json()) as {user:{avatar:string}}
  expect(current.user.avatar).toMatch(/^[a-f0-9]{64}$/)
  const portraitImage=await reader.request.get('/media/'+current.user.avatar+'.webp')
  expect(portraitImage.headers()['content-type']).toBe('image/webp')
  const saved=await sharp(Buffer.from(await portraitImage.body())).toBuffer({resolveWithObject:true})
  expect(saved.info.width).toBe(512)
  expect(saved.info.format).toBe('webp')
  expect(saved.data.length).toBeLessThanOrEqual(150*1024)
  const avatar = await reader.request.post('/api/v1/media',{headers:readerHeaders,
    data:await readFile('apps/community/public/brand/icon-dark-64.webp')})
  expect(avatar.status()).toBe(201)
  const image=await avatar.json()
  const oldAvatar=await reader.request.post('/api/v1/media/avatar',{headers:readerHeaders,
    data:await readFile('apps/community/public/brand/icon-dark-64.webp')})
  expect(oldAvatar.status()).toBe(201)
  expect((await reader.request.post('/api/v1/media/avatar',{headers:readerHeaders,data:Buffer.alloc(150*1024+1)})).status()).toBe(413)
  expect((await page.request.get(image.url)).status()).toBe(404)
  expect((await reader.request.get(image.url)).headers()['content-type']).toBe('image/webp')
  const changed=await reader.request.patch('/api/auth/profile',{headers:readerHeaders,data:{displayName:'Reader',bio:'',avatar:image.hash,private:false,preferences:{}}})
  expect(changed.ok()).toBeTruthy()
  expect((await page.request.get(image.url)).headers()['content-type']).toBe('image/webp')
  const invalid=await page.request.post('/api/v1/uploads',{headers:{...authorHeaders,'idempotency-key':'invalid-archive-1','x-file-name':'bad.hmod','content-type':'application/octet-stream'},data:Buffer.alloc(64,65)})
  expect(invalid.status()).toBe(202)
  const invalidId=(await invalid.json()).id
  await expect.poll(async()=>await page.request.get('/api/v1/uploads/'+invalidId).then(x=>x.json()).then(x=>x.status)).toBe('failed')
  const uploadLimit=50*1024**2
  await expect(page.request.get('/api/v1/capabilities').then(r=>r.json())).resolves.toMatchObject({maxUploadBytes:uploadLimit})
  const boundaryFile=join(data,'upload-limit.hmod')
  await shell('python3',['-c',`
import sys, tomllib, zipfile
from copy import copy
from pathlib import Path

source, target = map(Path, sys.argv[1:3])
with zipfile.ZipFile(source) as original, zipfile.ZipFile(target, "w") as package:
    for entry in original.infolist():
        package.writestr(copy(entry), original.read(entry))
    namespace = tomllib.loads(original.read("horizon-mod.toml").decode())["id"]
    resources = [f"assets/{namespace}/boundary-{i}.bin" for i in range(4)]
    # Each ZIP member adds a 30-byte local header and 46-byte central header.
    remaining = int(sys.argv[3]) - package.fp.tell()
    remaining -= sum(46 + len(e.filename.encode()) + len(e.extra) + len(e.comment) for e in package.infolist())
    remaining -= 22 + sum(76 + 2 * len(name) for name in resources)
    for name in resources:
        size = min(16 << 20, remaining)
        package.writestr(name, bytes(size), compress_type=zipfile.ZIP_STORED)
        remaining -= size
assert target.stat().st_size == int(sys.argv[3])
`,fixture,boundaryFile,String(uploadLimit)])
  const boundary=await page.request.post('/api/v1/uploads',{headers:{...authorHeaders,'idempotency-key':'boundary-file-1','x-file-name':'boundary.hmod'},data:await readFile(boundaryFile)})
  expect(boundary.status()).toBe(202)
  const boundaryId=(await boundary.json()).id
  await expect.poll(async()=>await page.request.get('/api/v1/uploads/'+boundaryId).then(r=>r.json()),{timeout:20_000})
    .toMatchObject({status:'ready',size:uploadLimit})
  expect((await page.request.delete('/api/v1/uploads/'+boundaryId,{headers:authorHeaders})).status()).toBe(204)
  const oversize=await page.request.post('/api/v1/uploads',{headers:{...authorHeaders,'idempotency-key':'oversize-file-1','x-file-name':'big.hmod','content-type':'application/octet-stream'},data:Buffer.alloc(uploadLimit+1)})
  expect(oversize.status()).toBe(413)
  expect(await oversize.json()).toMatchObject({error:{code:'upload_too_large'}})
  expect((await reader.request.post('/api/v1/collections',{data:{name:'No CSRF',description:'',public:false}})).status()).toBe(403)
  const currentCookie=(await page.context().cookies()).map(c=>c.name+'='+c.value).join('; ')
  const interruptedHeaders={...authorHeaders,cookie:currentCookie,'idempotency-key':'retry-after-abort','x-file-name':'retry.hmod','content-length':String(original.length)}
  await new Promise<void>(resolve=>{
    const disconnected=httpRequest(origin+'/api/v1/uploads',{method:'POST',headers:interruptedHeaders})
    disconnected.on('error',()=>resolve())
    disconnected.write(original.subarray(0,4096))
    setTimeout(()=>disconnected.destroy(),120)
  })
  await expect.poll(async()=>{
    const r=await page.request.post('/api/v1/uploads',{headers:{...authorHeaders,'idempotency-key':'retry-after-abort','x-file-name':'retry.hmod'},data:original})
    if(r.ok()){
      const row=await r.json() as {id:string}
      expect((await page.request.delete('/api/v1/uploads/'+row.id,{headers:authorHeaders})).status()).toBe(204)
    }
    return r.status()
  }).toBe(202)
  await page.goto('/mods/dashboard/projects/new')
  await page.getByLabel('Choose .hmod file').setInputFiles(fixture)
  await expect(page.getByRole('heading',{name:'Review detected metadata'})).toBeVisible()
  await expect(page.getByText(hash,{exact:true})).toBeVisible()
  await page.getByLabel('Mod name',{exact:true}).fill('中文触控辅助')
  await page.getByLabel('License',{exact:true}).fill('MIT')
  await page.getByRole('combobox',{name:/^Category/}).selectOption('utility')
  await page.getByLabel('iPhone (iOS)',{exact:true}).check()
  await page.getByLabel('iPad (iPadOS)',{exact:true}).check()
  await page.getByText('Compatibility declarations',{exact:true}).click()
  await page.getByLabel('Verified NCLR versions').fill('2.0.0')
  await page.getByRole('button',{name:'Submit for review'}).click()
  await expect(page.getByRole('heading',{name:'Submitted for review'})).toBeVisible()
  expect((await page.request.get('/api/v1/projects/'+slug)).status()).toBe(404)
  const queued=(await reviewer.request.get('/api/v1/admin/reviews').then(x=>x.json())).items[0]
  expect((await reader.request.get('/files/'+queued.id)).status()).toBe(404)
  expect(queued.submitter).toBe('e2e-creator')
  await reviewer.goto('/mods/admin/reviews')
  await expect(reviewer.getByRole('heading',{name:/中文触控辅助/})).toBeVisible()
  await reviewer.getByLabel('Reason',{exact:true}).fill('Verified real Horizon fixture and package checks.')
  await reviewer.getByLabel('Confirm this action').check()
  await reviewer.getByRole('button',{name:'Submit review'}).click()
  await expect(reviewer.getByText('No submissions in this queue')).toBeVisible()

  await reader.goto('/mods/')
  await expect(reader.getByRole('link',{name:'中文触控辅助',exact:true})).toBeVisible()
  await reader.goto('/mods/search?q='+encodeURIComponent('触控辅')+'&platform=ios&nclr=2.0.0')
  await expect(reader.getByRole('link',{name:'中文触控辅助',exact:true})).toBeVisible()
  await reader.getByRole('link',{name:'中文触控辅助',exact:true}).click()
  await expect(reader.getByRole('heading',{name:'中文触控辅助',exact:true})).toBeVisible()
  await reader.getByRole('button',{name:'Save',exact:true}).click()
  await expect(reader.getByRole('button',{name:'Saved',exact:true})).toBeVisible()
  const download=await reader.getByRole('link',{name:'Download 0.1.0'}).getAttribute('href')
  expect(download).toBe('/files/'+queued.id)
  const response=await reader.request.get(download!)
  expect(response.status()).toBe(200)
  expect(makeHash(await response.body())).toBe(hash)
  const partial=await reader.request.get(download!,{headers:{Range:'bytes=0-63'}})
  expect(partial.status()).toBe(206)
  expect(await partial.body()).toEqual(original.subarray(0,64))
  const head=await reader.request.head(download!)
  expect(head.headers()['content-length']).toBe(String(original.length))
  expect(head.headers().etag).toBe('"'+hash+'"')
  expect((await reader.request.get(download!,{headers:{'if-none-match':'"'+hash+'"'}})).status()).toBe(304)
  expect((await reader.request.get(download!,{headers:{Range:'bytes=999999999-'}})).status()).toBe(416)
  const concurrent=await Promise.all(Array.from({length:6},()=>reader.request.get(download!,{headers:{Range:'bytes=8-127'}})))
  expect(concurrent.every(r=>r.status()===206)).toBeTruthy()
  expect((await reader.request.get('/api/v1/projects?platform=windows').then(r=>r.json())).items).toEqual([])
  await reader.goto('/mods/user/e2e-creator')
  await reader.getByRole('button',{name:'Follow',exact:true}).click()
  await expect(reader.getByRole('button',{name:'Unfollow',exact:true})).toBeVisible()
  await reader.goto('/mods/project/'+slug)
  const projectTabs=reader.getByRole('navigation',{name:'Project details'})
  await projectTabs.getByRole('link',{name:'Versions'}).click()
  await expect(projectTabs.getByRole('link',{name:'Versions'})).toHaveAttribute('aria-current','page')
  await expect(reader.getByRole('heading',{name:'Version history'})).toBeVisible()
  await projectTabs.getByRole('link',{name:'Comments'}).click()
  await expect(reader).toHaveURL(/tab=comments$/)
  await reader.getByLabel('Write a comment').fill('Works on my test device.')
  await reader.getByRole('button',{name:'Post',exact:true}).click()
  await expect(reader.getByText('Works on my test device.')).toBeVisible()
  const comment=await reader.request.get('/api/v1/projects/'+slug+'/comments').then(x=>x.json()).then(x=>x.items[0])
  const reply=await page.request.post('/api/v1/projects/'+slug+'/comments',{headers:authorHeaders,data:{body:'Thanks for the report.',parent:comment.id}})
  expect(reply.status()).toBe(201)
  expect((await reader.request.put('/api/v1/reactions/comment/'+comment.id,{headers:readerHeaders,data:{enabled:true}})).ok()).toBeTruthy()
  expect((await reader.request.patch('/api/v1/comments/'+comment.id,{headers:readerHeaders,data:{body:'Updated device notes.'}})).ok()).toBeTruthy()
  expect((await reader.request.post('/api/v1/reports',{headers:readerHeaders,data:{kind:'comment',target:comment.id,reason:'Test report for moderation.'}})).status()).toBe(204)
  await reader.goto('/mods/library')
  await reader.locator('summary').filter({hasText:'Create collection'}).click()
  await reader.getByLabel('Collection name').fill('Horizon fixtures')
  await reader.getByLabel('Description',{exact:true}).fill('Verification packages')
  await reader.getByLabel('Public collection').check()
  await reader.getByRole('button',{name:'Create collection',exact:true}).click()
  await expect(reader.getByRole('heading',{name:'Horizon fixtures'})).toBeVisible()
  await reader.getByLabel('Mod slug').fill(slug)
  await reader.getByRole('button',{name:'Update collection'}).click()
  await expect(reader.getByRole('link',{name:'中文触控辅助',exact:true})).toBeVisible()
  const post=await page.request.post('/api/v1/feed',{headers:authorHeaders,data:{kind:'announcement',project:slug,body:'New compatibility notes.'}})
  expect(post.status()).toBe(201)
  await reader.goto('/mods/community')
  await expect(reader.getByText('New compatibility notes.')).toBeVisible()
  const feedback=await reader.request.post('/api/v1/projects/'+slug+'/feedback',{headers:readerHeaders,data:{category:'compatibility',body:'Check the tablet build as well.'}})
  expect(feedback.status()).toBe(201)
  expect((await page.request.post('/api/v1/feedback/'+(await feedback.json()).id,{headers:authorHeaders,data:{body:'Verified on the test fixture.',status:'resolved'}})).status()).toBe(204)

  const upload=await page.request.post('/api/v1/uploads',{headers:{...authorHeaders,'idempotency-key':'another-version-1','x-file-name':'updated.hmod','content-type':'application/octet-stream'},data:await readFile(version2)})
  expect(upload.status()).toBe(202)
  const newAsset=await upload.json()
  await expect.poll(async()=>await page.request.get('/api/v1/uploads/'+newAsset.id).then(x=>x.json()).then(x=>x.status)).toBe('ready')
  const newVersion=await page.request.post('/api/v1/workspace/projects/'+slug+'/versions',{headers:authorHeaders,
    data:{uploadId:newAsset.id,channel:'stable',changelog:'Updated test package.',platforms:['ios'],nclrVersions:['2.0.0']}})
  expect(newVersion.status()).toBe(201)
  const newId=(await newVersion.json()).id
  expect((await reviewer.request.post('/api/v1/admin/reviews/'+newId,{headers:reviewHeaders,data:{decision:'changes',note:'Describe the changes in more detail.',confirm:true}})).status()).toBe(204)
  const retried=await page.request.post('/api/v1/uploads',{headers:{...authorHeaders,'idempotency-key':'another-version-2','x-file-name':'updated.hmod'},data:await readFile(version2)})
  expect(retried.status()).toBe(202)
  const retryId=(await retried.json()).id
  await expect.poll(async()=>await page.request.get('/api/v1/uploads/'+retryId).then(x=>x.json()).then(x=>x.status)).toBe('ready')
  const submission={uploadId:retryId,channel:'stable',changelog:'Expanded update notes.',platforms:['ios'],nclrVersions:['2.0.0']}
  const second=await page.request.post('/api/v1/workspace/projects/'+slug+'/versions',{headers:authorHeaders,data:submission})
  expect(second.status()).toBe(201)
  const secondId=(await second.json()).id
  expect((await reviewer.request.post('/api/v1/admin/reviews/'+secondId,{headers:reviewHeaders,data:{decision:'approve',note:'Updated package confirmed.',confirm:true}})).status()).toBe(204)
  const duplicate=await page.request.post('/api/v1/uploads',{headers:{...authorHeaders,'idempotency-key':'another-version-3','x-file-name':'updated.hmod'},data:await readFile(version2)})
  const duplicateId=(await duplicate.json()).id
  await expect.poll(async()=>await page.request.get('/api/v1/uploads/'+duplicateId).then(x=>x.json()).then(x=>x.status)).toBe('ready')
  expect((await page.request.post('/api/v1/workspace/projects/'+slug+'/versions',{headers:authorHeaders,data:{...submission,uploadId:duplicateId}})).status()).toBe(409)
  expect((await page.request.delete('/api/v1/uploads/'+duplicateId,{headers:authorHeaders})).status()).toBe(204)
  const app=await reader.request.post('/api/auth/login',{headers:readerHeaders,data:{username:'e2e-reader',password,kind:'app',label:'Native API test'}})
  expect(app.status()).toBe(200)
  const token=await app.json()
  const bearer={authorization:'Bearer '+token.accessToken}
  expect((await reader.request.get('/api/auth/session',{headers:bearer}).then(r=>r.json())).user.username).toBe('e2e-reader')
  const update=await reader.request.post('/api/v1/updates?platform=ios&nclr=2.0.0&api=0.2',{headers:bearer,data:{installed:[{project:slug,version:'0.1.0'}]}})
  expect((await update.json()).items[0].available.version).toBe('0.1.1')
  const rotated=await reader.request.post('/api/auth/refresh',{headers:bearer,data:{refreshToken:token.refreshToken}})
  expect(rotated.ok()).toBeTruthy()
  expect((await reader.request.post('/api/auth/refresh',{headers:bearer,data:{refreshToken:token.refreshToken}})).status()).toBe(401)
  const newPassword=randomBytes(18).toString('base64url')
  const spare=await page.request.post('/api/auth/login',{headers:authorHeaders,data:{username:'e2e-creator',password,kind:'app',label:'Spare device'}}).then(r=>r.json())
  const change=await page.request.patch('/api/auth/password',{headers:authorHeaders,data:{current:password,password:newPassword}})
  expect(change.status()).toBe(204)
  const oldDevice=await page.request.get('/api/auth/session',{headers:{authorization:'Bearer '+spare.accessToken}})
  expect((await oldDevice.json()).user).toBeNull()
  expect((await page.request.post('/api/auth/login',{headers:authorHeaders,data:{username:'e2e-creator',password,kind:'app'}})).status()).toBe(401)
  expect((await page.request.post('/api/auth/login',{headers:authorHeaders,data:{username:'e2e-creator',password:newPassword,kind:'app'}})).status()).toBe(200)
  const inventory=await reader.request.get('/api/v1/notifications',{headers:readerHeaders}).then(x=>x.json())
  expect(inventory.unread).toBeGreaterThan(0)
  expect(inventory.items.map((x:{kind:string})=>x.kind)).toEqual(expect.arrayContaining(['version_update','feedback_result','comment_reply']))
  expect((await reader.request.post('/api/v1/notifications/read',{headers:readerHeaders,data:{all:true}})).status()).toBe(204)

  const fetchRoot=async()=>reader.request.get('/api/v1/registry/root.json').then(r=>r.json())
  await expect.poll(async()=>{
    const envelope=await fetchRoot()
    return envelope.payload?JSON.parse(Buffer.from(envelope.payload,'base64url').toString()).revision:0
  }).toBeGreaterThan(1)
  const previous=await fetchRoot()
  const before=JSON.parse(Buffer.from(previous.payload,'base64url').toString()).revision
  expect((await reviewer.request.post('/api/v1/admin/versions/'+secondId+'/revoke',{headers:reviewHeaders,data:{reason:'Retired test version.',confirm:true}})).status()).toBe(204)
  expect((await reader.request.get('/files/'+secondId)).status()).toBe(404)
  expect((await reader.request.get('/files/'+secondId,{headers:{Range:'bytes=0-10'}})).status()).toBe(404)
  await expect.poll(async()=>{
    const envelope=await fetchRoot()
    const payload=JSON.parse(Buffer.from(envelope.payload,'base64url').toString())
    const revocations=await reader.request.get('/api/v1/registry/'+payload.revocations.path).then(r=>r.json())
    return payload.revision>before&&revocations.revocations.some((r:{version:string})=>r.version==='0.1.1')
  }).toBe(true)
  const envelope=await fetchRoot()
  const raw=Buffer.from(envelope.payload,'base64url')
  const {key}=await reader.request.get('/api/v1/registry/public-key').then(x=>x.json())
  const spki=Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),Buffer.from(key,'base64url')])
  expect(verify(null,raw,createPublicKey({key:spki,format:'der',type:'spki'}),Buffer.from(envelope.signature,'base64url'))).toBe(true)
  const snapshot=JSON.parse(raw.toString())
  const catalog=await reader.request.get('/api/v1/registry/'+snapshot.catalogJson.path)
  expect(makeHash(await catalog.body())).toBe(snapshot.catalogJson.sha256)

  const backup=join(data,'encrypted-backup'),keyFile=join(data,'backup-key'),restore=join(data,'restored')
  const env={...process.env,DATA_DIR:data,BACKUP_KEY_FILE:keyFile}
  await shell(process.execPath,['scripts/v2/backup.ts','keygen',keyFile],{env})
  const result=await shell(process.execPath,['scripts/v2/backup.ts','create',backup],{env})
  const manifest=JSON.parse(result.stdout).manifest
  await shell(process.execPath,['scripts/v2/backup.ts','restore',manifest,restore],{env:{...env,DATA_DIR:join(data,'recovery-process')}})
  const restored=join(restore,'storage','objects',hash.slice(0,2),hash.slice(2,4),hash+'.hmod')
  expect(makeHash(await readFile(restored))).toBe(hash)
  const { DatabaseSync }=await import('node:sqlite')
  const db=new DatabaseSync(join(restore,'database/community.sqlite'),{readOnly:true})
  expect(db.prepare("SELECT status FROM versions WHERE id=?").get(secondId)?.status).toBe('revoked')
  expect(db.prepare("SELECT count(*) n FROM users").get()?.n).toBe(3)
  db.close()

  const restartPort=Number(new URL(origin).port)+1
  const restartOrigin='http://localhost:'+restartPort
  for (let attempt=0;attempt<2;attempt++) {
    const restarted=spawn(process.execPath,['server/main.ts'],{stdio:'ignore',env:{...env,PORT:String(restartPort),DATA_DIR:restore,PUBLIC_ORIGIN:restartOrigin}})
    try {
      await expect.poll(async()=>fetch(restartOrigin+'/healthz').then(r=>r.status).catch(()=>0)).toBe(200)
      const restoredPackage=await fetch(restartOrigin+'/files/'+queued.id)
      expect(makeHash(Buffer.from(await restoredPackage.arrayBuffer()))).toBe(hash)
      expect((await fetch(restartOrigin+'/files/'+secondId)).status).toBe(404)
      expect((await fetch(restartOrigin+'/api/v1/projects/'+slug)).status).toBe(200)
    } finally {
      restarted.kill('SIGTERM')
      await new Promise<void>(done=>{if(restarted.exitCode!==null)done();else restarted.once('exit',()=>done())})
    }
  }
  await reviewerContext.close();await readerContext.close()
})
