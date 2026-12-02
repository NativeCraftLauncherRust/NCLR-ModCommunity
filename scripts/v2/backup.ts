import { backup,DatabaseSync } from 'node:sqlite'
import { createCipheriv,createDecipheriv,randomBytes } from 'node:crypto'
import { createReadStream,createWriteStream } from 'node:fs'
import { chmod,copyFile,mkdir,mkdtemp,readFile,readdir,rename,rm,stat,writeFile } from 'node:fs/promises'
import { join,resolve,dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { pipeline } from 'node:stream/promises'
import { config } from '../../server/config.ts'
import { db,now,putSetting } from '../../server/database/index.ts'
import { fileDigest,syncPath } from '../../server/storage/local.ts'

type Entry={path:string;hash:string;size:number}
type Manifest={schemaVersion:1;createdAt:string;files:Entry[]}
const cmd=process.argv[2],destination=process.argv[3]
const keyFile=process.env.BACKUP_KEY_FILE
const magic=Buffer.from('NCLR2BK1')
const validPath=/^(?:database\/community\.sqlite|storage\/objects\/[a-f0-9]{2}\/[a-f0-9]{2}\/[a-f0-9]{64}\.hmod|storage\/media\/[a-f0-9]{64}\.webp|storage\/staging\/[a-f0-9-]{36}\.hmod|registry\/root\.json|registry\/snapshots\/\d+\/(?:catalog\.json(?:\.zst)?|revocations\.json|mods\/[0-9a-z-]{3,80}\.json\.zst)|private\/(?:registry\.pem|service\.env))$/
async function readKey() {
  if (!keyFile) throw new Error('Set BACKUP_KEY_FILE to a separate protected 32-byte key.')
  if ((await stat(keyFile)).mode&0o077) throw new Error('The backup key must have mode 0600.')
  const key=Buffer.from((await readFile(keyFile,'utf8')).trim(),'base64')
  if (key.length!==32) throw new Error('The backup key must contain 32 bytes encoded as base64.')
  return key
}
async function seal(source:string,target:string,key:Buffer) {
  const nonce=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',key,nonce)
  cipher.setAAD(magic)
  const temp=target+'.'+randomBytes(8).toString('hex')+'.partial'
  try {
    await writeFile(temp,Buffer.concat([magic,nonce]),{flag:'wx',mode:0o600})
    await pipeline(createReadStream(source),cipher,createWriteStream(temp,{flags:'a'}))
    await writeFile(temp,cipher.getAuthTag(),{flag:'a'})
    syncPath(temp);await rename(temp,target);syncPath(dirname(target))
  } finally { await rm(temp,{force:true}) }
}
async function unseal(source:string,target:string,key:Buffer) {
  const {size}=await stat(source)
  if (size<36) throw new Error('The encrypted file is truncated.')
  const handle=await import('node:fs/promises').then(x=>x.open(source,'r'))
  const header=Buffer.alloc(20),tag=Buffer.alloc(16)
  try {await handle.read(header,0,20,0);await handle.read(tag,0,16,size-16)} finally {await handle.close()}
  if (!header.subarray(0,8).equals(magic)) throw new Error('Unsupported encrypted backup format.')
  const cipher=createDecipheriv('aes-256-gcm',key,header.subarray(8))
  cipher.setAAD(magic);cipher.setAuthTag(tag)
  await pipeline(createReadStream(source,{start:20,end:size-17}),cipher,createWriteStream(target,{flags:'wx',mode:0o600}))
}
async function manifestOf(file:string,key:Buffer,temp:string) {
  const path=join(temp,'manifest-'+randomBytes(6).toString('hex'))
  try {
    await unseal(file,path,key)
    const m=JSON.parse(await readFile(path,'utf8')) as Manifest
    if (m.schemaVersion!==1 || !Array.isArray(m.files) || m.files.length>100000 ||
      !m.files.some(f=>f.path==='database/community.sqlite') ||
      new Set(m.files.map(f=>f.path)).size!==m.files.length ||
      m.files.some(x=>!validPath.test(x.path)||!/^[0-9a-f]{64}$/.test(x.hash)||!Number.isSafeInteger(x.size)||x.size<1))
      throw new Error('The authenticated manifest does not match the backup schema.')
    return m
  } finally {await rm(path,{force:true})}
}
async function available(path:string) {return stat(path).then(x=>x.isFile(),()=>false)}
async function create(target:string,key:Buffer,temp:string) {
  const objects=join(target,'encrypted-objects'),manifests=join(target,'snapshots')
  await mkdir(objects,{recursive:true,mode:0o700});await mkdir(manifests,{recursive:true,mode:0o700})
  const locked=join(target,'.backup-lock')
  await mkdir(locked,{mode:0o700})
  try {
    const database=join(temp,'community.sqlite')
    await backup(db,database)
    await chmod(database,0o600)
    const view=new DatabaseSync(database,{readOnly:true})
    const files=new Map<string,string>([['database/community.sqlite',database]])
    try {
      if (view.prepare('PRAGMA quick_check').get()?.quick_check!=='ok'||view.prepare('PRAGMA foreign_key_check').get())
        throw new Error('SQLite consistency checks failed.')
      for (const {hash} of view.prepare('SELECT hash FROM objects WHERE EXISTS(SELECT 1 FROM versions WHERE object_hash=objects.hash)').all() as {hash:string}[]) {
        const p=`storage/objects/${hash.slice(0,2)}/${hash.slice(2,4)}/${hash}.hmod`
        files.set(p,join(config.data,p))
      }
      for (const {hash} of view.prepare('SELECT hash FROM media').all() as {hash:string}[]) {
        const p='storage/media/'+hash+'.webp';files.set(p,join(config.data,p))
      }
      for (const {id} of view.prepare(`SELECT id FROM uploads WHERE status IN ('ready','received') OR
        (status='consumed' AND EXISTS(SELECT 1 FROM versions WHERE upload_id=uploads.id AND status='pending'))`).all() as {id:string}[]) {
        const p='storage/staging/'+id+'.hmod'
        files.set(p,join(config.data,p))
      }
    } finally {view.close()}
    const index=join(config.data,'registry/root.json')
    if (await available(index)) {
      const snapshot=join(temp,'root.json')
      await copyFile(index,snapshot)
      const signed=JSON.parse(await readFile(snapshot,'utf8')) as {payload:string}
      const payload=JSON.parse(Buffer.from(signed.payload,'base64url').toString('utf8')) as {
        catalog:{path:string};catalogJson:{path:string};revocations:{path:string};mods:Record<string,{path:string}>}
      files.set('registry/root.json',snapshot)
      for (const descriptor of [payload.catalog,payload.catalogJson,payload.revocations,...Object.values(payload.mods)]) {
        const p='registry/'+descriptor.path
        if (!validPath.test(p)) throw new Error('Invalid signed snapshot path.')
        files.set(p,join(config.data,p))
      }
    }
    const signing=config.registryKey??join(config.data,'registry-development.pem')
    if (await available(signing)) files.set('private/registry.pem',signing)
    if (process.env.BACKUP_CONFIG_FILE) files.set('private/service.env',resolve(process.env.BACKUP_CONFIG_FILE))
    const manifest:Manifest={schemaVersion:1,createdAt:now(),files:[]}
    for (const [path,source] of files) {
      if (!validPath.test(path)) throw new Error('Invalid backup path.')
      const hash=await fileDigest(source), {size}=await stat(source)
      const embedded=path.match(/\/([a-f0-9]{64})\.(?:hmod|webp)$/)?.[1]
      if (embedded && hash!==embedded) throw new Error('A stored object failed integrity verification.')
      const target=join(objects,hash+'.enc')
      if (!await available(target)) {
        await seal(source,target,key)
        const check=join(temp,'check')
        await unseal(target,check,key)
        if (await fileDigest(check)!==hash) throw new Error('The encrypted object failed verification.')
        await rm(check)
      }
      manifest.files.push({path,hash,size})
    }
    const plaintext=join(temp,'manifest.json')
    await writeFile(plaintext,JSON.stringify(manifest),{mode:0o600})
    const name=manifest.createdAt.replace(/[:.]/g,'-')+'.enc'
    const output=join(manifests,name)
    await seal(plaintext,output,key)
    await manifestOf(output,key,temp)
    const keep=Number(process.env.BACKUP_RETENTION??7)
    if (!Number.isInteger(keep)||keep<2||keep>60) throw new Error('BACKUP_RETENTION must be between 2 and 60.')
    const remaining=(await readdir(manifests)).filter(n=>/^\d{4}-.*\.enc$/.test(n)).sort().reverse()
    const referenced=new Set<string>()
    for (const entry of remaining.slice(0,keep)) {
      const manifest=await manifestOf(join(manifests,entry),key,temp)
      for (const item of manifest.files) referenced.add(item.hash+'.enc')
    }
    for (const entry of remaining.slice(keep)) await rm(join(manifests,entry))
    for (const name of await readdir(objects)) if (/^[0-9a-f]{64}\.enc$/.test(name)&&!referenced.has(name)) await rm(join(objects,name))
    putSetting('backup_verified',manifest.createdAt)
    console.log(JSON.stringify({manifest:output,files:manifest.files.length,retained:Math.min(keep,remaining.length)}))
  } finally {await rm(locked,{recursive:true,force:true})}
}
async function restore(source:string,target:string,key:Buffer,temp:string) {
  const manifest=await manifestOf(source,key,temp)
  const objects=join(dirname(dirname(source)),'encrypted-objects')
  await mkdir(dirname(target),{recursive:true,mode:0o700})
  const output=target+'.restoring-'+randomBytes(6).toString('hex')
  await mkdir(output,{mode:0o700})
  try {
    for (const item of manifest.files) {
      const file=join(output,item.path)
      await mkdir(dirname(file),{recursive:true,mode:0o700})
      await unseal(join(objects,item.hash+'.enc'),file,key)
      if ((await stat(file)).size!==item.size||await fileDigest(file)!==item.hash)
        throw new Error('Restored file failed integrity verification.')
    }
    const result=new DatabaseSync(join(output,'database/community.sqlite'))
    try {
      if (result.prepare('PRAGMA integrity_check').get()?.integrity_check!=='ok'||result.prepare('PRAGMA foreign_key_check').get())
        throw new Error('Restored database failed integrity verification.')
      result.exec(`PRAGMA foreign_keys=ON; BEGIN IMMEDIATE;
        DELETE FROM sessions; DELETE FROM auth_challenges;
        UPDATE uploads SET status='cancelled' WHERE status='receiving';
        UPDATE jobs SET state='queued',lease=NULL WHERE state='running';
        COMMIT;`)
    } finally {result.close()}
    const current=await stat(target).catch(()=>null)
    if (current) throw new Error('The restore destination already exists.')
    await rename(output,target)
    console.log(JSON.stringify({restored:target,files:manifest.files.length,createdAt:manifest.createdAt}))
  } finally {await rm(output,{recursive:true,force:true})}
}
if (!destination || !['create','restore','keygen'].includes(cmd))
  throw new Error('Usage: npm run backup -- keygen KEY | create DIRECTORY | restore MANIFEST NEW_DATA_DIRECTORY')
if (cmd==='keygen') {
  await writeFile(resolve(destination),randomBytes(32).toString('base64')+'\n',{flag:'wx',mode:0o600})
} else {
  const key=await readKey()
  const temp=await mkdtemp(join(tmpdir(),'nclr-backup-'))
  try {
    if (cmd==='create') await create(resolve(destination),key,temp)
    else {
      if (!process.argv[4]) throw new Error('Specify a new restore data directory.')
      await restore(resolve(destination),resolve(process.argv[4]),key,temp)
    }
  } finally {await rm(temp,{recursive:true,force:true});key.fill(0)}
}
