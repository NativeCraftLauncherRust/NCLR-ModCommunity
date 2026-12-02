import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { id,audit,one,run,transaction } from '../../server/database/index.ts'
import { username as usernameSchema,password as passwordSchema,recovery } from '../../server/auth/index.ts'
import { hashPassword } from '../../server/auth/password.ts'

const username=usernameSchema.parse(process.argv[2])
if (!process.stdin.isTTY) throw new Error('Use an interactive terminal to create a local administrator.')
if (one('SELECT 1 FROM users WHERE username=?',username)) throw new Error('This username already exists.')
let muted=false
const output=new Writable({write(chunk,_encoding,callback) { if(!muted) process.stdout.write(chunk);callback() }})
const terminal=createInterface({input:process.stdin,output,terminal:true})
try {
  process.stdout.write('Administrator password (12–256 characters, hidden): ')
  muted=true
  const answer=await terminal.question('')
  muted=false
  process.stdout.write('\n')
  const password=passwordSchema.parse(answer)
  const hash=await hashPassword(password)
  const key=id()
  const codes=transaction(()=>{
    run('INSERT INTO users(id,username,display_name,password) VALUES(?,?,?,?)',key,username,username,hash)
    run("INSERT INTO roles VALUES(?,'superadmin')",key)
    audit(null,'cli.superadmin',key)
    return recovery(key)
  })
  process.stdout.write('Administrator created. Save these single-use recovery codes privately.\n'+codes.join('\n')+'\n')
} finally { terminal.close() }
