import {initialize} from './fixture.mjs'
import assert from 'node:assert/strict'
import {randomUUID,randomBytes,createHash} from 'node:crypto'
import sharp from 'sharp'
initialize()
const {default:app}=await import('./server/app.ts')
const {run}=await import('./server/database/index.ts')
const {hashPassword}=await import('./server/auth/password.ts')
const sha=b=>createHash('sha256').update(b).digest('hex')
let count=0
async function person(username,role){
  const id=randomUUID(),password=randomUUID()
  run("INSERT INTO users(id,username,display_name,password,email_verified) VALUES(?,?,?,?,1)",id,username,username,await hashPassword(password))
  if(role)run('INSERT INTO roles(user_id,role) VALUES(?,?)',id,role)
  let access=''
  async function call(route,method='GET',input,headers={},status){
    const binary=Buffer.isBuffer(input)
    const path=route.startsWith('/api/')||route.startsWith('/files/')||(method==='GET' && route.startsWith('/media/'))?route:'/api/v1'+route
    const r=await app.request(process.env.PUBLIC_ORIGIN+path,{method,body:binary?input:input?JSON.stringify(input):undefined,
        headers:{'Content-Type':binary?'application/octet-stream':'application/json',...headers,...(binary?{'content-length':String(input.length)}:{}),...(access?{authorization:'Bearer '+access}:{})}})
    const data=r.headers.get('content-type')?.startsWith('application/json')?await r.json():Buffer.from(await r.arrayBuffer())
    if(status?r.status!==status:!r.ok)throw Error(method+' '+route+' '+r.status+' '+(data?.error?.code||''))
    count++
    console.log(username,method,route,r.status)
    return data
  }
  access=(await call('/api/auth/login','POST',{username,password,kind:'app',label:'iPhone'})).accessToken
  return call
}
const author=await person('testcreator','creator'),reviewer=await person('testreviewer','superadmin'),reader=await person('testmember')
const image=await sharp({create:{width:256,height:256,channels:3,background:'#336a69'}}).png().toBuffer()
const icon=(await author('/media','POST',image,{'Content-Type':'image/png'})).hash
const avatar=(await author('/media/avatar','POST',image,{'Content-Type':'image/png'})).hash
const edit={displayName:'Creator',bio:'Example',private:false,preferences:{},avatar,background:icon}
await author('/api/auth/profile','PATCH',edit)
let pending=await reviewer('/admin/profile-images')
assert.equal(pending.items.length,2)
for(const row of pending.items)await reviewer('/admin/profile-images/'+row.id+'/review','POST',{decision:'approve',note:'image test',confirm:true})
assert.equal((await author('/api/auth/session')).user.avatar,avatar)
assert.equal(sha(await author('/media/'+avatar+'.webp')),avatar)
const picture=(await reviewer('/admin/launcher-notices/images','POST',image,{'Content-Type':'image/png'}))
assert.ok(picture.hash)
const base='/workspace/projects',slug='ios-demo',wp=base+'/'+slug
const project={slug,name:'Demo Mod',summary:'Demo summary',description:'Example description',category:'utility',tags:['demo'],license:'MIT',icon,screenshots:[icon]}
const packages=new Map()
async function upload(version,internalId='ios_demo'){
  const bytes=randomBytes(800),headers={'X-File-Name':'example.hmod','Idempotency-Key':randomUUID()}
  const u=await author('/uploads','POST',bytes,headers)
  assert.equal(u.status,'received')
  assert.equal((await author('/uploads','POST',bytes,headers)).id,u.id)
  const data=await author('/uploads/'+u.id)
  assert.equal(data.sha256,sha(bytes))
  if(!version){await author('/uploads/'+u.id,'DELETE');return}
  // The external .hmod scanner is not available in CI. Only seed its result in the temporary test database.
  const metadata={internalId,version,authors:['testcreator'],apiVersion:'0.2',name:'Demo Mod',description:'Example',license:'MIT',capabilities:[],dependencies:[],conflicts:[],file:{sha256:sha(bytes),size:bytes.length}}
  run("UPDATE uploads SET metadata=?,status='ready',icon=?,embedded_icon=? WHERE id=?",JSON.stringify(metadata),icon,icon,u.id)
  packages.set(version,bytes)
  return {uploadId:u.id,changelog:'Demo version',channel:'stable',platforms:['ios','ipados'],gameVersions:[],nclrVersions:[]}
}
await reader('/uploads','POST',Buffer.alloc(64),{},403)
await upload()
const draft=await upload('0.1.0','ios_draft')
await author(base+'/draft','POST',{project:{...project,slug:'ios-draft'},version:draft})
assert.equal((await author(base+'/ios-draft')).project.status,'draft')
const version=await upload('1.0.0')
const first=await author(base,'POST',{project,version})
assert.equal(first.published,false)
assert.equal((await author(base,'POST',{project,version})).versionId,first.versionId)
async function review(id,choice,number){
  const q=await reviewer('/admin/reviews')
  assert.ok(q.items.some(i=>i.id===id))
  assert.deepEqual(await reviewer('/admin/reviews/'+id+'/download'),packages.get(number))
  await reviewer('/admin/reviews/'+id,'POST',{confirm:true,decision:choice,note:'Test review'})
}
await review(first.versionId,'approve','1.0.0')
const publicPath='/projects/'+slug
const details=await reader(publicPath)
assert.equal(details.latestStable.file.sha256,sha(packages.get('1.0.0')))
assert.deepEqual(await reader(details.latestStable.file.url),packages.get('1.0.0'))
await reader(publicPath+'/versions?platform=ios')
await reader(publicPath+'/versions/1.0.0')
await reader(publicPath+'/dependencies?version=1.0.0')
await reader(publicPath+'/related')
await reader(publicPath+'/comments','POST',{body:'Test comment'})
await author(wp+'/members/testmember','PUT',{maintainer:true})
assert.equal((await author(wp)).members[0].username,'testmember')
await author(wp+'/members/testmember','PUT',{maintainer:false})
for(const status of ['unlisted','published'])await author(wp+'/status','PATCH',{status})
for(const [v,choice] of [['1.1.0','changes'],['1.2.0','reject'],['1.3.0','approve']]){
  const next=await author(wp+'/versions','POST',await upload(v))
  await review(next.id,choice,v)
  if(choice==='approve'){
    const installed=[{project:slug,version:'1.0.0'}]
    const updates=(await reader('/updates?platform=ios','POST',{installed})).items
    assert.equal(updates[0].available.version,v)
    await author('/workspace/versions/'+first.versionId+'/archive','POST',{})
    await reviewer('/admin/versions/'+next.id+'/revoke','POST',{reason:'test revocation',confirm:true})
    const after=(await reader('/updates?platform=ios','POST',{installed:[{project:slug,version:v}]})).items
    assert.equal(after[0].revoked,true)
  }
}
const confirm={reason:'test operation',confirm:true}
await reviewer('/admin/projects/'+first.id,'PATCH',{...confirm,featured:1})
await reviewer('/admin/projects/'+first.id,'PATCH',{...confirm,official:true})
await reviewer('/admin/taxonomy/categories/ios-demo','PUT',{name:'Demo',nameZh:'测试',confirm:true})
await reviewer('/admin/taxonomy/tags/ios-demo','PUT',{name:'Demo',nameZh:'测试',confirm:true})
const category=await reader('/categories')
assert.ok(category.items.some(c=>c.id==='ios-demo'))
await reviewer('/admin/features','PATCH',{key:'posts',enabled:false,confirm:true})
await reader('/feed','POST',{kind:'share',body:'off'}, {},403)
await reviewer('/admin/features','PATCH',{key:'posts',enabled:true,confirm:true})
const p=await reader('/feed','POST',{kind:'share',body:'test post'})
for(const status of ['hidden','visible'])await reviewer('/admin/posts/'+p.id,'PATCH',{...confirm,status})
const user=(await reader('/api/auth/session')).user.id
await reviewer('/admin/users/'+user,'PATCH',{...confirm,roles:['creator']})
assert.ok((await reader('/api/auth/session')).user.roles.includes('creator'))
await reviewer('/admin/users/'+user,'PATCH',{...confirm,disabled:true})
assert.equal((await reader('/api/auth/session')).user,null)
await reviewer('/admin/users/'+user,'PATCH',{...confirm,disabled:false})
await reviewer('/admin/jobs','POST',{kind:'integrity',confirm:true})
console.log('PASSED',count)
