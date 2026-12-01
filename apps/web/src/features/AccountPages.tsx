import { Bell, CheckCheck, FolderOpen, GitFork, Heart, LockKeyhole, Plus, Trash2, UserPlus, UsersRound } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ProjectList } from '../components/ProjectList'
import { ReportForm } from '../components/ReportForm'
import { SessionGate } from '../components/SessionGate'
import {
  ActionFeedback, Avatar, Empty, Failure, Field, InlineNotice, Loading, Meta, NotFound, PageTitle, Pagination, People, Pill, RowList, Spinner,
} from '../components/ui'
import { PreferenceFields } from '../layouts/Shell'
import { ApiError, apiBase, queryUrl, sameOriginPath, segment, useAction, useQuery } from '../lib/api'
import { usePreferences } from '../lib/localize'
import { useSession } from '../lib/session'
import type { Collection, Notification, Project, PublicUser } from '../lib/types'

export function LoginPage() {
  const { user, me, config, configuration } = useSession()
  const { t } = usePreferences()
  const [params] = useSearchParams()
  const next = sameOriginPath(params.get('returnTo'), '/')
  const rejected = params.get('error') === 'github_denied'
  const oauthReady = config.oauthEnabled ?? config.githubOauthConfigured

  return <div className="container narrow standalone page-flow login-page">
    <Meta title={t('Sign in', '登录')} noIndex />
    <PageTitle title={t('Sign in', '登录')} description={t('Use GitHub to manage projects, collections, and comments.', '使用 GitHub 账户管理项目、合集和评论。')} />
    <section className="panel content-panel form-stack">
      {me.loading || (!user && configuration.loading) ? <Loading rows={1} /> : user
        ? <><p>{t(`Signed in as @${user.username}.`, `已使用 @${user.username} 登录。`)}</p><div><Link className="button button-primary" to={next}>{t('Continue', '继续')}</Link></div></>
        : <>
          {rejected && <InlineNotice tone="danger">{t('GitHub authorization was canceled. Start sign-in again to continue.', 'GitHub 授权已取消。请重新登录后继续。')}</InlineNotice>}
          {configuration.error ? <Failure error={configuration.error} retry={configuration.retry} /> : oauthReady === false
            ? <InlineNotice>{t('GitHub sign-in is unavailable on this deployment. Public browsing and downloads remain available.', '当前站点暂未提供 GitHub 登录。你仍然可以浏览和下载公开资源。')}</InlineNotice>
            : <div><a className="button button-primary" href={queryUrl('/api/auth/github/start', { returnTo: next })}><GitFork size={17} />{t('Continue with GitHub', '使用 GitHub 登录')}</a></div>}
          <p className="muted">{t('GitHub availability may vary in mainland China. Browsing and downloads do not require an account.', '中国大陆访问 GitHub 的可用性因网络而异。浏览和下载无需登录。')}</p>
        </>}
      <div className="action-row"><Link className="action-link" to="/privacy">{t('Privacy policy', '隐私政策')}</Link><Link className="action-link" to="/terms">{t('Terms of service', '服务条款')}</Link></div>
    </section>
  </div>
}

function SettingsContent() {
  const { t } = usePreferences()
  const { user, me, write, logout } = useSession()
  const update = useAction()
  const logoutAction = useAction()
  if (!user) return null

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    void update.run(() => write(`${apiBase}/me`, {
      method: 'PATCH', json: { displayName: String(form.get('displayName')).trim(), bio: String(form.get('bio')).trim() },
    }), me.retry)
  }

  return <div className="container narrow standalone page-flow">
    <Meta title={t('Account settings', '账户设置')} noIndex />
    <PageTitle title={t('Account settings', '账户设置')} />
    <form className="panel content-panel form-stack" onSubmit={save}>
      <h2>{t('Public profile', '公开主页')}</h2>
      <div className="profile-heading"><Avatar name={user.displayName || user.username} url={user.avatarUrl} size={44} /><Link to={`/users/${segment(user.username)}`}>@{user.username}</Link></div>
      <Field label={t('Display name', '显示名称')}><input name="displayName" defaultValue={user.displayName ?? user.username} required minLength={1} maxLength={80} autoComplete="nickname" /></Field>
      <Field label={t('Bio', '个人简介')}><textarea name="bio" defaultValue={user.bio ?? ''} rows={4} maxLength={800} /></Field>
      <ActionFeedback action={update} />
      <div><button className="button button-primary" type="submit" disabled={update.pending}>{update.pending && <Spinner />}{t('Save profile', '保存主页')}</button></div>
    </form>
    <section className="panel content-panel form-stack">
      <h2>{t('Appearance and language', '外观与语言')}</h2>
      <div className="form-grid"><PreferenceFields /></div>
    </section>
    <section className="panel content-panel form-stack">
      <h2>{t('Session', '会话')}</h2>
      <div><button className="button" type="button" disabled={logoutAction.pending} onClick={() => void logoutAction.run(logout)}><LockKeyhole size={17} />{t('Sign out', '退出登录')}</button></div>
      {Boolean(logoutAction.error) && <Failure error={logoutAction.error} />}
    </section>
  </div>
}

export function SettingsPage() { return <SessionGate><SettingsContent /></SessionGate> }

function CollectionList({ collections }: { collections: Collection[] }) {
  const { t, number } = usePreferences()
  return <RowList>{collections.map((collection) => <li className="item-row" key={collection.id}>
    <div className="item-copy">
      <Link className="action-link" to={`/collections/${segment(collection.id)}`}><FolderOpen size={17} />{collection.name}</Link>
      {collection.description && <p>{collection.description}</p>}
      {typeof collection.itemCount === 'number' && <small>{t(`${number(collection.itemCount)} resources`, `${number(collection.itemCount)} 个资源`)}</small>}
    </div>
    <Pill value={collection.visibility} />
  </li>)}</RowList>
}

function CollectionFields({ collection }: { collection?: Collection }) {
  const { t } = usePreferences()
  return <>
    <Field label={t('Collection name', '合集名称')}><input name="name" required defaultValue={collection?.name ?? ''} maxLength={80} /></Field>
    <Field label={t('Description', '介绍')}><textarea name="description" rows={3} defaultValue={collection?.description ?? ''} maxLength={1000} /></Field>
    <Field label={t('Visibility', '可见性')}><select name="visibility" defaultValue={collection?.visibility ?? 'private'}>
      <option value="private">{t('Private', '私有')}</option><option value="public">{t('Public', '公开')}</option>
    </select></Field>
  </>
}

function collectionForm(form: FormData) {
  return { name: String(form.get('name')).trim(), description: String(form.get('description')).trim(), visibility: form.get('visibility') }
}

function LibraryContent() {
  const { t } = usePreferences()
  const { write } = useSession()
  const [params, setParams] = useSearchParams()
  const [showCreate, setShowCreate] = useState(false)
  const section = params.get('tab') ?? 'favorites'
  const page = params.get('page')
  const favorites = useQuery<Project[]>(section === 'favorites' ? queryUrl(`${apiBase}/me/favorites`, { page: page ?? undefined }) : null)
  const collections = useQuery<Collection[]>(section === 'collections' ? queryUrl(`${apiBase}/me/collections`, { page: page ?? undefined }) : null)
  const follows = useQuery<PublicUser[]>(section === 'following' ? queryUrl(`${apiBase}/me/follows`, { page: page ?? undefined }) : null)
  const action = useAction()
  const navigate = useNavigate()
  const tabs = [
    ['favorites', t('Saved mods', '收藏的模组'), Heart],
    ['collections', t('Collections', '合集'), FolderOpen],
    ['following', t('Following', '关注的作者'), UsersRound],
  ] as const

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = collectionForm(new FormData(event.currentTarget))
    void action.run(() => write<Collection>(`${apiBase}/me/collections`, { method: 'POST', json: fields }),
      (collection) => navigate(`/collections/${segment(collection.id)}`))
  }

  function setPage(next: number) {
    setParams({ tab: section, page: String(next) })
  }

  return <div className="container narrow standalone page-flow">
    <Meta title={t('Library', '我的收藏')} noIndex />
    <PageTitle title={t('Library', '我的收藏')} />
    <nav className="tabs" aria-label={t('Library pages', '收藏页面')}>{tabs.map(([key, label, Icon]) =>
      <Link className={key === section ? 'active' : undefined} aria-current={key === section ? 'page' : undefined} key={key} to={queryUrl('/library', { tab: key })}><Icon size={17} />{label}</Link>)}</nav>
    {section === 'favorites' && (favorites.loading ? <Loading /> : favorites.error ? <Failure error={favorites.error} retry={favorites.retry} />
      : favorites.data?.length ? <><ProjectList projects={favorites.data} /><Pagination data={favorites.pagination} setPage={setPage} /></>
        : <Empty icon={Heart} title={t('No saved mods', '还没有收藏模组')} detail={t('Save a mod to find it here later.', '收藏模组后可在这里快速找到。')}><Link className="button" to="/discover">{t('Browse mods', '浏览模组')}</Link></Empty>)}
    {section === 'collections' && <>
      <div><button className="button button-primary" type="button" aria-expanded={showCreate} aria-controls="create-collection"
        onClick={() => { action.reset(); setShowCreate(!showCreate) }}><Plus size={17} />{t('New collection', '新建合集')}</button></div>
      {showCreate && <form className="form-panel form-stack" id="create-collection" onSubmit={create}>
        <CollectionFields /><ActionFeedback action={action} /><div><button className="button button-primary" type="submit" disabled={action.pending}>{action.pending && <Spinner />}{t('Create collection', '创建合集')}</button></div>
      </form>}
      {collections.loading ? <Loading /> : collections.error ? <Failure error={collections.error} retry={collections.retry} />
        : collections.data?.length ? <><CollectionList collections={collections.data} /><Pagination data={collections.pagination} setPage={setPage} /></>
          : <Empty compact icon={FolderOpen} title={t('No collections yet', '还没有合集')} />}
    </>}
    {section === 'following' && (follows.loading ? <Loading /> : follows.error ? <Failure error={follows.error} retry={follows.retry} />
      : follows.data?.length ? <><RowList>{follows.data.map((author) => <li className="item-row" key={author.username}>
        <Link className="action-link" to={`/users/${segment(author.username)}`}><Avatar name={author.displayName || author.username} url={author.avatarUrl} size={30} />{author.displayName || author.username}</Link>
      </li>)}</RowList><Pagination data={follows.pagination} setPage={setPage} /></>
        : <Empty compact icon={UsersRound} title={t('You are not following any authors yet', '暂未关注作者')} />)}
  </div>
}

export function LibraryPage() { return <SessionGate><LibraryContent /></SessionGate> }

function CollectionEditor({ collection, refresh }: { collection: Collection; refresh: () => void }) {
  const { write } = useSession()
  const { t } = usePreferences()
  const edit = useAction()
  const item = useAction()
  const removal = useAction()
  const navigate = useNavigate()
  const [confirm, setConfirm] = useState(false)
  const [open, setOpen] = useState(false)
  const path = `${apiBase}/collections/${segment(collection.id)}`

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = collectionForm(new FormData(event.currentTarget))
    void edit.run(() => write(path, { method: 'PATCH', json: fields }), refresh)
  }
  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const projectId = String(new FormData(form).get('projectId')).trim()
    void item.run(() => write(`${path}/items`, { method: 'POST', json: { projectId } }), () => { form.reset(); refresh() })
  }

  return <>
    <button type="button" className="button" aria-expanded={open} aria-controls="collection-editor" onClick={() => setOpen(!open)}>{t('Manage collection', '管理合集')}</button>
    {open && <section className="form-panel form-stack" id="collection-editor">
      <form className="form-stack" onSubmit={save}><h2>{t('Collection settings', '合集设置')}</h2>
        <CollectionFields collection={collection} /><ActionFeedback action={edit} />
        <div><button className="button button-primary" type="submit" disabled={edit.pending}>{edit.pending && <Spinner />}{t('Save collection', '保存合集')}</button></div>
      </form>
      <form className="form-stack" onSubmit={add}>
        <h2>{t('Add a mod', '添加模组')}</h2>
        <Field label={t('Project ID', '项目 ID')} hint={t('Find the ID at the end of the mod’s URL.', '项目 ID 位于模组页面的地址中。')}>
          <input name="projectId" required maxLength={64} autoCapitalize="none" />
        </Field>
        <ActionFeedback action={item} message={t('Mod added to the collection.', '模组已添加到合集。')} />
        <div><button className="button" type="submit" disabled={item.pending}>{item.pending ? <Spinner /> : <Plus size={17} />}{t('Add to collection', '添加到合集')}</button></div>
      </form>
      <div className="action-row">{confirm ? <>
        <button className="button button-danger" type="button" disabled={removal.pending} onClick={() =>
          void removal.run(() => write(path, { method: 'DELETE' }), () => navigate('/library?tab=collections'))}>{t('Confirm deletion', '确认删除')}</button>
        <button className="button" type="button" onClick={() => setConfirm(false)}>{t('Cancel', '取消')}</button>
      </> : <button className="button button-danger" type="button" onClick={() => setConfirm(true)}><Trash2 size={16} />{t('Delete collection', '删除合集')}</button>}</div>
      <ActionFeedback action={removal} />
    </section>}
  </>
}

function CollectionItem({ item, collectionId, refresh }: { item: Project; collectionId: string; refresh: () => void }) {
  const { t } = usePreferences()
  const { write } = useSession()
  const action = useAction()
  return <li className="item-row">
    <Link to={`/mods/${segment(item.id)}`}>{item.name}</Link>
    <button className="button button-quiet" type="button" disabled={action.pending} onClick={() =>
      void action.run(() => write(`${apiBase}/collections/${segment(collectionId)}/items/${segment(item.id)}`, { method: 'DELETE' }), refresh)}>
      <Trash2 size={15} />{t('Remove', '移除')}
    </button>
    {Boolean(action.error) && <Failure error={action.error} />}
  </li>
}

export function CollectionPage() {
  const { id = '' } = useParams()
  const { t } = usePreferences()
  const { user } = useSession()
  const [params, setParams] = useSearchParams()
  const result = useQuery<Collection>(queryUrl(`${apiBase}/collections/${segment(id)}`, { page: params.get('page') ?? undefined }))
  if (result.error instanceof ApiError && result.error.status === 404) return <NotFound />
  const collection = result.data
  const isOwner = Boolean(user && collection?.owner?.username?.toLowerCase() === user.username.toLowerCase())
  const projects = collection?.projects ?? collection?.items?.flatMap((item) => 'projectId' in item ? (item.project ? [item.project] : []) : [item]) ?? []

  return <div className="container narrow standalone page-flow">
    <Meta title={collection?.name ?? t('Collection', '合集')} description={collection?.description} noIndex={collection?.visibility === 'private'} />
    {result.loading ? <Loading /> : result.error ? <Failure error={result.error} retry={result.retry} /> : collection && <>
      <PageTitle title={collection.name} description={collection.description} actions={<Pill value={collection.visibility} />} />
      {collection.owner && <p className="muted">{t('Curated by', '创建者')} <People people={[collection.owner]} /></p>}
      {isOwner && <CollectionEditor key={collection.id} collection={collection} refresh={result.retry} />}
      {projects.length ? isOwner ? <RowList>{projects.map((project) =>
        <CollectionItem key={project.id} item={project} collectionId={collection.id} refresh={result.retry} />)}</RowList>
        : <ProjectList projects={projects} /> : <Empty icon={FolderOpen} title={t('No mods in this collection yet', '此合集暂未添加模组')} />}
      <Pagination data={result.pagination} setPage={(page) => setParams({ page: String(page) })} />
    </>}
  </div>
}

export function UserProfilePage() {
  const { username = '' } = useParams()
  const { t, number } = usePreferences()
  const { user, write } = useSession()
  const { pathname } = useLocation()
  const [params, setParams] = useSearchParams()
  const path = `${apiBase}/users/${segment(username)}`
  const result = useQuery<PublicUser>(queryUrl(path, { page: params.get('page') ?? undefined }))
  const action = useAction()
  if (result.error instanceof ApiError && result.error.status === 404) return <NotFound />
  const profile = result.data
  const name = profile?.displayName || profile?.username
  const isOwn = user?.username.toLowerCase() === profile?.username.toLowerCase()
  const page = Math.max(1, Number(params.get('page')) || 1)
  const pageSize = 20
  const total = Math.max(profile?.projectCount ?? 0, profile?.collectionCount ?? 0)

  return <div className="container narrow standalone page-flow">
    <Meta title={name ?? t('Community profile', '社区主页')} description={profile?.bio} image={profile?.avatarUrl} />
    {result.loading ? <Loading /> : result.error ? <Failure error={result.error} retry={result.retry} /> : profile && <>
      <div className="profile-heading">
        <Avatar name={name ?? username} url={profile.avatarUrl} size={70} />
        <div><h1>{name}</h1><p className="muted">@{profile.username}</p></div>
        <div className="action-row">{isOwn ? <Link className="button" to="/settings">{t('Edit profile', '编辑主页')}</Link>
          : user ? <button className="button button-primary" type="button" aria-pressed={Boolean(profile.following)} disabled={action.pending}
            onClick={() => void action.run(() => write(`${path}/follow`, { method: profile.following ? 'DELETE' : 'POST' }), result.retry)}>
            {action.pending ? <Spinner /> : <UserPlus size={17} />}{profile.following ? t('Unfollow', '取消关注') : t('Follow', '关注')}
          </button> : <Link className="button" to={queryUrl('/login', { returnTo: pathname })}><UserPlus size={17} />{t('Sign in to follow', '登录后关注')}</Link>}</div>
      </div>
      {typeof profile.followerCount === 'number' && <p className="muted">{t(`${number(profile.followerCount)} followers`, `${number(profile.followerCount)} 位关注者`)}</p>}
      {profile.bio && <p className="plain-text">{profile.bio}</p>}
      {Boolean(action.error) && <Failure error={action.error} />}
      <section className="form-stack"><h2>{t('Published projects', '已发布项目')}</h2>
        {profile.projects?.length ? <ProjectList projects={profile.projects} /> : <Empty compact title={t('No published projects', '没有已发布的项目')} />}</section>
      <section className="form-stack"><h2>{t('Public collections', '公开合集')}</h2>
        {profile.collections?.length ? <CollectionList collections={profile.collections} /> : <Empty compact icon={FolderOpen} title={t('No public collections', '没有公开合集')} />}</section>
      <Pagination data={total ? { page, pageSize, total } : undefined} setPage={(next) => setParams({ page: String(next) })} />
      {user && !isOwn && <ReportForm targetType="user" targetId={profile.username} />}
    </>}
  </div>
}

function NotificationRow({ notification, refresh }: { notification: Notification; refresh: () => void }) {
  const { t, date } = usePreferences()
  const { write } = useSession()
  const action = useAction()
  const read = Boolean(notification.read ?? notification.readAt)
  const link = notification.url ? sameOriginPath(notification.url, '') : ''
  const title = notification.title || t('Community notification', '社区通知')
  const body = notification.body ?? notification.message
  return <li className="item-row notification-row">
    <div className="item-copy">
      {link ? <Link to={link}>{title}</Link> : <strong>{title}</strong>}
      {body && <p>{body}</p>}
      <small><time dateTime={notification.createdAt}>{date(notification.createdAt)}</time> · {read ? t('Read', '已读') : t('Unread', '未读')}</small>
      {Boolean(action.error) && <Failure error={action.error} />}
    </div>
    <button className="button" type="button" disabled={action.pending} onClick={() => void action.run(
      () => write(`${apiBase}/me/notifications/${segment(notification.id)}`, { method: 'PATCH', json: { read: !read } }), refresh,
    )}>{read ? t('Mark unread', '标为未读') : t('Mark read', '标为已读')}</button>
  </li>
}

function NotificationsContent() {
  const { t } = usePreferences()
  const { write } = useSession()
  const [params, setParams] = useSearchParams()
  const unread = params.get('unread') === 'true'
  const result = useQuery<Notification[]>(queryUrl(`${apiBase}/me/notifications`, { unread: unread ? 'true' : undefined, page: params.get('page') ?? undefined }))
  const action = useAction()
  return <div className="container narrow standalone page-flow">
    <Meta title={t('Notifications', '通知中心')} noIndex />
    <PageTitle title={t('Notifications', '通知中心')} actions={result.data?.some((item) => !(item.read ?? item.readAt))
      ? <button className="button" type="button" disabled={action.pending}
        onClick={() => void action.run(() => write(`${apiBase}/me/notifications/read-all`, { method: 'POST' }), result.retry)}><CheckCheck size={17} />{t('Mark all as read', '全部标为已读')}</button> : undefined} />
    <label className="choice"><input type="checkbox" checked={unread} onChange={(event) => setParams(event.target.checked ? { unread: 'true' } : {})} />{t('Unread only', '仅未读')}</label>
    <ActionFeedback action={action} />
    {result.loading ? <Loading /> : result.error ? <Failure error={result.error} retry={result.retry} /> : result.data?.length
      ? <RowList>{result.data.map((notification) => <NotificationRow key={notification.id} notification={notification} refresh={result.retry} />)}</RowList>
      : <Empty icon={Bell} title={unread ? t('You’re up to date', '没有未读通知') : t('No notifications yet', '暂无通知')} />}
    <Pagination data={result.pagination} setPage={(page) => setParams(unread ? { unread: 'true', page: String(page) } : { page: String(page) })} />
  </div>
}
export function NotificationsPage() { return <SessionGate><NotificationsContent /></SessionGate> }
