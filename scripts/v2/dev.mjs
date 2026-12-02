import { spawn,spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildWebsite } from './website.mjs'

if (Number(process.versions.node.split('.')[0])!==24 || Number(process.versions.node.split('.')[1])<19)
  throw new Error('NCLR Mods V2 uses Node.js 24 LTS (24.19 or later).')
const website=resolve(process.env.WEBSITE_DIST??'../dist','index.html')
if (!existsSync(website)) buildWebsite()
const vite=resolve('node_modules/vite/bin/vite.js')
const first=spawnSync(process.execPath,[vite,'build','--config','apps/community/vite.config.ts'],{stdio:'inherit'})
if (first.status!==0) process.exit(first.status??1)
const targets=[
  ['server/main.ts'],
  ['server/jobs/runner.ts'],
]
let stopping=false
const children=targets.map(args=>spawn(process.execPath,args,{stdio:'inherit'}))
function stop(code=0) {
  if (stopping) return
  stopping=true
  process.exitCode=code
  for (const child of children) child.kill('SIGTERM')
}
for (const child of children) child.on('exit',code=>{ if(!stopping) stop(code??1) })
process.on('SIGINT',()=>stop())
process.on('SIGTERM',()=>stop())
