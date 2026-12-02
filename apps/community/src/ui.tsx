import { lazy,Suspense,useEffect,useState,useCallback,type ReactNode,type FormEvent } from 'react'
import { Link,Navigate,useLocation,useSearchParams } from 'react-router-dom'
import { Box,AlertCircle,Search,ArrowDownToLine,Bookmark,ChevronLeft,ChevronRight } from 'lucide-react'
import { api, RequestError,fileImage,type Project,type Paged } from './api'
import { useApp } from './context'

export function useData<T>(url:string|null) {
  const [state,setState]=useState<{key:string|null;data?:T;error?:Error}>({key:null})
  const [revision,setRevision]=useState(0)
  const reload=useCallback(()=>setRevision(n=>n+1),[])
  useEffect(()=>{
    if(!url)return
    const ctrl=new AbortController()
    api<T>(url,{signal:ctrl.signal}).then(data=>{if(!ctrl.signal.aborted)setState({key:url,data})})
      .catch(error=>{if(!ctrl.signal.aborted)setState({key:url,error})})
    return ()=>ctrl.abort()
  },[url,revision])
  return {...(state.key===url?state:{}),reload,loading:!!url&&state.key!==url}
}
export function useAction() {
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState<Error>()
  const [done,setDone]=useState(false)
  const call=async<T,>(work:()=>Promise<T>)=>{
    setBusy(true);setError(undefined);setDone(false)
    try {const result=await work();setDone(true);return result}
    catch(e){setError(e instanceof Error?e:new Error(String(e)));return undefined}
    finally{setBusy(false)}
  }
  return {call,busy,error,done}
}
export function Notice({error,retry}:{error:Error;retry?:()=>void}) {
  const {t}=useApp()
  const status=error instanceof RequestError?error.status:0
  const code=error instanceof RequestError?error.code:''
  const messages:Record<string,[string,string]>={
    invalid_credentials:['用户名或密码错误。','Username or password is incorrect.'],
    username_taken:['这个用户名已被使用。','This username is already taken.'],
    invalid_input:['请检查表单中的输入。','Check the form fields.'],
    upload_not_ready:['请等待文件检查完成。','Wait for the package check.'],
    upload_too_large:['文件超过上传限制。','The file exceeds the upload limit.'],
    feature_disabled:['此功能暂未开放。','This feature is currently closed.'],
    rate_limited:['请求过于频繁，请稍后重试。','Too many requests. Try again later.'],
    login_required:['请先登录。','Sign in to continue.'],
    duplicate_version:['这个版本已经存在。','This version already exists.'],
    csrf_failed:['会话已变化，请刷新。','The session changed. Refresh the page.'],
    project_conflict:['模组 ID 或网址标识已被使用。','The mod ID or slug is already in use.'],
    oauth_unavailable:['尚未配置 GitHub 登录。','GitHub sign-in is unavailable.'],
    maintenance:['社区正在维护。','The community is in maintenance mode.'],
  }
  const matched=messages[code]
  return <div className="notice error" role="alert"><AlertCircle size={18}/><div><strong>{status===404?t('找不到内容','Content unavailable'):
    status===403?t('访问受限','Access restricted'):t('操作未完成','Action could not be completed')}</strong>
    <p>{matched?t(...matched):error.message}</p>
    {error instanceof RequestError&&error.requestId&&status>=500&&<small>{t('请求 ID','Request ID')} {error.requestId}</small>}
    {retry&&<button type="button" className="text-button" onClick={retry}>{t('重试','Retry')}</button>}</div></div>
}
export function Loading(){const {t}=useApp();return <div className="skeleton" role="status" aria-label={t('正在加载','Loading')}><i/><i/><i/></div>}
export function Empty({children}:{children?:ReactNode}){const {t}=useApp();return <div className="empty"><Box size={23}/><p>{children??t('暂无内容','Nothing here yet')}</p></div>}
export function Pending({data,error,loading,reload,children}:{data?:unknown;error?:Error;loading?:boolean;reload?:()=>void;children:ReactNode}) {
  if(error)return <Notice error={error} retry={reload}/>
  if(loading||data===undefined)return <Loading/>
  return children
}
export function Head({title,description,action}:{title:string;description?:string;action?:ReactNode}) {
  return <header className="page-title"><div><h1>{title}</h1>{description&&<p>{description}</p>}</div>{action}</header>
}
export function AuthGate({role,children}:{role?:string;children:ReactNode}) {
  const {session,t}=useApp(),loc=useLocation()
  if(!session)return <Loading/>
  if(!session.user)return <Navigate to={'/login?return='+encodeURIComponent('/mods'+loc.pathname+loc.search)} replace/>
  const roles=session.user.roles
  if(role&&!roles.includes(role)&&!roles.includes('superadmin')&&!(role!=='superadmin'&&roles.includes('admin')))
    return <><Head title={t('访问受限','Access restricted')}/><Empty>{t('此页面需要管理权限。','This page requires management permissions.')}</Empty></>
  return children
}
export function SearchBox({compact=false,initial='',onSearch}:{compact?:boolean;initial?:string;onSearch:(value:string)=>void}) {
  const {t}=useApp(),[value,setValue]=useState(initial)
  const submit=(e:FormEvent)=>{e.preventDefault();onSearch(value.trim())}
  return <form className={'searchbox'+(compact?' compact':'')} onSubmit={submit} role="search">
    <Search size={19} aria-hidden/><input type="search" aria-label={t('搜索模组','Search mods')} placeholder={t('搜索模组、作者或模组 ID','Search mods, authors or mod IDs')}
      value={value} onChange={e=>setValue(e.currentTarget.value)}/><button type="submit">{t('搜索','Search')}</button></form>
}
export function ModIcon({hash,name}:{hash:string|null;name:string}) {
  return <div className="mod-icon">{hash?<img src={fileImage(hash)} alt="" loading="lazy" width={62} height={62}/>:<span aria-hidden>{name.trim().slice(0,1).toLocaleUpperCase()}</span>}</div>
}
export function DateText({value}:{value:string|null}) {
  const {lang}=useApp()
  if(!value)return null
  const date=new Date(value)
  return Number.isNaN(+date)?null:<time dateTime={value}>{new Intl.DateTimeFormat(lang==='en'?'en':'zh-CN',{dateStyle:'medium'}).format(date)}</time>
}
export function ModList({items,grid=false}:{items:Project[];grid?:boolean}) {
  const {t,lang}=useApp()
  const count=new Intl.NumberFormat(lang==='zh'?'zh-CN':'en')
  if(!items.length)return <Empty>{t('没有符合条件的模组','No matching mods')}</Empty>
  return <ul className={grid?'mod-list grid':'mod-list'}>
    {items.map(p=><li key={p.id} className="mod-row"><ModIcon hash={p.icon} name={p.name}/>
      <div className="mod-copy"><div className="mod-heading"><Link to={'/project/'+p.slug}>{p.name}</Link>
        <span>{p.username&&<Link to={'/user/'+p.username}>{p.titleAuthor||p.username}</Link>}</span></div>
        <p>{p.summary}</p><div className="metadata">{p.api&&<code>Horizon {p.api}</code>}{p.platforms?.length>0&&<span>{p.platforms.join(' · ')}</span>}
          <DateText value={p.updatedAt}/></div></div>
      <div className="mod-stats"><span title={t('完整传输','Completed transfers')}><ArrowDownToLine size={15}/>{count.format(p.transfers)}</span>
        <span title={t('收藏','Favorites')}><Bookmark size={15}/>{count.format(p.favorites)}</span></div></li>)}</ul>
}
export function Pagination({data}:{data:Paged<unknown>}) {
  const {t}=useApp(),[query,setQuery]=useSearchParams()
  if(data.page===1&&!data.hasMore)return null
  const set=(n:number)=>{const next=new URLSearchParams(query);next.set('page',String(n));setQuery(next);window.scrollTo({top:0})}
  return <nav className="pagination" aria-label={t('分页','Pagination')}>
    <button disabled={data.page<2} onClick={()=>set(data.page-1)}><ChevronLeft size={16}/>{t('上一页','Previous')}</button>
    <span>{data.page}</span><button disabled={!data.hasMore} onClick={()=>set(data.page+1)}>{t('下一页','Next')}<ChevronRight size={16}/></button>
  </nav>
}
const MarkdownText=lazy(()=>import('./markdown'))
export function Rich({text}:{text:string}) {
  return <Suspense fallback={<div className="markdown">{text}</div>}><MarkdownText text={text}/></Suspense>
}
export function SubmitState({action}:{action:ReturnType<typeof useAction>}) {
  const {t}=useApp()
  return <>{action.error&&<Notice error={action.error}/>}
    {action.done&&<p className="success" role="status">{t('已保存','Saved')}</p>}</>
}
