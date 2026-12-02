import { useState,type FormEvent } from 'react'
import { Link,useNavigate,useParams,useSearchParams } from 'react-router-dom'
import { Heart,MessageSquare,Flag,FolderPlus } from 'lucide-react'
import { api,fileImage,type Paged,type Project } from './api'
import { useApp } from './context'
import { DateText,Empty,Head,ModList,Pagination,Pending,Rich,SubmitState,useAction,useData } from './ui'

export type CollectionItem={id:string;name:string;description:string;cover:string|null;public?:boolean;username?:string}
export type Post={id:string;kind:string;body:string;username:string;displayName:string;slug:string|null;projectName:string|null;version:string|null;likes:number;createdAt:string}
type Comment={id:string;parent:string|null;body:string;username:string;displayName:string;createdAt:string;likes:number;projectAuthor:number}
type Interaction={following:string[];reactions:{kind:string;target:string}[]}
const postLabels:Record<string,[string,string]>={release:['新模组','New mod'],version:['版本更新','Version update'],share:['分享','Share'],
  development:['创作动态','Development'],announcement:['作者公告','Creator announcement'],admin:['管理员公告','Staff announcement']}
export function Report({kind,target}:{kind:string;target:string}) {
  const {t}=useApp(),action=useAction()
  return <details className="report"><summary><Flag size={14}/>{t('举报','Report')}</summary>
    <form className="stack" onSubmit={(e:FormEvent<HTMLFormElement>)=>{
      e.preventDefault();const form=e.currentTarget,reason=new FormData(form).get('reason')
      void action.call(async()=>{await api('/reports',{method:'POST',data:{kind,target,reason}});form.reset()})
    }}><label>{t('举报原因','Reason for reporting')}<textarea name="reason" required minLength={4} maxLength={2000}/></label>
      <button disabled={action.busy}>{t('提交举报','Submit report')}</button><SubmitState action={action}/></form></details>
}
function Reaction({kind,id,count,onChanged}:{kind:string;id:string;count:number;onChanged:()=>void}) {
  const {t,session}=useApp(),action=useAction()
  const state=useData<Interaction>(session?.user?'/me/interactions':null)
  const on=state.data?.reactions.some(x=>x.kind===kind&&x.target===id)??false
  return <div><button className="quiet" type="button" disabled={!session?.user||action.busy} aria-label={on?t('取消点赞','Remove like'):t('点赞','Like')}
    aria-pressed={on} onClick={()=>void action.call(async()=>{
      await api('/reactions/'+kind+'/'+id,{method:'PUT',data:{enabled:!on}});state.reload();onChanged()
    })}><Heart size={15}/>{count}</button>{action.error&&<SubmitState action={action}/>}</div>
}
export function Comments({path}:{path:string}) {
  const {t,session,caps}=useApp(),[reply,setReply]=useState<Comment|null>(null),[editing,setEditing]=useState<Comment|null>(null),[page,setPage]=useState(1)
  const request=useData<Paged<Comment>&{disabled?:boolean}>(path+'?page='+page),action=useAction()
  const submit=(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault();const form=e.currentTarget,body=new FormData(form).get('body')
    void action.call(async()=>{
      if(editing) await api('/comments/'+editing.id,{method:'PATCH',data:{body}})
      else await api(path,{method:'POST',data:{body,parent:reply?.id}})
      form.reset();setEditing(null);setReply(null);request.reload()
    })
  }
  return <section className="comments"><h2>{t('评论','Comments')}</h2>
    {session?.user&&caps?.features.comments&&<form key={editing?.id??reply?.id??'new'} className="stack panel" onSubmit={submit}>
      <label>{editing?t('编辑评论','Edit comment'):reply?t('回复 ','Reply to ')+reply.displayName:t('发表评论','Write a comment')}
        <textarea name="body" defaultValue={editing?.body??''} required maxLength={4000}/></label>
      <div className="row"><button className="primary" disabled={action.busy}>{editing?t('保存编辑','Save edit'):t('发送','Post')}</button>
        {(reply||editing)&&<button type="button" onClick={()=>{setReply(null);setEditing(null)}}>{t('取消','Cancel')}</button>}</div></form>}
    <SubmitState action={action}/>
    <Pending {...request}>{request.data&&<>{request.data.disabled?<Empty>{t('评论功能已关闭','Comments are closed')}</Empty>:
      request.data.items.length?<ul className="thread">{request.data.items.map(x=><li key={x.id} className={x.parent?'reply':''}>
        <div className="metadata"><Link to={'/user/'+x.username}>{x.displayName}</Link>{!!x.projectAuthor&&<strong>{t('项目作者','Project author')}</strong>}
          <DateText value={x.createdAt}/>{x.parent&&<span>{t('回复','Reply')}</span>}</div><Rich text={x.body}/>
        <div className="row"><Reaction kind="comment" id={x.id} count={x.likes} onChanged={request.reload}/>
        {session?.user&&<><button className="quiet" onClick={()=>{setReply(x);setEditing(null)}}>{t('回复','Reply')}</button>
          {session.user.username===x.username&&<><button className="quiet" onClick={()=>{setEditing(x);setReply(null)}}>{t('编辑','Edit')}</button>
            <button className="quiet" onClick={()=>{if(window.confirm(t('删除这条评论？','Delete this comment?')))void action.call(async()=>{
              await api('/comments/'+x.id,{method:'DELETE'});request.reload()
            })}}>{t('删除','Delete')}</button></>}<Report kind="comment" target={x.id}/></>}</div>
      </li>)}</ul>:<Empty>{t('暂无评论','No comments yet')}</Empty>}
      {(page>1||request.data.hasMore)&&<div className="pagination"><button onClick={()=>setPage(page-1)} disabled={page===1}>{t('上一页','Previous')}</button>
        <span>{page}</span><button onClick={()=>setPage(page+1)} disabled={!request.data.hasMore}>{t('下一页','Next')}</button></div>}</>}</Pending>
  </section>
}
export function FeedCards({items,compact=false,reload=()=>{}}:{items:Post[];compact?:boolean;reload?:()=>void}) {
  const {t,session}=useApp(),[threads,setThreads]=useState<string[]>([])
  if(!items.length)return <Empty>{t('暂无社区动态','No activity yet')}</Empty>
  return <div className="feed-list">{items.map(x=><article key={x.id} className="feed-row">
    <div className="metadata"><strong>{t(...(postLabels[x.kind]??postLabels.share))}</strong>
      {x.username&&<Link to={'/user/'+x.username}>{x.displayName||x.username}</Link>}<DateText value={x.createdAt}/></div>
    {x.slug&&<h3><Link to={'/project/'+x.slug+(x.version?'?tab=versions':'')}>{x.projectName}{x.version?' '+x.version:''}</Link></h3>}
    {x.body&&<Rich text={x.body}/>}
    {!compact&&<><div className="row"><Reaction kind="post" id={x.id} count={x.likes} onChanged={reload}/>
      <button className="quiet" type="button" aria-expanded={threads.includes(x.id)} onClick={()=>setThreads(old=>old.includes(x.id)?old.filter(k=>k!==x.id):[...old,x.id])}><MessageSquare size={15}/>{t('评论','Comments')}</button>
      {session?.user&&<Report kind="post" target={x.id}/>}</div>
      {threads.includes(x.id)&&<Comments path={'/feed/'+x.id+'/comments'}/>}</>}
  </article>)}</div>
}
export function Feed() {
  const {t,caps,session}=useApp(),[query,setQuery]=useSearchParams(), action=useAction()
  const following=query.get('following')==='1'
  const request=useData<Paged<Post>>('/feed?'+query.toString())
  const admin=session?.user?.roles.some(x=>['admin','superadmin'].includes(x))
  return <><Head title={t('社区动态','Community activity')}/>
    <div className="tab-strip"><button aria-pressed={!following} onClick={()=>setQuery({})}>{t('全部动态','All activity')}</button>
      {session?.user&&<button aria-pressed={following} onClick={()=>setQuery({following:'1'})}>{t('已关注','Following')}</button>}</div>
    {session?.user&&caps?.features.posts&&<details className="panel"><summary>{t('发布动态','Post an update')}</summary>
      <form className="stack separated" onSubmit={(e:FormEvent<HTMLFormElement>)=>{
        e.preventDefault();const form=e.currentTarget,fields=new FormData(form)
        void action.call(async()=>{
          await api('/feed',{method:'POST',data:{kind:fields.get('kind'),body:fields.get('body'),project:fields.get('project')||undefined}})
          form.reset();request.reload()
        })
      }}>
        <div className="inline-form"><label>{t('类型','Type')}<select name="kind">{['share','development','announcement',...(admin?['admin']:[])].map(key=>
          <option key={key} value={key}>{t(...postLabels[key])}</option>)}</select></label>
          <label>{t('关联模组网址标识','Related mod slug')}<input name="project" placeholder={t('选填','Optional')}/></label></div>
        <label>{t('内容','Message')}<textarea name="body" required maxLength={4000}/></label>
        <button className="primary" disabled={action.busy}>{t('发布','Post')}</button><SubmitState action={action}/>
      </form></details>}
    <Pending {...request}>{request.data&&<><FeedCards items={request.data.items} reload={request.reload}/><Pagination data={request.data}/></>}</Pending>
  </>
}
type UserProfile={username:string;displayName:string;avatar?:string;private:boolean;createdAt:string;bio:string;followers:number;following:number;
  projects:Project[];collections:CollectionItem[];activity:Post[]}
export function Profile() {
  const {username=''}=useParams(),{t,session}=useApp(),self=session?.user?.username===username
  const [people,setPeople]=useState<'followers'|'following'|null>(null),[query]=useSearchParams()
  const request=useData<UserProfile>('/users/'+encodeURIComponent(username))
  const list=useData<Paged<{username:string;displayName:string}>>(people?'/users/'+encodeURIComponent(username)+'/'+people+'?'+query.toString():null)
  const interaction=useData<Interaction>(session?.user?'/me/interactions':null),action=useAction()
  return <Pending {...request}>{request.data&&(()=>{
    const p=request.data
    const followed=interaction.data?.following.includes(p.username)??false
    return <><header className="project-head"><div className="mod-icon">{p.avatar?<img src={fileImage(p.avatar)} alt="" width="62" height="62"/>:p.displayName.slice(0,1).toUpperCase()}</div>
      <div><h1>{p.displayName}</h1><p>@{p.username}</p>{!p.private&&<span className="metadata">{t('加入于','Joined')} <DateText value={p.createdAt}/></span>}</div>
      <div className="project-actions">{self?<Link className="button" to="/settings">{t('编辑资料','Edit profile')}</Link>:session?.user&&<>
        <button className="primary" aria-pressed={followed} disabled={action.busy} onClick={()=>void action.call(async()=>{
          await api('/users/'+p.username+'/follow',{method:'PUT',data:{enabled:!followed}});interaction.reload();request.reload()
        })}>{followed?t('取消关注','Unfollow'):t('关注','Follow')}</button><Report kind="user" target={p.username}/></>}</div></header>
      <SubmitState action={action}/>
      {p.private?<Empty>{t('此用户隐藏了个人资料','This profile is private')}</Empty>:<>
      {p.bio&&<Rich text={p.bio}/>}
      <div className="tab-strip"><button aria-pressed={people==='followers'} onClick={()=>setPeople(people==='followers'?null:'followers')}>{t('粉丝','Followers')} {p.followers}</button>
        <button aria-pressed={people==='following'} onClick={()=>setPeople(people==='following'?null:'following')}>{t('关注','Following')} {p.following}</button></div>
      {people&&<Pending {...list}>{list.data&&<>{list.data.items.length?<ul className="plain-list">{list.data.items.map(x=><li key={x.username}><Link to={'/user/'+x.username}>{x.displayName} @{x.username}</Link></li>)}</ul>:<Empty/>}<Pagination data={list.data}/></>}</Pending>}
      <section><h2>{t('公开模组','Published mods')}</h2><ModList items={p.projects}/></section>
      <section><h2>{t('公开合集','Public collections')}</h2><CollectionCards items={p.collections}/></section>
      <section><h2>{t('近期活动','Recent activity')}</h2><FeedCards items={p.activity} compact/></section></>}</>
  })()}</Pending>
}
export function CollectionCards({items}:{items:CollectionItem[]}) {
  const {t}=useApp()
  return items?.length?<div className="collection-grid">{items.map(x=><article className="panel" key={x.id}>
    {x.cover&&<img src={fileImage(x.cover)} alt="" loading="lazy"/>}<h3><Link to={'/collections/'+x.id}>{x.name}</Link></h3>
    {x.description&&<p>{x.description}</p>}{x.username&&<Link className="dim" to={'/user/'+x.username}>@{x.username}</Link>}
    {x.public!==undefined&&<span className="metadata">{x.public?t('公开','Public'):t('私有','Private')}</span>}</article>)}</div>:<Empty>{t('暂无合集','No collections yet')}</Empty>
}
function CollectionForm({value,onSaved}:{value?:CollectionItem;onSaved:(id:string)=>void}) {
  const {t}=useApp(),action=useAction()
  return <form className="stack panel" onSubmit={(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault();const form=e.currentTarget,fields=new FormData(form)
    void action.call(async()=>{
      let cover=fields.has('clearCover')?null:value?.cover??null
      const file=fields.get('cover')
      if(file instanceof File && file.size)cover=(await api<{hash:string}>('/media',{method:'POST',raw:file})).hash
      const result=await api<{id:string}|undefined>('/collections'+(value?'/'+value.id:''),{method:value?'PATCH':'POST',
        data:{name:fields.get('name'),description:fields.get('description'),public:fields.has('public'),cover}})
      if(!value)form.reset()
      onSaved(result?.id??value?.id??'')
    })
  }}>
    <label>{t('合集名称','Collection name')}<input name="name" maxLength={100} defaultValue={value?.name} required/></label>
    <label>{t('合集介绍','Description')}<textarea name="description" maxLength={3000} defaultValue={value?.description}/></label>
    <label>{t('合集封面','Cover image')}<input type="file" name="cover" accept="image/webp,image/jpeg,image/png"/></label>
    {value?.cover&&<label className="check"><input type="checkbox" name="clearCover"/>{t('移除当前封面','Remove cover image')}</label>}
    <label className="check"><input type="checkbox" name="public" defaultChecked={!!value?.public}/>{t('公开合集','Public collection')}</label>
    <button className="primary" disabled={action.busy}>{value?t('保存合集','Save collection'):t('创建合集','Create collection')}</button><SubmitState action={action}/>
  </form>
}
export function Collections() {
  const {t,session}=useApp(),[query]=useSearchParams(),navigate=useNavigate()
  const request=useData<Paged<CollectionItem>>('/collections?'+query.toString())
  return <><Head title={t('模组合集','Collections')} action={session?.user?<Link className="button" to="/library"><FolderPlus size={17}/>{t('我的合集','My collections')}</Link>:undefined}/>
    <Pending {...request}>{request.data&&<><CollectionCards items={request.data.items}/><Pagination data={request.data}/></>}</Pending>
    {session?.user&&<details className="separated"><summary>{t('创建合集','New collection')}</summary><CollectionForm onSaved={id=>navigate('/collections/'+id)}/></details>}</>
}
export function Collection() {
  const {id=''}=useParams(),{t,session}=useApp(),[query]=useSearchParams(),navigate=useNavigate(),action=useAction()
  const request=useData<CollectionItem&Paged<Project>>('/collections/'+id+'?'+query.toString())
  const p=request.data,owner=p?.username===session?.user?.username
  return <Pending {...request}>{p&&<><Head title={p.name} description={p.description}/>
    {p.cover&&<img className="collection-cover" src={fileImage(p.cover)} alt="" />}
    <p className="metadata"><Link to={'/user/'+p.username}>@{p.username}</Link>{p.public?t('公开','Public'):t('私有','Private')}</p>
    <ModList items={p.items}/><Pagination data={p}/>
    {owner&&<section><h2>{t('管理合集','Manage collection')}</h2>
      <details><summary>{t('编辑合集','Edit collection')}</summary><CollectionForm value={p} onSaved={()=>request.reload()}/></details>
      <form className="inline-form" onSubmit={(e:FormEvent<HTMLFormElement>)=>{
        e.preventDefault();const form=e.currentTarget,fields=new FormData(form),slug=encodeURIComponent(String(fields.get('slug')).trim())
        void action.call(async()=>{await api('/collections/'+id+'/projects/'+slug,{method:'PUT',data:{enabled:fields.get('operation')==='add'}});form.reset();request.reload()})
      }}><label>{t('模组网址标识','Mod slug')}<input name="slug" required/></label><label>{t('操作','Action')}<select name="operation">
        <option value="add">{t('添加','Add')}</option><option value="remove">{t('移除','Remove')}</option></select></label><button>{t('更新合集','Update collection')}</button></form>
      {p.items.length>0&&<ul className="plain-list">{p.items.map(x=><li key={x.id}>{x.name}<button onClick={()=>void action.call(async()=>{
        await api('/collections/'+id+'/projects/'+x.slug,{method:'PUT',data:{enabled:false}});request.reload()
      })}>{t('移除','Remove')}</button></li>)}</ul>}
      <SubmitState action={action}/><button className="danger" onClick={()=>{if(window.confirm(t('删除此合集？','Delete this collection?')))void action.call(async()=>{
        await api('/collections/'+id,{method:'DELETE'});navigate('/library')
      })}}>{t('删除合集','Delete collection')}</button>
    </section>}</>}</Pending>
}
export function LibraryPage() {
  const {t}=useApp(),navigate=useNavigate(),[query]=useSearchParams()
  const request=useData<Paged<Project>&{collections:CollectionItem[]}>('/me/library?'+query.toString())
  const following=useData<Paged<{username:string;displayName:string}>>('/me/following')
  return <><Head title={t('我的资源库','My library')}/><Pending {...request}>{request.data&&<>
    <section><h2>{t('收藏模组','Saved mods')}</h2><ModList items={request.data.items}/><Pagination data={request.data}/></section>
    <section><h2>{t('我的合集','My collections')}</h2><CollectionCards items={request.data.collections}/>
      <details className="separated"><summary>{t('创建合集','Create collection')}</summary><CollectionForm onSaved={id=>navigate('/collections/'+id)}/></details></section>
    <section><h2>{t('已关注的作者','Following')}</h2><Pending {...following}>{following.data&&(following.data.items.length?
      <ul className="plain-list">{following.data.items.map(x=><li key={x.username}><Link to={'/user/'+x.username}>{x.displayName}</Link></li>)}</ul>:<Empty/>)}</Pending></section>
  </>}</Pending></>
}
type Note={id:string;kind:string;data:{project?:string;username?:string;version?:string;note?:string;reason?:string;message?:string};readAt:string|null;createdAt:string}
export function Notifications() {
  const {t}=useApp(),[query]=useSearchParams(),request=useData<Paged<Note>&{unread:number}>('/notifications?'+query.toString()),action=useAction()
  const read=(id?:string)=>void action.call(async()=>{await api('/notifications/read',{method:'POST',data:id?{id}:{all:true}});request.reload()})
  const names:Record<string,[string,string]>={published:['模组已发布','Mod published'],review_result:['审核结果','Review result'],version_update:['版本更新','Version update'],
    new_follower:['新关注者','New follower'],comment_reply:['评论回复','Comment reply'],feedback_received:['收到反馈','Feedback received'],
    feedback_result:['反馈结果','Feedback result'],version_revoked:['版本撤销','Version revoked'],admin:['管理员通知','Staff notice']}
  return <><Head title={t('通知中心','Notifications')} action={<button disabled={!request.data?.unread||action.busy} onClick={()=>read()}>{t('全部已读','Mark all as read')}</button>}/>
    <SubmitState action={action}/><Pending {...request}>{request.data&&<>{request.data.items.length?<ul className="plain-list notes">{request.data.items.map(x=>
      <li key={x.id}><div><strong>{t(...(names[x.kind]??names.admin))}</strong><div className="metadata"><DateText value={x.createdAt}/>{x.data.project&&
        <Link to={'/project/'+x.data.project+(x.kind.startsWith('feedback')?'?tab=feedback':'')}>{x.data.project}</Link>}
        {x.data.username&&<Link to={'/user/'+x.data.username}>@{x.data.username}</Link>}{x.data.version&&<span>{x.data.version}</span>}</div>
        <p>{x.data.note||x.data.reason||x.data.message}</p></div>{!x.readAt&&<button onClick={()=>read(x.id)}>{t('标为已读','Mark as read')}</button>}</li>)}</ul>:<Empty/>}
      <Pagination data={request.data}/></>}</Pending>
  </>
}
const feedbackLabels:Record<string,[string,string]>={bug:['问题','Bug'],request:['功能建议','Feature suggestion'],compatibility:['兼容问题','Compatibility'],other:['其他','Other'],
  open:['待处理','Open'],in_progress:['处理中','In progress'],resolved:['已处理','Resolved'],closed:['已关闭','Closed']}
type Feedback={id:string;body:string;username:string;status:string;category:string;createdAt:string}
function FeedbackThread({item,canManage,onChanged}:{item:Feedback;canManage:boolean;onChanged:()=>void}) {
  const {t,caps}=useApp(),request=useData<Paged<{body:string;username:string;createdAt:string}>>('/feedback/'+item.id),action=useAction()
  return <article className="panel"><h3>{t(...(feedbackLabels[item.category]??feedbackLabels.other))}</h3>
    <div className="metadata"><Link to={'/user/'+item.username}>@{item.username}</Link><DateText value={item.createdAt}/><span>{t(...(feedbackLabels[item.status]??feedbackLabels.other))}</span></div>
    <Rich text={item.body}/>
    <Pending {...request}>{request.data&&<ul className="plain-list">{request.data.items.map((x,i)=><li key={i}><div><strong>@{x.username}</strong><Rich text={x.body}/></div><DateText value={x.createdAt}/></li>)}</ul>}</Pending>
    {caps?.features.feedback&&<form className="stack" onSubmit={(e:FormEvent<HTMLFormElement>)=>{
      e.preventDefault();const form=e.currentTarget,data=new FormData(form)
      void action.call(async()=>{await api('/feedback/'+item.id,{method:'POST',data:{body:data.get('body')||undefined,status:data.get('status')||undefined}});form.reset();request.reload();onChanged()})
    }}><label>{t('回复反馈','Reply to feedback')}<textarea name="body" required={!canManage} maxLength={4000}/></label>{canManage&&<label>{t('处理状态','Status')}
      <select name="status" defaultValue=""><option value="">{t('保留当前状态','Keep current status')}</option>
        {['open','in_progress','resolved','closed'].map(x=><option key={x} value={x}>{t(...feedbackLabels[x])}</option>)}</select></label>}
      <div><button disabled={action.busy}>{t('保存反馈','Save feedback')}</button></div><SubmitState action={action}/></form>}
  </article>
}
export function FeedbackPanel({slug}:{slug:string}) {
  const {t,session,caps}=useApp(),[query]=useSearchParams()
  const url='/projects/'+encodeURIComponent(slug)+'/feedback'
  const request=useData<Paged<Feedback>&{canManage:boolean}>(session?.user?url+'?'+query.toString():null),action=useAction()
  if(!session?.user)return <Empty><Link to={'/login?return='+encodeURIComponent('/mods/project/'+slug+'?tab=feedback')}>{t('登录后提交或查看反馈','Sign in to submit or view feedback')}</Link></Empty>
  return <section><h2>{t('问题反馈','Feedback')}</h2>
    {caps?.features.feedback?<form className="panel stack" onSubmit={(e:FormEvent<HTMLFormElement>)=>{
      e.preventDefault();const form=e.currentTarget,data=Object.fromEntries(new FormData(form))
      void action.call(async()=>{await api(url,{method:'POST',data});form.reset();request.reload()})
    }}><label>{t('反馈类型','Feedback type')}<select name="category">{['bug','request','compatibility','other'].map(x=>
      <option value={x} key={x}>{t(...feedbackLabels[x])}</option>)}</select></label>
      <label>{t('描述问题','Describe the issue')}<textarea name="body" required maxLength={4000}/></label>
      <button className="primary" disabled={action.busy}>{t('提交反馈','Send feedback')}</button><SubmitState action={action}/></form>:<p className="notice">{t('反馈提交暂未开放。','Feedback submission is closed.')}</p>}
    <Pending {...request}>{request.data&&<>{request.data.items.length?<div className="stack separated">{request.data.items.map(x=><FeedbackThread key={x.id} item={x}
      canManage={request.data?.canManage??false} onChanged={request.reload}/>)}</div>:<Empty/>}<Pagination data={request.data}/></>}</Pending>
  </section>
}
