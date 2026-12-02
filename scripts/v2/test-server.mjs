import { spawn,spawnSync } from 'node:child_process'
import { hashPassword } from '../../server/auth/password.ts'
import { audit,id,one,run,transaction } from '../../server/database/index.ts'

if (process.env.NODE_ENV!=='test'||!process.env.NCLR_TEST_DATA||process.env.DATA_DIR!==process.env.NCLR_TEST_DATA)
  throw new Error('Use an isolated Playwright data directory.')
const username='e2e-reviewer'
const password=process.env.NCLR_E2E_ADMIN_PASSWORD
if (!password || password.length<18) throw new Error('An ephemeral test administrator password is required.')
if (!one('SELECT 1 FROM users WHERE username=?',username)) {
  const hashed=await hashPassword(password)
  transaction(()=>{
    const user=id()
    run('INSERT INTO users(id,username,display_name,password) VALUES(?,?,?,?)',user,username,username,hashed)
    run("INSERT INTO roles VALUES(?,'superadmin')",user)
    audit(null,'test.admin',user)
  })
}
if (spawnSync(process.execPath,['node_modules/vite/bin/vite.js','build','--config','apps/community/vite.config.ts'],{stdio:'inherit',env:{...process.env,NODE_ENV:'production'}}).status!==0) process.exit(1)
const children=['server/main.ts','server/jobs/runner.ts'].map(script=>spawn(process.execPath,[script],{stdio:'inherit'}))
let stopping=false
function stop(code=0) {
  if(stopping)return
  stopping=true
  process.exitCode=code
  for(const child of children) child.kill('SIGTERM')
}
for(const child of children)child.on('exit',code=>{if(!stopping)stop(code??1)})
process.on('SIGTERM',()=>stop());process.on('SIGINT',()=>stop())
