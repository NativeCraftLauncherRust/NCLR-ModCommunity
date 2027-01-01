import {initialize} from './fixture.mjs'
import assert from 'node:assert/strict'
import {randomUUID,randomBytes,createHash} from 'node:crypto'
import sharp from 'sharp'
initialize()
const {default:app}=await import('./server/app.ts')
const {config}=await import('./server/config.ts')
const {run,one}=await import('./server/database/index.ts')
const {hashPassword}=await import('./server/auth/password.ts')
const username='tester',password=randomUUID(),u=randomUUID(),pid=randomUUID(),now=new Date().toISOString()
run('INSERT INTO users(id,username,display_name,password,email_verified) VALUES(?,?,?,?,1)',u,username,username,await hashPassword(password))
run("INSERT INTO roles(user_id,role) VALUES(?,'admin')",u)
run("INSERT INTO projects(id,slug,internal_id,owner_id,name,summary,description,category,license,status,published_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",pid,'demo-mod','demo_mod',u,'Demo','Sample summary','Sample description','utility','MIT','published',now,now,now)
let count=0,csrf='',cookie='',provider=12
const origin=process.env.PUBLIC_ORIGIN,auth='/api/auth/',prefix='/api/v1/'
globalThis.fetch=async function(input){
 const url=new URL(input)
 if(url.hostname==='github.com' && url.pathname==='/login/oauth/access_token')return Response.json({access_token:randomUUID()})
 if(url.hostname==='api.github.com' && url.pathname==='/user')return Response.json({id:provider,login:'fixture-account'})
 if(url.hostname==='translate.googleapis.com')return Response.json([[['测试翻译']]])
 throw Error('Unexpected external request')
}
async function call(method,path,body,status=200,extra={}){
 const url=origin+(path.startsWith('/api/')?path:prefix+path)
 const r=await app.request(url,{method,headers:{origin,cookie,'x-csrf-token':csrf,'content-type':'application/json',...extra},body:Buffer.isBuffer(body)?body:body?JSON.stringify(body):undefined})
 const result=r.headers.get('content-type')?.startsWith('application/json')?await r.json():{}
 assert.equal(r.status,status,path.split('?')[0]+' '+(result.error?.code||''))
 console.log(method,new URL(url).pathname,r.status);count++
 return {r,result}
}
const get=async path=>(await call('GET',path)).result
const send=async(path,x,status=204)=>(await call('POST',path,x,status)).result
const login=await call('POST',auth+'login',{username,password})
cookie=login.r.headers.get('set-cookie').split(';')[0];csrf=login.result.csrf
assert.ok((await get('developers/me')).developer!==undefined)
assert.ok(Array.isArray((await get('me/following')).items))
const collection=await send('collections',{name:'Collection',description:'Test',public:true,cover:null},201)
await call('PATCH','admin/collections/'+collection.id,{featured:2,reason:'Collection test',confirm:true},204)
assert.ok((await get('collections?featured=1')).items.some(x=>x.id===collection.id))
const translation=await get('translations/'+pid+'/zh/description')
assert.equal(translation.entries[0][1],'测试翻译')
const comment=await send('projects/demo-mod/comments',{body:'Sample comment'},201)
await call('PATCH','admin/comments/'+comment.id,{status:'hidden',reason:'test moderation',confirm:true},204)
const image=await sharp({create:{width:100,height:80,channels:3,background:'#0a9472'}}).png().toBuffer()
const upload=await call('POST','admin/launcher-notices/images',image,201,{'Content-Type':'image/png'})
const notice={title:'Test',body:'Announcement',images:[upload.result.hash],priority:8,pinned:true,level:'important',actionLabel:'Details',actionUrl:origin+'/docs/',confirm:true}
const row=await send('admin/launcher-notices',notice,201)
assert.equal((await get('admin/launcher-notices')).items[0].title,notice.title)
await call('PATCH','admin/launcher-notices/'+row.id,{...notice,title:'Updated'})
await send('admin/launcher-notices/'+row.id+'/publish',{confirm:true},200)
const item=(await get('launcher/notices')).items[0]
assert.equal(item.title,'Updated')
const img=await call('GET',item.images[0].url)
assert.equal(createHash('sha256').update(Buffer.from(await img.r.arrayBuffer())).digest('hex'),upload.result.hash)
await send('admin/jobs',{kind:'integrity',confirm:true})
const job=one("SELECT id FROM jobs WHERE kind='integrity'")
run("UPDATE jobs SET state='failed' WHERE id=?",job.id)
await send('admin/jobs/'+job.id+'/retry',{confirm:true})
assert.equal(one('SELECT state FROM jobs WHERE id=?',job.id).state,'queued')
config.github={id:'fixture',secret:randomUUID()}
const system=await call('GET',auth+'github/start',undefined,302)
assert.equal(new URL(system.r.headers.get('location')).hostname,'github.com')
const flow=await call('POST',auth+'github/link',{})
const state=new URL(flow.result.url).searchParams.get('state')
cookie+='; '+flow.r.headers.get('set-cookie').split(';')[0]
await call('GET',auth+'github/callback?state='+state+'&code=fixture',undefined,302)
assert.equal((await get(auth+'session')).user.githubBound,true)
cookie=csrf=''
const verifier=randomBytes(50).toString('base64url')
const challenge=createHash('sha256').update(verifier).digest('base64url')
const {url}=await send(auth+'github/app',{challenge},200)
const callback=await call('GET',auth+'github/callback?state='+new URL(url).searchParams.get('state')+'&code=fixture',undefined,302)
const dest=new URL(callback.r.headers.get('location'))
assert.equal(dest.protocol,'nclr:')
const exchange=await send(auth+'github/exchange',{verifier,code:dest.searchParams.get('code'),label:'App'},200)
assert.equal(exchange.user.id,u)
console.log('PASSED',count)
