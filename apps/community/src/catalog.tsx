import { useState,type FormEvent } from 'react'
import { Link,useNavigate,useParams,useSearchParams } from 'react-router-dom'
import { ArrowDownToLine,Bookmark,Boxes,List,LayoutGrid,SlidersHorizontal,Megaphone,BookOpen,Tags,MessageSquare,MessageSquareWarning,ChevronRight,Compass,FolderOpen,History,FileText } from 'lucide-react'
import { api,bytes,fileImage,type Category,type Paged,type Project as ProjectData,type Version } from './api'
import { useApp } from './context'
import { DateText,Empty,Head,ModIcon,ModList,Notice,Pagination,Pending,Rich,SearchBox,SubmitState,useAction,useData } from './ui'
import { Comments,FeedbackPanel,Report,type CollectionItem,type Post,FeedCards } from './social'

type HomeData={featured:ProjectData[];trending:ProjectData[];recent:ProjectData[];newest:ProjectData[];categories:Category[];
  announcements:{id:string;title:string;body:string;createdAt:string}[]}
export function Home() {
  const {t,lang,session}=useApp(),navigate=useNavigate()
  const request=useData<HomeData>('/home'), collections=useData<Paged<CollectionItem>>('/collections?limit=4&featured=1'), feed=useData<Paged<Post>>('/feed?limit=3')
  const [section,setSection]=useState<'trending'|'recent'|'newest'>('trending')
  return <>
    <header className="page-title catalog-title">
      <div><h1><Boxes size={27}/>{t('发现 NCLR 模组','Discover NCLR mods')}</h1>
        <p>{t('浏览为 Horizon 构建的模组、工具与资源。','Browse mods, tools and resources built for Horizon.')}</p></div>
    </header>
    <div className="home-mobile-search"><SearchBox onSearch={q=>navigate('/search'+(q?'?q='+encodeURIComponent(q):''))}/></div>
    <Pending {...request}>{request.data&&<>
      {request.data.announcements.length>0&&<section className="announcements">
        {request.data.announcements.map(x=><article key={x.id}><Megaphone size={18}/><div><h2>{x.title}</h2><Rich text={x.body}/></div></article>)}</section>}
      <div className="catalog-columns"><div>
      {request.data.featured.length>0&&<section><div className="section-heading"><h2>{t('编辑推荐','Featured mods')}</h2></div>
        <ModList items={request.data.featured} grid/></section>}
      <section className="home-stream"><div className="section-heading"><h2><Compass size={17}/>{t('模组目录','Mod catalog')}</h2><Link to="/discover">{t('浏览全部','Browse all')}</Link></div>
        <div className="tab-strip" role="group" aria-label={t('目录排序','Catalog order')}>
          {([['trending',Compass,t('热门','Trending')],['recent',History,t('最近更新','Updated')],['newest',Tags,t('最新发布','New releases')]] as const).map(([key,Icon,label])=>
            <button type="button" key={key} aria-pressed={section===key} onClick={()=>setSection(key)}><Icon size={15}/>{label}</button>)}</div>
        {request.data[section].length?<ModList items={request.data[section]}/>:<Empty>
          {t('目录暂无模组','The catalog is empty')}<br/>
          <Link to={session?.user?'/dashboard/projects/new':'/register'}>{session?.user?t('发布模组','Publish a mod'):t('创建账户','Create an account')}</Link>
        </Empty>}
      </section>
      <section><div className="section-heading"><h2><MessageSquare size={17}/>{t('最新动态','Recent activity')}</h2><Link to="/community">{t('全部动态','All activity')}</Link></div>
        <Pending {...feed}>{feed.data&&<FeedCards items={feed.data.items} compact/>}</Pending></section>
      </div><aside className="home-side">
        <section><h2><Tags size={16}/>{t('分类','Categories')}</h2><ul className="category-list">{request.data.categories.map(x=><li key={x.id}><Link to={'/discover?category='+encodeURIComponent(x.id)}>{lang==='zh'?x.nameZh:x.name}<ChevronRight size={15} aria-hidden/></Link></li>)}</ul></section>
        <section><div className="section-heading"><h2><FolderOpen size={16}/>{t('精选合集','Featured collections')}</h2><Link to="/collections">{t('全部','See all')}</Link></div>
          <Pending {...collections}>{collections.data&&<>{collections.data.items.length?<ul className="category-list">{collections.data.items.map(x=><li key={x.id}><Link to={'/collections/'+x.id}>{x.name}</Link></li>)}</ul>:<Empty>{t('暂无精选合集','No featured collections yet')}</Empty>}</>}</Pending></section>
      </aside></div>
    </>}</Pending>
  </>
}
const labels={ios:'iPhone (iOS)',ipados:'iPad (iPadOS)',macos:'macOS',linux:'Linux',windows:'Windows',android:'Android'}
export const platforms=Object.entries(labels)
export function Discover({search=false}:{search?:boolean}) {
  const {t,lang}=useApp(),[query,setQuery]=useSearchParams(),[grid,setGrid]=useState(false),[filters,setFilters]=useState(false)
  const categories=useData<{items:Category[];tags:{id:string;label:string}[]}>('/categories')
  const listing=useData<Paged<ProjectData>>('/projects?'+query.toString())
  const q=query.get('q')??''
  function update(name:string,value:string) {
    const next=new URLSearchParams(query)
    if(value)next.set(name,value);else next.delete(name)
    next.delete('page');setQuery(next)
  }
  const selectors=<>
    <label>{t('分类','Category')}<select value={query.get('category')??''} onChange={e=>update('category',e.currentTarget.value)}>
      <option value="">{t('全部分类','All categories')}</option>{categories.data?.items.map(x=><option key={x.id} value={x.id}>{lang==='zh'?x.nameZh:x.name}</option>)}</select></label>
    <label>{t('平台','Platform')}<select value={query.get('platform')??''} onChange={e=>update('platform',e.currentTarget.value)}>
      <option value="">{t('任意平台','Any platform')}</option>{platforms.map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
    {[['api','Horizon API'],['nclr',t('NCLR 版本','NCLR version')],['game',t('游戏版本','Game version')],['author',t('作者用户名','Author username')],['tag',t('标签','Tag')]].map(([name,label])=>
      <label key={name}>{label}<input key={query.get(name)??''} defaultValue={query.get(name)??''}
        onBlur={e=>{if(e.currentTarget.value!==(query.get(name)??''))update(name,e.currentTarget.value.trim())}}
        onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();e.currentTarget.blur()}}}/></label>)}
    <label>{t('发布于此日期之后','Published since')}<input type="date" value={query.get('since')??''} onChange={e=>update('since',e.currentTarget.value)}/></label>
    <button type="button" onClick={()=>setQuery(q?{q}:{})}>{t('清除筛选','Clear filters')}</button>
  </>
  return <div className="discover-page"><Head title={search?t('搜索模组','Search mods'):t('发现模组','Discover mods')}/>
      <div className="discover-search"><SearchBox key={q} initial={q} onSearch={x=>update('q',x)}/></div>
      <div className="discover-layout">
      <button className="filter-toggle" type="button" aria-controls="catalog-filters" aria-expanded={filters} onClick={()=>setFilters(!filters)}><SlidersHorizontal size={16}/>{t('筛选','Filters')}</button>
      <aside id="catalog-filters" className={'filters'+(filters?' shown':'')} aria-label={t('筛选','Filters')}><div className="section-heading"><h2><SlidersHorizontal size={16}/>{t('筛选','Filters')}</h2>
        <button className="close-filters" type="button" onClick={()=>{setFilters(false);document.querySelector<HTMLButtonElement>('.filter-toggle')?.focus()}}>{t('完成','Done')}</button></div>{selectors}</aside>
        <div className="result-pane"><div className="result-tools">
        <label className="sort-label">{t('排序','Sort')}<select value={query.get('sort')??(q?'relevance':'updated')} onChange={e=>update('sort',e.currentTarget.value)}>
          <option value="relevance">{t('相关度','Relevance')}</option><option value="updated">{t('最近更新','Recently updated')}</option><option value="new">{t('最新发布','Newest')}</option>
          <option value="downloads">{t('完整传输最多','Most completed transfers')}</option><option value="favorites">{t('收藏最多','Most favorites')}</option>
          <option value="trending">{t('热门趋势','Trending')}</option></select></label>
        <div className="segmented"><button aria-label={t('列表视图','List view')} aria-pressed={!grid} onClick={()=>setGrid(false)}><List size={17}/></button>
          <button aria-label={t('网格视图','Grid view')} aria-pressed={grid} onClick={()=>setGrid(true)}><LayoutGrid size={17}/></button></div></div>
        <Pending {...listing}>{listing.data&&<><ModList items={listing.data.items} grid={grid}/><Pagination data={listing.data}/></>}</Pending>
        </div>
      </div>
  </div>
}
type Detail={project:ProjectData;maintainers:{username:string;displayName:string}[];latestStable:Version|null}
export function Project() {
  const {t,session,caps}=useApp(),{slug=''}=useParams(),[query,setQuery]=useSearchParams()
  const id=encodeURIComponent(slug)
  const request=useData<Detail>('/projects/'+id)
  const related=useData<{items:ProjectData[]}>('/projects/'+id+'/related')
  const favorites=useData<{favorites:string[]}>(session?.user?'/me/interactions':null)
  const versions=useData<Paged<Version>>('/projects/'+id+'/versions?'+new URLSearchParams([...query].filter(([key])=>key!=='tab')).toString())
  const actions=useAction()
  const tab=query.get('tab')??'overview'
  return <Pending {...request}>{request.data&&(()=>{
    const {project:p,latestStable,maintainers}=request.data
    const selected=favorites.data?.favorites.includes(p.id)??false
    const tabs=[['overview',BookOpen,t('介绍','Overview')],['versions',Tags,t('版本','Versions')],
      ['comments',MessageSquare,t('评论','Comments')],['feedback',MessageSquareWarning,t('反馈','Feedback')]] as const
    return <>
      <header className="project-head mod-project-head"><ModIcon hash={p.icon} name={p.name}/><div>
        <div className="project-identity">
          <Link to={'/user/'+p.username}>{p.titleAuthor||p.username}</Link><span aria-hidden>/</span><h1>{p.name}</h1>
        </div>
        <p>{p.summary}</p>
        <div className="metadata"><code>{p.internalId}</code>
          {maintainers.map(m=><Link key={m.username} to={'/user/'+m.username}>{m.displayName}</Link>)}</div></div>
        <div className="project-actions">{latestStable?.file.url&&<a className="button primary" href={latestStable.file.url}><ArrowDownToLine size={17}/>{t('下载','Download')} {latestStable.version}</a>}
          {session?.user?<button type="button" aria-pressed={selected} disabled={actions.busy} onClick={()=>void actions.call(async()=>{
            await api('/projects/'+id+'/favorite',{method:'PUT',data:{enabled:!selected}});favorites.reload();request.reload()
          })}><Bookmark size={17}/>{selected?t('已收藏','Saved'):t('收藏','Save')}</button>:<Link className="button" to={'/login?return='+encodeURIComponent('/mods/project/'+slug)}>{t('登录后收藏','Sign in to save')}</Link>}</div>
      </header>
      <SubmitState action={actions}/>
      {latestStable&&<div className="project-compat-mobile">
        <span>Horizon {latestStable.api}</span><span>{latestStable.platforms.join(' · ')}</span>
        <span>{latestStable.nclrVersions.length?'NCLR '+latestStable.nclrVersions.join(', '):t('NCLR 版本兼容性未知','NCLR compatibility unknown')}</span>
      </div>}
      <nav className="tab-strip project-tabs" aria-label={t('项目详情','Project details')}>
        {tabs.map(([key,Icon,label])=>{
          const next=new URLSearchParams(query)
          next.delete('page')
          if(key==='overview')next.delete('tab')
          else next.set('tab',key)
          const search=next.toString()
          return <Link key={key} aria-current={tab===key?'page':undefined}
            to={{search:search?'?'+search:''}}><Icon size={17}/>{label}</Link>
        })}
      </nav>
      <div className="catalog-columns project-body"><div>
        {tab==='overview'&&<><section className="project-readme"><h2><FileText size={17}/>{t('关于此模组','About this mod')}</h2>
          <div>{p.description?<Rich text={p.description}/>:<Empty>{t('暂无详细介绍','No detailed description')}</Empty>}</div></section>
          {p.screenshots.length>0&&<section><h2>{t('截图','Screenshots')}</h2><div className="screenshots">{p.screenshots.map((img,i)=>
            <a href={fileImage(img)} target="_blank" rel="noreferrer" key={img}><img loading="lazy" alt={t('模组截图 ','Mod screenshot ')+(i+1)} src={fileImage(img)}/></a>)}</div></section>}
          {latestStable&&<section><h2>{t('依赖关系','Dependencies')}</h2>{latestStable.dependencies.length?
            <ul>{latestStable.dependencies.map(x=><li key={x.internalId}><Link to={'/search?q='+encodeURIComponent(x.internalId)}>{x.internalId}</Link> <code>{x.version}</code> · {x.kind==='required'?t('必需','Required'):t('可选','Optional')}</li>)}</ul>:<p>{t('此版本没有声明依赖。','This version declares no dependencies.')}</p>}</section>}
          <section><h2>{t('相关模组','Related mods')}</h2><Pending {...related}>{related.data&&<ModList items={related.data.items}/>}</Pending></section></>}
        {tab==='versions'&&<section><div className="section-heading"><h2>{t('版本历史','Version history')}</h2></div>
          <form className="inline-form" onSubmit={(e:FormEvent<HTMLFormElement>)=>{e.preventDefault();const data=new FormData(e.currentTarget);const next=new URLSearchParams({tab:'versions'});
            for(const [k,v] of data)if(v)next.set(k,String(v));setQuery(next)}}>
            <label>{t('渠道','Channel')}<select name="channel" defaultValue={query.get('channel')??''}><option value="">{t('全部','All')}</option><option>stable</option><option>beta</option><option>alpha</option></select></label>
            <label>{t('平台','Platform')}<select name="platform" defaultValue={query.get('platform')??''}><option value="">{t('任意','Any')}</option>{platforms.map(([k,n])=><option key={k} value={k}>{n}</option>)}</select></label>
            <label>Horizon API<input name="api" defaultValue={query.get('api')??''}/></label><button>{t('筛选','Filter')}</button>
          </form>
          <Pending {...versions}>{versions.data&&<>{versions.data.items.length?<div className="version-list">{versions.data.items.map(v=><article key={v.id} className="panel">
            <div className="section-heading"><h3>{v.name} <code>{v.version}</code></h3>{v.file.url&&<a className="button" href={v.file.url}><ArrowDownToLine size={15}/>{t('下载','Download')}</a>}</div>
            <div className="metadata">{v.channel}<span>{v.status==='revoked'?t('已撤销','Revoked'):v.status==='archived'?t('已归档','Archived'):t('已发布','Published')}</span>
              <span>{bytes(v.file.size)}</span><DateText value={v.publishedAt}/></div>
            <p>{v.platforms.join(' · ')} · Horizon {v.api} · {v.nclrVersions.length?'NCLR '+v.nclrVersions.join(', '):t('NCLR 兼容性未知','NCLR compatibility unknown')}</p>
            <details><summary>{t('更新日志和 SHA-256','Changelog and SHA-256')}</summary><p><code className="break">{v.file.sha256}</code></p><Rich text={v.changelog||v.note||''}/></details>
            {session?.user&&<Report kind="version" target={v.id}/>}</article>)}</div>:<Empty/>}<Pagination data={versions.data}/></>}</Pending>
        </section>}
        {tab==='comments'&&<Comments path={'/projects/'+id+'/comments'}/>}
        {tab==='feedback'&&<FeedbackPanel slug={slug}/>}
      </div><aside className="home-side project-sidebar">
        {latestStable&&<section><h2><Tags size={16}/>{t('最新稳定版','Latest stable')}</h2>
          <div className="stable-meta"><Link to="?tab=versions">{latestStable.version}</Link><DateText value={latestStable.publishedAt}/></div>
          <p>Horizon {latestStable.api} · {latestStable.platforms.join(' · ')}</p>
          <p className="dim">{latestStable.nclrVersions.length?'NCLR '+latestStable.nclrVersions.join(', '):t('NCLR 版本兼容性未知','NCLR compatibility unknown')}</p>
        </section>}
        <section><h2>{t('项目信息','Project information')}</h2><dl className="info-pairs">
        <div><dt>{t('许可证','License')}</dt><dd>{p.license}</dd></div><div><dt>{t('完整传输','Completed transfers')}</dt><dd>{p.transfers}</dd></div>
        <div><dt>{t('收藏','Favorites')}</dt><dd>{p.favorites}</dd></div><div><dt>{t('更新日期','Updated')}</dt><dd><DateText value={p.updatedAt}/></dd></div>
      </dl><div className="stack links">{p.sourceUrl&&<a href={p.sourceUrl} rel="noreferrer">{t('查看源码','View source')}</a>}{p.issuesUrl&&<a href={p.issuesUrl} rel="noreferrer">{t('外部反馈','External issue tracker')}</a>}
        {session?.user&&<Report kind="project" target={slug}/>}</div></section>
        {caps?.features.maintenance&&<Notice error={new Error(t('社区维护中。','The community is under maintenance.'))}/>}
      </aside></div>
    </>
  })()}</Pending>
}
