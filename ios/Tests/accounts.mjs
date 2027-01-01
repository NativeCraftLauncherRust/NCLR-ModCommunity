import {initialize,inbox,dropMail} from './fixture.mjs'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
initialize()
const {default:app}=await import('./server/app.ts')
const {run,one}=await import('./server/database/index.ts')
const {config}=await import('./server/config.ts')
let key='',count=0
async function call(path,method='GET',payload,expected=200,access=key){
  const url=process.env.PUBLIC_ORIGIN+(path.startsWith('/api')?path:'/api/auth/'+path)
  const r=await app.request(url,{method,headers:{'content-type':'application/json',origin:process.env.PUBLIC_ORIGIN,...(access?{authorization:'Bearer '+access}:{})},body:payload?JSON.stringify(payload):undefined})
  const body=await r.json().catch(()=>null)
  assert.equal(r.status,expected,method+' '+path+' '+(body?.error?.code||''))
  count++
  console.log(method,path.split('/').length>2 && path.startsWith('sessions/')?'sessions/device':path,expected)
  return body
}
const secret=()=>randomBytes(20).toString('hex')
const password=secret(),next=secret(),updated=secret(),email='ios-registration@example.com'
const test={username:'ios_verification',password,email}
const login=(password,label='iPhone',expected=200)=>call('login','POST',{username:test.username,password,kind:'app',label},expected,'')
await call('register','POST',{...test,username:'bad name'},422)
await call('register','POST',{...test,email:'bad'},422)
await call('register','POST',{...test,password:'short'},422)
config.turnstile={siteKey:'test',secret:secret()}
assert.equal((await call('register','POST',test,422)).error.code,'captcha_required')
config.turnstile=undefined
const created=await call('register','POST',test,201)
assert.equal(created.emailVerificationSent,true)
assert.equal(created.recoveryCodes.length,8)
assert.equal(new Set(created.recoveryCodes).size,8)
assert.equal(inbox.has(email),true)
await call('register','POST',test,409)
await call('register','POST',{...test,email:'taken@example.com'},409)
await login(secret(),'iPhone',401)
const first=await login(password)
key=first.accessToken
assert.equal(first.user.emailVerified,0)
assert.equal(first.expiresIn,900)
assert.equal((await call('session')).user.username,test.username)
assert.equal((await call('/api/v1/feed','POST',{kind:'share',body:'unverified'},403)).error.code,'email_verification_required')
await call('email/verify','POST',{code:'123'},422)
const original=inbox.get(email)
await call('email/verify','POST',{code:original==='000000'?'999999':'000000'},422)
await call('email','POST',{email},202)
if(original!==inbox.get(email))await call('email/verify','POST',{code:original},422)
run("UPDATE auth_challenges SET expires=unixepoch()-5 WHERE kind='email'")
await call('email/verify','POST',{code:inbox.get(email)},422)
await call('email','POST',{email},202)
await call('email/verify','POST',{code:inbox.get(email)},204)
assert.equal((await call('session')).user.emailVerified,1)
await call('email/verify','POST',{code:inbox.get(email)},422)
const other='ios-new@example.com'
await call('email','POST',{email:other},202)
assert.equal((await call('session')).user.email,email)
await call('email/verify','POST',{code:inbox.get(other)},204)
assert.equal((await call('session')).user.email,other)
await call('email','POST',{email:other},202)
await call('email','POST',{email:other},429)
await call('/api/v1/feed','POST',{kind:'share',body:'verified user'},201)
const profile={displayName:'Native iOS',bio:'Test biography',private:true,preferences:{new_follower:false}}
await call('profile','PATCH',profile)
const me=(await call('session')).user
assert.equal(me.displayName,profile.displayName)
assert.equal(me.private,1)
assert.equal(me.preferences.new_follower,false)
await call('profile','PATCH',{...profile,displayName:''},422)
await call('profile','PATCH',{...profile,avatar:'a'.repeat(64)},422)
const second=await login(password,'iPad')
assert.ok((await call('sessions')).items.some(d=>d.id===second.sessionId))
await call('sessions/'+second.sessionId,'DELETE',{},204)
assert.equal((await call('session','GET',undefined,200,second.accessToken)).user,null)
const third=await login(password,'iPad')
await call('sessions','DELETE',{},204)
assert.equal((await call('sessions')).items.length,1)
await call('refresh','POST',{refreshToken:third.refreshToken},401,'')
const rotated=await call('refresh','POST',{refreshToken:first.refreshToken},200,'')
assert.notEqual(rotated.accessToken,first.accessToken)
assert.equal((await call('session')).user,null)
key=rotated.accessToken
assert.equal((await call('session')).user.username,test.username)
await call('password','PATCH',{current:secret(),password:next},401)
assert.ok((await call('session')).user)
await call('password','PATCH',{current:password,password:next},204)
await login(password,'iPhone',401)
await call('recovery-codes','POST',{password},401)
const backup=(await call('recovery-codes','POST',{password:next})).recoveryCodes
assert.equal(backup.length,8)
const recover=(code,status)=>call('recover','POST',{username:test.username,password:updated,code},status,'')
await recover(created.recoveryCodes[0],401)
await recover(backup[0],204)
await recover(backup[0],401)
assert.equal((await call('session')).user,null)
key=(await login(updated)).accessToken
await call('github/app','POST',{challenge:randomBytes(32).toString('base64url')},503)
await call('close-account','POST',{action:'disable',confirm:false},422)
await call('close-account','POST',{action:'request-deletion',confirm:true},204)
assert.ok(one('SELECT deletion_requested FROM users WHERE id=?',me.id).deletion_requested)
await login(updated,'iPad',401)
key=''
dropMail(true)
const before=console.error
console.error=()=>{}
let failed
try{failed=await call('register','POST',{username:'mailretry',password,email:'retry@example.com'},201)}finally{console.error=before;dropMail(false)}
assert.equal(failed.emailVerificationSent,false)
key=(await call('login','POST',{username:'mailretry',password,kind:'app'})).accessToken
await call('email','POST',{email:'retry@example.com'},202)
await call('email/verify','POST',{code:inbox.get('retry@example.com')},204)
await call('close-account','POST',{action:'disable',confirm:true},204)
assert.equal((await call('session')).user,null)
console.log('PASSED',count)
