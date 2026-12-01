import { z } from 'zod'
import { ApiError, type Env, projectIdSchema, versionSchema } from './context'
import { createGitHubInstallationToken } from './github/app'
import { deterministicJson, readRegistryFile, registryContext, writeRegistryPull } from './github/registry-pr'
import type { SubmissionRow } from './projects'

const entry = z.object({projectId:projectIdSchema,version:versionSchema.optional(),reason:z.string().min(1).max(1200),revokedAt:z.iso.datetime()}).strict()

async function writer(env:Env) {
  const {token}=await createGitHubInstallationToken(env,{capability:'registry-publish'})
  return registryContext(env,{},token)
}

export async function openRevocation(env:Env,baseSha:string,row:SubmissionRow,reason:string) {
  const context = await writer(env)
  const path = 'registry/revocations.json'
  const current = z.object({schemaVersion:z.literal(1),revocations:z.array(entry)}).parse(await readRegistryFile(context,path,baseSha))
  const next = entry.parse({projectId:row.project_id,version:row.version ?? undefined,reason,revokedAt:row.created_at})
  if (current.revocations.some(value=>value.projectId===next.projectId && value.version===next.version)) {
    throw new ApiError(409,'already_revoked','The Registry already revoked this project or version.')
  }
  const actorGithubId = await env.DB.prepare("SELECT provider_id FROM user_identities WHERE provider='github' AND user_id=?")
    .bind(row.user_id).first<string>('provider_id')
  if (!actorGithubId) throw new ApiError(403,'revoke_actor','The requesting administrator could not be verified.')
  current.revocations.push(next)
  return writeRegistryPull(context,{submissionId:row.id,baseSha,actorGithubId,title:'Revoke '+row.project_id+(row.version ? ' '+row.version : ''),
    changes:[{path,contents:deterministicJson(current)}]})
}
export async function openOwnershipChange(env:Env,baseSha:string,row:SubmissionRow,actorGithubId:string,targetUsername:string) {
  const context = await writer(env)
  const path = 'registry/mods/'+row.project_id+'/manifest.json'
  const current = z.object({maintainers:z.array(z.object({name:z.string(),username:z.string().optional(),githubId:z.string().optional()}).passthrough())})
    .passthrough().parse(await readRegistryFile(context,path,baseSha))
  if (!current.maintainers.some(owner=>owner.githubId===actorGithubId)) throw new ApiError(403,'transfer_owner','The Registry does not list the current project owner.')
  const target = await env.DB.prepare(`SELECT u.username,u.display_name AS name,i.provider_id AS githubId FROM users u JOIN user_identities i
    ON i.user_id=u.id AND i.provider='github' WHERE u.username=? AND u.disabled=0`).bind(targetUsername).first<{username:string;name:string;githubId:string}>()
  if (!target) throw new ApiError(404,'transfer_recipient','The accepted recipient is unavailable.')
  current.maintainers = [target,...current.maintainers.filter(owner=>owner.githubId!==actorGithubId && owner.githubId!==target.githubId)]
  return writeRegistryPull(context,{submissionId:row.id,baseSha,actorGithubId,title:'Transfer '+row.project_id,
    changes:[{path,contents:deterministicJson({...current,updatedAt:row.created_at})}]})
}
