import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, readdirSync, statSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { config } from '../config.ts'
import { all, json, now, one, parse, putSetting, run, transaction } from '../database/index.ts'
import { digest, fail, router } from '../http.ts'
import { type Project, type Version } from '../projects/index.ts'
import { type Manifest } from '../storage/uploads.ts'
import { fileResponse } from '../storage/transfer.ts'
import { syncPath } from '../storage/local.ts'
import { portablePackageFilename } from '../storage/filename.ts'
import { releaseIssue } from './metadata.ts'

const index=join(config.data,'registry')
const envelopePath=join(index,'root.json')
function signingKey() {
  const path=config.registryKey ?? join(config.data,'registry-development.pem')
  if (!config.registryKey && config.production) throw new Error('registry_key_missing')
  if (!config.registryKey && !existsSync(path)) {
    const {privateKey}=generateKeyPairSync('ed25519')
    try { writeFileSync(path,privateKey.export({type:'pkcs8',format:'pem'}),{flag:'wx',mode:0o600}) }
    catch (e) { if ((e as NodeJS.ErrnoException).code!=='EEXIST') throw e }
  }
  if (statSync(path).mode & 0o077) throw new Error('registry_key_permissions')
  const key=createPrivateKey(readFileSync(path))
  if (key.asymmetricKeyType!=='ed25519') throw new Error('registry_key_type')
  return key
}
export function publicKey() {
  return createPublicKey(signingKey()).export({type:'spki',format:'der'}).subarray(-32).toString('base64url')
}
type Descriptor={path:string;sha256:string;size:number}
export function normalizeLegacyFilenames() {
  let changed=0
  transaction(()=>{
    for (const table of ['uploads','versions'] as const) {
      for (const row of all<{id:string;filename:string}>(`SELECT id,filename FROM ${table}`)) {
        const filename=portablePackageFilename(row.filename)
        if (filename!==row.filename) changed+=run(`UPDATE ${table} SET filename=? WHERE id=?`,filename,row.id)
      }
    }
  })
  if (changed) console.log(json({event:'registry_filenames_normalized',count:changed}))
  return changed
}
export function snapshot() {
  const key=signingKey()
  normalizeLegacyFilenames()
  mkdirSync(join(index,'snapshots'),{recursive:true,mode:0o700})
  transaction(()=>{
    const state=one<{value:string}>("SELECT value FROM settings WHERE key='v2_revision'")
    const root=existsSync(envelopePath)
      ? parse<{revision:number}>(Buffer.from(parse<{payload:string}>(readFileSync(envelopePath,'utf8')).payload,'base64url').toString()).revision : 0
    const revision=Math.max(Number(state?.value ?? 0),root,config.registryFloor)+1
    if (!Number.isSafeInteger(revision) || revision<1) throw new Error('registry_revision')
    const dataPath=join(index,'snapshots',String(revision))
    const stage=dataPath+'.tmp'
    // A stopped writer can leave an unpublished revision. The immutable root never references it.
    rmSync(stage,{recursive:true,force:true})
    if (existsSync(dataPath)) rmSync(dataPath,{recursive:true,force:true})
    mkdirSync(join(stage,'mods'),{recursive:true,mode:0o700})
    const write=(name:string,bytes:Buffer):Descriptor=>{
      if (bytes.length>16*1024**2) throw new Error('registry_snapshot_size')
      const path=join(stage,name)
      writeFileSync(path,bytes,{flag:'wx'})
      syncPath(path)
      return { path:`snapshots/${revision}/${name}`,sha256:digest(bytes),size:bytes.length }
    }
    const projects=all<Project>("SELECT * FROM projects WHERE status='published' ORDER BY id")
    const versions=all<Version>(`SELECT * FROM versions WHERE status IN ('published','archived','revoked')
      AND published_at IS NOT NULL AND object_hash IS NOT NULL ORDER BY project_id,published_at,id`)
    const revocations=all(`SELECT r.project_id AS projectId,p.internal_id AS internalId,p.name,nullif(r.version,'') AS version,
      r.reason,r.created_at AS revokedAt FROM revocations r JOIN projects p ON p.id=r.project_id ORDER BY r.project_id,r.version`)
    const modMap=new Map(projects.map(p=>[p.internal_id,p.id]))
    const groups=new Map<string,Version[]>()
    for (const v of versions) {
      const existing=groups.get(v.project_id)
      if (existing) existing.push(v)
      else groups.set(v.project_id,[v])
    }
    const mods=projects.flatMap(p=>{
      const releases=groups.get(p.id)
      if (!releases?.length) return []
      const catalogVersions=releases.flatMap(v=>{
        const m=parse<Manifest>(v.manifest)
        // Never sign invalid per-release metadata into the global catalog.
        // One broken database row must not make older or newer launchers
        // reject every other project in the same snapshot.
        const issue=releaseIssue(v,m)
        if (issue) {
          console.log(json({event:'registry_release_skipped',project:p.id,version:v.version,field:issue}))
          return []
        }
        const resolve=(d:Manifest['dependencies'][number])=>({...d,projectId:modMap.get(d.internalId)??null})
        const item={version:v.version,apiVersion:v.api,gameVersions:parse(v.game_versions),nclrVersions:parse(v.nclr_versions),
          platforms:parse(v.platforms),side:m.wasm?.side ?? m.side ?? 'client',wasm:m.wasm,capabilities:m.capabilities,dependencies:m.dependencies.map(resolve),
          conflicts:m.conflicts.map(resolve),channel:v.channel,changelog:v.changelog,publishedAt:v.published_at,
          available:v.status==='published',revoked:v.status==='revoked',
          file:{id:v.id,name:portablePackageFilename(v.filename),size:v.size,sha256:v.hash,url:config.origin+'/files/'+v.id}}
        return [item]
      })
      if (!catalogVersions.length) return []
      const entry={id:p.id,slug:p.slug,internalId:p.internal_id,name:p.name,summary:p.summary,description:p.description,category:p.category,
        authors:parse<string[]>(p.authors),tags:parse<string[]>(p.tags),license:p.license,createdAt:p.created_at,updatedAt:p.updated_at,
        versions:catalogVersions}
      return [entry]
    })
    const catalog=Buffer.from(json({schemaVersion:2,revision,categories:all('SELECT id,name,name_zh AS nameZh FROM categories ORDER BY id'),mods}))
    const payload=Buffer.from(json({schemaVersion:2,revision,generatedAt:now(),catalog:write('catalog.json.zst',zstdCompressSync(catalog)),
      catalogJson:write('catalog.json',catalog),
      revocations:write('revocations.json',Buffer.from(json({schemaVersion:2,revocations}))),
      mods:Object.fromEntries(mods.map(mod=>[mod.id,write('mods/'+mod.id+'.json.zst',zstdCompressSync(Buffer.from(json(mod))))]))}))
    const temp=join(index,'root.next')
    writeFileSync(temp,json({payload:payload.toString('base64url'),signature:sign(null,payload,key).toString('base64url')}))
    syncPath(join(stage,'mods'));syncPath(stage);syncPath(temp)
    renameSync(stage,dataPath);syncPath(join(index,'snapshots'))
    renameSync(temp,envelopePath);syncPath(index)
    putSetting('v2_revision',String(revision))
    putSetting('registry_generated_at',now())
  })
  // Keep the latest revisions and a one-day grace period for clients reading an older root.
  const revision=Number(one<{value:string}>("SELECT value FROM settings WHERE key='v2_revision'")?.value ?? 0)
  for (const name of readdirSync(join(index,'snapshots'))) {
    const path=join(index,'snapshots',name)
    if (/^\d+$/.test(name) && Number(name)<=revision-5 && statSync(path).mtimeMs<Date.now()-86400000)
      rmSync(path,{recursive:true,force:true})
  }
}
export const registry=router()
registry.get('/public-key',c=>{
  if (!existsSync(envelopePath)) fail(503,'registry_pending','The first signed snapshot is pending.')
  return c.json({ key:publicKey(),algorithm:'Ed25519',schemaVersion:2 })
})
registry.get('/*',c=>{
  const path=c.req.path.split('/registry/')[1]??''
  if (!/^(?:root\.json|snapshots\/[1-9]\d{0,14}\/(?:catalog\.json(?:\.zst)?|revocations\.json|mods\/[0-9a-z-]{3,80}\.json\.zst))$/.test(path))
    fail(404,'not_found','Registry file not found.')
  const file=join(index,path)
  if (!existsSync(file)) fail(path==='root.json'?503:404,'registry_unavailable','Registry file is unavailable.')
  return fileResponse(c,file,{type:path.endsWith('.zst')?'application/zstd':'application/json',etag:digest(readFileSync(file)),
    cache:path==='root.json'?'public, no-cache':'public, max-age=86400, immutable'})
})
