import { readFile,copyFile,mkdir,stat } from 'node:fs/promises'
import { join,dirname } from 'node:path'
import { z } from 'zod'
import { all,audit,db,enqueue,json,now,one,parse,putSetting,reindex,run,transaction,type Row } from '../../server/database/index.ts'
import { digest } from '../../server/http.ts'
import { fileDigest,hashPattern,storage,syncPath } from '../../server/storage/local.ts'
import { sourceFields,type Export,type Table } from './export-d1.ts'

const source=process.argv[2]
if (!source) throw new Error('Usage: npm run migrate:d1 -- EXPORT.json')
if ((await stat(source)).size>256*1024**2) throw new Error('The export exceeds the supported size.')
const contents=await readFile(source), fingerprint=digest(contents)
const raw=z.object({schemaVersion:z.literal(1),exportedAt:z.string(),tables:z.record(z.string(),z.array(z.record(z.string(),z.union([z.string(),z.number(),z.null()]))) )}).parse(JSON.parse(contents.toString())) as Export
const rows=(table:Table):Row[]=>raw.tables[table]??[]
function s(r:Row,k:string){const v=r[k];if(typeof v!=='string')throw new Error('Invalid field '+k);return v}
function n(r:Row,k:string){const v=r[k];if(typeof v!=='number'||!Number.isSafeInteger(v))throw new Error('Invalid field '+k);return v}
function nullable(r:Row,k:string){return r[k]??null}
function time(value:string){const d=new Date(value.includes('T')?value:value.replace(' ','T')+'Z');if(Number.isNaN(+d))throw new Error('Invalid source timestamp.');return d.toISOString()}
const active=Number(rows('registry_sync_state').find(r=>r.id===1)?.active_revision??0)
const registryRows=rows('registry_projects').filter(r=>r.revision===active)
const registryVersions=rows('project_versions').filter(r=>r.revision===active)
type LegacyProject={name:string;summary:string;description?:string;license:string;status?:string;categories?:string[];tags?:string[];
  authors?:{name:string}[];maintainers?:{githubId:string;username?:string;name:string}[];createdAt?:string;updatedAt?:string;sourceUrl?:string;issuesUrl?:string}
type LegacyVersion={file:{id:string;name:string;sha256:string;size:number;url:string;mirrors?:unknown[]};channel:string;apiVersion:string;
  gameVersions:string[];platforms:string[];wasm:{side:string;sha512:string;toolchain:string};dependencies?:{projectId:string;version:string;side:string;kind:string}[];
  conflicts?:{projectId:string;version:string;side:string;kind:string}[];changelog?:string;capabilities:string[]}
const safeKey=(x:string)=>/^[a-z0-9][a-z0-9-]{1,95}$/.test(x)
const existing=one('SELECT 1 FROM d1_imports WHERE digest=?',fingerprint)
if (existing) {
  console.log(JSON.stringify({alreadyImported:true,digest:fingerprint}))
  process.exit(0)
}
if (one('SELECT 1 FROM users LIMIT 1') || one('SELECT 1 FROM projects LIMIT 1'))
  throw new Error('Import into a fresh isolated DATA_DIR. Use a new snapshot for the final cutover.')
const objects=rows('project_versions').filter(r=>registryVersions.includes(r)).map(row=>parse<LegacyVersion>(row.data))
for (const version of objects) {
  const {sha256,size}=version.file
  if (!process.env.D1_OBJECT_DIR||!hashPattern.test(sha256)||!Number.isSafeInteger(size)||size<22 || size>32*1024**2)
    throw new Error('A published package requires a hash-named file in D1_OBJECT_DIR.')
  const file=join(process.env.D1_OBJECT_DIR,sha256+'.hmod')
  if ((await stat(file)).size!==size || await fileDigest(file)!==sha256) throw new Error('A source package failed verification.')
  const dest=storage.object(sha256)
  await mkdir(dirname(dest),{recursive:true,mode:0o750})
  await copyFile(file,dest);syncPath(dest);syncPath(dirname(dest))
}
const report:Record<string,number>={}
transaction(()=>{
  const saveLegacy=(table:Table,records:Row[])=>{
    for(const row of records) run('INSERT INTO legacy_records VALUES(?,?,?) ON CONFLICT DO NOTHING',table,digest(json(row)),json(row))
  }
  for(const table of Object.keys(sourceFields) as Table[]) {
    report[table]=rows(table).length
    // Preserve legacy descriptors and moderation history separately from runtime credentials.
    saveLegacy(table,rows(table))
  }
  for(const u of rows('users')) run('INSERT INTO users(id,username,display_name,bio,disabled,created_at) VALUES(?,?,?,?,?,?)',s(u,'id'),s(u,'username'),s(u,'display_name'),s(u,'bio'),n(u,'disabled'),time(s(u,'created_at')))
  for(const u of rows('user_identities')) run('INSERT INTO identities(provider,subject,user_id) VALUES(?,?,?)',s(u,'provider'),s(u,'provider_id'),s(u,'user_id'))
  for(const u of rows('user_roles')) run('INSERT INTO roles VALUES(?,?)',s(u,'user_id'),s(u,'role')==='developer'?'creator':s(u,'role'))
  for(const c of rows('registry_categories').filter(r=>r.revision===active))
    run('INSERT INTO categories VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,name_zh=excluded.name_zh',s(c,'id'),s(c,'name'),c.name_zh??c.name)
  const baseline=new Map(rows('projects').map(r=>[s(r,'id'),r]))
  const indexed=new Map(registryRows.map(r=>[s(r,'id'),r]))
  const internalIds=new Map([...baseline,...indexed].map(([key,row])=>[key,s(row,'internal_id')]))
  for(const [key,row] of new Map([...baseline,...indexed])){
    if (!safeKey(key)) throw new Error('Invalid legacy project ID.')
    const local=baseline.get(key),signed=indexed.get(key)
    const p=parse<LegacyProject>(signed?.data??local?.draft)
    const category=(p.categories??[]).find(x=>one('SELECT 1 FROM categories WHERE id=?',x))??null
    const githubOwner=p.maintainers?.find(x=>x.githubId)?.githubId
    let owner=local?.owner_id
    if (!owner && githubOwner) {
      const identity=one<{user_id:string}>("SELECT user_id FROM identities WHERE provider='github' AND subject=?",githubOwner)
      if(identity)owner=identity.user_id
      else {
        const ownerId='legacy-'+digest('github:'+githubOwner).slice(0,32)
        run('INSERT INTO users(id,username,display_name) VALUES(?,?,?)',ownerId,'legacy-'+digest(githubOwner).slice(0,20),p.maintainers?.find(x=>x.githubId===githubOwner)?.name??p.name)
        run("INSERT INTO identities VALUES('github',?,?)",githubOwner,ownerId)
        owner=ownerId
      }
    }
    if (!owner) throw new Error('A legacy project has no verified owner mapping.')
    const created=time(String(p.createdAt??local?.created_at)),updated=time(String(p.updatedAt??local?.updated_at))
    const signedStatus=String(signed?.status??'draft')
    const status=['published','unlisted','archived','revoked'].includes(signedStatus)?signedStatus:'draft'
    run(`INSERT INTO projects(id,slug,internal_id,owner_id,name,summary,description,category,tags,license,source_url,issues_url,authors,status,published_at,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,key,key,s(row,'internal_id'),owner,p.name,p.summary,p.description??'',category,
      json(p.tags??[]),p.license,p.sourceUrl??null,p.issuesUrl??null,json(p.authors?.map(x=>x.name)??[]),status,signed?created:null,created,updated)
    if (signed) run('INSERT INTO legacy_project_ids VALUES(?,?)',key,key)
  }
  for(const r of rows('project_members').filter(x=>x.role==='maintainer')) run('INSERT INTO members VALUES(?,?)',s(r,'project_id'),s(r,'user_id'))
  for(const entry of registryVersions){
    const v=parse<LegacyVersion>(entry.data),p=s(entry,'project_id'),key=s(entry,'file_id')
    if(v.file.id!==key)throw new Error('Source file identity mismatch.')
    const value=s(entry,'version'),owner=one<{owner_id:string}>('SELECT owner_id FROM projects WHERE id=?',p)?.owner_id
    if(!owner)throw new Error('Missing project owner for version.')
    const published=time(s(entry,'published_at'))
    const rule=(x:NonNullable<LegacyVersion['dependencies']>[number])=>({...x,internalId:internalIds.get(x.projectId)??x.projectId})
    run('INSERT INTO objects VALUES(?,?,?) ON CONFLICT DO NOTHING',v.file.sha256,v.file.size,published)
    run(`INSERT INTO versions(id,project_id,submitter,version,name,changelog,channel,api,game_versions,nclr_versions,platforms,manifest,filename,size,hash,object_hash,status,note,published_at,created_at)
       VALUES(?,?,?,?,?,?,?,?,?,'[]',?,?,?,?,?,?,?,?,?,?)`,key,p,owner,value,value,v.changelog??'',v.channel,v.apiVersion,json(v.gameVersions),
      json(v.platforms),json({apiVersion:v.apiVersion,wasm:v.wasm,capabilities:v.capabilities,dependencies:(v.dependencies??[]).map(rule),conflicts:(v.conflicts??[]).map(rule),
        file:{size:v.file.size,sha256:v.file.sha256}}),v.file.name,v.file.size,v.file.sha256,v.file.sha256,entry.revoked_reason?'revoked':'published',nullable(entry,'revoked_reason'),published,published)
    run('INSERT INTO legacy_file_origins VALUES(?,?,?)',key,v.file.url,json(v.file.mirrors??[]))
  }
  for(const r of rows('registry_revocations').filter(r=>r.revision===active))
    run('INSERT INTO revocations VALUES(?,?,?,?)',s(r,'project_id'),s(r,'version'),s(r,'reason'),time(s(r,'revoked_at')))
  for(const r of rows('favorites')) run('INSERT INTO favorites VALUES(?,?,?)',s(r,'user_id'),s(r,'project_id'),time(s(r,'created_at')))
  for(const r of rows('collections')) run('INSERT INTO collections(id,user_id,name,description,cover,public,created_at) VALUES(?,?,?,?,NULL,?,?)',s(r,'id'),s(r,'user_id'),s(r,'name'),s(r,'description'),n(r,'is_public'),time(s(r,'created_at')))
  for(const r of rows('collection_items')) run('INSERT INTO collection_items VALUES(?,?,?)',s(r,'collection_id'),s(r,'project_id'),time(s(r,'created_at')))
  for(const r of rows('follows')) run('INSERT INTO follows VALUES(?,?,?)',s(r,'user_id'),s(r,'followed_id'),raw.exportedAt)
  for(const r of rows('comments')) {
    const timeCreated=time(s(r,'created_at'))
    run('INSERT INTO comments(id,project_id,author,body,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
      s(r,'id'),s(r,'project_id'),s(r,'user_id'),s(r,'body'),s(r,'status'),timeCreated,timeCreated)
  }
  for(const r of rows('reports')) run('INSERT INTO reports(id,author,kind,target,reason,status,resolution,created_at) VALUES(?,?,?,?,?,?,?,?)',
    s(r,'id'),s(r,'user_id'),s(r,'target_type'),s(r,'target_id'),s(r,'reason'),s(r,'status'),nullable(r,'resolution'),time(s(r,'created_at')))
  for(const r of rows('notifications')) run('INSERT INTO notifications VALUES(?,?,?,?,?,?)',
    s(r,'id'),s(r,'user_id'),s(r,'type'),s(r,'data'),nullable(r,'read_at'),time(s(r,'created_at')))
  for(const r of rows('featured_projects')) run('UPDATE projects SET featured=? WHERE id=?',n(r,'position'),s(r,'project_id'))
  for(const r of rows('download_daily_stats')) run('INSERT INTO analytics(day,project_id,version_id,requests,transfers) VALUES(?,?,?,?,?)',
    s(r,'day'),s(r,'project_id'),s(r,'file_id'),n(r,'link_requests'),r.confirmed_transfers??0)
  for(const x of all<{id:string}>('SELECT id FROM projects')) reindex(x.id)
  if(db.prepare('PRAGMA foreign_key_check').get())throw new Error('Foreign key verification failed.')
  putSetting('legacy_registry_revision',String(active))
  run('INSERT INTO d1_imports VALUES(?,?,?)',fingerprint,now(),json(report))
  audit(null,'migration.d1',fingerprint,report)
  enqueue('registry','snapshot')
})
console.log(JSON.stringify({digest:fingerprint,activeLegacyRevision:active,sourceCounts:report,
  verified:{users:all('SELECT id FROM users').length,identities:all('SELECT subject FROM identities').length,
    projects:all('SELECT id FROM projects').length,versions:all('SELECT id FROM versions').length,foreignKeys:'ok'}}))
