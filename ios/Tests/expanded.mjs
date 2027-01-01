import {randomBytes,randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import path from 'node:path'
process.env.DATA_DIR=path.resolve('isolated-'+randomUUID())
process.env.PUBLIC_ORIGIN="https://community.test"
process.env.NODE_ENV='test'
const {default:app}=await import('./server/app.ts')
const {run}=await import('./server/database/index.ts')
const {hashPassword}=await import('./server/auth/password.ts')
const counts=[]
async function account(username,admin=false){
 const password=randomBytes(16).toString('hex'),id=randomUUID()
 run('INSERT INTO users(id,username,display_name,password,email_verified) VALUES(?,?,?,?,1)',id,username,username,await hashPassword(password))
 if(admin)run('INSERT INTO roles(user_id,role) VALUES(?,?)',id,'admin')
 let cookie='',csrf=''
 async function call(route,method='GET',data,status){
   const url=process.env.PUBLIC_ORIGIN+(route.startsWith('/api/')?route:'/api/v1'+route)
   const r=await app.request(url,{method,body:data?JSON.stringify(data):undefined,headers:{origin:process.env.PUBLIC_ORIGIN,'Content-Type':'application/json',cookie,'X-CSRF-Token':csrf}})
   let out=await r.json().catch(()=>null)
   if(status ? r.status!==status : !r.ok)throw Error(method+' '+route+' '+r.status+' '+(out?.error?.code||''))
   if(route==='/api/auth/login'){cookie=r.headers.get('set-cookie').split(';')[0];csrf=out.csrf}
   counts.push(method+' '+route+' '+r.status)
   return out
 }
 await call('/api/auth/login','POST',{username,password})
 assert.equal((await call('/api/auth/session')).user.username,username)
 return call
}
const user=await account('iosuser'),admin=await account('iosadmin',true)
await user('/api/auth/profile','PATCH',{displayName:'iOS Tester',bio:'Hello',private:false,preferences:{review_result:true}})
await user('/api/auth/sessions')
await user('/users/iosadmin/follow','PUT',{enabled:true})
assert.ok((await user('/me/interactions')).following.includes('iosadmin'))
const c=await user('/collections','POST',{name:'My collection',description:'',public:true,cover:null})
await user('/collections/'+c.id,'PATCH',{name:'Edited',description:'',public:true,cover:null})
assert.equal((await user('/collections/'+c.id)).name,'Edited')
await user('/collections/'+c.id,'DELETE',{})
const p=await user('/feed','POST',{kind:'share',body:'Testing the feed'})
const cm=await admin('/feed/'+p.id+'/comments','POST',{body:'First comment'})
const rep=await user('/feed/'+p.id+'/comments','POST',{body:'Reply',parent:cm.id})
await user('/comments/'+rep.id,'PATCH',{body:'Updated reply'})
await user('/reactions/post/'+p.id,'PUT',{enabled:true})
assert.equal((await user('/feed/'+p.id+'/comments')).items.length,2)
await user('/comments/'+rep.id,'DELETE',{})
await user('/admin/overview','GET',undefined,403)
await user('/developers/applications','POST',{motivation:'I want to publish a mod for testing',experience:'Development experience',plan:'Deploy mods'})
const a=(await admin('/admin/developer-applications')).items[0]
await admin('/admin/developer-applications/'+a.id+'/review','POST',{decision:'approve',note:'Test approval',confirm:true})
assert.ok((await user('/api/auth/session')).user.roles.includes('creator'))
await user('/workspace/overview');await user('/workspace/projects')
await user('/notifications');await user('/notifications/read','POST',{all:true})
const n=await admin('/admin/launcher-notices','POST',{title:'Demo',body:'Demo notice',level:'normal',priority:3,pinned:false,images:[],actionLabel:null,actionUrl:null,startsAt:null,expiresAt:null,confirm:true})
await admin('/admin/launcher-notices/'+n.id+'/publish','POST',{confirm:true})
assert.ok((await user('/launcher/notices')).items.some(i=>i.id===n.id))
await admin('/admin/launcher-notices/'+n.id+'/withdraw','POST',{confirm:true})
await admin('/admin/launcher-notices/'+n.id,'DELETE',{confirm:true})
const cur=await user('/api/auth/session')
const pid=randomUUID(),now=new Date().toISOString()
run("INSERT INTO projects(id,slug,internal_id,owner_id,name,summary,description,category,license,status,published_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",pid,'example-mod','example_mod',cur.user.id,'Demo','Demo summary','Demo body','utility','MIT','published',now,now,now)
const pp='/projects/example-mod'
await user('/workspace/projects/example-mod')
await admin(pp+'/favorite','PUT',{enabled:true})
assert.ok((await admin('/me/interactions')).favorites.includes(pid))
await admin('/reactions/project/'+pid,'PUT',{enabled:true})
await admin('/me/library')
const c2=await admin('/collections','POST',{name:'Demo',description:'',public:true,cover:null})
await admin('/collections/'+c2.id+'/projects/example-mod','PUT',{enabled:true})
assert.equal((await admin('/collections/'+c2.id)).items[0].id,pid)
await admin('/collections/'+c2.id+'/projects/example-mod','PUT',{enabled:false})
const feedback=await admin(pp+'/feedback','POST',{category:'bug',body:'Demo feedback'})
assert.ok((await user(pp+'/feedback')).canManage)
await user('/feedback/'+feedback.id,'POST',{status:'in_progress',body:'Acknowledged'})
assert.equal((await admin('/feedback/'+feedback.id)).items.length,1)
const tokenPath='/workspace/projects/example-mod/publish-tokens'
const key=await user(tokenPath,'POST',{name:'test only'})
await user(tokenPath)
await user(tokenPath+'/'+key.id,'DELETE',{})
await admin('/reports','POST',{kind:'project',target:'example-mod',reason:'Sample issue report'})
const open=(await admin('/admin/reports')).items[0]
await admin('/admin/reports/'+open.id,'PATCH',{status:'resolved',reason:'Demo review',confirm:true})
await user('/updates?platform=ios','POST',{installed:[{project:'example-mod',version:'1.0.0'}]})
for(const k of ['users','versions','comments','posts','storage','health','audit','announcements','jobs','reviews','collections','profile-images','projects','overview'])await admin('/admin/'+k)


const ac=await admin('/admin/announcements/new','PUT',{title:'Demo',body:'Sample',active:true,notify:false,confirm:true})
await admin('/admin/announcements/'+ac.id,'PUT',{title:'Demo update',body:'Sample',active:false,notify:false,confirm:true})
assert.ok((await admin('/admin/announcements')).items.some(v=>v.title==='Demo update'&&v.id===ac.id))
await user('/workspace/projects/example-mod','PATCH',{slug:'renamed-mod',name:'Example',summary:'Summary',description:'Content',category:'utility',license:'MIT',tags:[],icon:null,screenshots:[],sourceUrl:null,issuesUrl:null})
assert.equal((await user('/workspace/projects/renamed-mod')).project.slug,'renamed-mod')
await user('/api/auth/logout','POST',{})
assert.equal((await user('/api/auth/session')).user,null)
console.log('PASSED',counts.length);console.log(counts.join('\n'))

