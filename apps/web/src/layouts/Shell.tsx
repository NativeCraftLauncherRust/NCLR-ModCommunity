import {
  Bell, BookOpen, Compass, GitFork, Heart, Laptop, LogIn, LogOut, Moon, Plus, Search, Settings, Shield, Sun,
  UserRound, ChevronDown, PanelsTopLeft,
} from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { Avatar, Failure } from '../components/ui'
import { queryUrl, sameOriginPath, segment, useAction } from '../lib/api'
import { usePreferences, type LanguageSetting, type Theme } from '../lib/localize'
import { canReview, useSession } from '../lib/session'

function HeaderSearch() {
  const { t } = usePreferences()
  const { search, pathname } = useLocation()
  const navigate = useNavigate()
  const input = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  useEffect(() => {
    setQuery(pathname === '/discover' ? new URLSearchParams(search).get('q') ?? '' : '')
  }, [pathname, search])
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === 'k' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        input.current?.focus()
        input.current?.select()
      }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [])
  function submit(event: FormEvent) {
    event.preventDefault()
    navigate(queryUrl('/discover', { q: query.trim() }))
  }
  return <form className="global-search" role="search" aria-label={t('Global search', '全站搜索')} onSubmit={submit}>
    <Search size={17} aria-hidden="true" />
    <input ref={input} type="search" value={query} onChange={(event) => setQuery(event.target.value)}
      aria-label={t('Search mods', '搜索模组')} placeholder={t('Search mods', '搜索模组')} maxLength={96} />
    <kbd aria-hidden="true">{/Mac|iPad|iPhone/.test(navigator.userAgent) ? '⌘' : 'Ctrl'} K</kbd>
    <button className="icon-button global-search-submit" type="submit" aria-label={t('Search', '搜索')}><Search size={17} /></button>
  </form>
}

export function Brand() {
  const { brand } = useSession()
  return <Link className="brand" to="/">
    <span className="brand-icon" aria-hidden="true">
      <img className="brand-light" src="/brand/nclr-light.webp" alt="" width="34" height="34" />
      <img className="brand-dark" src="/brand/nclr-dark.webp" alt="" width="34" height="34" />
    </span>
    <span>{brand}</span>
  </Link>
}

export function PreferenceFields() {
  const { language, setLanguage, theme, setTheme, t } = usePreferences()
  return <>
    <label className="field"><span className="field-label">{t('Language', '语言')}</span>
      <select value={language} onChange={(event) => setLanguage(event.target.value as LanguageSetting)}>
        <option value="system">{t('Browser default', '跟随浏览器')}</option><option value="en">English</option><option value="zh">简体中文</option>
      </select>
    </label>
    <label className="field"><span className="field-label">{t('Theme', '主题')}</span>
      <select value={theme} onChange={(event) => setTheme(event.target.value as Theme)}>
        <option value="system">{t('System', '跟随系统')}</option>
        <option value="light">{t('Light', '浅色')}</option><option value="dark">{t('Dark', '深色')}</option>
      </select>
    </label>
  </>
}

function UserMenu() {
  const { user, logout } = useSession()
  const { theme, setTheme, language, setLanguage, t } = usePreferences()
  const location = useLocation()
  const details = useRef<HTMLDetailsElement>(null)
  const logoutAction = useAction()
  const next = sameOriginPath(location.pathname + location.search, '/')
  const loginUrl = queryUrl('/login', { returnTo: location.pathname === '/login' ? '/' : next })
  useEffect(() => {
    if (details.current) details.current.open = false
    logoutAction.reset()
  }, [location.key])
  const ThemeIcon = theme === 'dark' ? Moon : theme === 'light' ? Sun : Laptop
  const close = () => { if (details.current) details.current.open = false }

  return <details className="menu" ref={details}
    onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close() }}
    onKeyDown={(event) => {
      if (event.key === 'Escape') {
        close()
        event.currentTarget.querySelector('summary')?.focus()
      }
    }}>
    <summary className="icon-button header-menu" aria-label={t('Account and preferences', '账户与偏好设置')}>
      {user ? <Avatar name={user.displayName ?? user.username} url={user.avatarUrl} size={28} /> : <UserRound size={19} />}
      <ChevronDown className="header-menu-caret" size={13} />
    </summary>
    <div className="menu-panel">
      {user ? <>
        <div className="menu-profile"><strong>{user.displayName || user.username}</strong><span>@{user.username}</span></div>
        <Link className="menu-item" to={`/users/${segment(user.username)}`}><UserRound size={16} />{t('My profile', '个人主页')}</Link>
        <Link className="menu-item" to="/library"><Heart size={16} />{t('Library', '我的收藏')}</Link>
        <Link className="menu-item" to="/dashboard"><PanelsTopLeft size={16} />{t('Developer dashboard', '开发者中心')}</Link>
        <Link className="menu-item" to="/settings"><Settings size={16} />{t('Settings', '设置')}</Link>
        {canReview(user) && <Link className="menu-item" to="/admin"><Shield size={16} />{t('Administration', '管理后台')}</Link>}
      </> : <Link className="menu-item" to={loginUrl}><LogIn size={16} />{t('Sign in', '登录')}</Link>}
      <Link className="menu-item menu-mobile-only" to="/discover"><Compass size={16} />{t('Discover', '发现')}</Link>
      <Link className="menu-item menu-mobile-only" to="/docs"><BookOpen size={16} />{t('Docs', '文档')}</Link>
      <div className="menu-settings">
        <ThemeIcon size={16} aria-hidden="true" />
        <label className="sr-only" htmlFor="menu-theme">{t('Theme', '主题')}</label>
        <select id="menu-theme" value={theme} onChange={(event) => setTheme(event.target.value as Theme)}>
          <option value="system">{t('System theme', '跟随系统主题')}</option>
          <option value="light">{t('Light theme', '浅色主题')}</option><option value="dark">{t('Dark theme', '深色主题')}</option>
        </select>
        <label className="sr-only" htmlFor="menu-language">{t('Language', '语言')}</label>
        <select id="menu-language" value={language} onChange={(event) => setLanguage(event.target.value as LanguageSetting)}>
          <option value="system">{t('Browser language', '跟随浏览器语言')}</option><option value="en">English</option><option value="zh">简体中文</option>
        </select>
      </div>
      {user && <button className="menu-item menu-logout" type="button" disabled={logoutAction.pending}
        onClick={() => void logoutAction.run(logout)}><LogOut size={16} />{t('Sign out', '退出登录')}</button>}
      {Boolean(logoutAction.error) && <Failure error={logoutAction.error} />}
    </div>
  </details>
}

function Header() {
  const { t, theme, setTheme } = usePreferences()
  function toggleTheme() {
    const dark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
    setTheme(dark ? 'light' : 'dark')
  }
  return <header className="site-header">
    <div className="container header-inner">
      <Brand />
      <nav className="header-nav" aria-label={t('Main navigation', '主导航')}>
        <NavLink to="/discover"><Compass size={17} />{t('Discover', '发现')}</NavLink>
        <NavLink to="/docs"><BookOpen size={17} />{t('Docs', '文档')}</NavLink>
      </nav>
      <HeaderSearch />
      <div className="header-actions">
        <Link className="button button-primary header-publish" to="/dashboard/projects/new" aria-label={t('Publish a mod', '发布模组')}><Plus size={18} /><span>{t('Publish', '发布')}</span></Link>
        <Link className="icon-button" to="/notifications" aria-label={t('Notifications', '通知')} title={t('Notifications', '通知')}><Bell size={19} /></Link>
        <button className="icon-button header-theme" type="button" onClick={toggleTheme} aria-label={t('Switch theme', '切换主题')} title={t('Switch theme', '切换主题')}>
          <Moon className="theme-light" size={19} /><Sun className="theme-dark" size={19} />
        </button>
        <UserMenu />
      </div>
    </div>
  </header>
}

function Footer() {
  const { brand } = useSession()
  const { t } = usePreferences()
  return <footer className="site-footer">
    <div className="container footer-inner">
      <div className="footer-brand"><strong>{brand}</strong><span>{t('Native Craft Launcher Rust', 'Native Craft Launcher Rust')}</span></div>
      <nav aria-label={t('Community links', '社区链接')}>
        <Link to="/about">{t('About', '关于')}</Link><Link to="/docs">{t('Docs', '文档')}</Link>
        <Link to="/status">{t('Status', '状态')}</Link><Link to="/guidelines">{t('Guidelines', '社区规范')}</Link>
        <Link to="/privacy">{t('Privacy', '隐私')}</Link><Link to="/terms">{t('Terms', '条款')}</Link>
        <a href="https://github.com/NativeCraftLauncherRust" target="_blank" rel="noopener noreferrer"><GitFork size={16} /> GitHub</a>
      </nav>
    </div>
  </footer>
}

export function Shell() {
  const main = useRef<HTMLElement>(null)
  const previousPath = useRef<string | undefined>(undefined)
  const { pathname, hash } = useLocation()
  const { t } = usePreferences()
  useEffect(() => {
    const previous = previousPath.current
    previousPath.current = pathname
    if (previous !== undefined && previous !== pathname) {
      if (!hash) window.scrollTo(0, 0)
      main.current?.focus({ preventScroll: true })
    }
  }, [pathname, hash])

  return <>
    <a className="skip-link" href="#main-content">{t('Skip to content', '跳到内容')}</a>
    <Header />
    <main id="main-content" tabIndex={-1} ref={main}><Outlet /></main>
    <Footer />
  </>
}
