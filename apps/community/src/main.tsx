import { lazy,Suspense,useEffect,useRef,useState,type ReactNode,type RefObject } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter,Link,Outlet,Route,Routes,useLocation,useNavigate } from 'react-router-dom'
import { Bell,Compass,BookOpen,House,Library,MessagesSquare,PanelTop,Settings,ShieldCheck,Upload,Search,Menu,UserRound,LogOut } from 'lucide-react'
import { Providers,useApp } from './context'
import { api,fileImage,type Session } from './api'
import { AuthGate,Empty,Head,Loading,Notice,SearchBox,useData } from './ui'
import './style.css'

const Home=lazy(()=>import('./catalog').then(x=>({default:x.Home})))
const Discover=lazy(()=>import('./catalog').then(x=>({default:x.Discover})))
const Project=lazy(()=>import('./catalog').then(x=>({default:x.Project})))
const Account=lazy(()=>import('./account').then(x=>({default:x.Account})))
const SettingsPage=lazy(()=>import('./account').then(x=>({default:x.SettingsPage})))
const Policy=lazy(()=>import('./account').then(x=>({default:x.Policy})))
const Feed=lazy(()=>import('./social').then(x=>({default:x.Feed})))
const Profile=lazy(()=>import('./social').then(x=>({default:x.Profile})))
const Collections=lazy(()=>import('./social').then(x=>({default:x.Collections})))
const Collection=lazy(()=>import('./social').then(x=>({default:x.Collection})))
const LibraryPage=lazy(()=>import('./social').then(x=>({default:x.LibraryPage})))
const Notifications=lazy(()=>import('./social').then(x=>({default:x.Notifications})))
const Workspace=lazy(()=>import('./workspace').then(x=>({default:x.Workspace})))
const Publish=lazy(()=>import('./workspace').then(x=>({default:x.Publish})))
const Manage=lazy(()=>import('./workspace').then(x=>({default:x.Manage})))
const Admin=lazy(()=>import('./admin').then(x=>({default:x.Admin})))

function NavIndicator({strip,pathname,placement}:{strip:RefObject<HTMLElement|null>;pathname:string;placement:'top'|'bottom'}) {
  const [indicator,setIndicator]=useState<{left:number;width:number}|null>(null)
  useEffect(()=>{
    const el=strip.current
    if(!el)return
    const target=el.querySelector<HTMLElement>('[aria-current="page"]')
    if(!target){setIndicator(null);return}
    const move=()=>setIndicator({left:el.scrollLeft+target.offsetLeft,width:target.offsetWidth})
    move()
    const observer=new ResizeObserver(move)
    observer.observe(el);observer.observe(target)
    return ()=>observer.disconnect()
  },[strip,pathname])
  return <span className={'nav-indicator '+placement} aria-hidden="true"
    data-ready={indicator!==null} data-empty={indicator?.width===0}
    style={indicator?{width:indicator.width,transform:`translateX(${indicator.left}px)`}:undefined}/>
}

function ContentTransition({children,pathname}:{children:ReactNode;pathname:string}) {
  return <div className="route-transition" key={pathname}>{children}</div>
}

function Shell() {
  const {t,session,setSession,caps,error}=useApp()
  const location=useLocation(),navigate=useNavigate(),user=session?.user
  const inbox=useData<{unread:number}>(user?'/notifications?limit=1':null)
  useEffect(()=>{
    if(!user)return
    const timer=setInterval(inbox.reload,45000)
    return ()=>clearInterval(timer)
  },[user,inbox.reload])
  useEffect(()=>{
    window.scrollTo({top:0})
    const href=location.pathname==='/'?'/mods/':'/mods'+location.pathname
    document.querySelector('link[rel="canonical"]')?.remove()
    document.querySelector('meta[name="robots"]')?.remove()
    const link=document.createElement('link')
    link.rel='canonical';link.href=window.location.origin+href
    document.head.appendChild(link)
    if (/^\/(admin|login|register|settings|library|notifications|dashboard|recover)(\/|$)/.test(location.pathname)) {
      const meta=document.createElement('meta')
      meta.name='robots';meta.content='noindex';document.head.appendChild(meta)
    }
  },[location.pathname])
  const nav=[['/',House,t('首页','Overview')],['/discover',Compass,t('发现模组','Discover')],['/collections',Library,t('合集','Collections')],['/community',MessagesSquare,t('社区动态','Activity')]] as const
  const active=(path:string)=>location.pathname===path||(path!=='/'&&location.pathname.startsWith(path+'/'))||
    (path==='/discover'&&(/^\/(search|project)(?:\/|$)/.test(location.pathname)))
  const search=(q:string)=>navigate('/search'+(q?'?q='+encodeURIComponent(q):''))
  const logOut=async()=>{
    const response=await api<Session>('/api/auth/logout',{method:'POST'})
    setSession(response??{user:null,csrf:null})
    navigate('/')
  }
  const [isAdmin,canReview]=[user?.roles.some(x=>['admin','superadmin'].includes(x)),user?.roles.includes('reviewer')]
  const topNav=useRef<HTMLElement>(null),bottomNav=useRef<HTMLElement>(null)
  return <><a href="#main" className="skip">{t('跳至内容','Skip to content')}</a>
    <header className="bar">
      <div className="bar-inner">
        <div className="brand"><a href="/" aria-label={t('NCLR 官网','NCLR website')}>
          <img src="/mods/brand/icon-dark-64.webp" alt="" width="32" height="32"/></a>
          <Link to="/">NCLR <span>Mods</span></Link></div>
        <div className="top-search"><SearchBox compact onSearch={search}/></div>
        <div className="top-actions">
          <Link className="icon-button mobile-search" to="/search" aria-label={t('搜索','Search')}><Search size={19}/></Link>
          <Link className="button publish-top" to="/dashboard/projects/new"><Upload size={16}/><span>{t('发布模组','Publish')}</span></Link>
          {user?<><Link className="icon-button bell" to="/notifications" aria-label={t('通知','Notifications')}><Bell size={18}/>{!!inbox.data?.unread&&<i/>}</Link>
            <details className="menu" key={location.pathname}>
              <summary aria-label={t('账户菜单','Account menu')}>
                {user.avatar?<img src={fileImage(user.avatar)} alt="" width="30" height="30"/>:user.displayName.slice(0,1).toUpperCase()}
              </summary>
              <div className="menu-pop"><Link to={'/user/'+user.username}><UserRound size={16}/>{user.displayName}</Link>
                <Link to="/library"><Library size={16}/>{t('我的资源库','Library')}</Link>
                <Link to="/dashboard"><PanelTop size={16}/>{t('创作者中心','Creator workspace')}</Link>
                {(isAdmin||canReview)&&<Link to="/admin/"><ShieldCheck size={16}/>{t('管理后台','Administration')}</Link>}
                <Link to="/settings"><Settings size={16}/>{t('账户设置','Account settings')}</Link>
                <button type="button" onClick={()=>void logOut().catch(()=>setSession({user:null,csrf:null}))}><LogOut size={16}/>{t('退出登录','Sign out')}</button>
              </div>
            </details></>:<Link className="button sign-in" to="/login">{t('登录','Sign in')}</Link>}
        </div>
      </div>
      <div className="bar-nav">
        <nav ref={topNav} className="tab-strip community-nav" aria-label={t('社区导航','Community navigation')}>
          <NavIndicator strip={topNav} pathname={location.pathname} placement="top"/>
          {nav.map(([href,Icon,name])=><Link key={href} to={href} aria-current={active(href)?'page':undefined}>
            <Icon size={17}/><span>{name}</span></Link>)}
          <a href="/docs/sdk/"><BookOpen size={17}/><span>{t('模组 SDK','Mod SDK')}</span></a>
        </nav>
      </div>
    </header>
    <div className="app-frame">
      <main id="main" tabIndex={-1} className="main-area">
        {error&&<Notice error={error}/>}
        {caps?.features.maintenance&&<div className="notice" role="status">{t('社区正在维护，部分操作暂停。','Maintenance is in progress. Some actions are paused.')}</div>}
        <Suspense fallback={<Loading/>}><ContentTransition pathname={location.pathname}><Outlet/></ContentTransition></Suspense>
        <footer className="foot">
          <nav aria-label={t('社区政策','Community policies')}><a href="/">NCLR</a><Link to="/terms">{t('服务条款','Terms')}</Link>
            <Link to="/privacy">{t('隐私政策','Privacy')}</Link><Link to="/guidelines">{t('社区规范','Guidelines')}</Link>
            <a href="/docs/community/">{t('社区 API','Community API')}</a></nav>
          <div className="desktop-preferences"><Preferences/></div>
        </footer>
      </main>
    </div>
    <nav ref={bottomNav} className="tabbar" aria-label={t('移动端导航','Mobile navigation')}>
      <NavIndicator strip={bottomNav} pathname={location.pathname} placement="bottom"/>
      {nav.map(([href,Icon,name])=><Link key={href} to={href} aria-current={active(href)?'page':undefined}><Icon size={20}/><span>{name}</span></Link>)}
      <details className="mobile-menu" key={location.pathname}><summary><Menu size={20}/><span>{t('更多','More')}</span></summary><div className="menu-pop">
        <Link to="/dashboard/projects/new"><Upload size={16}/>{t('发布模组','Publish')}</Link>
        <a href="/docs/sdk/"><BookOpen size={16}/>{t('模组 SDK','Mod SDK')}</a>
        <Preferences/>
      </div></details>
    </nav>
  </>
}
function Preferences() {
  const {lang,t,theme,setTheme,setLang}=useApp()
  return <div className="preferences">
    <label>{t('外观','Appearance')}<select value={theme} onChange={e=>setTheme(e.currentTarget.value as typeof theme)}>
      <option value="system">{t('跟随系统','System')}</option><option value="light">{t('浅色','Light')}</option><option value="dark">{t('深色','Dark')}</option>
    </select></label>
    <label>{t('语言','Language')}<select value={lang} onChange={e=>setLang(e.currentTarget.value as typeof lang)}>
      <option value="zh">简体中文</option><option value="en">English</option>
    </select></label>
  </div>
}
function NotFound(){const {t}=useApp();return <><Head title={t('页面不存在','Page not found')}/><Empty><Link to="/">{t('返回社区首页','Return to the community')}</Link></Empty></>}
function App(){return <Providers><BrowserRouter basename="/mods"><Routes><Route element={<Shell/>}>
  <Route index element={<Home/>}/><Route path="discover" element={<Discover/>}/><Route path="search" element={<Discover search/>}/>
  <Route path="project/:slug" element={<Project/>}/><Route path="user/:username" element={<Profile/>}/>
  <Route path="collections" element={<Collections/>}/><Route path="collections/:id" element={<Collection/>}/>
  <Route path="community" element={<Feed/>}/><Route path="login" element={<Account mode="login"/>}/>
  <Route path="register" element={<Account mode="register"/>}/><Route path="recover" element={<Account mode="recover"/>}/>
  <Route path="settings" element={<AuthGate><SettingsPage/></AuthGate>}/><Route path="library" element={<AuthGate><LibraryPage/></AuthGate>}/>
  <Route path="notifications" element={<AuthGate><Notifications/></AuthGate>}/>
  <Route path="dashboard" element={<AuthGate><Workspace/></AuthGate>}/><Route path="dashboard/projects" element={<AuthGate><Workspace/></AuthGate>}/>
  <Route path="dashboard/projects/new" element={<AuthGate><Publish/></AuthGate>}/>
  <Route path="dashboard/projects/:slug" element={<AuthGate><Manage/></AuthGate>}/>
  <Route path="dashboard/projects/:slug/new-version" element={<AuthGate><Publish/></AuthGate>}/>
  <Route path="admin/*" element={<AuthGate role="reviewer"><Admin/></AuthGate>}/>
  <Route path="terms" element={<Policy page="terms"/>}/><Route path="privacy" element={<Policy page="privacy"/>}/>
  <Route path="guidelines" element={<Policy page="guidelines"/>}/><Route path="*" element={<NotFound/>}/>
</Route></Routes></BrowserRouter></Providers>}
createRoot(document.getElementById('root')!).render(<App/>)
