import { useEffect,useRef,useState,type FormEvent } from 'react'
import { Link,useNavigate,useParams,useSearchParams } from 'react-router-dom'
import { CloudUpload,FileCheck,Plus,Package } from 'lucide-react'
import { api,bytes,csrfToken,fileImage,type Category,type Paged,type Project,type Version } from './api'
import { useApp } from './context'
import { DateText,Empty,Head,ModIcon,Notice,Pagination,Pending,SubmitState,useAction,useData } from './ui'
import { platforms } from './catalog'
import { FeedbackPanel } from './social'

const stages:Record<string,[string,string]>={
  draft:['草稿','Draft'],pending:['待审核','In review'],changes:['需补充','Changes requested'],rejected:['未通过','Rejected'],
  published:['已发布','Published'],unlisted:['不公开','Unlisted'],archived:['已归档','Archived'],revoked:['已撤销','Revoked'],
  ready:['自动检查通过','Static checks passed'],received:['自动检查中','Running static checks'],failed:['检查未通过','Check failed'],
  receiving:['接收中','Receiving'],cancelled:['已取消','Cancelled'],consumed:['已提交','Submitted'],
}
export function Status({value}:{value:string}) {const {t}=useApp();return <span className={'state state-'+value}>{t(...(stages[value]??[value,value]))}</span>}
type Asset={id:string;name:string;size:number;sha256:string;status:string;error:string|null;icon:string|null;
  metadata:{internalId:string;name:string;version:string;description:string;authors:string[];license:string;apiVersion:string;
    wasm?:{side:string}|null;dependencies:{internalId:string;version:string}[]}|null}
type WorkspaceProject={project:Project;versions:Version[];members:{username:string;displayName:string}[];
  analytics:{day:string;versionId:string;requests:number;transfers:number;views:number}[];
  favoriteHistory:{day:string;added:number;removed:number}[];
  reviews:{versionId:string;decision:string;note:string;createdAt:string}[]}
export function Workspace() {
  const {t}=useApp(),[query]=useSearchParams(),request=useData<Paged<Project>>('/workspace/projects?'+query.toString())
  const overview=useData<{metrics:{published:number;transfers:number;favorites:number;pending:number};
    feedback:{id:string;name:string;slug:string;body:string;createdAt:string}[]}>('/workspace/overview')
  const names={published:t('已发布项目','Published projects'),transfers:t('完整传输','Completed transfers'),favorites:t('总收藏','Favorites'),pending:t('待审核投稿','Pending reviews')}
  return <><Head title={t('创作者中心','Creator workspace')} action={<Link className="button primary" to="/dashboard/projects/new"><Plus size={17}/>{t('发布模组','Publish a mod')}</Link>}/>
    <Pending {...overview}>{overview.data&&<>
      <div className="metric-grid">{Object.entries(overview.data.metrics).map(([key,value])=><div key={key}><span>{names[key as keyof typeof names]}</span><strong>{value}</strong></div>)}</div>
      {overview.data.feedback.length>0&&<section><h2>{t('最近反馈','Recent feedback')}</h2><ul className="plain-list">{overview.data.feedback.map(x=>
        <li key={x.id}><Link to={'/project/'+x.slug+'?tab=feedback'}>{x.name}</Link><span>{x.body}</span><DateText value={x.createdAt}/></li>)}</ul></section>}
    </>}</Pending>
    <Pending {...request}>{request.data&&<>
      <section className="section-heading"><h2>{t('我的项目','My projects')}</h2></section>
      {request.data.items.length?<ul className="plain-list">{request.data.items.map(x=><li key={x.id} className="workspace-row"><ModIcon hash={x.icon} name={x.name}/>
        <div><Link to={'/dashboard/projects/'+x.slug}>{x.name}</Link><div className="metadata"><Status value={x.status}/><span>{t('完整传输','Completed transfers')} {x.transfers}</span>
          <span>{t('收藏','Favorites')} {x.favorites}</span><DateText value={x.updatedAt}/></div><p>{x.summary}</p></div>
        <Link className="button" to={'/dashboard/projects/'+x.slug}>{t('管理','Manage')}</Link></li>)}</ul>:<Empty>{t('暂无项目，上传 .hmod 即可开始投稿。','Upload an .hmod file to create your first project.')}</Empty>}
      <Pagination data={request.data}/></>}</Pending>
  </>
}
const split=(value:FormDataEntryValue|null)=>String(value??'').split(',').map(x=>x.trim()).filter(Boolean)
function MetaFields({project,asset}:{project?:Project;asset?:Asset}) {
  const {t,lang}=useApp(),categories=useData<{items:Category[]}>('/categories')
  const meta=asset?.metadata
  const description=meta?.description??''
  return <>
    <div className="form-grid">
      <label>{t('模组名称','Mod name')}<input name="name" required maxLength={120} defaultValue={project?.name??meta?.name}/></label>
      <label>{t('网址标识','URL slug')}<input name="slug" required pattern="[a-z0-9][a-z0-9\-]{1,62}[a-z0-9]" maxLength={64}
        defaultValue={project?.slug??(meta?.internalId??'').replaceAll('_','-')}/></label>
      <label>{t('分类','Category')}<select name="category" required defaultValue={project?.category??''}><option value="">{t('选择分类','Select category')}</option>
        {categories.data?.items.map(x=><option key={x.id} value={x.id}>{lang==='zh'?x.nameZh:x.name}</option>)}</select></label>
      <label>{t('许可证','License')}<input name="license" required maxLength={200} defaultValue={project?.license??meta?.license}/></label>
    </div>
    <label>{t('一句话简介','Summary')}<input name="summary" required maxLength={240} defaultValue={project?.summary??description.replace(/\s+/g,' ').slice(0,160)}/></label>
    <label>{t('详细介绍（Markdown）','Description (Markdown)')}<textarea name="description" maxLength={24000} defaultValue={project?.description??description}/></label>
    <details><summary>{t('高级项目字段','Advanced project fields')}</summary><div className="stack separated">
      <label>{t('标签，以逗号分隔','Tags, comma separated')}<input name="tags" defaultValue={project?.tags.join(', ')}/></label>
      <label>{t('源码链接（选填）','Source URL (optional)')}<input name="sourceUrl" type="url" defaultValue={project?.sourceUrl??''}/></label>
      <label>{t('外部反馈链接（选填）','Issue tracker URL (optional)')}<input name="issuesUrl" type="url" defaultValue={project?.issuesUrl??''}/></label>
      <label>{t('项目图标','Project icon')}<input type="file" name="icon" accept="image/jpeg,image/png,image/webp"/></label>
      {(project?.icon||asset?.icon)&&<img className="thumbnail" src={fileImage(project?.icon??asset?.icon)} alt={t('项目图标','Project icon')}/>}
      {project?.icon&&<label className="check"><input name="removeIcon" type="checkbox"/>{t('移除当前图标','Remove current icon')}</label>}
      <label>{t('截图，可多选','Screenshots, multiple allowed')}<input type="file" name="screenshots" multiple accept="image/jpeg,image/png,image/webp"/></label>
      {!!project?.screenshots.length&&<><div className="thumb-row">{project.screenshots.map(hash=><img key={hash} className="thumbnail" src={fileImage(hash)} alt=""/>)}</div>
        <label className="check"><input name="clearScreenshots" type="checkbox"/>{t('移除当前截图','Remove current screenshots')}</label></>}
    </div></details>
  </>
}
async function projectFields(form:FormData,project?:Project,asset?:Asset) {
  let icon=form.has('removeIcon')?null:project?.icon??asset?.icon??null
  const image=form.get('icon')
  if(image instanceof File&&image.size)icon=(await api<{hash:string}>('/media',{method:'POST',raw:image})).hash
  const screenshots=form.has('clearScreenshots')?[]:[...(project?.screenshots??[])]
  for(const file of form.getAll('screenshots'))if(file instanceof File&&file.size) {
    if(screenshots.length>=8)throw new Error('The screenshot limit is eight.')
    screenshots.push((await api<{hash:string}>('/media',{method:'POST',raw:file})).hash)
  }
  return {slug:form.get('slug'),name:form.get('name'),category:form.get('category'),license:form.get('license'),summary:form.get('summary'),
    description:form.get('description'),tags:split(form.get('tags')),sourceUrl:form.get('sourceUrl')||null,issuesUrl:form.get('issuesUrl')||null,icon,screenshots}
}
export function Publish() {
  const {t,caps,session}=useApp(),{slug}=useParams(),nav=useNavigate()
  const [file,setFile]=useState<File>(),[progress,setProgress]=useState<{sent:number;rate:number;eta:number}>(),[asset,setAsset]=useState<Asset>(),
    [error,setError]=useState<Error>(),[uploading,setUploading]=useState(false),[sent,setSent]=useState<{id:string;versionId?:string;published?:boolean}>()
  const xhr=useRef<XMLHttpRequest|null>(null),idem=useRef(''),generation=useRef(0),action=useAction()
  const input=useRef<HTMLInputElement>(null)
  const workspace=useData<WorkspaceProject>(slug?'/workspace/projects/'+encodeURIComponent(slug):null)
  const admin=!!session?.user?.roles.includes('admin')
  useEffect(()=>()=>xhr.current?.abort(),[])
  useEffect(()=>{
    if(!asset||!['received','receiving'].includes(asset.status))return
    const ctrl=new AbortController()
    const timer=setTimeout(()=>{void api<Asset>('/uploads/'+asset.id,{signal:ctrl.signal}).then(x=>{if(!ctrl.signal.aborted)setAsset(x)})
      .catch(e=>{if(!ctrl.signal.aborted)setError(e)})},750)
    return ()=>{clearTimeout(timer);ctrl.abort()}
  },[asset])
  const transfer=(picked:File,key:string)=>{
    if(!picked.name.toLowerCase().endsWith('.hmod')){setError(new Error(t('请选择 .hmod 文件。','Select an .hmod file.')));return}
    if(caps?.maxUploadBytes&&picked.size>caps.maxUploadBytes){setError(new Error(t('文件超过上传限制。','The file exceeds the upload limit.')));return}
    const request=new XMLHttpRequest(),epoch=++generation.current
    xhr.current?.abort();xhr.current=request
    setAsset(undefined);setError(undefined);setUploading(true);setProgress({sent:0,rate:0,eta:0})
    request.open('POST','/api/v1/uploads')
    request.timeout=180000
    request.setRequestHeader('X-File-Name',encodeURIComponent(picked.name))
    request.setRequestHeader('Idempotency-Key',key)
    request.setRequestHeader('Content-Type','application/octet-stream')
    const csrf=csrfToken()
    if(csrf)request.setRequestHeader('X-CSRF-Token',csrf)
    const started=performance.now()
    request.upload.onprogress=e=>{
      if(generation.current!==epoch)return
      const rate=e.loaded/Math.max(.15,(performance.now()-started)/1000)
      setProgress({sent:e.loaded,rate,eta:Math.max(0,Math.ceil((picked.size-e.loaded)/rate))})
    }
    request.onload=()=>{
      if(generation.current!==epoch)return
      let result:Asset | {error?:{message:string}}
      try {result=JSON.parse(request.responseText)} catch {setError(new Error(t('服务器响应无效。','The server response is invalid.')));setUploading(false);return}
      setUploading(false)
      if(request.status<200||request.status>=300)setError(new Error(typeof result.error==='object'?result.error?.message:t('上传失败。','Upload failed.')))
      else setAsset(result as Asset)
    }
    request.onerror=request.ontimeout=()=>{if(generation.current===epoch){setUploading(false);setError(new Error(t('传输中断，可以重试。','Transfer interrupted. You can retry.')))}}
    request.onabort=()=>{if(generation.current===epoch)setUploading(false)}
    request.send(picked)
  }
  const cancel=()=>{
    generation.current++
    xhr.current?.abort()
    if(asset)void api('/uploads/'+asset.id,{method:'DELETE'}).catch(setError)
    setAsset(undefined);setUploading(false);setProgress(undefined)
  }
  const choose=(picked:File|undefined)=>{
    if(!picked)return
    cancel()
    setFile(picked)
    idem.current=crypto.randomUUID()
    transfer(picked,idem.current)
  }
  const submit=(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault();if(asset?.status!=='ready')return
    const form=new FormData(e.currentTarget,e.nativeEvent instanceof SubmitEvent ? e.nativeEvent.submitter : null)
    void action.call(async()=>{
      const version={uploadId:asset.id,changelog:form.get('changelog'),channel:form.get('channel'),platforms:form.getAll('platform'),
        gameVersions:split(form.get('gameVersions')),nclrVersions:split(form.get('nclrVersions'))}
      const draft=!slug&&form.get('intent')==='draft'
      const result=slug?await api<{id:string;published?:boolean}>('/workspace/projects/'+encodeURIComponent(slug)+'/versions',{method:'POST',data:version}):
        await api<{id:string;versionId:string;published?:boolean}>('/workspace/projects'+(draft?'/draft':''),{method:'POST',data:{project:await projectFields(form,undefined,asset),version}})
      if(draft)nav('/dashboard/projects/'+result.id)
      else setSent(result)
    })
  }
  const meta=asset?.metadata
  return <><Head title={slug?t('上传新版本','Upload a version'):t('发布新模组','Publish a mod')}
    description={slug&&workspace.data?workspace.data.project.name:t('上传 .hmod 文件，确认识别结果后提交审核。','Upload an .hmod package, review its metadata and submit it for review.')}/>
    {sent?<div className="panel stack"><FileCheck size={28}/><h2>{sent.published?t('已发布','Published'):t('已提交人工审核','Submitted for review')}</h2>
      <p>{sent.published?t('管理员投稿直接发布，无需进入审核队列。','Administrator submissions publish directly without review.'):t('审核结果会发送到通知中心。','Review results appear in Notifications.')}</p>
      <div><button className="primary" onClick={()=>nav('/dashboard/projects/'+(slug??sent.id))}>{t('查看项目','View project')}</button></div></div>:<>
      <div className="upload-zone" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();choose(e.dataTransfer.files[0])}}>
        <CloudUpload size={32}/><strong>{t('将 .hmod 文件拖到这里','Drop an .hmod package here')}</strong>
        <input className="file-picker" ref={input} type="file" aria-label={t('选择 .hmod 文件','Choose .hmod file')} accept=".hmod" onChange={e=>{choose(e.currentTarget.files?.[0]);e.currentTarget.value=''}}/>
        <button type="button" className="primary" onClick={()=>input.current?.click()}>{t('选择文件','Choose file')}</button>
        {caps&&<span className="dim">{t('单个文件上限','Maximum size')} {bytes(caps.maxUploadBytes)}</span>}
      </div>
      {error&&<Notice error={error} retry={file?()=>transfer(file,idem.current):undefined}/>}
      {(file||asset)&&<div className="panel stack upload-state"><div className="section-heading"><strong><Package size={18}/> {file?.name??asset?.name}</strong>
        {(uploading||asset)&&<button type="button" onClick={cancel}>{t('取消上传','Cancel upload')}</button>}</div>
        {uploading&&progress&&file&&<><progress aria-label={t('上传进度','Upload progress')} value={progress.sent} max={file.size}/>
          <span className="metadata">{bytes(progress.sent)} / {bytes(file.size)} · {bytes(progress.rate)}/s · {progress.eta} s</span></>}
        {asset&&<><Status value={asset.status}/>{asset.error&&<p className="notice error">{asset.error}</p>}</>}
      </div>}
      {asset?.status==='ready'&&meta&&<form key={asset.id} className="panel stack" onSubmit={submit}>
        <h2>{t('确认识别结果','Review detected metadata')}</h2>
        <dl className="info-pairs"><div><dt>{t('模组 ID','Mod ID')}</dt><dd><code>{meta.internalId}</code></dd></div>
          <div><dt>{t('模组版本','Package version')}</dt><dd>{meta.version}</dd></div><div><dt>Horizon API</dt><dd>{meta.apiVersion}</dd></div>
          {meta.authors.length>0&&<div><dt>{t('文件声明作者','Declared authors')}</dt><dd>{meta.authors.join(', ')}</dd></div>}
          <div><dt>SHA-256</dt><dd className="break"><code>{asset.sha256}</code></dd></div>
          {meta.dependencies.length>0&&<div><dt>{t('依赖','Dependencies')}</dt><dd>{meta.dependencies.map(x=>x.internalId+' '+x.version).join(', ')}</dd></div>}
        </dl>
        {!slug&&<MetaFields asset={asset}/>}
        <fieldset><legend>{t('支持平台','Supported platforms')}</legend><div className="check-grid">{platforms.map(([key,name])=>
          <label className="check" key={key}><input type="checkbox" name="platform" value={key}/>{name}</label>)}</div></fieldset>
        <label>{t('发布渠道','Release channel')}<select name="channel"><option value="stable">{t('稳定版','Stable')}</option><option value="beta">Beta</option><option value="alpha">Alpha</option></select></label>
        <label>{t('更新日志（Markdown）','Changelog (Markdown)')}<textarea name="changelog" maxLength={24000}/></label>
        <details><summary>{t('兼容性声明','Compatibility declarations')}</summary><div className="form-grid separated">
          <label>{t('已验证的游戏版本','Verified game versions')}<input name="gameVersions" placeholder="26.3"/></label>
          <label>{t('已验证的 NCLR 版本','Verified NCLR versions')}<input name="nclrVersions" placeholder={t('逗号分隔','Comma separated')}/></label>
        </div></details>
        <div className="row"><button className="primary" disabled={action.busy}>{admin?t('直接发布','Publish now'):t('提交审核','Submit for review')}</button>
          {!slug&&<button type="submit" name="intent" value="draft" disabled={action.busy}>{t('保存草稿','Save draft')}</button>}</div><SubmitState action={action}/>
      </form>}
    </>}</>
}
export function Manage() {
  const {slug=''}=useParams(),{t}=useApp(),nav=useNavigate(),request=useData<WorkspaceProject>('/workspace/projects/'+encodeURIComponent(slug))
  const action=useAction()
  return <Pending {...request}>{request.data&&(()=>{
    const {project:p,versions,members,analytics,reviews}=request.data
    const base='/workspace/projects/'+p.id
    const metrics=analytics.reduce((a,row)=>({requests:a.requests+row.requests,transfers:a.transfers+row.transfers,views:a.views+row.views}),{requests:0,transfers:0,views:0})
    return <><Head title={p.name} description={p.summary} action={<Link className="button primary" to={'/dashboard/projects/'+p.slug+'/new-version'}><Plus size={16}/>{t('上传新版本','Upload a version')}</Link>}/>
      <div className="row"><Status value={p.status}/>{['published','unlisted'].includes(p.status)&&<Link to={'/project/'+p.slug}>{t('查看公开页面','View project page')}</Link>}</div>
      <SubmitState action={action}/>
      <section className="spaced"><h2>{t('近 90 天统计','Last 90 days')}</h2>
        <div className="metric-grid">{[[t('下载请求','Download requests'),metrics.requests],[t('完整传输','Completed transfers'),metrics.transfers],[t('项目访问','Project views'),metrics.views],
          [t('待审核版本','Pending reviews'),versions.filter(v=>v.status==='pending').length],[t('当前收藏','Current favorites'),p.favorites]].map(([key,num])=><div key={key}><span>{key}</span><strong>{num}</strong></div>)}</div>
        <p className="dim">{t('完整传输指本地服务完成发送的完整响应。断点请求单独计入请求数。','Completed transfers count full responses sent by the local service. Range requests are tracked as requests.')}</p>
        {request.data.favoriteHistory.length>0&&<details><summary>{t('收藏变化','Favorite activity')}</summary><ul className="plain-list">{request.data.favoriteHistory.map(x=>
          <li key={x.day}><DateText value={x.day}/><span>{t('新增','Added')} {x.added} · {t('移除','Removed')} {x.removed}</span></li>)}</ul></details>}
        {analytics.length>0&&<div className="table-wrap"><table><thead><tr><th>{t('日期','Day')}</th><th>{t('版本','Version')}</th>
          <th>{t('请求','Requests')}</th><th>{t('传输','Transfers')}</th><th>{t('访问','Views')}</th></tr></thead><tbody>{analytics.map(row=>
          <tr key={row.day+row.versionId}><td>{row.day}</td><td>{versions.find(x=>x.id===row.versionId)?.version??'—'}</td>
            <td>{row.requests}</td><td>{row.transfers}</td><td>{row.views}</td></tr>)}</tbody></table></div>}</section>
      <section><h2>{t('版本管理','Versions')}</h2>{versions.length?<div className="stack">{versions.map(v=><article className="panel" key={v.id}>
        <div className="section-heading"><h3>{v.name}</h3><Status value={v.status}/></div><div className="metadata">
          <code>{v.version}</code><span>{v.channel}</span><DateText value={v.publishedAt}/></div>
        {v.note&&<p>{v.note}</p>}
        {v.status==='published'&&<button onClick={()=>{if(window.confirm(t('归档此版本并关闭下载？','Archive this version and close downloads?')))void action.call(async()=>{
          await api('/workspace/versions/'+v.id+'/archive',{method:'POST'});request.reload()
        })}}>{t('归档版本','Archive version')}</button>}
        {['changes','rejected'].includes(v.status)&&<Link className="button" to={'/dashboard/projects/'+p.slug+'/new-version'}>{t('重新上传','Upload again')}</Link>}
      </article>)}</div>:<Empty/>}</section>
      <section><details className="panel"><summary>{t('编辑项目资料','Edit project details')}</summary>
        <form className="stack separated" onSubmit={(e:FormEvent<HTMLFormElement>)=>{
          e.preventDefault();const fields=new FormData(e.currentTarget)
          void action.call(async()=>{
            const result=await api<Project>(base,{method:'PATCH',data:await projectFields(fields,p)})
            if(result.slug!==slug)nav('/dashboard/projects/'+result.slug,{replace:true});request.reload()
          })
        }}><MetaFields project={p}/><button className="primary" disabled={action.busy}>{t('保存修改','Save changes')}</button></form></details></section>
      <section className="settings-grid"><div className="panel"><h2>{t('项目成员','Maintainers')}</h2>
        {members.length>0&&<ul className="plain-list">{members.map(m=><li key={m.username}>{m.displayName}<button onClick={()=>void action.call(async()=>{
          await api(base+'/members/'+m.username,{method:'PUT',data:{maintainer:false}});request.reload()
        })}>{t('移除','Remove')}</button></li>)}</ul>}
        <form className="stack" onSubmit={(e:FormEvent<HTMLFormElement>)=>{e.preventDefault();const form=e.currentTarget,x=new FormData(form)
          void action.call(async()=>{await api(base+'/members/'+encodeURIComponent(String(x.get('username'))),{method:'PUT',data:{maintainer:true}});form.reset();request.reload()})
        }}><label>{t('用户名','Username')}<input name="username" required/></label><button>{t('添加维护者','Add maintainer')}</button></form></div>
        {p.publishedAt&&<div className="panel"><h2>{t('公开状态','Visibility')}</h2><form className="stack" onSubmit={(e:FormEvent<HTMLFormElement>)=>{
          e.preventDefault();const x=new FormData(e.currentTarget)
          void action.call(async()=>{await api(base+'/status',{method:'PATCH',data:{status:x.get('status')}});request.reload()})
        }}><label>{t('项目状态','Project status')}<select name="status" defaultValue={p.status}>{['published','unlisted','archived'].map(x=>
          <option key={x} value={x}>{t(...stages[x])}</option>)}</select></label><button>{t('应用','Apply')}</button></form></div>}
      </section>
      {reviews.length>0&&<section><h2>{t('审核历史','Review history')}</h2><ul className="plain-list">{reviews.map((x,i)=><li key={i}>
        <span>{versions.find(v=>v.id===x.versionId)?.version} · {({approve:t('已批准','Approved'),reject:t('已拒绝','Rejected'),changes:t('需补充','Changes requested')} as Record<string,string>)[x.decision]} · {x.note}</span>
        <DateText value={x.createdAt}/></li>)}</ul></section>}
      <FeedbackPanel slug={p.slug}/>
    </>
  })()}</Pending>
}
