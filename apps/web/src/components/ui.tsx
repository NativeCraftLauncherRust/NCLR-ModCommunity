import {
  AlertCircle, ArrowLeft, ChevronLeft, ChevronRight, CircleCheck, LoaderCircle, PackageOpen, Package,
  type LucideIcon,
} from 'lucide-react'
import { cloneElement, useEffect, useId, useState, type ReactElement, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { ApiError, errorText, safeLink, segment } from '../lib/api'
import { usePreferences, valueLabel } from '../lib/localize'
import { defaultSite, useSession } from '../lib/session'
import type { Media, Pagination as PageData, Person } from '../lib/types'

export function Meta({ title, description, image, noIndex = false }: {
  title?: string; description?: string; image?: string; noIndex?: boolean
}) {
  const { brand, config } = useSession()
  const { t } = usePreferences()
  const { pathname } = useLocation()

  useEffect(() => {
    const fullTitle = title && title !== brand ? `${title} · ${brand}` : brand
    const summary = description || t('Discover and publish mods for the NCLR community.', '发现与发布 NCLR 社区模组。')
    const site = safeLink(config.publicSiteUrl) ?? defaultSite
    const canonical = new URL(pathname, new URL(site, window.location.origin)).href
    document.title = fullTitle
    const nodes: HTMLElement[] = []
    const setMeta = (attribute: 'name' | 'property', name: string, content: string) => {
      let element = document.head.querySelector<HTMLMetaElement>(`meta[${attribute}="${name}"]`)
      if (!element) {
        element = document.createElement('meta')
        element.setAttribute(attribute, name)
        document.head.appendChild(element)
        nodes.push(element)
      }
      element.content = content
    }
    setMeta('name', 'description', summary)
    setMeta('property', 'og:title', fullTitle)
    setMeta('property', 'og:description', summary)
    setMeta('property', 'og:url', canonical)
    const imageUrl = safeLink(image)
    setMeta('property', 'og:image', new URL(imageUrl ?? '/brand/apple-touch-icon.png', canonical).href)
    if (noIndex) setMeta('name', 'robots', 'noindex, nofollow')
    let link = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]')
    if (!link) {
      link = document.createElement('link')
      link.rel = 'canonical'
      document.head.appendChild(link)
      nodes.push(link)
    }
    link.href = canonical
    return () => nodes.forEach((node) => node.remove())
  }, [brand, config.publicSiteUrl, description, image, noIndex, pathname, t, title])
  return null
}

export function PageTitle({ title, description, actions, back }: {
  title: string; description?: string; actions?: ReactNode; back?: { to: string; label: string }
}) {
  return (
    <div className="page-heading">
      <div className="heading-main">
        {back && <Link className="back-link" to={back.to}><ArrowLeft size={15} />{back.label}</Link>}
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="action-row">{actions}</div>}
    </div>
  )
}

export function Empty({ title, detail, children, icon: Icon = PackageOpen, compact = false }: {
  title: string; detail?: string; children?: ReactNode; icon?: LucideIcon; compact?: boolean
}) {
  return (
    <div className={compact ? 'empty empty-compact' : 'empty'}>
      <div className="empty-icon" aria-hidden="true"><Icon size={23} strokeWidth={1.7} /></div>
      <div><p className="empty-title">{title}</p>{detail && <p className="muted empty-detail">{detail}</p>}</div>
      {children && <div className="empty-actions">{children}</div>}
    </div>
  )
}

export function Loading({ rows = 3 }: { rows?: number }) {
  const { t } = usePreferences()
  return <div className="loading-list" role="status" aria-label={t('Loading', '正在加载')}>
    <span className="sr-only">{t('Loading…', '正在加载…')}</span>
    {Array.from({ length: rows }, (_, i) => <div className="skeleton skeleton-row" aria-hidden="true" key={i} />)}
  </div>
}

export function Failure({ error, retry }: { error: unknown; retry?: () => void }) {
  const { t } = usePreferences()
  return (
    <div className="notice notice-danger" role="alert">
      <AlertCircle size={18} aria-hidden="true" />
      <div><p>{errorText(error, t)}</p>
        {error instanceof ApiError && error.requestId && <small>{t('Request ID', '请求编号')} <code>{error.requestId}</code></small>}
      </div>
      {retry && <button className="button button-small" type="button" onClick={retry}>{t('Try again', '重试')}</button>}
    </div>
  )
}

export function InlineNotice({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'success' | 'danger' }) {
  const Icon = tone === 'success' ? CircleCheck : AlertCircle
  return <div className={`notice notice-${tone}`} role={tone === 'danger' ? 'alert' : 'status'}><Icon size={18} aria-hidden="true" /><div>{children}</div></div>
}

export function ActionFeedback({ action, message }: {
  action: { error?: unknown; success: boolean }; message?: string
}) {
  const { t } = usePreferences()
  if (action.error) return <Failure error={action.error} />
  if (action.success) return <InlineNotice tone="success">{message ?? t('Changes saved.', '更改已保存。')}</InlineNotice>
  return null
}

export function Spinner() {
  return <LoaderCircle className="spin" size={16} aria-hidden="true" />
}

export function Field({ label, hint, children }: {
  label: string; hint?: string; children: ReactElement<{ id?: string; 'aria-describedby'?: string }>
}) {
  const generatedId = useId()
  const id = children.props.id ?? generatedId
  const hintId = hint ? `${id}-hint` : undefined
  const describedBy = [children.props['aria-describedby'], hintId].filter(Boolean).join(' ') || undefined
  return <div className="field">
    <label className="field-label" htmlFor={id}>{label}</label>
    {cloneElement(children, { id, 'aria-describedby': describedBy })}
    {hint && <span className="field-hint" id={hintId}>{hint}</span>}
  </div>
}

export function RowList({ children }: { children: ReactNode }) {
  return <ul className="rows">{children}</ul>
}

export function Pill({ value, tone }: { value?: string | null; tone?: 'positive' | 'danger' }) {
  const { t } = usePreferences()
  if (!value) return null
  return <span className={`pill${tone ? ` pill-${tone}` : ''}`}>{valueLabel(t, value)}</span>
}

export function ExternalLink({ url, className, children }: { url?: string; className?: string; children: ReactNode }) {
  const href = safeLink(url)
  if (!href) return null
  if (href.startsWith('/')) return <a href={href} className={className}>{children}</a>
  return <a href={href} className={className} target="_blank" rel="noopener noreferrer">{children}</a>
}

export function Avatar({ name, url, size = 36 }: { name: string; url?: string; size?: number }) {
  const [failed, setFailed] = useState<string>()
  const src = safeLink(url)
  return <span className="avatar" style={{ width: size, height: size }} aria-hidden="true">
    {src && failed !== src
      ? <img src={src} width={size} height={size} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(src)} />
      : name.trim().slice(0, 1).toUpperCase() || '?'}
  </span>
}

export function ProjectIcon({ media, size = 58 }: { media?: Media; size?: number }) {
  const [failed, setFailed] = useState<string>()
  const src = safeLink(media?.url)
  return <span className="project-icon" style={{ width: size, height: size }} aria-hidden="true">
    {src && failed !== src
      ? <img src={src} width={size} height={size} alt="" loading="lazy" decoding="async" onError={() => setFailed(src)} />
      : <Package size={Math.round(size * 0.46)} strokeWidth={1.65} />}
  </span>
}

export function People({ people }: { people: Person[] }) {
  return <>{people.map((person, index) => <span key={`${person.username ?? person.name}-${index}`}>
    {index > 0 && ', '}
    {person.username ? <Link to={`/users/${segment(person.username)}`}>{person.name}</Link> : person.name}
  </span>)}</>
}

export function Pagination({ data, setPage }: { data?: PageData; setPage: (page: number) => void }) {
  const { t, number } = usePreferences()
  if (!data || data.total <= data.pageSize || data.pageSize <= 0) return null
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize))
  return <nav className="pagination" aria-label={t('Pagination', '分页')}>
    <button className="button" type="button" disabled={data.page <= 1} onClick={() => setPage(data.page - 1)}>
      <ChevronLeft size={17} /><span>{t('Previous', '上一页')}</span>
    </button>
    <span aria-live="polite">{number(data.page)} / {number(pages)}</span>
    <button className="button" type="button" disabled={data.page >= pages} onClick={() => setPage(data.page + 1)}>
      <span>{t('Next', '下一页')}</span><ChevronRight size={17} />
    </button>
  </nav>
}

export function NotFound() {
  const { t } = usePreferences()
  return <div className="container narrow page-flow standalone">
    <Meta title={t('Page not found', '页面不存在')} noIndex />
    <PageTitle title={t('Page not found', '页面不存在')} />
    <Empty title={t('This page could not be found', '找不到此页面')} detail={t('The link may be out of date.', '此链接可能已经失效。')}>
      <Link className="button button-primary" to="/discover">{t('Discover mods', '发现模组')}</Link>
    </Empty>
  </div>
}
