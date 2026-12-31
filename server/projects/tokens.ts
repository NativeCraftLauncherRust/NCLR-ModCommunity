import { z } from 'zod'
import { all,audit,id,one,run,seconds,transaction } from '../database/index.ts'
import { body,type C,digest,fail,found,requireSession,router,secret,throttle } from '../http.ts'

export const tokens=router()
const path='/projects/:slug/publish-tokens'
function owner(c:C) {
  const user=requireSession(c).user_id
  const slug=c.req.param('slug')!
  const project=found(one<{id:string;owner_id:string}>('SELECT id,owner_id FROM projects WHERE slug=? OR id=?',slug,slug))
  if (project.owner_id!==user) fail(403,'owner_required','Only the project owner can manage publish tokens.')
  return {user,project:project.id}
}
tokens.get(path,c=>{
  const {user,project}=owner(c)
  return c.json(all(`SELECT id,name,created,expires,last_used AS lastUsed FROM publish_tokens
    WHERE project_id=? AND owner_id=? AND expires>? ORDER BY created DESC`,project,user,seconds()))
})
tokens.post(path,async c=>{
  const {name}=await body(c,z.object({name:z.string().trim().min(1).max(64)}).strict())
  const {user,project}=owner(c)
  throttle('token-create',user,12,3600)
  const token='nclr_pub_'+secret(),key=id(),created=seconds(),expires=created+90*86400
  transaction(()=>{
    run('DELETE FROM publish_tokens WHERE project_id=? AND expires<=?',project,created)
    if (one('SELECT 1 FROM publish_tokens WHERE project_id=? LIMIT 1 OFFSET 9',project))
      fail(409,'token_limit','Revoke an existing token first.')
    run('INSERT INTO publish_tokens(id,project_id,owner_id,name,token_hash,created,expires) VALUES(?,?,?,?,?,?,?)',
      key,project,user,name,digest(token),created,expires)
    audit(user,'publish_token.create',key,{project,expires})
  })
  return c.json({id:key,name,token,expires},201)
})
tokens.delete(path+'/:key',c=>{
  const {user,project}=owner(c),key=c.req.param('key')!
  transaction(()=>{
    if (!run('DELETE FROM publish_tokens WHERE id=? AND project_id=? AND owner_id=?',key,project,user))
      fail(404,'token_missing','Token not found.')
    audit(user,'publish_token.revoke',key,{project})
  })
  return c.body(null,204)
})

// CI never receives a user session, even when the owner is an administrator.
export function publishIdentity(c:C) {
  const token=c.req.header('authorization')?.match(/^Bearer (nclr_pub_[A-Za-z0-9_-]{43})$/)?.[1]
  const slug=c.req.param('slug')!
  const row=token && one<{id:string;user:string;project:string}>(`SELECT t.id,t.owner_id AS user,t.project_id AS project
    FROM publish_tokens t JOIN projects p ON p.id=t.project_id AND p.owner_id=t.owner_id
    JOIN users u ON u.id=t.owner_id WHERE t.token_hash=? AND t.expires>? AND u.disabled=0
    AND (EXISTS(SELECT 1 FROM roles r WHERE r.user_id=t.owner_id AND r.role IN ('creator','admin','superadmin')))
    AND p.status<>'revoked' AND (p.slug=? OR p.id=?)`,digest(token),seconds(),slug,slug)
  if (!row) fail(401,'invalid_publish_token','Invalid or expired publish token for this project.')
  const now=seconds()
  run('UPDATE publish_tokens SET last_used=? WHERE id=? AND (last_used IS NULL OR last_used<=?)',now,row.id,now-60)
  return row
}
