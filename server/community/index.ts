import { z } from 'zod'
import { all,audit,feature,id,notify,now,one,parse,run,transaction,type Row } from '../database/index.ts'
import { body,cached,enabled,fail,found,page,paged,permits,requireSession,router,throttle,type C } from '../http.ts'
import { canEdit,filterProjects,projectLikes,projectView,visible,type Project } from '../projects/index.ts'

export const community=router()
type PublicUser={id:string;username:string;displayName:string;bio:string;avatar:string|null;background:string|null;private:number;createdAt:string}
const userFields='id,username,display_name AS displayName,bio,avatar,profile_background AS background,private,created_at AS createdAt'
function publicUser(username:string) {
  return found(one<PublicUser>('SELECT '+userFields+' FROM users WHERE username=? AND disabled=0',username))
}
const content=z.string().trim().min(1).max(4000)
const image=z.string().regex(/^[a-f0-9]{64}$/).nullable().default(null)
const pick=(c:C,name:string)=>c.req.param(name) ?? ''
const list=(c:C,sql:string,...args:string[])=>{
  const p=page(c)
  return paged(all(sql+' LIMIT ? OFFSET ?',...args,p.limit+1,p.offset),p)
}
const state=z.object({ enabled:z.boolean() })
community.get('/users/:username',c=>{
  const u=publicUser(pick(c,'username'))
  if (u.private) return cached(c,{username:u.username,displayName:u.displayName,private:true})
  const followers=one<{count:number}>('SELECT count(*) count FROM follows f JOIN users u ON u.id=f.user_id WHERE followed_id=? AND u.disabled=0 AND u.private=0',u.id)?.count ?? 0
  const following=one<{count:number}>('SELECT count(*) count FROM follows f JOIN users u ON u.id=f.followed_id WHERE user_id=? AND u.disabled=0 AND u.private=0',u.id)?.count ?? 0
  const {id:_, ...view}=u
  return cached(c,{...view,developer:!!one("SELECT 1 FROM roles WHERE user_id=? AND role='creator'",u.id),followers,following,projectCount:one<{count:number}>("SELECT count(*) count FROM projects WHERE owner_id=? AND status='published'",u.id)?.count ?? 0,projects:filterProjects(c,{owner:u.id,unbounded:true}).items,
    collections:all('SELECT id,name,description,cover FROM collections WHERE user_id=? AND public=1 ORDER BY created_at DESC LIMIT 12',u.id),
    activity:all(postQuery+' WHERE f.user_id=? AND '+postVisible+' ORDER BY f.created_at DESC,f.id LIMIT 15',u.id,+feature('posts'))})
})
type DeveloperApplication={id:string;status:string;motivation:string;experience:string;plan:string;decision_note:string|null;created_at:string;reviewed_at:string|null}
const developerApplication=(row:DeveloperApplication|undefined)=>row&&({id:row.id,status:row.status,motivation:row.motivation,experience:row.experience,plan:row.plan,note:row.decision_note,createdAt:row.created_at,reviewedAt:row.reviewed_at})
community.get('/developers/me',c=>{
  const s=requireSession(c)
  const row=one<DeveloperApplication>('SELECT id,status,motivation,experience,plan,decision_note,created_at,reviewed_at FROM developer_applications WHERE user_id=? ORDER BY created_at DESC,id DESC LIMIT 1',s.user_id)
  return c.json({developer:!!one("SELECT 1 FROM roles WHERE user_id=? AND role='creator'",s.user_id),application:developerApplication(row)??null})
})
community.post('/developers/applications',async c=>{
  const s=requireSession(c)
  throttle('developer-application',s.user_id,5,86400)
  if (!!one("SELECT 1 FROM roles WHERE user_id=? AND role='creator'",s.user_id)||permits(c.get('session'),'admin'))
    fail(409,'already_developer','This account already has developer publishing access.')
  const x=await body(c,z.object({motivation:z.string().trim().min(20).max(2000),experience:z.string().trim().max(2000).default(''),plan:z.string().trim().max(2000).default('')}))
  if (one("SELECT 1 FROM developer_applications WHERE user_id=? AND status='pending'",s.user_id))
    fail(409,'application_pending','Your previous developer application is still waiting for review.')
  const key=id()
  transaction(()=>{
    run('INSERT INTO developer_applications(id,user_id,motivation,experience,plan,status,created_at) VALUES(?,?,?,?,?,\'pending\',?)',key,s.user_id,x.motivation,x.experience,x.plan,now())
    audit(s.user_id,'developer_application.submit',key,{})
    const username=one<{username:string}>('SELECT username FROM users WHERE id=?',s.user_id)?.username??''
    for(const a of all<{id:string}>("SELECT DISTINCT r.user_id AS id FROM roles r JOIN users u ON u.id=r.user_id WHERE u.disabled=0 AND r.role IN ('admin','superadmin') ORDER BY r.user_id"))
      notify(a.id,'developer_application_received',{applicationId:key,username})
  })
  return c.json({id:key,status:'pending'},201)
})
community.get('/users/:username/:direction{followers|following}',c=>{
  const u=publicUser(pick(c,'username'))
  if (u.private) fail(404,'not_found','Profile lists are private.')
  const follow=pick(c,'direction')==='followers'
  return cached(c,list(c,`SELECT u.username,u.display_name AS displayName,u.avatar FROM follows f JOIN users u ON u.id=${follow?'f.user_id':'f.followed_id'}
    WHERE ${follow?'f.followed_id':'f.user_id'}=? AND u.disabled=0 AND u.private=0 ORDER BY f.created_at DESC,u.id`,u.id))
})
community.get('/me/following',c=>{
  const s=requireSession(c)
  return c.json(list(c,`SELECT u.username,u.display_name AS displayName,CASE WHEN u.private=0 THEN u.avatar END avatar FROM follows f JOIN users u ON u.id=f.followed_id
    WHERE f.user_id=? AND u.disabled=0 ORDER BY f.created_at DESC,u.id`,s.user_id))
})
community.put('/users/:username/follow',async c=>{
  const s=requireSession(c),x=await body(c,state),u=publicUser(pick(c,'username'))
  throttle('follow',s.user_id,50,3600)
  if (u.id===s.user_id) fail(422,'follow_self','You cannot follow your own account.')
  transaction(()=>{
    const changed=x.enabled ? run('INSERT INTO follows VALUES(?,?,?) ON CONFLICT DO NOTHING',s.user_id,u.id,now()) :
      run('DELETE FROM follows WHERE user_id=? AND followed_id=?',s.user_id,u.id)
    if (changed && x.enabled) notify(u.id,'new_follower',{username:one<{username:string}>('SELECT username FROM users WHERE id=?',s.user_id)?.username})
  })
  return c.json(x)
})
community.put('/projects/:slug/favorite',async c=>{
  const s=requireSession(c),x=await body(c,state),p=visible(c,pick(c,'slug'))
  throttle('favorite',s.user_id,80,3600)
  transaction(()=>{
    const changed=x.enabled ? run('INSERT INTO favorites VALUES(?,?,?) ON CONFLICT DO NOTHING',s.user_id,p.id,now()) :
      run('DELETE FROM favorites WHERE user_id=? AND project_id=?',s.user_id,p.id)
    if (changed) run(`INSERT INTO favorite_history(day,project_id,added,removed) VALUES(?,?,?,?)
      ON CONFLICT(day,project_id) DO UPDATE SET added=added+excluded.added,removed=removed+excluded.removed`,
      now().slice(0,10),p.id,+x.enabled,+!x.enabled)
  })
  return c.json(x)
})
community.get('/me/library',c=>{
  const s=requireSession(c),p=page(c)
  const projects=all<Project>(`SELECT p.*,u.username,u.display_name,${projectLikes} FROM favorites f JOIN projects p ON p.id=f.project_id JOIN users u ON u.id=p.owner_id
    WHERE f.user_id=? AND p.status IN ('published','unlisted') ORDER BY f.created_at DESC,p.id LIMIT ? OFFSET ?`,s.user_id,p.limit+1,p.offset)
  return c.json({...paged(projects.map(projectView),p),collections:all('SELECT id,name,description,cover,public FROM collections WHERE user_id=? ORDER BY created_at DESC LIMIT 100',s.user_id)})
})
const collectionInput=z.object({name:z.string().trim().min(1).max(100),description:z.string().max(3000),cover:image,public:z.boolean()})
type Collection={id:string;user_id:string;name:string;description:string;cover:string|null;public:number;username:string;private:number;disabled:number}
function getCollection(c:C,manage=false) {
  const item=found(one<Collection>('SELECT c.*,u.username,u.private,u.disabled FROM collections c JOIN users u ON c.user_id=u.id WHERE c.id=?',pick(c,'id')))
  const owner=c.get('session')?.user_id===item.user_id
  if ((!item.public || item.private || item.disabled || manage) && !owner) fail(404,'not_found','Collection not found.')
  return item
}
function ownImage(user:string,cover:string|null) {
  if (cover && !one('SELECT 1 FROM media_owners WHERE hash=? AND user_id=?',cover,user)) fail(422,'invalid_media','This image is unavailable.')
}
community.get('/collections',c=>{
  const featured=c.req.query('featured')==='1'?'AND c.featured IS NOT NULL':''
  return cached(c,list(c,`SELECT c.id,c.name,c.description,c.cover,u.username,c.created_at AS createdAt
    FROM collections c JOIN users u ON u.id=c.user_id WHERE c.public=1 AND u.private=0 AND u.disabled=0 ${featured}
    ORDER BY (c.featured IS NULL),c.featured,c.created_at DESC,c.id`))
})
community.post('/collections',async c=>{
  const s=requireSession(c),x=await body(c,collectionInput),key=id()
  throttle('collections',s.user_id,20,86400)
  ownImage(s.user_id,x.cover)
  run('INSERT INTO collections(id,user_id,name,description,cover,public,created_at) VALUES(?,?,?,?,?,?,?)',key,s.user_id,x.name,x.description,x.cover,+x.public,now())
  return c.json({id:key},201)
})
community.get('/collections/:id',c=>{
  const x=getCollection(c),p=page(c)
  const visibleStatus=c.get('session')?.user_id===x.user_id && !x.public ? "('published','unlisted')" : "('published')"
  const rows=all<Project>(`SELECT p.*,u.username,u.display_name,${projectLikes} FROM collection_items i JOIN projects p ON p.id=i.project_id JOIN users u ON u.id=p.owner_id
    WHERE i.collection_id=? AND p.status IN ${visibleStatus} ORDER BY i.created_at DESC,p.id LIMIT ? OFFSET ?`,x.id,p.limit+1,p.offset)
  return c.json({ id:x.id,name:x.name,description:x.description,cover:x.cover,public:!!x.public,username:x.username,
    ...paged(rows.map(projectView),p) })
})
community.patch('/collections/:id',async c=>{
  const x=await body(c,collectionInput),item=getCollection(c,true)
  ownImage(item.user_id,x.cover)
  run('UPDATE collections SET name=?,description=?,cover=?,public=? WHERE id=?',x.name,x.description,x.cover,+x.public,item.id)
  return c.body(null,204)
})
community.delete('/collections/:id',c=>{
  const x=getCollection(c,true)
  run('DELETE FROM collections WHERE id=?',x.id)
  return c.body(null,204)
})
community.put('/collections/:id/projects/:slug',async c=>{
  const x=await body(c,state),item=getCollection(c,true)
  if (x.enabled) {
    const p=visible(c,pick(c,'slug'))
    if (item.public && p.status!=='published') fail(422,'private_project','Public collections require publicly listed projects.')
    run('INSERT INTO collection_items VALUES(?,?,?) ON CONFLICT DO NOTHING',item.id,p.id,now())
  } else {
    run('DELETE FROM collection_items WHERE collection_id=? AND project_id IN (SELECT id FROM projects WHERE slug=? OR id=?)',item.id,pick(c,'slug'),pick(c,'slug'))
  }
  return c.body(null,204)
})
const postQuery=`SELECT f.id,f.kind,f.body,f.created_at AS createdAt,u.username,u.display_name AS displayName,
  CASE WHEN u.private=0 THEN u.avatar END avatar,p.id AS projectId,p.slug,p.name AS projectName,v.version,
  (SELECT count(*) FROM reactions r WHERE r.kind='post' AND r.target=f.id) likes
  FROM posts f LEFT JOIN users u ON u.id=f.user_id LEFT JOIN projects p ON p.id=f.project_id LEFT JOIN versions v ON v.id=f.version_id`
const postVisible=`f.status='visible' AND (u.id IS NULL OR u.disabled=0) AND (f.project_id IS NULL OR p.status='published')
  AND (f.version_id IS NULL OR v.status='published') AND (f.kind IN ('release','version','admin') OR ?=1)`
function getPost(key:string) {
  return found(one<{id:string;author:string|null;slug:string|null}>(`SELECT f.id,f.user_id author,p.slug FROM posts f
    LEFT JOIN users u ON u.id=f.user_id LEFT JOIN projects p ON p.id=f.project_id LEFT JOIN versions v ON v.id=f.version_id
    WHERE f.id=? AND ${postVisible}`,key,+feature('posts')))
}
community.get('/feed',c=>{
  const p=page(c),following=c.req.query('following')==='1',s=following?requireSession(c):null
  const rows=all(postQuery+' WHERE '+postVisible+(s?' AND EXISTS(SELECT 1 FROM follows w WHERE w.user_id=? AND w.followed_id=f.user_id)':'')+
    ' ORDER BY f.created_at DESC,f.id LIMIT ? OFFSET ?',+feature('posts'),...(s?[s.user_id]:[]),p.limit+1,p.offset)
  const result=paged(rows,p)
  return s ? c.json(result) : cached(c,result)
})
community.post('/feed',async c=>{
  enabled('posts')
  const s=requireSession(c)
  throttle('post',s.user_id,10,3600)
  const x=await body(c,z.object({kind:z.enum(['share','development','announcement','admin']),body:content,project:z.string().max(100).optional()}))
  const p=x.project ? visible(c,x.project) : null
  if (p && p.status!=='published') fail(422,'private_project','Only publicly listed projects may be linked.')
  if (['announcement','development'].includes(x.kind) && (!p || !canEdit(c,p))) fail(403,'project_forbidden','You must maintain the linked project.')
  if (x.kind==='admin' && !permits(s,'admin')) fail(403,'forbidden','Administrator access is required.')
  const key=id()
  run('INSERT INTO posts(id,user_id,project_id,kind,body,created_at) VALUES(?,?,?,?,?,?)',key,s.user_id,p?.id??null,x.kind,x.body,now())
  return c.json({id:key},201)
})
type Comment={id:string;author:string;project_id:string|null;post_id:string|null;parent:string|null;status:string}
function readComment(c:C,key:string) {
  const x=found(one<Comment>("SELECT * FROM comments WHERE id=? AND status='visible'",key))
  if (x.project_id) visible(c,x.project_id)
  if (x.post_id) getPost(x.post_id)
  return x
}
for (const [path,column] of [['/projects/:slug/comments','project_id'],['/feed/:id/comments','post_id']] as const) {
  const target=(c:C)=>column==='project_id'?visible(c,pick(c,'slug')).id:getPost(pick(c,'id')).id
  community.get(path,c=>{
    const value=target(c)
    return cached(c,feature('comments') ? list(c,`SELECT m.id,m.parent,m.body,m.created_at AS createdAt,m.updated_at AS updatedAt,u.username,u.display_name AS displayName,
      (SELECT count(*) FROM reactions r WHERE r.kind='comment' AND r.target=m.id) likes,
      EXISTS(SELECT 1 FROM projects p WHERE p.id=m.project_id AND (p.owner_id=m.author OR EXISTS(SELECT 1 FROM members mm WHERE mm.project_id=p.id AND mm.user_id=m.author))) projectAuthor
      FROM comments m JOIN users u ON u.id=m.author WHERE m.${column}=? AND m.status='visible' AND u.disabled=0 ORDER BY m.created_at,m.id`,value) : {items:[],disabled:true})
  })
  community.post(path,async c=>{
    enabled('comments')
    const s=requireSession(c)
    throttle('comment',s.user_id,24,600)
    const x=await body(c,z.object({body:content,parent:z.uuid().optional()})),value=target(c),key=id()
    transaction(()=>{
      const parent=x.parent?readComment(c,x.parent):null
      if (parent && parent[column]!==value) fail(422,'parent_mismatch','The parent comment belongs to another thread.')
      run('INSERT INTO comments(id,author,project_id,post_id,parent,body,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
        key,s.user_id,column==='project_id'?value:null,column==='post_id'?value:null,parent?.id??null,x.body,now(),now())
      if (parent && parent.author!==s.user_id) notify(parent.author,'comment_reply',{id:key,project:column==='project_id'?pick(c,'slug'):undefined,post:column==='post_id'?value:undefined})
    })
    return c.json({id:key},201)
  })
}
community.patch('/comments/:id',async c=>{
  enabled('comments')
  const s=requireSession(c),x=await body(c,z.object({body:content})),m=readComment(c,pick(c,'id'))
  throttle('comment-edit',s.user_id,30,600)
  if (m.author!==s.user_id) fail(403,'forbidden','This comment belongs to another user.')
  run('UPDATE comments SET body=?,updated_at=? WHERE id=?',x.body,now(),m.id)
  return c.body(null,204)
})
community.delete('/comments/:id',c=>{
  const s=requireSession(c),m=found(one<Comment>('SELECT * FROM comments WHERE id=?',pick(c,'id')))
  if (m.author!==s.user_id) fail(403,'forbidden','This comment belongs to another user.')
  run("UPDATE comments SET status='deleted',body='',updated_at=? WHERE id=?",now(),m.id)
  return c.body(null,204)
})
community.put('/reactions/:kind/:id',async c=>{
  const s=requireSession(c),kind=pick(c,'kind'),x=await body(c,state)
  let key=pick(c,'id')
  throttle('reaction',s.user_id,100,3600)
  if (kind==='comment') {enabled('comments');readComment(c,key)}
  else if (kind==='post') getPost(key)
  else if (kind==='project') key=visible(c,key).id
  else fail(422,'invalid_target','Unsupported reaction target.')
  if (x.enabled) run('INSERT INTO reactions VALUES(?,?,?) ON CONFLICT DO NOTHING',s.user_id,kind,key)
  else run('DELETE FROM reactions WHERE user_id=? AND kind=? AND target=?',s.user_id,kind,key)
  const likes=one<{count:number}>('SELECT count(*) count FROM reactions WHERE kind=? AND target=?',kind,key)!.count
  return c.json({enabled:x.enabled,likes})
})
community.get('/me/interactions',c=>{
  const s=requireSession(c)
  return c.json({
    favorites:all<{project_id:string}>('SELECT project_id FROM favorites WHERE user_id=?',s.user_id).map(x=>x.project_id),
    following:all<{username:string}>('SELECT u.username FROM follows f JOIN users u ON u.id=f.followed_id WHERE f.user_id=?',s.user_id).map(x=>x.username),
    reactions:all('SELECT kind,target FROM reactions WHERE user_id=?',s.user_id),
  })
})
community.post('/reports',async c=>{
  const s=requireSession(c)
  throttle('report',s.user_id,12,3600)
  const x=await body(c,z.object({kind:z.enum(['project','version','comment','user','post']),target:z.string().max(100),reason:z.string().trim().min(4).max(2000)}))
  const key= x.kind==='project' ? visible(c,x.target).id : x.kind==='user' ? publicUser(x.target).id : x.target
  if (x.kind==='comment') readComment(c,key)
  if (x.kind==='post') getPost(key)
  if (x.kind==='version') {
    const version=found(one<{project_id:string}>("SELECT project_id FROM versions WHERE id=? AND status IN ('published','revoked')",key))
    visible(c,version.project_id)
  }
  if (!run("INSERT INTO reports(id,author,kind,target,reason,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING",id(),s.user_id,x.kind,key,x.reason,now()))
    fail(409,'report_exists','An open report already exists.')
  return c.body(null,204)
})
const feedbackState=z.enum(['open','in_progress','resolved','closed'])
type Feedback={id:string;project_id:string;author:string;status:string}
community.post('/projects/:slug/feedback',async c=>{
  enabled('feedback')
  const s=requireSession(c)
  throttle('feedback',s.user_id,12,3600)
  const x=await body(c,z.object({category:z.enum(['bug','request','compatibility','other']),body:content})),p=visible(c,pick(c,'slug')),key=id()
  transaction(()=>{
    run('INSERT INTO feedback(id,project_id,author,category,body,created_at) VALUES(?,?,?,?,?,?)',key,p.id,s.user_id,x.category,x.body,now())
    if (s.user_id!==p.owner_id) notify(p.owner_id,'feedback_received',{project:p.slug,id:key})
  })
  return c.json({id:key},201)
})
community.get('/projects/:slug/feedback',c=>{
  const s=requireSession(c),p=visible(c,pick(c,'slug'),true)
  const manager=canEdit(c,p)||permits(s,'reviewer')
  const rows=list(c,`SELECT f.id,f.category,f.body,f.status,f.created_at AS createdAt,u.username FROM feedback f JOIN users u ON u.id=f.author
    WHERE f.project_id=? ${manager?'':'AND f.author=?'} ORDER BY f.created_at DESC,f.id`,p.id,...(manager?[]:[s.user_id]))
  return c.json({...rows,canManage:manager})
})
function feedback(c:C) {
  const s=requireSession(c),x=found(one<Feedback>('SELECT id,project_id,author,status FROM feedback WHERE id=?',pick(c,'id')))
  const p=visible(c,x.project_id,true),manager=canEdit(c,p)||permits(s,'reviewer')
  if (!manager && s.user_id!==x.author) fail(404,'not_found','Feedback not found.')
  return {s,x,p,manager}
}
community.get('/feedback/:id',c=>{
  const {x,manager}=feedback(c)
  return c.json({...list(c,'SELECT r.body,r.created_at AS createdAt,u.username FROM feedback_replies r JOIN users u ON u.id=r.author WHERE r.feedback_id=? ORDER BY r.created_at,r.id',x.id),canManage:manager})
})
community.post('/feedback/:id',async c=>{
  enabled('feedback')
  const y=await body(c,z.object({body:content.optional(),status:feedbackState.optional() })),{s,x,p,manager}=feedback(c)
  throttle('feedback-reply',s.user_id,24,600)
  if (y.status && !manager) fail(403,'forbidden','Only maintainers can change the feedback status.')
  if (!y.status && !y.body) fail(422,'invalid_input','Enter a reply or select a status.')
  transaction(()=>{
    if (y.status) {
      run('UPDATE feedback SET status=? WHERE id=?',y.status,x.id)
      audit(s.user_id,'feedback.status',x.id,{status:y.status})
    }
    if (y.body) run('INSERT INTO feedback_replies VALUES(?,?,?,?,?)',id(),x.id,s.user_id,y.body,now())
    if (s.user_id!==x.author) notify(x.author,'feedback_result',{project:p.slug,id:x.id,status:y.status})
    else if (p.owner_id!==s.user_id) notify(p.owner_id,'feedback_received',{project:p.slug,id:x.id})
  })
  return c.body(null,204)
})
community.get('/notifications',c=>{
  const s=requireSession(c)
  const rows=list(c,'SELECT id,kind,data,read_at AS readAt,created_at AS createdAt FROM notifications WHERE user_id=? ORDER BY created_at DESC,id',s.user_id)
  return c.json({...rows,items:rows.items.map(x=>({...x,data:parse(x.data)})),unread:one<Row>('SELECT count(*) unread FROM notifications WHERE user_id=? AND read_at IS NULL',s.user_id)?.unread??0})
})
community.post('/notifications/read',async c=>{
  const s=requireSession(c),x=await body(c,z.object({id:z.uuid().optional(),all:z.boolean().optional()}))
  if (!x.id && !x.all) fail(422,'invalid_input','Select a notification.')
  if (x.all) run('UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL',now(),s.user_id)
  else run('UPDATE notifications SET read_at=? WHERE user_id=? AND id=? AND read_at IS NULL',now(),s.user_id,x.id??null)
  return c.body(null,204)
})
