import { z } from 'zod'
import { challenge } from './auth'
import { projectParam, signedProject } from './catalog'
import { ApiError, type Ctx, type Env, audit, body, githubName, httpsUrlSchema, list, ok, page, parseJson,
  rate, requireActor, requireRole, router, sha256, versionSchema } from './context'
import { stagedReleaseAddress } from './github/assets'
import { GIT_COMPONENT, HMOD_NAME, INTERNAL_ID, PROJECT_ID, REGISTRY_VERSION } from './github/client'
import { approveSubmission } from './github/publish'
import { getRegistryBaseSha } from './github/registry-pr'
import { githubReleaseAddress, verifyRepositoryRelease, type VerifiedGitHubReleaseAsset } from './github/releases'
import { createValidationId, dispatchSubmissionValidation, type PackageValidationSuccess } from './github/validation'
import { channels, gameVersion, platforms, registryProject, registryVersion, type Project, type Version } from './registry'
import { appEnabled, mediaLimit, packageLimit, publishImage, stagingStorage } from './storage'
import { canEdit, type UploadRow } from './uploads'
import { openRevocation, openOwnershipChange } from './registry-edits'

export {uploads, maintenanceUploads} from './uploads'
const date = () => new Date().toISOString()
const ids = z.string().regex(/^[a-z0-9-]{36}$/)
const stableId = z.string().regex(PROJECT_ID)
const internalId = z.string().regex(INTERNAL_ID).refine(id=>!/^(?:std|minecraft|horizon|c|con|prn|aux|nul|(?:com|lpt)[1-9])$/.test(id))
const stableVersion = z.string().regex(REGISTRY_VERSION)
const license = z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9.+ ()-]*$/)
const optionalUrl = z.union([httpsUrlSchema,z.literal('')]).transform(value=>value || undefined).optional()
const repository = z.string().regex(/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/)
const categories = z.array(stableId).max(10).default([])
const tags = z.array(z.string().trim().min(1).max(40)).max(20).default([])
const draftSchema = z.object({
  name:z.string().trim().min(1).max(120),summary:z.string().trim().min(1).max(240),description:z.string().max(24000).default(''),
  type:z.literal('mod').default('mod'),categories,tags,license,sourceUrl:optionalUrl,issuesUrl:optionalUrl,
  repository:repository.optional(),status:z.enum(['published','unlisted']).default('published'),
  iconUploadId:ids.optional(),screenshotUploadIds:z.array(ids).max(12).default([])
}).strict()
type Draft = z.infer<typeof draftSchema>
const turnstileToken = z.string().min(1).max(2048).optional()
const projectCreate = draftSchema.extend({id:stableId,internalId,turnstileToken}).strict()
const releaseInput = z.object({
  version:stableVersion.optional(),gameVersions:z.array(gameVersion).min(1).max(32),
  platforms:z.array(platforms).min(1).max(6),channel:channels.default('stable'),changelog:z.string().max(16000).default(''),
  uploadId:ids.optional(),releaseRepository:repository.optional(),releaseTag:z.string().regex(GIT_COMPONENT).optional(),
  releaseAsset:z.string().regex(HMOD_NAME).optional(),turnstileToken
}).strict().refine(data=>Boolean(data.uploadId) !== Boolean(data.releaseRepository && data.releaseTag && data.releaseAsset),'Select a staged package or a fixed GitHub Release asset.')
type ReviewNote = {note?:string;reason?:string}
const reviewNote = z.object({note:z.string().trim().max(1500).optional(),reason:z.string().trim().max(1500).optional()}).strict()
type DraftRow = {id:string;internal_id:string;owner_id:string;draft:string;created_at:string;updated_at:string}
type SubmissionData = {
  draft?:Draft; gameVersions?:string[]; platforms?:Version['platforms']; channel?:Version['channel']; changelog?:string;
  verifiedAsset?:VerifiedGitHubReleaseAsset; validationId?:string; draftReleaseId?:string; approvedAt?:string;
  targetUsername?:string; accepted?:boolean; reason?:string; validatorRetryAt?:number
}
export type SubmissionRow = {
  id:string;project_id:string;user_id:string;kind:'project'|'version'|'transfer'|'revocation';version:string|null;
  upload_id:string|null;data:string;checks:string|null;scan_run_id:string|null;status:string;public_note:string|null;
  internal_error:string|null;pr_number:number|null;pr_url:string|null;attempts:number;created_at:string;updated_at:string
}
export const projects = router()
export const review = router()

async function draftRow(db:D1Database,id:string) {
  const row = await db.prepare('SELECT * FROM projects WHERE id=?').bind(id).first<DraftRow>()
  if (!row) throw new ApiError(404,'project_missing','This draft project is unavailable.')
  return row
}
export const findSubmission = (db:D1Database,id:string) => db.prepare('SELECT * FROM submissions WHERE id=?').bind(id).first<SubmissionRow>()
async function getSubmission(c:Ctx) {
  const id = ids.safeParse(c.req.param('id'))
  const row = id.success ? await findSubmission(c.env.DB,id.data) : null
  if (!row) throw new ApiError(404,'submission_missing','This submission is unavailable.')
  return row
}
const roleRead = (roles:string[]) => roles.some(role=>['reviewer','admin','superadmin'].includes(role))
function submissionView(row:SubmissionRow, internal=false) {
  const submitted = parseJson<SubmissionData>(row.data)
  const checks = row.checks ? parseJson<PackageValidationSuccess | {ok:false;reason:string}>(row.checks) : null
  return {id:row.id,projectId:row.project_id,projectName:submitted.draft?.name || row.project_id,version:row.version,kind:row.kind,
    status:row.status,mode:submitted.verifiedAsset ? 'github' : row.upload_id ? 'upload' : row.kind,
    reason:row.public_note,prUrl:row.pr_url,createdAt:row.created_at,updatedAt:row.updated_at,
    ...(checks ? {checks}:{}),...(internal ? {internalError:row.internal_error,metadata:submitted.draft}:{}),
    ...(submitted.targetUsername ? {targetUsername:submitted.targetUsername,accepted:submitted.accepted ?? false}:{})}
}
function normalizeDraft(draft:Draft) {
  return {...draft,categories:[...new Set(draft.categories)],tags:[...new Set(draft.tags)],screenshotUploadIds:[...new Set(draft.screenshotUploadIds)]}
}
async function createSubmission(c:Ctx,input:{projectId:string;kind:SubmissionRow['kind'];version?:string;uploadId?:string;data:SubmissionData;status:string}) {
  const actor = requireActor(c)
  const id = crypto.randomUUID()
  const db = c.env.DB
  try {
    await db.batch([
      db.prepare("INSERT INTO submissions(id,project_id,user_id,kind,version,upload_id,data,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
        .bind(id,input.projectId,actor.id,input.kind,input.version ?? null,input.uploadId ?? null,JSON.stringify(input.data),input.status,date(),date()),
      audit(db,actor.id,'submission.created',id,{projectId:input.projectId,kind:input.kind})
    ])
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/.test(error.message)) throw new ApiError(409,'duplicate_submission','A submission already uses this package or version.')
    throw error
  }
  if (input.status==='pending_scan' && appEnabled(c.env)) {
    try { c.executionCtx.waitUntil(startValidation(c.env,id)) } catch { /* schedules can claim the pending row */ }
  }
  return (await findSubmission(db,id))!
}
const viewDraft = (row:DraftRow,role?:string) => ({...parseJson<Draft>(row.draft),id:row.id,internalId:row.internal_id,
  createdAt:row.created_at,updatedAt:row.updated_at,status:'draft',role})

projects.get('/projects',async c=>{
  const actor = requireActor(c)
  const pagination = page(c)
  const [rows,count]=await c.env.DB.batch([
    c.env.DB.prepare(`SELECT p.*,m.role FROM project_members m JOIN projects p ON p.id=m.project_id WHERE m.user_id=?
      ORDER BY p.updated_at DESC LIMIT ? OFFSET ?`).bind(actor.id,pagination.pageSize,pagination.offset),
    c.env.DB.prepare('SELECT count(*) AS total FROM project_members WHERE user_id=?').bind(actor.id)
  ])
  const total = (count.results[0] as {total?: number} | undefined)?.total ?? 0
  return list(c,(rows.results as Array<DraftRow&{role:string}>).map(row=>viewDraft(row,row.role)),pagination,Number(total))
})
projects.post('/projects',async c=>{
  const actor = requireActor(c)
  const {id,internalId:modId,turnstileToken:token,...draft} = await body(c,projectCreate)
  await challenge(c,token,'project')
  await rate(c,'project-create',5,86400,actor.id)
  const db = c.env.DB
  const published = await db.prepare(`SELECT id FROM registry_projects WHERE revision=(SELECT active_revision FROM registry_sync_state WHERE id=1)
     AND (id=? OR internal_id=?)`).bind(id,modId).first()
  if (published) throw new ApiError(409,'project_reserved','The Registry has reserved the project or internal ID.')
  const stamp = date()
  try {
    await db.batch([
      db.prepare('INSERT INTO projects(id,owner_id,internal_id,draft,created_at,updated_at) VALUES(?,?,?,?,?,?)')
        .bind(id,actor.id,modId,JSON.stringify(normalizeDraft(draft)),stamp,stamp),
      db.prepare("INSERT INTO project_members(project_id,user_id,role) VALUES(?,?,'owner')").bind(id,actor.id),
      db.prepare("INSERT OR IGNORE INTO user_roles(user_id,role) VALUES(?,'developer')").bind(actor.id),
      audit(db,actor.id,'project.created',id)
    ])
  } catch(error) {
    if (error instanceof Error && /UNIQUE constraint failed/.test(error.message)) throw new ApiError(409,'project_reserved','The project or internal ID is already in use.')
    throw error
  }
  return ok(c,viewDraft(await draftRow(db,id),'owner'),201)
})
projects.get('/projects/:id',async c=>{
  const id = projectParam(c)
  const {role} = await canEdit(c,id)
  const row = await draftRow(c.env.DB,id)
  const submissions = await c.env.DB.prepare('SELECT * FROM submissions WHERE project_id=? ORDER BY created_at DESC LIMIT 50').bind(id).all<SubmissionRow>()
  const official = await officialVersions(c.env,id)
  const members = await c.env.DB.prepare(`SELECT u.username,u.display_name AS displayName,m.role FROM project_members m
    JOIN users u ON u.id=m.user_id WHERE project_id=? ORDER BY m.role,u.username LIMIT 32`).bind(id).all()
  return ok(c,{...viewDraft(row,role),versions:official.map(v=>({version:v.version,status:'published',channel:v.channel})),
    submissions:submissions.results.map(item=>submissionView(item)),members:members.results})
})
projects.patch('/projects/:id',async c=>{
  const id = projectParam(c)
  const {role} = await canEdit(c,id)
  const update = await body(c,draftSchema.partial())
  const row = await draftRow(c.env.DB,id)
  const current = normalizeDraft({...parseJson<Draft>(row.draft),...update})
  for (const uploadId of [current.iconUploadId,...current.screenshotUploadIds].filter(Boolean)) {
    if (!await c.env.DB.prepare("SELECT id FROM staged_uploads WHERE id=? AND project_id=? AND status IN ('ready','published') AND purpose IN ('screenshot','icon')")
      .bind(uploadId,id).first()) throw new ApiError(422,'invalid_media','Every selected image must belong to the project.')
  }
  await c.env.DB.prepare('UPDATE projects SET draft=?,updated_at=? WHERE id=?').bind(JSON.stringify(current),date(),id).run()
  return ok(c,viewDraft(await draftRow(c.env.DB,id),role))
})
projects.post('/projects/:id/versions',async c=>{
  const id = projectParam(c)
  const {actor} = await canEdit(c,id)
  if (!appEnabled(c.env)) throw new ApiError(503,'publishing_unavailable','The GitHub validation and publishing application is awaiting configuration.')
  const source = await body(c,releaseInput)
  await challenge(c,source.turnstileToken,'submission')
  await rate(c,'version-submission',8,3600,actor.id)
  let verifiedAsset: VerifiedGitHubReleaseAsset | undefined
  if (source.uploadId) {
    const upload = await c.env.DB.prepare("SELECT id FROM staged_uploads WHERE id=? AND project_id=? AND user_id=? AND purpose='package' AND status='ready' AND expires_at>unixepoch()")
      .bind(source.uploadId,id,actor.id).first()
    if (!upload) throw new ApiError(422,'upload_incomplete','Choose an available package uploaded to this project.')
  } else {
    const [owner,repo] = source.releaseRepository!.split('/')
    const url = githubReleaseAddress({owner,repository:repo,tag:source.releaseTag!,fileName:source.releaseAsset!})
    verifiedAsset = await verifyRepositoryRelease({actorGithubId:actor.githubId,url})
  }
  if (source.version && (await officialVersions(c.env,id)).some(v=>v.version.split('+')[0]===source.version?.split('+')[0])) {
    throw new ApiError(409,'version_immutable','This version is already published. Choose a new version.')
  }
  const draft = parseJson<Draft>((await draftRow(c.env.DB,id)).draft)
  const row = await createSubmission(c,{projectId:id,kind:'version',version:source.version,uploadId:source.uploadId,
    data:{draft,verifiedAsset,gameVersions:[...new Set(source.gameVersions)],platforms:[...new Set(source.platforms)],channel:source.channel,
      changelog:source.changelog},status:'pending_scan'})
  return ok(c,submissionView(row),202)
})
projects.post('/projects/:id/submissions',async c=>{
  const id = projectParam(c)
  const {actor,role} = await canEdit(c,id)
  const input = await body(c,z.object({kind:z.enum(['project','transfer']).default('project'),targetUsername:z.string().regex(githubName).optional(),
    turnstileToken}).strict())
  await challenge(c,input.turnstileToken,'submission')
  await rate(c,'metadata-submission',8,3600,actor.id)
  const existing = await signedProject(c.env.DB,id)
  if (!existing) throw new ApiError(409,'first_release_required','Submit a first .hmod version to publish this project.')
  if (input.kind==='transfer') {
    if (role!=='owner' || !input.targetUsername || input.targetUsername.toLowerCase()===actor.username.toLowerCase()) throw new ApiError(403,'transfer_owner','Only the current owner can request transfer to another account.')
    if (!await c.env.DB.prepare('SELECT id FROM users WHERE username=? AND disabled=0').bind(input.targetUsername).first()) throw new ApiError(404,'user_missing','The new owner must first sign in to NCLR Mods.')
  }
  const draft = parseJson<Draft>((await draftRow(c.env.DB,id)).draft)
  return ok(c,submissionView(await createSubmission(c,{projectId:id,kind:input.kind,data:{draft,targetUsername:input.targetUsername},status:'pending_review'})),202)
})
projects.get('/submissions/:id',async c=>{
  const actor = requireActor(c)
  const row = await getSubmission(c)
  const submitted = parseJson<SubmissionData>(row.data)
  if (actor.id!==row.user_id && !roleRead(actor.roles) && submitted.targetUsername?.toLowerCase()!==actor.username.toLowerCase()) await canEdit(c,row.project_id)
  const reviews = await c.env.DB.prepare(`SELECT decision AS action,note AS reason,created_at AS createdAt FROM submission_reviews
    WHERE submission_id=? ORDER BY created_at DESC LIMIT 25`).bind(row.id).all()
  return ok(c,{...submissionView(row,roleRead(actor.roles)),reviews:reviews.results})
})
projects.post('/submissions/:id/accept-transfer',async c=>{
  const actor = requireActor(c)
  const row = await getSubmission(c)
  const data = parseJson<SubmissionData>(row.data)
  if (row.kind!=='transfer' || row.status!=='pending_review' || data.targetUsername?.toLowerCase()!==actor.username.toLowerCase()) {
    throw new ApiError(403,'transfer_recipient','Only the named recipient can accept this transfer.')
  }
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE submissions SET data=json_set(data,'$.accepted',json('true')),updated_at=? WHERE id=? AND status='pending_review'").bind(date(),row.id),
    audit(c.env.DB,actor.id,'project.transfer.accepted',row.project_id,{submissionId:row.id})
  ])
  return ok(c,submissionView((await findSubmission(c.env.DB,row.id))!))
})
projects.post('/projects/:id/members',async c=>{
  const id = projectParam(c)
  const {actor,role} = await canEdit(c,id)
  if (role!=='owner') throw new ApiError(403,'membership_owner','Only an owner can invite maintainers.')
  const {username} = await body(c,z.object({username:z.string().regex(githubName)}).strict())
  const target = await c.env.DB.prepare('SELECT id FROM users WHERE username=? AND disabled=0').bind(username).first<string>('id')
  if (!target || target===actor.id) throw new ApiError(404,'user_missing','Choose another NCLR Mods account.')
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT OR IGNORE INTO project_members(project_id,user_id,role) VALUES(?,?,'invited')").bind(id,target),
    c.env.DB.prepare("INSERT INTO notifications(id,user_id,type,data) VALUES(?,?,'project_invite',?)")
      .bind(crypto.randomUUID(),target,JSON.stringify({projectId:id,url:'/dashboard/projects',title:'Project invitation'})),
    audit(c.env.DB,actor.id,'project.member.invited',id,{target})
  ])
  return ok(c,{username,role:'invited'},201)
})
projects.post('/projects/:id/members/accept',async c=>{
  const actor = requireActor(c)
  const id = projectParam(c)
  const result = await c.env.DB.prepare("UPDATE project_members SET role='maintainer' WHERE project_id=? AND user_id=? AND role='invited'")
    .bind(id,actor.id).run()
  if (!result.meta.changes) throw new ApiError(404,'invite_missing','The invitation is unavailable.')
  return ok(c,{id,role:'maintainer'})
})
projects.get('/projects/:id/analytics',async c=>{
  const id = projectParam(c)
  await canEdit(c,id)
  const days = await c.env.DB.prepare(`SELECT day AS date,sum(link_requests) AS downloadRequests,sum(github_release_downloads) AS githubAssetDownloads,
    sum(confirmed_transfers) AS confirmedTransfers FROM download_daily_stats WHERE project_id=? AND day>=date('now','-29 days')
    GROUP BY day ORDER BY day`).bind(id).all<{date:string;downloadRequests:number}>()
  const favoriteCount = await c.env.DB.prepare('SELECT count(*) AS total FROM favorites WHERE project_id=?').bind(id).first<number>('total')
  return ok(c,{favoriteCount,downloadRequests:days.results.reduce((sum,row)=>sum+row.downloadRequests,0),days:days.results})
})
async function officialVersions(env:Env,id:string) {
  const rows=await env.DB.prepare(`SELECT data FROM project_versions WHERE revision=(SELECT active_revision FROM registry_sync_state WHERE id=1)
    AND project_id=? ORDER BY published_at DESC LIMIT 400`).bind(id).all<{data:string}>()
  return rows.results.map(row=>parseJson<Version>(row.data))
}

export async function startValidation(env:Env,id:string) {
  const validationId = createValidationId()
  const db = env.DB
  const locked = await db.prepare(`UPDATE submissions SET status='scanning',scan_run_id=NULL,attempts=attempts+1,updated_at=?,
    data=json_set(data,'$.validationId',?) WHERE id=? AND status='pending_scan' AND attempts<4`).bind(date(),validationId,id).run()
  if (!locked.meta.changes) return
  try {
    const receipt = await dispatchSubmissionValidation(env,{submissionId:id,validationId})
    await db.prepare("UPDATE submissions SET scan_run_id=? WHERE id=? AND status='scanning' AND json_extract(data,'$.validationId')=?")
      .bind(receipt.runId,id,validationId).run()
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? String(error.code).slice(0,64) : 'validation_dispatch'
    await db.prepare(`UPDATE submissions SET status=CASE WHEN attempts>=4 THEN 'checks_failed' ELSE 'pending_scan' END,
      public_note=CASE WHEN attempts>=4 THEN 'The validation workflow could not be started.' ELSE public_note END,
      internal_error=?,updated_at=? WHERE id=? AND json_extract(data,'$.validationId')=?`).bind(code,date(),id,validationId).run()
  }
}
export async function backgroundSubmissions(env:Env) {
  if (!appEnabled(env)) return
  await env.DB.prepare(`UPDATE submissions SET status=CASE WHEN attempts>=4 THEN 'checks_failed' ELSE 'pending_scan' END,
    internal_error='validation_timed_out',scan_run_id=NULL,updated_at=? WHERE status='scanning' AND updated_at<?`)
    .bind(date(),new Date(Date.now()-20*60000).toISOString()).run()
  await env.DB.prepare(`UPDATE submissions SET status='publish_failed',internal_error='publish_interrupted',updated_at=?
    WHERE status='publishing' AND updated_at<?`).bind(date(),new Date(Date.now()-20*60000).toISOString()).run()
  const pending = await env.DB.prepare("SELECT id FROM submissions WHERE status='pending_scan' AND attempts<4 ORDER BY updated_at LIMIT 3")
    .all<{id:string}>()
  for (const row of pending.results) await startValidation(env,row.id)
}
async function publishedImage(c:Ctx,projectId:string,id:string,purpose:'icon'|'screenshot') {
  const row = await c.env.DB.prepare("SELECT * FROM staged_uploads WHERE id=? AND project_id=? AND purpose=? AND status='ready'")
    .bind(id,projectId,purpose).first<UploadRow>()
  if (!row?.sha256) throw new ApiError(422,'invalid_media','The approved draft references an expired image.')
  return publishImage(c.env,await stagingStorage(c.env,row.object_key).get(row.object_key,mediaLimit),row.sha256)
}
async function canonical(c:Ctx,row:SubmissionRow,submission:SubmissionData) {
  const project = await draftRow(c.env.DB,row.project_id)
  const draft = submission.draft ?? parseJson<Draft>(project.draft)
  const oldRecord = await signedProject(c.env.DB,project.id)
  const old = oldRecord ? parseJson<Project>(oldRecord.data) : null
  const owner = await c.env.DB.prepare(`SELECT u.username,u.display_name AS name,i.provider_id AS githubId FROM users u JOIN user_identities i
    ON i.user_id=u.id AND i.provider='github' WHERE u.id=?`).bind(project.owner_id).first<{username:string;name:string;githubId:string}>()
  if (!owner) throw new ApiError(422,'project_owner','The project owner identity is unavailable.')
  const icon = draft.iconUploadId ? await publishedImage(c,project.id,draft.iconUploadId,'icon') : old?.icon
  const screenshots = draft.screenshotUploadIds.length ? await Promise.all(draft.screenshotUploadIds.map(async (id,index)=>({
    ...await publishedImage(c,project.id,id,'screenshot'),alt:draft.name+' screenshot '+(index+1)
  }))) : old?.screenshots ?? []
  const validated = row.checks ? parseJson<PackageValidationSuccess>(row.checks) : null
  const authors = validated?.manifest.authors.length ? validated.manifest.authors.map(name=>({name})) : [owner]
  return registryProject.parse({schemaVersion:1,id:project.id,internalId:project.internal_id,name:draft.name,summary:draft.summary,description:draft.description,
    type:'mod',authors:old?.authors ?? authors,maintainers:old?.maintainers ?? [owner],categories:draft.categories,tags:draft.tags,license:draft.license,
    icon,screenshots,sourceUrl:draft.sourceUrl ?? (draft.repository ? 'https://github.com/'+draft.repository : undefined),issuesUrl:draft.issuesUrl,
    status:draft.status,createdAt:old?.createdAt ?? project.created_at,updatedAt:submission.approvedAt ?? date(),versions:await officialVersions(c.env,project.id)})
}
async function lookupRelations(env:Env,relation:PackageValidationSuccess['manifest']['dependencies'][number] | PackageValidationSuccess['manifest']['conflicts'][number]) {
  const target = await env.DB.prepare(`SELECT id FROM registry_projects WHERE revision=(SELECT active_revision FROM registry_sync_state WHERE id=1)
   AND internal_id=?`).bind(relation.internalId).first<string>('id')
  if (!target) throw new ApiError(422,'dependency_missing','Register dependency or conflict targets before publishing this mod.')
  return {projectId:target,version:relation.version,side:relation.side,kind:relation.kind}
}
async function executeApproval(c:Ctx,row:SubmissionRow,data:SubmissionData) {
  const base = await getRegistryBaseSha(c.env)
  const actorGitHub = await c.env.DB.prepare("SELECT provider_id FROM user_identities WHERE provider='github' AND user_id=?")
    .bind(row.user_id).first<string>('provider_id')
  if (!actorGitHub) throw new ApiError(422,'project_owner','The submitting GitHub identity is unavailable.')
  if (row.kind==='revocation') return openRevocation(c.env,base,row,data.reason ?? '')
  if (row.kind==='transfer') {
    if (!data.accepted || !data.targetUsername) throw new ApiError(409,'transfer_acceptance','The recipient must accept the project transfer.')
    return openOwnershipChange(c.env,base,row,actorGitHub,data.targetUsername)
  }
  const project = await canonical(c,row,data)
  const baseFields = {submissionId:row.id,registryBaseSha:base,actorGithubId:actorGitHub,project}
  if (row.kind==='project') return approveSubmission(c.env,baseFields)
  if (!row.checks || !row.version || !data.gameVersions || !data.platforms || !data.channel) throw new ApiError(409,'checks_required','The isolated validation has not succeeded.')
  const validation = parseJson<PackageValidationSuccess>(row.checks)
  if (validation.ok!==true) throw new ApiError(409,'checks_required','The isolated validation has not succeeded.')
  const release = data.verifiedAsset
  const upload = row.upload_id ? await c.env.DB.prepare('SELECT * FROM staged_uploads WHERE id=?').bind(row.upload_id).first<UploadRow>() : null
  const fileName = upload?.name ?? release?.fileName
  if (!fileName) throw new ApiError(422,'upload_missing','The reviewed package is unavailable.')
  const fileUrl = release?.url ?? await stagedReleaseAddress(c.env,{projectId:project.id,version:row.version,fileName})
  const fileId = await sha256(new TextEncoder().encode(project.id+'@'+row.version+':'+validation.sha256))
  const manifest = validation.manifest
  project.versions.push(registryVersion.parse({
    version:row.version,apiVersion:manifest.api,gameVersions:data.gameVersions,platforms:data.platforms,wasm:{...manifest.wasm,side:manifest.side},
    capabilities:manifest.capabilities,dependencies:await Promise.all(manifest.dependencies.map(item=>lookupRelations(c.env,item))),
    conflicts:await Promise.all(manifest.conflicts.map(item=>lookupRelations(c.env,item))),channel:data.channel,changelog:data.changelog ?? '',
    file:{id:fileId,name:fileName,size:validation.size,sha256:validation.sha256,url:fileUrl,mirrors:[]},publishedAt:data.approvedAt ?? date()
  }))
  if (release) return approveSubmission(c.env,{...baseFields,version:row.version,validation,source:{kind:'github',asset:release}})
  const bytes = await stagingStorage(c.env,upload!.object_key).get(upload!.object_key,packageLimit)
  return approveSubmission(c.env,{...baseFields,version:row.version,validation,source:{kind:'staged',bytes,draftReleaseId:data.draftReleaseId,
    onDraftCreated:async releaseId=>{
      await c.env.DB.prepare("UPDATE submissions SET data=json_set(data,'$.draftReleaseId',?) WHERE id=? AND status='publishing'").bind(releaseId,row.id).run()
    }}})
}
function reviewMessage(input:ReviewNote) {return input.note || input.reason || ''}
review.get('/reviews',async c=>{
  requireRole(c,'reviewer','admin')
  const paging = page(c)
  const filter = z.enum(['pending_review','pending_scan','scanning','checks_failed','publishing','publish_failed','pr_open','merged','published','rejected','all'])
    .safeParse(c.req.query('status') ?? 'all')
  if (!filter.success) throw new ApiError(400,'invalid_review_filter','Select a supported review status.')
  const status = filter.data
  const [rows,count]=await c.env.DB.batch([
    c.env.DB.prepare("SELECT * FROM submissions WHERE (?='all' OR status=?) ORDER BY CASE WHEN status='pending_review' THEN 0 ELSE 1 END,created_at DESC LIMIT ? OFFSET ?")
      .bind(status,status,paging.pageSize,paging.offset),
    c.env.DB.prepare("SELECT count(*) AS total FROM submissions WHERE (?='all' OR status=?)").bind(status,status)
  ])
  const total = (count.results[0] as {total?: number} | undefined)?.total ?? 0
  return list(c,(rows.results as SubmissionRow[]).map(row=>submissionView(row,true)),paging,Number(total))
})
review.post('/reviews/:id/approve',async c=>{
  const actor = requireRole(c,'reviewer','admin')
  const entry = await getSubmission(c)
  if (entry.kind==='revocation' || entry.kind==='transfer') requireRole(c,'admin')
  if (!appEnabled(c.env)) throw new ApiError(503,'publishing_unavailable','The publishing GitHub App is awaiting configuration.')
  const note = reviewMessage(await body(c,reviewNote))
  const data = parseJson<SubmissionData>(entry.data)
  data.approvedAt ??= date()
  const lock = await c.env.DB.prepare(`UPDATE submissions SET status='publishing', data=?,updated_at=?
    WHERE id=? AND status IN ('pending_review','publish_failed')`).bind(JSON.stringify(data),date(),entry.id).run()
  if (!lock.meta.changes) throw new ApiError(409,'invalid_review_state','The submission is not ready for this action.')
  try {
    const result = await executeApproval(c,entry,data)
    const state = result.state==='merged' ? 'merged' : result.state==='closed' ? 'publish_failed' : 'pr_open'
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE submissions SET status=?,public_note=?,internal_error=NULL,pr_number=?,pr_url=?,updated_at=? WHERE id=?')
        .bind(state,note || null,result.prNumber,result.prUrl,date(),entry.id),
      c.env.DB.prepare("INSERT INTO submission_reviews(id,submission_id,reviewer_id,decision,note) VALUES(?,?,?,'approved',?)")
        .bind(crypto.randomUUID(),entry.id,actor.id,note),
      audit(c.env.DB,actor.id,'submission.approved',entry.id,{prNumber:result.prNumber}),
      c.env.DB.prepare("INSERT INTO notifications(id,user_id,type,data) VALUES(?,?,'submission_approved',?)")
        .bind(crypto.randomUUID(),entry.user_id,JSON.stringify({submissionId:entry.id,url:'/dashboard/projects/'+entry.project_id,title:'Submission reviewed'}))
    ])
    return ok(c,submissionView((await findSubmission(c.env.DB,entry.id))!,true))
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? String(error.code).slice(0,64) : 'publication_error'
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE submissions SET status='publish_failed',internal_error=?,updated_at=? WHERE id=? AND status='publishing'")
        .bind(code,date(),entry.id),
      audit(c.env.DB,actor.id,'submission.publish_failed',entry.id,{code})
    ])
    throw error
  }
})
review.post('/reviews/:id/reject',async c=>{
  const actor = requireRole(c,'reviewer','admin')
  const entry = await getSubmission(c)
  const note = reviewMessage(await body(c,reviewNote))
  if (!note) throw new ApiError(400,'review_reason','Provide a clear reason for the rejection.')
  const updated = await c.env.DB.prepare(`UPDATE submissions SET status='rejected',public_note=?,updated_at=?
    WHERE id=? AND status IN ('pending_review','checks_failed')`).bind(note,date(),entry.id).run()
  if (!updated.meta.changes) throw new ApiError(409,'invalid_review_state','The submission cannot be rejected in its current state.')
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO submission_reviews(id,submission_id,reviewer_id,decision,note) VALUES(?,?,?,'rejected',?)")
      .bind(crypto.randomUUID(),entry.id,actor.id,note),
    audit(c.env.DB,actor.id,'submission.rejected',entry.id),
    c.env.DB.prepare("INSERT INTO notifications(id,user_id,type,data) VALUES(?,?,'submission_rejected',?)")
      .bind(crypto.randomUUID(),entry.user_id,JSON.stringify({submissionId:entry.id,url:'/dashboard/projects/'+entry.project_id,title:'Submission rejected',body:note}))
  ])
  return ok(c,submissionView((await findSubmission(c.env.DB,entry.id))!,true))
})
review.post('/projects/:id/revoke',async c=>{
  const actor = requireRole(c,'admin')
  const id = projectParam(c)
  const input = await body(c,z.object({version:versionSchema.optional(),reason:z.string().trim().min(6).max(1200)}).strict())
  const published = await signedProject(c.env.DB,id)
  if (!published || (input.version && !(await officialVersions(c.env,id)).some(version=>version.version===input.version))) {
    throw new ApiError(404,'revoke_target_missing','The Registry project or version is unavailable.')
  }
  if (!appEnabled(c.env)) throw new ApiError(503,'publishing_unavailable','The publishing GitHub App is awaiting configuration.')
  const metadata = parseJson<Project>(published.data)
  const stamp = date()
  const target = await c.env.DB.prepare('SELECT id FROM projects WHERE id=?').bind(id).first()
  if (!target) {
    await c.env.DB.prepare('INSERT OR IGNORE INTO projects(id,owner_id,internal_id,draft,created_at,updated_at) VALUES(?,?,?,?,?,?)')
      .bind(id,actor.id,metadata.internalId,JSON.stringify({name:metadata.name,summary:metadata.summary}),stamp,stamp).run()
  }
  const entry = await createSubmission(c,{projectId:id,kind:'revocation',version:input.version,data:{reason:input.reason},status:'pending_review'})
  return ok(c,submissionView(entry,true),202)
})
