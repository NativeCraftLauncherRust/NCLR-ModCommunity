import { ClipboardList, FolderKanban, Search, ShieldAlert, Star, Trash2, UsersRound } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { SessionGate } from '../components/SessionGate'
import { ActionFeedback, Avatar, Empty, ExternalLink, Failure, Field, Loading, PageTitle, Pagination, Pill, RowList, Spinner } from '../components/ui'
import { apiBase, queryUrl, safeLink, segment, useAction, useQuery } from '../lib/api'
import { localized, usePreferences, valueLabel } from '../lib/localize'
import { canAdminister, canGrantRoles, useSession } from '../lib/session'
import type { Category, Project, PublicUser, Submission, Version } from '../lib/types'

interface ManagedUser extends PublicUser {
  disabled: boolean
  roles: string[]
  createdAt: string
}
const roles = ['developer', 'reviewer', 'admin']

function UserRow({ account, refresh }: { account: ManagedUser; refresh: () => void }) {
  const { t, date } = usePreferences()
  const { user, write } = useSession()
  const access = useAction()
  const grant = useAction()
  const own = user?.username.toLowerCase() === account.username.toLowerCase()
  const path = `${apiBase}/admin/users/${segment(account.username)}`
  const mayUpdate = !own && (canGrantRoles(user) || !account.roles.includes('admin'))

  function changeAccess(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    void access.run(() => write(path, { method: 'PATCH', json: { disabled: !account.disabled, reason: String(fields.get('reason')).trim() } }),
      () => { form.reset(); refresh() })
  }

  function changeRoles(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    void grant.run(() => write(`${path}/roles`, { method: 'PATCH', json: { roles: form.getAll('roles'), reason: String(form.get('reason')).trim() } }), refresh)
  }

  return <li className="admin-record">
    <div className="admin-record-header">
      <div className="project-main-row">
        <Avatar name={account.displayName || account.username} url={account.avatarUrl} />
        <div className="item-copy"><Link className="action-link" to={`/users/${segment(account.username)}`}>{account.displayName || account.username}</Link>
          <small>@{account.username} · {date(account.createdAt)}</small></div>
      </div>
      <div className="tag-list"><Pill value={account.disabled ? 'suspended' : 'active'} tone={account.disabled ? 'danger' : undefined} />
        {account.roles.map((role) => <Pill key={role} value={role} />)}</div>
    </div>
    {mayUpdate && <details className="definition-details"><summary>{t('Manage access', '管理访问权限')}</summary>
      <form className="form-stack" onSubmit={changeAccess}>
        <Field label={t('Reason for access change', '访问权限变更理由')}><input name="reason" required maxLength={500} /></Field>
        <div><button className={account.disabled ? 'button' : 'button button-danger'} disabled={access.pending} type="submit">
          {access.pending && <Spinner />}{account.disabled ? t('Restore account', '恢复账户') : t('Restrict account', '限制账户')}</button></div>
        <ActionFeedback action={access} />
      </form>
    </details>}
    {!own && canGrantRoles(user) && <details className="definition-details"><summary>{t('Manage roles', '管理角色')}</summary>
      <form className="form-stack" onSubmit={changeRoles}>
        <fieldset className="form-group"><legend>{t('Assigned roles', '分配的角色')}</legend>
          {roles.map((role) => <label className="choice" key={`${role}-${account.roles.join(',')}`}>
            <input type="checkbox" name="roles" value={role} defaultChecked={account.roles.includes(role)} />{valueLabel(t, role)}
          </label>)}</fieldset>
        <Field label={t('Role change reason', '角色变更理由')}><input name="reason" maxLength={500} required /></Field>
        <div><button className="button" disabled={grant.pending} type="submit">{grant.pending && <Spinner />}{t('Save roles', '保存角色')}</button></div>
        <ActionFeedback action={grant} />
      </form>
    </details>}
  </li>
}

function UsersContent() {
  const { t } = usePreferences()
  const [params, setParams] = useSearchParams()
  const search = params.get('q') ?? ''
  const status = params.get('status') ?? 'all'
  const result = useQuery<ManagedUser[]>(queryUrl(`${apiBase}/admin/users`, { q: search, status, page: params.get('page') ?? undefined }))
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    setParams({ q: String(fields.get('search')).trim(), status: String(fields.get('status')) })
  }
  return <>
    <PageTitle title={t('Users', '用户管理')} />
    <form className="form-panel form-stack" onSubmit={submit} key={params.toString()}>
      <div className="form-grid">
        <Field label={t('Name or GitHub username', '姓名或 GitHub 用户名')}><input type="search" name="search" defaultValue={search} maxLength={80} /></Field>
        <Field label={t('Account status', '账户状态')}><select name="status" defaultValue={status}>
          <option value="all">{t('All accounts', '全部账户')}</option><option value="active">{t('Active', '正常')}</option><option value="disabled">{t('Restricted', '受限')}</option>
        </select></Field>
      </div>
      <div><button type="submit" className="button"><Search size={16} />{t('Search accounts', '搜索账户')}</button></div>
    </form>
    {result.loading ? <Loading /> : result.error ? <Failure error={result.error} retry={result.retry} /> : result.data?.length
      ? <RowList>{result.data.map((account) => <UserRow key={account.username} account={account} refresh={result.retry} />)}</RowList>
      : <Empty compact icon={UsersRound} title={t('No matching accounts', '没有符合条件的账户')} />}
    <Pagination data={result.pagination} setPage={(page) => setParams({ q: search, status, page: String(page) })} />
  </>
}

export function AdminUsersPage() { return <SessionGate check={canAdminister}><UsersContent /></SessionGate> }

interface FeaturedEntry { projectId: string; position: number; project: Project | null }

function FeaturedRow({ entry, refresh }: { entry: FeaturedEntry; refresh: () => void }) {
  const { t } = usePreferences()
  const { write } = useSession()
  const removal = useAction()
  return <li className="item-row">
    <div className="item-copy"><Link to={`/mods/${segment(entry.projectId)}`}>{entry.project?.name ?? entry.projectId}</Link>
      <small>{t(`Display order ${entry.position}`, `显示顺序 ${entry.position}`)}</small></div>
    <button className="button button-quiet" type="button" disabled={removal.pending}
      onClick={() => void removal.run(() => write(`${apiBase}/admin/featured/${segment(entry.projectId)}`, { method: 'DELETE' }), refresh)}>
      <Trash2 size={16} />{t('Remove from featured', '从精选移除')}</button>
    {Boolean(removal.error) && <Failure error={removal.error} />}
  </li>
}

function FeaturedEditor() {
  const { t } = usePreferences()
  const { write } = useSession()
  const [page, setPage] = useState(1)
  const result = useQuery<FeaturedEntry[]>(queryUrl(`${apiBase}/admin/featured`, { page }))
  const save = useAction()
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    void save.run(() => write(`${apiBase}/admin/featured`, {
      method: 'POST', json: { projectId: String(fields.get('projectId')).trim(), position: Number(fields.get('position')) },
    }), result.retry)
  }
  return <section className="form-panel form-stack">
    <h2><span className="icon-heading"><Star size={18} />{t('Editor’s picks', '编辑精选')}</span></h2>
    <form className="form-stack" onSubmit={submit}>
      <div className="form-grid">
        <Field label={t('Project ID', '项目 ID')}><input name="projectId" maxLength={64} required autoCapitalize="none" /></Field>
        <Field label={t('Display order', '显示顺序')}><input name="position" type="number" min={0} max={49} defaultValue={0} required /></Field>
      </div>
      <div><button className="button" type="submit" disabled={save.pending}>{save.pending && <Spinner />}{t('Save featured project', '保存精选项目')}</button></div>
      <ActionFeedback action={save} />
    </form>
    {result.loading ? <Loading rows={1} /> : result.error ? <Failure error={result.error} retry={result.retry} />
      : result.data?.length ? <RowList>{result.data.map((entry) => <FeaturedRow entry={entry} key={entry.projectId} refresh={result.retry} />)}</RowList>
        : <Empty compact icon={Star} title={t('No featured projects', '没有精选项目')} />}
    <Pagination data={result.pagination} setPage={setPage} />
  </section>
}

function RevokeForm({ projectId }: { projectId: string }) {
  const { t } = usePreferences()
  const { write } = useSession()
  const [receipt, setReceipt] = useState<Submission>()
  const action = useAction()
  const versions = useQuery<Version[]>(projectId ? `${apiBase}/mods/${segment(projectId)}/versions` : null)

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    const id = String(fields.get('projectId')).trim()
    const version = String(fields.get('version') ?? '').trim()
    const reason = String(fields.get('reason')).trim()
    setReceipt(undefined)
    void action.run(() => write<Submission>(`${apiBase}/admin/projects/${segment(id)}/revoke`, {
      method: 'POST', json: { version: version || undefined, reason },
    }), setReceipt)
  }

  return <form className="form-panel form-stack revoke-panel" onSubmit={submit}>
    <h2><span className="icon-heading"><ShieldAlert size={18} />{t('Request Registry revocation', '申请注册中心撤销')}</span></h2>
    <p className="muted">{t('Submit a revocation of one version or an entire project. After review and signed index publication, clients and the community use the Registry’s updated record.', '可以申请撤销单个版本或整个项目。审核并发布签名索引后，客户端与社区将使用注册中心的最新记录。')}</p>
    <div className="form-grid">
      <Field label={t('Project ID', '项目 ID')}><input name="projectId" defaultValue={projectId} minLength={1} maxLength={64} required autoCapitalize="none" /></Field>
      <Field label={t('Version', '版本')} hint={t('Leave empty to revoke the entire project.', '留空时申请撤销整个项目。')}>
        <input name="version" list={projectId ? 'revocation-versions' : undefined} maxLength={96} autoCapitalize="none" />
      </Field>
      {projectId && <datalist id="revocation-versions">{versions.data?.filter((entry) => !entry.revoked).map((entry) =>
        <option key={entry.version} value={entry.version} />)}</datalist>}
    </div>
    <Field label={t('Public revocation reason', '公开撤销理由')}><textarea name="reason" rows={4} minLength={6} maxLength={1200} required /></Field>
    <label className="choice"><input type="checkbox" required />{t('Confirm the project ID and version before submitting.', '提交前已核对项目 ID 与版本。')}</label>
    <div><button className="button button-danger" type="submit" disabled={action.pending}>{action.pending && <Spinner />}{t('Submit revocation request', '提交撤销申请')}</button></div>
    <ActionFeedback action={action} message={t('Revocation request recorded for review.', '撤销申请已记录，等待审核。')} />
    {receipt && <Link className="action-link" to={queryUrl('/admin/reviews', { submission: receipt.id })}>{t('Review this request', '查看撤销审核')}</Link>}
  </form>
}

function CategoryEditor() {
  const { t, locale } = usePreferences()
  const { config } = useSession()
  const result = useQuery<Category[]>(`${apiBase}/categories`)
  const path = safeLink(config.registryUrl)
  return <section className="form-panel form-stack">
    <h2>{t('Registry categories', '注册中心分类')}</h2>
    {result.loading ? <Loading rows={1} /> : result.error ? <Failure error={result.error} retry={result.retry} />
      : result.data?.length ? <div className="tag-list">{result.data.map((category) => <span className="tag" key={category.id}>
        {(locale === 'zh' && category.nameZh) || localized(category.name, locale) || category.id}</span>)}</div>
        : <p className="muted">{t('No categories in the active registry index.', '当前注册中心索引暂无分类。')}</p>}
    {path && <div><ExternalLink className="button" url={`${path.replace(/\/$/, '')}/blob/main/registry/categories.json`}>{t('Manage categories in the Registry', '在注册中心管理分类')}</ExternalLink></div>}
  </section>
}

function ProjectsContent() {
  const { t } = usePreferences()
  const [params, setParams] = useSearchParams()
  const search = params.get('q') ?? ''
  const selected = params.get('project') ?? ''
  const result = useQuery<Project[]>(queryUrl(`${apiBase}/mods`, { q: search, page: params.get('page') ?? undefined }))
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setParams({ q: String(new FormData(event.currentTarget).get('q')).trim() })
  }
  return <>
    <PageTitle title={t('Projects', '项目管理')} />
    <section className="form-panel form-stack">
      <h2>{t('Published projects', '已发布项目')}</h2>
      <form className="form-stack" onSubmit={submit} key={search}>
        <Field label={t('Search projects', '搜索项目')}><input name="q" type="search" defaultValue={search} maxLength={96} /></Field>
        <div><button className="button" type="submit"><Search size={16} />{t('Search', '搜索')}</button></div>
      </form>
      {result.loading ? <Loading /> : result.error ? <Failure error={result.error} retry={result.retry} /> : result.data?.length
        ? <RowList>{result.data.map((project) => <li className="item-row" key={project.id}>
          <div className="item-copy"><Link to={`/mods/${segment(project.id)}`}>{project.name}</Link><small>{project.id}</small></div>
          <Link className="button" to={queryUrl('/admin/projects', { q: search, project: project.id, page: params.get('page') ?? undefined })}>{t('Select for revocation', '选择撤销对象')}</Link>
        </li>)}</RowList> : <Empty compact icon={FolderKanban} title={t('No matching projects', '没有符合条件的项目')} />}
      <Pagination data={result.pagination} setPage={(page) => setParams({ q: search, page: String(page) })} />
    </section>
    <RevokeForm key={selected} projectId={selected} />
    <FeaturedEditor />
    <CategoryEditor />
  </>
}

export function AdminProjectsPage() { return <SessionGate check={canAdminister}><ProjectsContent /></SessionGate> }

interface AuditEntry { id: string; actorUsername?: string; action: string; targetId?: string; data?: Record<string, unknown>; createdAt: string }

function AuditContent() {
  const { t, date } = usePreferences()
  const [params, setParams] = useSearchParams()
  const action = params.get('action') ?? ''
  const result = useQuery<AuditEntry[]>(queryUrl(`${apiBase}/admin/audit`, { action, page: params.get('page') ?? undefined }))
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const value = String(new FormData(event.currentTarget).get('action')).trim()
    setParams(value ? { action: value } : {})
  }
  return <>
    <PageTitle title={t('Audit log', '审计日志')} />
    <form className="form-panel form-stack" onSubmit={submit} key={action}>
      <Field label={t('Action identifier', '操作标识')}><input name="action" maxLength={64} defaultValue={action} autoCapitalize="none" /></Field>
      <div><button className="button" type="submit"><Search size={16} />{t('Filter log', '筛选日志')}</button></div>
    </form>
    {result.loading ? <Loading /> : result.error ? <Failure error={result.error} retry={result.retry} /> : result.data?.length
      ? <RowList>{result.data.map((entry) => <li className="admin-record" key={entry.id}>
        <div className="admin-record-header"><strong><code>{entry.action}</code></strong>
          <time className="muted" dateTime={entry.createdAt}>{date(entry.createdAt)}</time></div>
        <div className="small muted">{entry.actorUsername ? `@${entry.actorUsername}` : t('System', '系统')}{entry.targetId ? ` · ${entry.targetId}` : ''}</div>
        {Boolean(entry.data && Object.keys(entry.data).length) && <details className="definition-details">
          <summary>{t('Event data', '事件数据')}</summary><pre>{JSON.stringify(entry.data, null, 2)}</pre>
        </details>}
      </li>)}</RowList> : <Empty compact icon={ClipboardList} title={t('No matching audit entries', '没有符合条件的审计记录')} />}
    <Pagination data={result.pagination} setPage={(page) => setParams({ ...(action ? { action } : {}), page: String(page) })} />
  </>
}
export function AdminAuditPage() { return <SessionGate check={canAdminister}><AuditContent /></SessionGate> }
