import { writeFile } from 'node:fs/promises'
import { z } from 'zod'

export const sourceFields = {
  users:'id,username,display_name,avatar_url,bio,disabled,created_at',
  user_identities:'provider,provider_id,user_id',user_roles:'user_id,role',
  projects:'id,owner_id,internal_id,draft,created_at,updated_at',project_members:'project_id,user_id,role',
  staged_uploads:'id,project_id,user_id,object_key,name,purpose,content_type,size,sha256,status,expires_at,created_at',
  submissions:'id,project_id,user_id,kind,version,upload_id,data,checks,status,public_note,created_at,updated_at',
  submission_reviews:'id,submission_id,reviewer_id,decision,note,created_at',
  registry_sync_state:'id,active_revision,root_hash,checked_at,synced_at,last_error',
  registry_revisions:'revision,root_hash,loaded_at',registry_projects:'revision,id,internal_id,data,status',
  registry_categories:'revision,id,name,name_zh',project_categories:'revision,project_id,category_id',
  project_tags:'revision,project_id,tag',project_versions:'revision,project_id,version,file_id,data,published_at,revoked_reason',
  registry_revocations:'revision,project_id,version,reason,revoked_at',favorites:'user_id,project_id,created_at',
  collections:'id,user_id,name,description,is_public,created_at',collection_items:'collection_id,project_id,created_at',
  follows:'user_id,followed_id',comments:'id,project_id,user_id,body,status,created_at',
  reports:'id,user_id,target_type,target_id,category,reason,status,resolution,created_at,resolved_at',
  notifications:'id,user_id,type,data,read_at,created_at',featured_projects:'project_id,position',
  download_daily_stats:'day,project_id,file_id,link_requests,github_release_downloads,confirmed_transfers',
  audit_logs:'id,actor_id,action,target_id,data,created_at',category_requests:'id,name,name_zh,changed_by,created_at',
} as const
export type Table=keyof typeof sourceFields
export type Export={ schemaVersion:1; exportedAt:string; tables:Record<Table,Record<string,string|number|null>[]> }
const tables=Object.entries(sourceFields) as [Table,string][]
export async function exportD1(output:string) {
  const identifier=z.string().regex(/^[a-f0-9-]{32,36}$/)
  const account=identifier.parse(process.env.D1_ACCOUNT_ID),database=identifier.parse(process.env.D1_DATABASE_ID)
  const token=z.string().min(20).max(2000).parse(process.env.D1_READ_TOKEN)
  const url=`https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${database}/query`
  const exported={schemaVersion:1,exportedAt:new Date().toISOString(),tables:{}} as Export
  for (const [table,columns] of tables) {
    const rows:Export['tables'][Table]=[]
    for (let offset=0; ; offset+=200) {
      const order=columns.split(',').map((_,i)=>i+1).join(',')
      const response=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),
        headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
        body:JSON.stringify({sql:`SELECT ${columns} FROM ${table} ORDER BY ${order} LIMIT 200 OFFSET ?`,params:[String(offset)]})})
      if (!response.ok) throw new Error('D1 read failed for '+table+' ('+response.status+').')
      const envelope=await response.json() as {success:boolean;result:{success:boolean;results:typeof rows}[]}
      if (!envelope.success||!envelope.result[0]?.success) throw new Error('D1 read failed for '+table+'.')
      const page=envelope.result[0].results
      rows.push(...page)
      if (page.length<200) break
      if (offset>=200000) throw new Error('D1 export row limit exceeded.')
    }
    exported.tables[table]=rows
  }
  await writeFile(output,JSON.stringify(exported),{mode:0o600,flag:'wx'})
  console.log(JSON.stringify(Object.fromEntries(tables.map(([table])=>[table,exported.tables[table].length]))))
}
if (process.argv[1]?.endsWith('/export-d1.ts')) {
  if (!process.argv[2]) throw new Error('Specify a new private export file.')
  await exportD1(process.argv[2])
}
