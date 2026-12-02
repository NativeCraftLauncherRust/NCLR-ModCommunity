import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import worker from '../worker/index'
import { hmac, sha256, url64, type Env } from '../worker/context'
import { syncRegistry, type Project } from '../worker/registry'
import { maintenanceUploads } from '../worker/uploads'
import { d1For } from './helpers/d1'
import { hmod } from './helpers/hmod'
import { ApiError } from '../worker/context'
import { inspectPackage } from '../worker/hmod'
import type { ApproveSubmissionInput } from '../worker/github/publish'

const remote = vi.hoisted(()=>({approve:vi.fn(),base:vi.fn(),token:vi.fn(),release:vi.fn(),identity:vi.fn()}))
vi.mock('../worker/github/publish',()=>({approveSubmission:remote.approve}))
vi.mock('../worker/github/registry-pr',async original=>({...await original<object>(),getRegistryBaseSha:remote.base}))
vi.mock('../worker/github/releases',async original=>({...await original<object>(),verifyRepositoryRelease:remote.release}))
vi.mock('../worker/github/validation',async original=>({...await original<object>(),verifyValidationWorkflowRequest:remote.identity}))
vi.mock('../worker/github/app',async original=>({...await original<object>(),createGitHubInstallationToken:remote.token}))

const site = 'https://mods.example.test'
const sessionSecret = 'testing-key-for-publishing-integration'
const actors = {author:'1',other:'2',reviewer:'3'} as const
type User = keyof typeof actors
const migrations = new URL('../migrations/',import.meta.url)
const stamp = '2026-12-01T00:00:00.000Z'
const release = {gameVersions:['1.21.1'],platforms:['ios'],changelog:'Initial version'}
const draft = {name:'Sample Mod',summary:'Example summary',license:'MIT',description:'Example description'}
let sqlite:DatabaseSync
let env:Env
let inventory:Map<number,{name:string;bytes:Uint8Array<ArrayBuffer>;digest:string}>
let nextAsset:number
let failStaging:boolean

function githubFixture() {
  return vi.fn<typeof fetch>(async (input,init)=>{
    const url = new URL(String(input))
    if (url.hostname==='uploads.github.com') {
      if (failStaging) return new Response(null,{status:502})
      const bytes = init?.body as Uint8Array<ArrayBuffer>
      const digest = 'sha256:'+await sha256(bytes)
      const name = url.searchParams.get('name')!
      const id = ++nextAsset
      inventory.set(id,{name,bytes,digest})
      return Response.json({id,size:bytes.length,state:'uploaded',digest})
    }
    const path = url.pathname
    if (path==='/repos/Example/Staging') return Response.json({private:true,visibility:'private',full_name:'Example/Staging'})
    if (path.endsWith('/releases/tags/community-quarantine')) return Response.json({id:71})
    if (path.endsWith('/releases/71/assets')) return Response.json([...inventory].map(([id,value])=>({id,name:value.name,state:'uploaded',size:value.bytes.length,digest:value.digest})))
    const asset = Number(path.split('/').at(-1))
    if (inventory.has(asset)) {
      if (init?.method==='DELETE') { inventory.delete(asset); return new Response(null,{status:204}) }
      return new Response(inventory.get(asset)!.bytes,{headers:{'content-type':'application/octet-stream'}})
    }
    throw new Error('Unexpected request '+path)
  })
}

beforeEach(async ()=>{
  sqlite = new DatabaseSync(':memory:')
  for (const name of readdirSync(migrations).sort()) sqlite.exec(readFileSync(new URL(name,migrations),'utf8'))
  sqlite.exec("INSERT INTO registry_revisions(revision,root_hash) VALUES(1,'old'); UPDATE registry_sync_state SET active_revision=1;")
  env = {DB:d1For(sqlite),PUBLIC_SITE_URL:site,SESSION_SECRET:sessionSecret,GITHUB_ORG:'Example',
    GITHUB_REGISTRY_REPO:'Registry',GITHUB_ASSETS_REPO:'Assets',GITHUB_STAGING_REPO:'Staging',STORAGE_DRIVER:'github',
    GITHUB_APP_ID:'123',GITHUB_INSTALLATION_ID:'234',GITHUB_APP_PRIVATE_KEY:'fixture',REGISTRY_ROOT_URL:'https://raw.githubusercontent.com/Example/Registry/index/index/root.json'}
  for (const [user,number] of Object.entries(actors)) {
    sqlite.prepare('INSERT INTO users(id,username,display_name) VALUES(?,?,?)').run(user,user,user)
    sqlite.prepare("INSERT INTO user_identities(provider,provider_id,user_id) VALUES('github',?,?)").run(number,user)
    sqlite.prepare('INSERT INTO sessions(token_hash,user_id,csrf,expires_at) VALUES(?,?,?,unixepoch()+7200)')
      .run(await hmac(sessionSecret,'session:'+number.repeat(43)),user,'token')
  }
  sqlite.exec("INSERT INTO user_roles(user_id,role) VALUES('reviewer','reviewer')")
  inventory = new Map()
  nextAsset = 100
  failStaging = false
  remote.token.mockResolvedValue({token:'server-only-test-token'})
  remote.identity.mockResolvedValue({runId:'80',runAttempt:'1'})
  remote.base.mockResolvedValue('a'.repeat(40))
  remote.approve.mockResolvedValue({prNumber:10,prUrl:'https://github.com/Example/Registry/pull/10',state:'open'})
  vi.stubGlobal('fetch',githubFixture())
})
afterEach(()=>{ vi.unstubAllGlobals(); vi.resetAllMocks(); sqlite.close() })

async function api(path:string,body?:object|Uint8Array<ArrayBuffer>,method=body ? 'POST' : 'GET',user?:User,csrf=true) {
  const headers = new Headers({origin:site,'x-csrf-token':csrf ? 'token' : 'wrong'})
  if (user) headers.set('cookie','__Host-nclr_session='+actors[user].repeat(43))
  if (body) headers.set('content-type',body instanceof Uint8Array ? 'application/octet-stream' : 'application/json')
  const response = await worker.fetch(new Request(site+'/api/v1'+path,{method,headers,
    body:body instanceof Uint8Array ? body : body ? JSON.stringify(body) : undefined}),env,undefined as unknown as ExecutionContext)
  return {status:response.status,...await response.json<{data:{id:string;status:string;version:string;sha256:string;metadata?:Record<string,unknown>};error?:{code:string}}>()}
}
const start = (size:number,projectId?:string,id=crypto.randomUUID()) =>
  api('/uploads',{id,projectId,size,name:'sample.hmod',purpose:'package',contentType:'application/octet-stream'},'POST','author')
async function stage(bytes=hmod(),projectId?:string) {
  const file = await start(bytes.length,projectId)
  expect(file.status).toBe(201)
  expect((await api('/uploads/'+file.data.id+'/content',Uint8Array.from(bytes),'PUT','author')).status).toBe(200)
  const ready = await api('/uploads/'+file.data.id+'/complete',{},'POST','author')
  expect(ready.status).toBe(200)
  return ready.data
}
const create = (uploadId:string,requestId=crypto.randomUUID(),patch:Record<string,unknown>={}) =>
  api('/projects/first-release',{requestId,draft:{...draft,sourceUrl:'',issuesUrl:''},release:{...release,uploadId},...patch},'POST','author')

describe('Horizon package preflight',()=>{
  it('reads only supported declarations, including TOML dependencies and root icon',async()=>{
    const bytes = hmod({extras:'description = "A real description"\nlicense = "MIT"\n[dependencies]\nbase_mod = "^1.2"',
      otherMembers:[{name:'icon.png',bytes:Buffer.from('icon fixture')}]})
    expect(await inspectPackage(Uint8Array.from(bytes))).toMatchObject({id:'sample_mod',version:'1.0.0',api:'0.2',hasIcon:true,
      authors:['Package Author'],description:'A real description',license:'MIT',dependencies:[{id:'base_mod',version:'^1.2'}]})
    expect(await inspectPackage(Uint8Array.from(hmod()))).not.toHaveProperty('platforms')
  })
  it('rejects missing manifest identity and structurally invalid archives',async()=>{
    await expect(inspectPackage(Uint8Array.from(hmod({missingVersion:true})))).rejects.toMatchObject({code:'invalid_manifest_identity'})
    for (const file of [
      Buffer.from('invalid ZIP'),hmod({otherMembers:[{name:'../file',bytes:Buffer.from('x')}]}),
      hmod({otherMembers:[{name:'data/sample_mod/resource',bytes:Buffer.from('x'),expanded:4*1024*1024}]}),
      hmod({otherMembers:[{name:'HORIZON-mod.toml',bytes:Buffer.from('collision')}]}),
    ]) await expect(inspectPackage(Uint8Array.from(file))).rejects.toMatchObject({code:'invalid_package'})
  })
})

describe('file-first API with GitHub staging',()=>{
  it('creates project, ownership and first version in one batch without a personal repository; replays safely',async()=>{
    const file = await stage()
    expect(file.metadata).toMatchObject({id:'sample_mod',version:'1.0.0'})
    expect(sqlite.prepare('SELECT count(*) AS amount FROM projects').get()).toEqual({amount:0})
    expect((await create(file.id,crypto.randomUUID(),{draft:{...draft,summary:''}})).status).toBe(400)
    expect((await api('/projects/first-release',{requestId:crypto.randomUUID(),draft,release:{...release,uploadId:file.id}},'POST','other')).status).toBe(422)
    const key = crypto.randomUUID()
    const [first,second] = await Promise.all([create(file.id,key),create(file.id,key)])
    expect(first.status).toBe(202)
    expect(second.status).toBe(202)
    expect(first.data.id).toBe(second.data.id)
    expect(sqlite.prepare('SELECT id,owner_id,internal_id FROM projects').all()).toEqual([{id:'sample_mod',owner_id:'author',internal_id:'sample_mod'}])
    expect(sqlite.prepare('SELECT count(*) AS amount FROM submissions').get()).toEqual({amount:1})
    expect(sqlite.prepare('SELECT count(*) AS amount FROM intake_uploads').get()).toEqual({amount:0})
    expect(inventory.size).toBe(1)
    expect((await api('/uploads/'+file.id,undefined,'DELETE','author')).status).toBe(409)
  })
  it('protects authorization, reserves the version and keeps inherited project information',async()=>{
    await create((await stage()).id)
    const file = await stage(hmod({version:'1.1.0'}),'sample_mod')
    const input = {...release,requestId:crypto.randomUUID(),uploadId:file.id}
    expect((await api('/projects/sample_mod/versions',input,'POST','other')).status).toBe(404)
    const result = await api('/projects/sample_mod/versions',input,'POST','author')
    expect(result.status).toBe(202)
    expect(result.data.version).toBe('1.1.0')
    expect((await api('/projects/sample_mod/versions',input,'POST','author')).data.id).toBe(result.data.id)
    const collision = await stage(hmod({version:'1.1.0+other'}),'sample_mod')
    expect((await api('/projects/sample_mod/versions',{...release,uploadId:collision.id},'POST','author')).status).toBe(409)
    const row=sqlite.prepare('SELECT data FROM submissions WHERE id=?').get(result.data.id)
    expect(JSON.parse(String(row?.data)).draft).toMatchObject(draft)
  })
  it('rejects large uploads and CSRF; recovers interrupted content and a staging failure',async()=>{
    expect((await start(16*1024*1024+1)).status).toBe(413)
    expect((await api('/uploads',{},'POST')).status).toBe(401)
    expect((await api('/uploads',{},'POST','author',false)).status).toBe(403)
    const bytes = Uint8Array.from(hmod())
    const {data:{id}} = await start(bytes.length)
    expect((await api('/uploads/'+id+'/content',bytes.subarray(0,4),'PUT','author')).status).toBe(422)
    failStaging = true
    expect((await api('/uploads/'+id+'/content',bytes,'PUT','author')).status).toBe(502)
    failStaging = false
    expect((await api('/uploads/'+id+'/content',bytes,'PUT','author')).status).toBe(200)
    expect((await api('/uploads/'+id+'/complete',{},'POST','author')).status).toBe(200)
    expect((await api('/uploads/'+id,undefined,'DELETE','author')).status).toBe(200)
    expect((await create(id)).status).toBe(422)
    await maintenanceUploads(env)
    expect(inventory.size).toBe(0)
  })
  it('caps reservations and checks the deployed staging scope without revealing a bearer',async()=>{
    for (let i=0;i<4;i++) expect((await start(16*1024*1024)).status).toBe(201)
    expect((await start(400)).status).toBe(429)
    expect((await api('/admin/publishing-readiness',undefined,'GET','author')).status).toBe(403)
    sqlite.exec("INSERT INTO user_roles(user_id,role) VALUES('reviewer','admin')")
    const readiness = await api('/admin/publishing-readiness',undefined,'GET','reviewer')
    expect(readiness.data).toEqual({staging:{driver:'github',visibility:'private',contents:'write'}})
    expect(JSON.stringify(readiness)).not.toContain('server-only-test-token')
  })
  it('cleans unreferenced GitHub objects even when no asset pointer was saved',async()=>{
    const file = await stage()
    sqlite.prepare("UPDATE intake_uploads SET object_key='pending:'||id,expires_at=0 WHERE id=?").run(file.id)
    await maintenanceUploads(env)
    expect(inventory.size).toBe(0)
  })
  it('retains the exact GitHub Release source in the advanced workflow',async()=>{
    remote.release.mockResolvedValue({actorGithubId:'1',size:400,sha256:'b'.repeat(64)})
    const result = await api('/projects/first-release',{requestId:crypto.randomUUID(),id:'advanced',internalId:'advanced',
      draft,release:{...release,releaseRepository:'person/project',releaseTag:'v1',releaseAsset:'sample.hmod'}},'POST','author')
    expect(result.status).toBe(202)
    expect(remote.release).toHaveBeenCalledWith({actorGithubId:'1',url:'https://github.com/person/project/releases/download/v1/sample.hmod'})
  })
  it('returns a review rejection and permits a corrected submission of the same version',async()=>{
    const first = await create((await stage()).id)
    sqlite.prepare("UPDATE submissions SET status='pending_review' WHERE id=?").run(first.data.id)
    const path = '/admin/reviews/'+first.data.id+'/reject'
    expect((await api(path,{note:'Provide compatibility evidence'},'POST','author')).status).toBe(403)
    expect((await api(path,{note:'Provide compatibility evidence'},'POST','reviewer')).data.status).toBe('rejected')
    const file = await stage(hmod(),'sample_mod')
    expect((await api('/projects/sample_mod/versions',{...release,uploadId:file.id},'POST','author')).status).toBe(202)
  })
  it('retries publication and waits for an exact signed index entry before declaring it published',async()=>{
    const file = await stage()
    const first = await create(file.id)
    const checks = {ok:true,sha256:file.sha256,size:hmod().length,manifest:{id:'sample_mod',name:'Sample Mod',version:'1.0.0',
      api:'0.2',side:'client',description:'',license:'',authors:['Package Author'],capabilities:['registries'],
      wasm:{sha512:'c'.repeat(128),toolchain:'Rust'},dependencies:[],conflicts:[]}}
    const attempt = 'a'.repeat(32)
    sqlite.prepare("UPDATE submissions SET status='scanning',scan_run_id='80',data=json_set(data,'$.validationId',?) WHERE id=?").run(attempt,first.data.id)
    const report = await worker.fetch(new Request(site+'/api/internal/submission-validation/'+first.data.id+'/'+attempt+'/result',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(checks),
    }),env,undefined as unknown as ExecutionContext)
    expect(await report.json()).toEqual({data:{status:'pending_review'}})
    const path = '/admin/reviews/'+first.data.id+'/approve'
    remote.approve.mockRejectedValueOnce(new ApiError(502,'staging_retry','Temporary GitHub failure.'))
    expect((await api(path,{},'POST','reviewer')).status).toBe(502)
    expect((await api('/submissions/'+first.data.id,undefined,'GET','author')).data.status).toBe('publish_failed')
    expect((await api(path,{},'POST','reviewer')).data.status).toBe('pr_open')
    const approved = remote.approve.mock.calls.at(-1)?.[1] as ApproveSubmissionInput
    expect(approved.project.maintainers).toEqual([{githubId:'1',username:'author',name:'author'}])
    expect(approved.project.authors).toEqual([{name:'Package Author'}])
    await installSignedTestIndex(approved.project)
    expect((await api('/submissions/'+first.data.id,undefined,'GET','author')).data.status).toBe('published')
  })
})

async function installSignedTestIndex(project:Project) {
  const key = await crypto.subtle.generateKey('Ed25519',true,['sign','verify'])
  env.PUBLIC_REGISTRY_PUBLIC_KEY = url64(new Uint8Array(await crypto.subtle.exportKey('raw',key.publicKey)))
  const encode = (value:unknown) => new TextEncoder().encode(JSON.stringify(value))
  const catalog = encode({schemaVersion:1,revision:2,categories:[],mods:[project]})
  const revocations = encode({schemaVersion:1,revocations:[]})
  const reference = async (name:string,bytes:Uint8Array<ArrayBuffer>) => ({path:'snapshots/2/'+name,sha256:await sha256(bytes),size:bytes.length})
  const payload = encode({schemaVersion:1,revision:2,generatedAt:stamp,
    catalog:await reference('catalog.json.zst',catalog),catalogJson:await reference('catalog.json',catalog),
    revocations:await reference('revocations.json',revocations),
    mods:{[project.id]:await reference('mods/'+project.id+'.json.zst',encode(project))}})
  const signature = (await crypto.subtle.sign('Ed25519',key.privateKey,payload))
  const root = encode({payload:url64(payload),signature:url64(new Uint8Array(signature))})
  const fetchIndex = async (url:RequestInfo|URL, init?:RequestInit) => {
    const path = new URL(String(url)).pathname
    if (path.endsWith('/root.json')) return new Headers(init?.headers).has('If-None-Match')
      ? new Response(null,{status:304}) : new Response(root,{headers:{etag:'"signed"'}})
    if (path.endsWith('/catalog.json')) return new Response(catalog)
    if (path.endsWith('/revocations.json')) return new Response(revocations)
    throw new Error('Unexpected index path '+path)
  }
  // Model the race where the signed revision lands before the approval row is updated.
  sqlite.exec("UPDATE submissions SET status='publishing' WHERE status='pr_open'")
  expect(await syncRegistry(env,fetchIndex)).toMatchObject({status:'updated',revision:2})
  expect(sqlite.prepare('SELECT status FROM submissions').get()).toEqual({status:'publishing'})
  sqlite.exec("UPDATE submissions SET status='merged' WHERE status='publishing'")
  expect(await syncRegistry(env,fetchIndex)).toMatchObject({status:'unchanged',revision:2})
}
