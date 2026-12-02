import { cp,mkdir,rename,rm,stat } from 'node:fs/promises'
import { resolve,join,dirname } from 'node:path'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'

if (!process.argv[2]) throw new Error('Usage: npm run package:release -- NEW_BUNDLE_DIRECTORY')
const source=fileURLToPath(new URL('../..',import.meta.url))
const website=resolve(process.env.WEBSITE_DIST??join(source,'../dist'))
const output=resolve(process.argv[2])
if (await stat(output).then(()=>true,()=>false)) throw new Error('The release bundle directory already exists.')
for (const p of [join(source,'apps/community/dist/index.html'),join(website,'index.html')])
  if (!(await stat(p)).isFile()) throw new Error('Build the community and existing website before packaging.')
const temp=output+'.partial-'+randomBytes(6).toString('hex')
await mkdir(dirname(output),{recursive:true})
await mkdir(join(temp,'community'),{recursive:true,mode:0o755})
try {
  for (const path of ['server','scripts/v2/admin.ts','scripts/v2/backup.ts','scripts/v2/export-d1.ts',
    'scripts/v2/import-d1.ts','scripts/v2/preflight.ts','scripts/v2/inspect-hmod.py','scripts/v2/prepare-registry.sh',
    'docs/app-v2.md','apps/community/dist','package.json','package-lock.json']) {
    const dest=join(temp,'community',path)
    await mkdir(dirname(dest),{recursive:true})
    await cp(join(source,path),dest,{recursive:true,errorOnExist:true,force:false})
  }
  await cp(website,join(temp,'website'),{recursive:true,errorOnExist:true,force:false})
  await cp(join(source,'ops'),join(temp,'ops'),{recursive:true,errorOnExist:true,force:false})
  await cp(join(source,'.env.v2.example'),join(temp,'community.env.example'),{errorOnExist:true,force:false})
  await rename(temp,output)
  console.log(output)
} finally {await rm(temp,{recursive:true,force:true})}
