import {
  ArrowDownToLine, ArrowLeft, ArrowUpRight, BookOpen, CalendarClock, Code2, Download, Heart, Images, MessageSquare,
  Package, Send, Share2, Trash2,
} from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, NavLink, Outlet, useLocation, useOutletContext, useParams, useSearchParams } from 'react-router-dom'
import { Markdown } from '../components/Markdown'
import { ReportForm } from '../components/ReportForm'
import {
  ActionFeedback, Avatar, Empty, ExternalLink, Failure, Field, InlineNotice, Loading, Meta, NotFound, Pagination,
  People, Pill, ProjectIcon, RowList, Spinner,
} from '../components/ui'
import { ApiError, apiBase, queryUrl, safeLink, segment, useAction, useQuery } from '../lib/api'
import { usePreferences, valueLabel } from '../lib/localize'
import { canReview, useSession } from '../lib/session'
import type { Comment, Project, Relation, Version } from '../lib/types'

const modRoot = (id: string) => `/mods/${segment(id)}`
const modAPI = (id: string) => `${apiBase}/mods/${segment(id)}`

function useProject() {
  return useOutletContext<Project>()
}

function SaveAction({ project }: { project: Project }) {
  const { t } = usePreferences()
  const { user, write } = useSession()
  const { pathname, search } = useLocation()
  const results = useQuery<(Project | { projectId: string; project?: Project })[]>(user ? queryUrl(`${apiBase}/me/favorites`, { projectId: project.id }) : null)
  const [localSaved, setLocalSaved] = useState<boolean>()
  const action = useAction()
  const saved = localSaved ?? Boolean(results.data?.some((entry) => ('projectId' in entry ? entry.projectId : entry.id) === project.id))

  if (!user) return <Link className="button" to={queryUrl('/login', { returnTo: pathname + search })}><Heart size={17} />{t('Save', '收藏')}</Link>

  function toggle() {
    void action.run(() => saved
      ? write(`${apiBase}/me/favorites/${segment(project.id)}`, { method: 'DELETE' })
      : write(`${apiBase}/me/favorites`, { method: 'POST', json: { projectId: project.id } }),
    () => setLocalSaved(!saved))
  }

  return <div className="inline-action">
    <button className="button" type="button" aria-pressed={saved} disabled={action.pending || results.loading} onClick={toggle}>
      {action.pending ? <Spinner /> : <Heart size={17} fill={saved ? 'currentColor' : 'none'} />}<span>{saved ? t('Saved', '已收藏') : t('Save', '收藏')}</span>
    </button>
    {Boolean(action.error) && <Failure error={action.error} />}
    {Boolean(results.error) && <Failure error={results.error} retry={results.retry} />}
  </div>
}

function ShareAction() {
  const { t } = usePreferences()
  const action = useAction()
  const [copied, setCopied] = useState(false)
  async function share() {
    const url = window.location.href
    setCopied(false)
    if (navigator.share) {
      try {
        await navigator.share({ url, title: document.title })
        return
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return
      }
    }
    if (!navigator.clipboard) throw new Error(t('Copy the address from your browser’s address bar.', '请从浏览器地址栏复制链接。'))
    await navigator.clipboard.writeText(url)
    setCopied(true)
  }

  return <div className="inline-action">
    <button className="button" type="button" onClick={() => void action.run(share)} disabled={action.pending}>
      <Share2 size={17} />{copied ? t('Link copied', '链接已复制') : t('Share', '分享')}
    </button>
    <span role="status" className="sr-only">{copied ? t('Link copied', '链接已复制') : ''}</span>
    {Boolean(action.error) && <Failure error={action.error} />}
  </div>
}

export function ModLayout() {
  const { id = '' } = useParams()
  const { t, date, number } = usePreferences()
  const project = useQuery<Project>(id ? modAPI(id) : null)
  if (project.error instanceof ApiError && project.error.status === 404) return <NotFound />
  if (project.loading || project.error || !project.data) return <div className="container page-flow standalone">
    {project.error ? <Failure error={project.error} retry={project.retry} /> : <Loading />}
  </div>
  const data = project.data
  const root = modRoot(data.id)
  const withdrawn = ['revoked', 'delisted', 'archived'].includes(data.status)
  const tabs = [
    { to: root, label: t('Overview', '概览'), icon: BookOpen },
    { to: `${root}/versions`, label: t('Versions', '历史版本'), icon: Package },
    { to: `${root}/gallery`, label: t('Gallery', '截图'), icon: Images },
    { to: `${root}/changelog`, label: t('Changelog', '更新日志'), icon: CalendarClock },
    { to: `${root}/comments`, label: t('Comments', '评论'), icon: MessageSquare },
  ]
  return <div className="container project-page page-flow">
    <Meta title={data.name} description={data.summary} image={data.icon?.url} />
    <Link className="back-link" to="/discover"><ArrowLeft size={15} />{t('Discover mods', '发现模组')}</Link>
    <header className="project-heading">
      <ProjectIcon media={data.icon} size={86} />
      <div className="project-identity">
        <div className="project-name"><h1>{data.name}</h1>{data.status && data.status !== 'published' && <Pill value={data.status} tone={withdrawn ? 'danger' : undefined} />}</div>
        {data.authors?.length > 0 && <p className="project-authors">{t('By', '作者')} <People people={data.authors} /></p>}
        {data.summary && <p className="project-summary">{data.summary}</p>}
      </div>
      <div className="project-actions action-row">
        {!withdrawn && <Link className="button button-primary" to={`${root}/versions`}><Download size={18} />{t('Download', '下载')}</Link>}
        <SaveAction key={data.id} project={data} />
        <ShareAction />
      </div>
    </header>
    <ul className="project-facts topline">
      {typeof data.downloadRequests === 'number' && <li><Download size={16} /><strong>{number(data.downloadRequests)}</strong> {t('download link requests', '次下载链接请求')}</li>}
      {typeof data.favoriteCount === 'number' && <li><Heart size={16} /><strong>{number(data.favoriteCount)}</strong> {t('favorites', '次收藏')}</li>}
      {data.updatedAt && <li><CalendarClock size={16} />{t('Updated', '更新于')} <time dateTime={data.updatedAt}>{date(data.updatedAt)}</time></li>}
    </ul>
    {withdrawn && <InlineNotice tone="danger">{t('This project has been withdrawn from distribution.', '此项目已停止分发。')}</InlineNotice>}
    <nav className="tabs" aria-label={t('Project pages', '项目页面')}>
      {tabs.map(({ to, label, icon: Icon }, index) => <NavLink end={index === 0} key={to} to={to}><Icon size={17} />{label}</NavLink>)}
    </nav>
    <Outlet context={data} />
  </div>
}

function Relations({ items }: { items: Relation[] }) {
  const { t } = usePreferences()
  if (!items.length) return <p className="muted">{t('None declared.', '未声明。')}</p>
  return <ul className="relation-list">{items.map((item, index) => {
    if (typeof item === 'string') return <li key={index}>{item}</li>
    const id = item.projectId ?? item.modId ?? item.id
    return <li key={index}>{id ? <Link to={modRoot(id)}>{item.name ?? id}</Link> : item.name}
      {item.version && <code>{item.version}</code>}{item.reason && <span>{item.reason}</span>}
      {item.optional && <span className="pill">{t('Optional', '可选')}</span>}</li>
  })}</ul>
}

function StringList({ values }: { values?: string[] }) {
  return <>{values?.length ? values.join(', ') : '—'}</>
}

export function OverviewPage() {
  const project = useProject()
  const { t } = usePreferences()
  const latest = project.versions?.find((version) => !version.revoked)
  return <div className="detail-columns">
    <section className="detail-main" aria-labelledby="overview-title">
      <h2 id="overview-title">{t('About this mod', '模组介绍')}</h2>
      {project.description ? <Markdown>{project.description}</Markdown> : <p className="muted">{t('The author has not provided a description.', '作者尚未提供项目介绍。')}</p>}
      {latest && <section className="project-compatibility">
        <h2>{t('Latest version compatibility', '最新版本兼容性')}</h2>
        <dl className="key-values">
          <div><dt>{t('Game versions', '游戏版本')}</dt><dd><StringList values={latest.gameVersions} /></dd></div>
          <div><dt>{t('Platforms', '支持平台')}</dt><dd>{latest.platforms?.map((platform) => valueLabel(t, platform)).join(', ') || '—'}</dd></div>
          <div><dt>{t('Mod API', '模组 API')}</dt><dd>{latest.apiVersion ?? '—'}</dd></div>
        </dl>
      </section>}
      <div className="detail-sections">
        <section><h2>{t('Dependencies', '依赖关系')}</h2>{latest
          ? <Relations items={latest.dependencies ?? []} />
          : <Link to={`${modRoot(project.id)}/versions`}>{t('View dependencies by version', '按版本查看依赖')}</Link>}
        </section>
        <section><h2>{t('Conflicts', '冲突说明')}</h2>{latest
          ? <Relations items={latest.conflicts ?? []} />
          : <Link to={`${modRoot(project.id)}/versions`}>{t('View conflicts by version', '按版本查看冲突')}</Link>}
        </section>
      </div>
    </section>
    <aside className="detail-aside">
      <section className="panel side-panel">
        <h2>{t('Project information', '项目信息')}</h2>
        <dl className="key-values">
          <div><dt>{t('Internal ID', '内部 ID')}</dt><dd><code>{project.internalId}</code></dd></div>
          <div><dt>{t('Type', '类型')}</dt><dd>{valueLabel(t, project.type)}</dd></div>
          <div><dt>{t('License', '许可证')}</dt><dd>{project.license || '—'}</dd></div>
          {project.maintainers?.length > 0 && <div><dt>{t('Maintainers', '共同维护者')}</dt><dd><People people={project.maintainers} /></dd></div>}
        </dl>
        {Boolean(project.categories?.length || project.tags?.length) && <div className="tag-list">
          {project.categories?.map((category) => <Link className="tag" key={`category-${category}`} to={queryUrl('/discover', { category })}>{valueLabel(t, category)}</Link>)}
          {project.tags?.map((tag) => <Link className="tag" key={`tag-${tag}`} to={queryUrl('/discover', { tag })}>{tag}</Link>)}
        </div>}
        <div className="project-links">
          <ExternalLink className="action-link" url={project.sourceUrl}><Code2 size={17} />{t('Source code', '源代码')}<ArrowUpRight size={15} /></ExternalLink>
          <ExternalLink className="action-link" url={project.issuesUrl}><MessageSquare size={17} />{t('Report an issue', '反馈问题')}<ArrowUpRight size={15} /></ExternalLink>
        </div>
      </section>
      <ReportForm targetType="project" targetId={project.id} />
    </aside>
  </div>
}

function prettyBytes(bytes: number, locale: string) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  const step = Math.min(3, bytes > 0 ? Math.floor(Math.log(bytes) / Math.log(1024)) : 0)
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: step ? 1 : 0 }).format(bytes / 1024 ** Math.max(0, step))} ${['B', 'KiB', 'MiB', 'GiB'][Math.max(0, step)]}`
}

function VersionDetails({ project, release }: { project: Project; release: Version }) {
  const { t, date, locale } = usePreferences()
  const { config } = useSession()
  const [mirror, setMirror] = useState('')
  const unavailable = Boolean(release.revoked) || ['revoked', 'delisted', 'archived'].includes(project.status)
  const selectedMirror = mirror ? Number(mirror) : undefined
  const href = release.file?.id ? queryUrl(`${apiBase}/download/${segment(release.file.id)}`, { mirror: selectedMirror }) : undefined
  const reason = typeof release.revoked === 'object' ? release.revoked.reason : undefined
  const mirrors = release.file?.mirrors ?? []
  function mirrorLabel(entry: typeof mirrors[number], index: number) {
    const url = safeLink(entry.url)
    return entry.name || (url && !url.startsWith('/') && new URL(url).hostname) || t(`Mirror ${index + 1}`, `镜像 ${index + 1}`)
  }

  return <article className="panel release-details">
    <div className="section-heading">
      <h2>{release.version}</h2>
      <div className="action-row"><Pill value={release.channel} />{unavailable && <Pill value="revoked" tone="danger" />}</div>
    </div>
    {unavailable && <InlineNotice tone="danger">{reason || t('This version is no longer available from the registry.', '此版本已停止通过注册中心分发。')}</InlineNotice>}
    <dl className="key-values version-values">
      <div><dt>{t('Game versions', '游戏版本')}</dt><dd><StringList values={release.gameVersions} /></dd></div>
      <div><dt>{t('Mod API', '模组 API')}</dt><dd>{release.apiVersion ?? '—'}</dd></div>
      <div><dt>{t('Platforms', '平台')}</dt><dd>{release.platforms?.map((platform) => valueLabel(t, platform)).join(', ') || '—'}</dd></div>
      <div><dt>{t('Released', '发布时间')}</dt><dd>{date(release.publishedAt)}</dd></div>
      {release.file && <><div><dt>{t('Package', '安装包')}</dt><dd>{release.file.name}</dd></div>
        <div><dt>{t('Size', '文件大小')}</dt><dd>{prettyBytes(release.file.size, locale)}</dd></div>
        <div className="values-wide"><dt>SHA-256</dt><dd><code className="hash">{release.file.sha256}</code></dd></div></>}
    </dl>
    {!unavailable && href && <div className="download-block">
      {mirrors.length > 0 && <Field label={t('Download source', '下载来源')}>
        <select value={mirror} onChange={(event) => setMirror(event.target.value)}>
          <option value="">{t('Primary GitHub release', 'GitHub 正式发布附件')}</option>
          {mirrors.map((entry, index) => <option key={entry.url} value={String(index)}>{mirrorLabel(entry, index)}</option>)}
        </select>
      </Field>}
      <div className="action-row">
        <a className="button button-primary" href={href}><ArrowDownToLine size={18} />{t('Download .hmod', '下载 .hmod')}</a>
        {config.clientDeepLinkEnabled && <a className="button" href={`nclr://mods/${segment(project.id)}?version=${segment(release.version)}`}><ArrowUpRight size={17} />{t('Open in NCLR', '在 NCLR 中打开')}</a>}
      </div>
      {!mirrors.length && <p className="muted small">{t('This version uses GitHub Releases. No reviewed mirror is available.', '此版本使用 GitHub Releases，暂无经过审核的镜像。')}</p>}
    </div>}
    <section className="release-section"><h3>{t('Changelog', '更新日志')}</h3>
      {release.changelog ? <Markdown>{release.changelog}</Markdown> : <p className="muted">{t('No changelog provided.', '未提供更新日志。')}</p>}
    </section>
    <div className="detail-sections">
      <section><h3>{t('Dependencies', '依赖关系')}</h3><Relations items={release.dependencies ?? []} /></section>
      <section><h3>{t('Conflicts', '冲突说明')}</h3><Relations items={release.conflicts ?? []} /></section>
    </div>
    <section className="release-section">
      <h3>{t('Declared capabilities', '声明的能力')}</h3>
      {release.capabilities?.length ? <ul className="tag-list">{release.capabilities.map((capability) => <li className="tag" key={capability}>{capability}</li>)}</ul> : <p className="muted">{t('None declared.', '未声明。')}</p>}
      <p className="muted small">{t('A package hash verifies file integrity. Choose mods from authors you trust.', '安装包哈希用于验证文件完整性，请选择你信任的作者。')}</p>
      {release.wasm && <details className="definition-details"><summary>{t('WASM metadata', 'WASM 元数据')}</summary>
        <pre>{typeof release.wasm === 'string' ? release.wasm : JSON.stringify(release.wasm, null, 2)}</pre></details>}
    </section>
  </article>
}

export function VersionsPage() {
  const project = useProject()
  const { t, date } = usePreferences()
  const [params] = useSearchParams()
  const query = useQuery<Version[]>(`${modAPI(project.id)}/versions`)
  const selected = params.get('version')
  const root = `${modRoot(project.id)}/versions`
  const versions = query.data ?? []
  const release = selected ? versions.find((version) => version.version === selected) : versions.find((version) => !version.revoked) ?? versions[0]
  const separate = useQuery<Version>(selected && query.data && !release ? `${modAPI(project.id)}/versions/${segment(selected)}` : null)
  const resolved = release ?? separate.data

  if (query.loading) return <Loading />
  if (query.error) return <Failure error={query.error} retry={query.retry} />
  if (versions.length === 0 && !selected) return <Empty title={t('No versions published', '尚未发布版本')} />
  return <div className="version-layout">
    <section className="versions-list" aria-labelledby="versions-title">
      <div className="section-heading"><h2 id="versions-title">{t('Versions', '历史版本')}</h2></div>
      <RowList>{versions.map((version) => <li key={version.version}>
        <Link className={`version-link${resolved?.version === version.version ? ' active' : ''}`}
          aria-current={resolved?.version === version.version ? 'true' : undefined}
          to={queryUrl(root, { version: version.version })}>
          <div><strong>{version.version}</strong><small>{date(version.publishedAt)}</small></div>
          <Pill value={version.revoked ? 'revoked' : version.channel} tone={version.revoked ? 'danger' : undefined} />
        </Link>
      </li>)}</RowList>
    </section>
    {resolved ? <VersionDetails release={resolved} key={resolved.version} project={project} />
      : separate.error ? <Failure error={separate.error} retry={separate.retry} /> : <Loading rows={1} />}
  </div>
}

export function GalleryPage() {
  const project = useProject()
  const { t } = usePreferences()
  const screenshots = project.screenshots?.filter((image) => safeLink(image.url)) ?? []
  return <section className="panel content-panel">
    <div className="section-heading"><h2>{t('Screenshots', '项目截图')}</h2></div>
    {screenshots.length ? <div className="gallery">
      {screenshots.map((image, index) => <figure key={image.url}>
        <ExternalLink url={image.url}><img loading="lazy" decoding="async" referrerPolicy="no-referrer"
          src={safeLink(image.url)} alt={image.alt || t(`Screenshot ${index + 1}`, `截图 ${index + 1}`)} /></ExternalLink>
        {image.alt && <figcaption>{image.alt}</figcaption>}
      </figure>)}
    </div> : <Empty compact icon={Images} title={t('No screenshots yet', '暂时没有截图')} />}
  </section>
}

export function ChangelogPage() {
  const project = useProject()
  const { t, date } = usePreferences()
  const versions = useQuery<Version[]>(`${modAPI(project.id)}/versions`)
  if (versions.loading) return <Loading />
  if (versions.error) return <Failure error={versions.error} retry={versions.retry} />
  const entries = versions.data?.filter((entry) => entry.changelog) ?? []
  return <section className="panel content-panel">
    <div className="section-heading"><h2>{t('Changelog', '更新日志')}</h2></div>
    {entries.length ? <div className="changelog">
      {entries.map((entry) => <article key={entry.version}>
        <header><h3><Link to={queryUrl(`${modRoot(project.id)}/versions`, { version: entry.version })}>{entry.version}</Link></h3><Pill value={entry.revoked ? 'revoked' : entry.channel} tone={entry.revoked ? 'danger' : undefined} /><time dateTime={entry.publishedAt}>{date(entry.publishedAt)}</time></header>
        <Markdown>{entry.changelog ?? ''}</Markdown>
      </article>)}
    </div> : <Empty compact icon={CalendarClock} title={t('No changelog entries yet', '暂时没有更新日志')} />}
  </section>
}

function CommentRow({ comment, refresh }: { comment: Comment; refresh: () => void }) {
  const { user, write } = useSession()
  const { t, date } = usePreferences()
  const action = useAction()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const username = comment.author?.username ?? comment.username
  const name = comment.author?.displayName || username || t('Community member', '社区成员')
  const mayDelete = user && (comment.canDelete || canReview(user) || Boolean(comment.authorId && comment.authorId === user.id)
    || Boolean(comment.author?.id && comment.author.id === user.id) || username === user.username)

  return <li className="comment-item">
    <Avatar name={name} url={comment.author?.avatarUrl} />
    <article className="comment-copy">
      <header>{username ? <Link to={`/users/${segment(username)}`}>{name}</Link> : <strong>{name}</strong>}
        <time dateTime={comment.createdAt}>{date(comment.createdAt)}</time></header>
      <p className="plain-text">{comment.body}</p>
      <div className="action-row">
        <ReportForm targetType="comment" targetId={comment.id} />
        {mayDelete && (confirmDelete ? <>
          <button className="button button-danger" type="button" disabled={action.pending} onClick={() =>
            void action.run(() => write(`${apiBase}/comments/${segment(comment.id)}`, { method: 'DELETE' }), refresh)}>{t('Delete comment', '删除评论')}</button>
          <button className="button button-quiet" type="button" onClick={() => setConfirmDelete(false)}>{t('Cancel', '取消')}</button>
        </> : <button className="button button-quiet" type="button" onClick={() => setConfirmDelete(true)}><Trash2 size={16} />{t('Delete', '删除')}</button>)}
      </div>
      {Boolean(action.error) && <Failure error={action.error} />}
    </article>
  </li>
}

export function CommentsPage() {
  const project = useProject()
  const { t } = usePreferences()
  const { user, write } = useSession()
  const { pathname } = useLocation()
  const [params, setParams] = useSearchParams()
  const result = useQuery<Comment[]>(queryUrl(`${modAPI(project.id)}/comments`, { page: params.get('page') ?? '1' }))
  const action = useAction()

  function post(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const body = String(new FormData(form).get('body')).trim()
    if (!body) return
    void action.run(() => write(`${modAPI(project.id)}/comments`, { method: 'POST', json: { body } }), () => {
      form.reset()
      if (params.has('page')) setParams({})
      else result.retry()
    })
  }

  return <section className="panel content-panel comments-panel">
    <div className="section-heading"><h2>{t('Discussion', '评论讨论')}</h2></div>
    {user ? <form className="form-stack comment-form" onSubmit={post}>
      <Field label={t('Write a comment', '发表评论')}><textarea name="body" rows={4} minLength={1} maxLength={3000} required /></Field>
      <div className="action-row"><button disabled={action.pending} className="button button-primary" type="submit">{action.pending ? <Spinner /> : <Send size={16} />}{t('Post comment', '发布评论')}</button></div>
      <ActionFeedback action={action} message={t('Comment posted.', '评论已发布。')} />
    </form> : <InlineNotice><Link to={queryUrl('/login', { returnTo: pathname })}>{t('Sign in to join the discussion.', '登录后参与讨论。')}</Link></InlineNotice>}
    {result.loading ? <Loading rows={2} /> : result.error ? <Failure error={result.error} retry={result.retry} />
      : result.data?.length ? <RowList>{result.data.map((comment) => <CommentRow key={comment.id} comment={comment} refresh={result.retry} />)}</RowList>
        : <Empty compact icon={MessageSquare} title={t('No comments yet', '暂时没有评论')} />}
    <Pagination data={result.pagination} setPage={(page) => setParams({ page: String(page) })} />
  </section>
}
