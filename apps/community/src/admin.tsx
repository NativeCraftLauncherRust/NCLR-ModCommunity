import { Link,useLocation,useSearchParams } from 'react-router-dom'
import type { FormEvent,ReactNode } from 'react'
import { EllipsisVertical,Search } from 'lucide-react'
import { api,bytes,type Category,type Paged,type Version } from './api'
import { useApp } from './context'
import { DateText,Empty,Head,Pagination,Pending,Rich,SubmitState,useAction,useData } from './ui'
import { Status } from './workspace'

type RecordRow={id:string;[key:string]:unknown}
type Review=Version&{slug:string;projectName:string;internalId:string;username:string;submitter:string}
type Overview={metrics:Record<string,number>;free:number;reserve:number;objectLimit:number;stageLimit:number;worker:string|null;
  backup:string|null;integrity:string|null;features:Record<string,boolean>}
const sections=[
  ['overview','概览','Overview'],['reviews','模组审核','Reviews'],['users','用户','Users'],['projects','项目','Projects'],['versions','版本','Versions'],
  ['reports','举报','Reports'],['collections','合集推荐','Featured collections'],['comments','评论','Comments'],['posts','动态','Activity'],['taxonomy','分类与标签','Taxonomy'],
  ['announcements','公告','Announcements'],['storage','文件存储','Storage'],['jobs','后台任务','Jobs'],['audit','审计','Audit'],['health','健康状态','Health'],
] as const
const reviewSections=['overview','reviews','reports','comments','posts']
const fieldNames:Record<string,[string,string]>={username:['用户名','Username'],displayName:['显示名称','Display name'],roles:['角色','Roles'],
  disabled:['已停用','Disabled'],deletionRequested:['删除申请','Deletion request'],slug:['项目','Project'],status:['状态','Status'],featured:['推荐位置','Feature position'],
  version:['版本','Version'],kind:['类型','Type'],target:['目标','Target'],reason:['原因','Reason'],resolution:['处理结果','Resolution'],body:['内容','Content'],
  hash:['SHA-256','SHA-256'],size:['大小','Size'],referencesCount:['引用数','References'],state:['状态','State'],attempts:['尝试次数','Attempts'],
  error:['错误','Error'],action:['操作','Action'],actor:['操作人','Actor'],data:['记录','Record'],title:['标题','Title'],active:['启用','Active']}
function ConfirmForm({children,onSubmit,label}:{children?:ReactNode;onSubmit:(f:FormData)=>Promise<unknown>;label?:string}) {
  const {t}=useApp(),action=useAction()
  return <form className="stack separated" onSubmit={(e:FormEvent<HTMLFormElement>)=>{e.preventDefault();const data=new FormData(e.currentTarget);void action.call(()=>onSubmit(data))}}>
    {children}<label className="check"><input type="checkbox" required/>{t('确认执行此操作','Confirm this action')}</label>
    <button className="primary" type="submit" disabled={action.busy}>{label??t('应用','Apply')}</button><SubmitState action={action}/></form>
}
function Reason(){const {t}=useApp();return <label>{t('操作原因','Reason')}<textarea name="reason" required minLength={3} maxLength={1000}/></label>}
function RecordActions({children,label}:{children:ReactNode;label:string}) {
  return <details className="record-menu"><summary aria-label={label} title={label}><EllipsisVertical size={17}/></summary>
    <div className="record-menu-pop">{children}</div></details>
}
const primaryKeys:Record<string,string[]>={users:['username','displayName'],projects:['slug','status'],versions:['slug','version'],
  reports:['kind','status'],comments:['username','status'],posts:['kind','username','status'],collections:['title','username','active'],
  jobs:['kind','state','attempts'],audit:['action','actor'],announcements:['title','active'],storage:['hash']}
const secondaryKeys:Record<string,string[]>={users:['roles','disabled','deletionRequested'],projects:['featured'],versions:[],
  reports:['target','reason','resolution'],comments:['body'],posts:['body'],collections:['featured'],
  jobs:['target','error'],audit:['target','data'],announcements:['body'],
  storage:['size','referencesCount']}
const summaryKey:Record<string,string>={users:'displayName',projects:'slug',versions:'slug',collections:'title',announcements:'title',jobs:'kind',storage:'hash'}
function RecordValue({name,value}:{name:string;value:unknown}) {
  if(value===null||value===undefined||value==='')return <span className="dim">—</span>
  if(name==='status')return <Status value={String(value)}/>
  if(name==='size')return <>{bytes(Number(value))}</>
  return <span className={['hash','data','body'].includes(name)?'break':undefined}>{String(value)}</span>
}
function OverviewPage({canAdmin}:{canAdmin:boolean}) {
  const {t}=useApp(),request=useData<Overview>('/admin/overview')
  const metrics:Record<string,[string,string]>={users:['账户','Accounts'],projects:['公开项目','Public projects'],pending:['待审核','Pending review'],reports:['未处理举报','Open reports'],
    objects:['模组文件','Mod files'],media:['媒体文件','Media'],stagingReservations:['暂存预留','Staging reserved']}
  const flags:Record<string,[string,string]>={registration:['注册','Registration'],comments:['评论和回复','Comments and replies'],posts:['用户动态','User activity'],
    feedback:['问题反馈','Feedback'],maintenance:['维护模式','Maintenance mode']}
  return <Pending {...request}>{request.data&&<><div className="metric-grid">{Object.entries(request.data.metrics).map(([key,num])=>
    <div key={key}><span>{t(...(metrics[key]??[key,key]))}</span><strong>{['objects','media','stagingReservations'].includes(key)?bytes(num):num}</strong></div>)}</div>
    <section className="settings-grid"><div className="panel"><h2>{t('服务与存储','Service and storage')}</h2><dl className="info-pairs">
      <div><dt>{t('可用磁盘','Free disk space')}</dt><dd>{bytes(request.data.free)}</dd></div>
      <div><dt>{t('安全预留','Disk reserve')}</dt><dd>{bytes(request.data.reserve)}</dd></div>
      <div><dt>{t('正式文件预算','Published object budget')}</dt><dd>{bytes(request.data.objectLimit)}</dd></div>
      <div><dt>{t('暂存预算','Staging budget')}</dt><dd>{bytes(request.data.stageLimit)}</dd></div>
      <div><dt>{t('执行器心跳','Worker heartbeat')}</dt><dd><DateText value={request.data.worker}/></dd></div>
      <div><dt>{t('最近验证的备份','Last verified backup')}</dt><dd>{request.data.backup?<DateText value={request.data.backup}/>:t('暂无记录','No record')}</dd></div>
      <div><dt>{t('存储完整性检查','Storage integrity')}</dt><dd><code>{request.data.integrity??t('暂无记录','No record')}</code></dd></div></dl></div>
      <div className="panel"><h2>{t('功能开关','Feature switches')}</h2>
        {Object.entries(request.data.features).map(([key,enabled])=><details key={key} className="separated">
          <summary>{t(...(flags[key]??[key,key]))} · {enabled?t('已开启','On'):t('已关闭','Off')}</summary>
          {canAdmin&&<ConfirmForm label={enabled?t('关闭','Disable'):t('开启','Enable')} onSubmit={async()=>{
            await api('/admin/features',{method:'PATCH',data:{key,enabled:!enabled,confirm:true}});request.reload()
          }}/>}</details>)}</div></section></>}</Pending>
}
function Reviews() {
  const {t}=useApp(),[query,setQuery]=useSearchParams(),status=query.get('status')??'pending',request=useData<Paged<Review>>('/admin/reviews?'+query.toString())
  const q=query.get('q')??''
  const change=(name:string,value:string)=>{const next=new URLSearchParams(query);if(value)next.set(name,value);else next.delete(name);next.delete('page');setQuery(next)}
  return <><div className="admin-search"><label className="admin-search-input"><Search size={17} aria-hidden/>
    <input key={q} type="search" defaultValue={q} aria-label={t('搜索项目、版本或投稿者','Search project, version or submitter')}
      placeholder={t('项目、版本、模组 ID 或用户名','Project, version, mod ID or username')}
      onBlur={e=>{if(e.currentTarget.value.trim()!==q)change('q',e.currentTarget.value.trim())}}
      onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();change('q',e.currentTarget.value.trim())}}}/></label>
    <select aria-label={t('审核状态','Review status')} value={status} onChange={e=>change('status',e.currentTarget.value)}>
    {['pending','published','changes','rejected','revoked','archived'].map(key=><option key={key} value={key}>{({pending:t('待审核','Pending'),published:t('已发布','Published'),
      changes:t('需补充','Changes requested'),rejected:t('已拒绝','Rejected'),revoked:t('已撤销','Revoked'),archived:t('已归档','Archived')} as Record<string,string>)[key]}</option>)}</select>
    {q&&<button type="button" onClick={()=>change('q','')}>{t('清除搜索','Clear search')}</button>}</div>
    <Pending {...request}>{request.data&&<>{request.data.items.length?<div className="stack">{request.data.items.map(x=><article className="panel review-row" key={x.id}>
      <div className="section-heading"><h2>{x.projectName} <code>{x.version}</code></h2><Status value={x.status}/></div>
      <div className="metadata"><code>{x.internalId}</code><Link to={'/user/'+x.username}>@{x.username}</Link><span>{t('投稿者','Submitter')} @{x.submitter}</span>
        <span>Horizon {x.api}</span><span>{x.platforms.join(', ')}</span><span>{bytes(x.file.size)}</span></div>
      <p className="review-hash">{t('文件哈希','File hash')} <code>{x.file.sha256}</code></p><Rich text={x.changelog}/>{x.note&&<p>{x.note}</p>}
      <details><summary>{t('通过静态检查的元数据','Static validation metadata')}</summary><pre>{JSON.stringify(x.manifest,null,2)}</pre></details>
      {x.status==='pending'&&<details className="review-actions"><summary>{t('审核操作','Review actions')}</summary><ConfirmForm label={t('提交审核结果','Submit review')} onSubmit={async data=>{
        await api('/admin/reviews/'+x.id,{method:'POST',data:{decision:data.get('decision'),note:data.get('reason'),confirm:true}});request.reload()
      }}><label>{t('审核决定','Decision')}<select name="decision"><option value="approve">{t('通过','Approve')}</option>
        <option value="reject">{t('拒绝','Reject')}</option><option value="changes">{t('要求补充','Request changes')}</option></select></label><Reason/></ConfirmForm></details>}
    </article>)}</div>:<Empty>{t('这个队列暂无投稿','No submissions in this queue')}</Empty>}<Pagination data={request.data}/></>}</Pending></>
}
function Taxonomy() {
  const {t,lang}=useApp(),req=useData<{items:Category[];tags:{id:string;label:string}[]}>('/categories')
  return <section className="settings-grid"><div className="panel"><Pending {...req}>{req.data&&<>
    <h2>{t('分类','Categories')}</h2><ul className="plain-list">{req.data.items.map(c=><li key={c.id}><code>{c.id}</code>{lang==='zh'?c.nameZh:c.name}</li>)}</ul>
    <h2>{t('标签','Tags')}</h2><ul className="plain-list">{req.data.tags.map(c=><li key={c.id}><code>{c.id}</code>{c.label}</li>)}</ul></>}</Pending></div>
    <div className="panel"><h2>{t('新增或编辑','Add or edit')}</h2><ConfirmForm onSubmit={async f=>{
      await api('/admin/taxonomy/'+f.get('kind')+'/'+encodeURIComponent(String(f.get('id'))),{method:'PUT',data:{name:f.get('name'),nameZh:f.get('nameZh')||undefined,confirm:true}})
      req.reload()
    }}><label>{t('类型','Type')}<select name="kind"><option value="categories">{t('分类','Category')}</option><option value="tags">{t('标签','Tag')}</option></select></label>
      <label>ID<input name="id" required/></label><label>{t('英文名称','English name')}<input name="name" required maxLength={80}/></label>
      <label>{t('中文名称','Chinese name')}<input name="nameZh" maxLength={80}/></label></ConfirmForm></div></section>
}
type StatusOption={values:[string,string,string][];all:[string,string]}
const allStatuses:[string,string]=['全部状态','All statuses']
const statusOptions:Record<string,StatusOption>={users:{values:[['active','启用中','Active'],['disabled','已停用','Disabled']],all:['全部账户','All accounts']},
  projects:{values:[['published','已发布','Published'],['unlisted','未公开','Unlisted'],['archived','已归档','Archived'],['revoked','已撤销','Revoked']],all:allStatuses},
  versions:{values:[['pending','待审核','Pending'],['published','已发布','Published'],['changes','需补充','Changes'],['rejected','已拒绝','Rejected'],['revoked','已撤销','Revoked'],['archived','已归档','Archived']],all:allStatuses},
  reports:{values:[['open','待处理','Open'],['resolved','已处理','Resolved'],['dismissed','已驳回','Dismissed']],all:allStatuses},
  comments:{values:[['visible','公开','Visible'],['hidden','已隐藏','Hidden']],all:allStatuses},
  posts:{values:[['visible','公开','Visible'],['hidden','已隐藏','Hidden']],all:allStatuses},
  jobs:{values:[['queued','排队中','Queued'],['running','执行中','Running'],['done','已完成','Done'],['failed','失败','Failed']],all:allStatuses},
  announcements:{values:[['active','已启用','Active'],['inactive','未启用','Inactive']],all:allStatuses},
  collections:{values:[['active','公开','Public'],['inactive','私有','Private']],all:allStatuses}}
const searchHints:Record<string,[string,string]>={users:['搜索用户名或显示名称','Search username or display name'],
  projects:['搜索项目名称、slug 或模组 ID','Search project name, slug or mod ID'],versions:['搜索项目、slug 或版本号','Search project, slug or version'],
  reports:['搜索对象、原因或举报人','Search target, reason or reporter'],comments:['搜索内容或作者','Search content or author'],
  posts:['搜索内容或作者','Search content or author'],jobs:['搜索类型、对象或错误','Search kind, target or error'],
  audit:['搜索操作、操作人或记录','Search action, actor or record'],announcements:['搜索标题或内容','Search title or message'],
  storage:['搜索 SHA-256','Search SHA-256'],collections:['搜索合集名称或创建者','Search collection name or creator']}
function AdminSearch({section}:{section:string}) {
  const {t}=useApp(),[query,setQuery]=useSearchParams(),q=query.get('q')??'',status=query.get('status')??''
  const options=statusOptions[section]
  const change=(name:string,value:string)=>{const next=new URLSearchParams(query);if(value)next.set(name,value);else next.delete(name);next.delete('page');setQuery(next)}
  const hint=searchHints[section]??['搜索','Search']
  return <div className="admin-search"><label className="admin-search-input"><Search size={17} aria-hidden/>
    <input key={q} type="search" defaultValue={q} placeholder={t(...hint)} aria-label={t(...hint)}
      onBlur={e=>{if(e.currentTarget.value.trim()!==q)change('q',e.currentTarget.value.trim())}}
      onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();change('q',e.currentTarget.value.trim())}}}/></label>
    {options&&<select aria-label={t('状态筛选','Filter by status')} value={status} onChange={e=>change('status',e.currentTarget.value)}>
      <option value="">{t(...options.all)}</option>
      {options.values.map(([value,zh,en])=><option key={value} value={value}>{t(zh,en)}</option>)}</select>}
    {(q||status)&&<button type="button" onClick={()=>setQuery({})}>{t('清除','Clear')}</button>}</div>
}
function DataPage({section,superadmin}:{section:string;superadmin:boolean}) {
  const {t}=useApp(),[query]=useSearchParams(),request=useData<Paged<RecordRow>>('/admin/'+section+'?'+query.toString())
  const actions=(x:RecordRow)=>{
    const patch=async(data:object)=>{await api('/admin/'+section+'/'+x.id,{method:'PATCH',data:{...data,confirm:true}});request.reload()}
    if(section==='users'&&superadmin)return <ConfirmForm onSubmit={f=>patch({roles:f.getAll('roles'),disabled:f.has('disabled'),reason:f.get('reason')})}>
      <fieldset><legend>{t('角色','Roles')}</legend>{[['creator','创作者','Creator'],['reviewer','审核员','Reviewer'],['admin','管理员','Administrator']].map(([r,zh,en])=>
        <label className="check" key={r}><input type="checkbox" name="roles" value={r} defaultChecked={String(x.roles??'').split(',').includes(r)}/>{t(zh,en)}</label>)}</fieldset>
      <label className="check"><input type="checkbox" name="disabled" defaultChecked={!!x.disabled}/>{t('停用账号','Disable account')}</label><Reason/></ConfirmForm>
    if(section==='collections')return <ConfirmForm onSubmit={f=>patch({featured:f.get('featured')===''?null:Number(f.get('featured')),reason:f.get('reason')})}>
      <label>{t('首页推荐位置，留空移除','Featured position, blank to remove')}<input name="featured" type="number" min="0" max="1000" defaultValue={String(x.featured??'')}/></label><Reason/></ConfirmForm>
    if(section==='projects')return <ConfirmForm onSubmit={f=>patch({status:f.get('status')||undefined,featured:f.get('featured')===''?null:Number(f.get('featured')),reason:f.get('reason')})}>
      <label>{t('公开状态','Visibility')}<select name="status"><option value="">{t('保持当前状态','Keep current status')}</option>
        <option value="published">{t('公开','Published')}</option><option value="unlisted">{t('不公开','Unlisted')}</option>
        <option value="archived">{t('归档','Archive')}</option><option value="revoked">{t('撤销项目','Revoke project')}</option></select></label>
      <label>{t('首页推荐位置，留空移除','Featured position, blank to remove')}<input name="featured" type="number" min="0" max="1000" defaultValue={String(x.featured??'')}/></label><Reason/></ConfirmForm>
    if(section==='versions'&&['published','archived'].includes(String(x.status)))return <ConfirmForm label={t('撤销版本','Revoke version')} onSubmit={async f=>{
      await api('/admin/versions/'+x.id+'/revoke',{method:'POST',data:{reason:f.get('reason'),confirm:true}});request.reload()
    }}><Reason/></ConfirmForm>
    if(['reports','posts','comments'].includes(section))return <ConfirmForm onSubmit={f=>patch({status:f.get('status'),reason:f.get('reason')})}>
      <label>{t('处理状态','Moderation status')}<select name="status">{(section==='reports'?[['resolved','处理完成','Resolved'],['dismissed','驳回','Dismissed']]:
        [['hidden','隐藏','Hidden'],['visible','公开','Visible']]).map(([k,zh,en])=><option key={k} value={k}>{t(zh,en)}</option>)}</select></label><Reason/></ConfirmForm>
    if(section==='jobs'&&x.state==='failed')return <ConfirmForm label={t('重试任务','Retry job')} onSubmit={async()=>{
      await api('/admin/jobs/'+x.id+'/retry',{method:'POST',data:{confirm:true}});request.reload()
    }}/>
    if(section==='announcements')return <Announcement item={x} reload={request.reload}/>
  }
  return <>
    <AdminSearch section={section}/>
    {section==='jobs'&&<details className="panel section-action"><summary>{t('创建任务','Queue a job')}</summary><ConfirmForm onSubmit={async f=>{
      await api('/admin/jobs',{method:'POST',data:{kind:f.get('kind'),confirm:true}});request.reload()
    }}><label>{t('任务','Job')}<select name="kind"><option value="integrity">{t('文件一致性检查','Storage integrity')}</option>
      <option value="registry">{t('生成签名索引','Generate signed index')}</option></select></label></ConfirmForm></details>}
    {section==='announcements'&&<details className="panel section-action"><summary>{t('新增公告','New announcement')}</summary><Announcement reload={request.reload}/></details>}
    <Pending {...request}>{request.data&&<>{request.data.items.length?<div className="admin-record-list">{request.data.items.map(x=><article className="admin-record" key={x.id}>
      <div className="admin-record-main">
        <div className="admin-record-title"><strong>{String(x[summaryKey[section]??primaryKeys[section][0]]??x.id)}</strong>
          {primaryKeys[section].filter(key=>key!==summaryKey[section]).map(key=><div className="admin-record-meta" key={key}>
            <span>{t(...(fieldNames[key]??[key,key]))}</span><RecordValue name={key} value={x[key]}/></div>)}</div>
        <div className="admin-record-details">{secondaryKeys[section].map(key=><div key={key}>
          <span>{t(...(fieldNames[key]??[key,key]))}</span><RecordValue name={key} value={x[key]}/></div>)}</div>
      </div>
      {actions(x)&&<RecordActions label={t('更多操作','More actions')}>{actions(x)}</RecordActions>}
    </article>)}</div>:<Empty/>}<Pagination data={request.data}/></>}</Pending>
  </>
}
function Announcement({item,reload}:{item?:RecordRow;reload:()=>void}) {
  const {t}=useApp()
  return <ConfirmForm label={t('保存公告','Save announcement')} onSubmit={async f=>{
    await api('/admin/announcements/'+(item?.id??'new'),{method:'PUT',data:{title:f.get('title'),body:f.get('body'),active:f.has('active'),notify:f.has('notify'),confirm:true}});reload()
  }}><label>{t('标题','Title')}<input name="title" defaultValue={String(item?.title??'')} required maxLength={100}/></label>
    <label>{t('内容','Message')}<textarea name="body" defaultValue={String(item?.body??'')} required maxLength={8000}/></label>
    <label className="check"><input name="active" type="checkbox" defaultChecked={!!item?.active}/>{t('在首页显示','Show on home')}</label><label className="check"><input name="notify" type="checkbox"/>{t('发送一次站内通知','Send an inbox notice once')}</label></ConfirmForm>
}
function Health() {
  const {t}=useApp(),request=useData<{node:string;uptime:number;memory:number;database:unknown;migrations:unknown[]}>('/admin/health')
  return <Pending {...request}>{request.data&&<div className="panel"><dl className="info-pairs">
    <div><dt>Node.js</dt><dd>{request.data.node}</dd></div><div><dt>{t('已运行','Uptime')}</dt><dd>{Math.floor(request.data.uptime)} s</dd></div>
    <div><dt>{t('常驻内存','RSS memory')}</dt><dd>{bytes(request.data.memory)}</dd></div>
    <div><dt>{t('数据库','Database')}</dt><dd><code>{JSON.stringify(request.data.database)}</code></dd></div></dl>
    <details><summary>{t('已执行迁移','Applied migrations')}</summary><pre>{JSON.stringify(request.data.migrations,null,2)}</pre></details></div>}</Pending>
}
export function Admin() {
  const {t,session}=useApp(),loc=useLocation(),section=loc.pathname.split('/').filter(Boolean)[1]??'overview'
  const superadmin=session?.user?.roles.includes('superadmin')??false
  const canAdmin=superadmin||!!session?.user?.roles.includes('admin')
  const tabs=sections.filter(([key])=>canAdmin||reviewSections.includes(key))
  if(!tabs.some(([key])=>key===section))return <><Head title={t('访问受限','Access restricted')}/><Empty/></>
  return <><Head title={t('管理后台','Administration')}/><nav className="tab-strip admin-tabs" aria-label={t('管理模块','Administration sections')}>
    {tabs.map(([key,zh,en])=><Link aria-current={key===section?'page':undefined} key={key} to={'/admin/'+(key==='overview'?'':key)}>{t(zh,en)}</Link>)}</nav>
    {section==='overview'?<OverviewPage canAdmin={canAdmin}/>:section==='reviews'?<Reviews/>:section==='health'?<Health/>:section==='taxonomy'?<Taxonomy/>:
      <DataPage key={section} section={section} superadmin={superadmin}/>}</>
}
