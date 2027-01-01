// Only for the isolated test process. No SMTP, existing data or external OAuth.
import {mkdtempSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {syncBuiltinESMExports} from 'node:module'
import {Writable} from 'node:stream'
import childProcess from 'node:child_process'
import assert from 'node:assert/strict'
export const inbox = new Map()
export let drop = false
export function dropMail(value){drop=value}
export function initialize(simulator=false){
  if(process.env.NODE_ENV==='production') throw Error('Run only in an isolated test environment.')
  const data=mkdtempSync(join(tmpdir(),'nclr-verification-'))
  Object.assign(process.env,{
    DATA_DIR:data,NODE_ENV:'test',PUBLIC_ORIGIN:simulator?'http://127.0.0.1:17824':'https://community.test',
    BIND_HOST:'127.0.0.1',PORT:'17824',NGINX_ACCEL:'0',TRUST_LOCAL_PROXY:'0',
    MAIL_COMMAND:join(data,'test-inbox'),MAIL_FROM:'no-reply@example.com',
    GITHUB_CLIENT_ID:'',GITHUB_CLIENT_SECRET:'',TURNSTILE_SECRET:'',TURNSTILE_SITE_KEY:'',
    DISK_RESERVE_BYTES:'1048576', ENABLE_REGISTRATION:'1',ENABLE_FEEDBACK:'1',ENABLE_COMMENTS:'1',ENABLE_POSTS:'1'
  })
  childProcess.execFile=(command,args,options,done)=>{
    assert.equal(command,process.env.MAIL_COMMAND)
    const stdin=new Writable({
      write(chunk,_,cb){
        const {to,event,data}=JSON.parse(chunk.toString())
        assert.ok(to.endsWith('@example.com'))
        if (event==='verification' && !drop){
          assert.match(data.code,/^\d{6}$/)
          assert.equal(data.expiresMinutes,10)
          inbox.set(to,data.code)
          if(simulator)writeFileSync(join(process.env.SIM_DOCUMENTS,'fixture-mail.txt'),data.code,{mode:0o600})
        }
        cb()
        done(drop?new Error('deliberate test failure'):null)
      }
    })
    return {stdin}
  }
  syncBuiltinESMExports()
}
if(process.argv.includes('--serve-simulator')){
  assert.ok(process.env.SIM_DOCUMENTS?.endsWith('/Documents'))
  initialize(true)
  await import('./server/main.ts')
}
