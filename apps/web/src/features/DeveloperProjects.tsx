import { ArrowUpRight, ChartNoAxesColumn, FolderKanban, ImagePlus, Plus, UploadCloud, UsersRound } from 'lucide-react'
import { useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ActionFeedback, Empty, ExternalLink, Failure, Field, InlineNotice, Loading, PageTitle, Pagination, Pill, ProjectIcon, RowList, Spinner } from '../components/ui'
import { Turnstile, useChallenge } from '../components/Turnstile'
import { apiBase, queryUrl, segment, useAction, useQuery } from '../lib/api'
import { localized, usePreferences, valueLabel } from '../lib/localize'
import { useSession } from '../lib/session'
import { stageUpload, uploadLimit, type UploadProgress, type UploadPurpose } from '../lib/uploads'
import type { Category, DraftProject, Submission } from '../lib/types'

const dashboardPath = '/dashboard/projects'
export const draftPath = (id: string) => `${dashboardPath}/${segment(id)}`
export const projectApi = (id: string) => `${apiBase}/projects/${segment(id)}`

function listValue(value: FormDataEntryValue | null) {
  return [...new Set(String(value ?? '').split(/[,，\n]/).map((value) => value.trim()).filter(Boolean))]
}

function ProjectsList({ overview = false }: { overview?: boolean }) {
  const { t, date } = usePreferences()
  const [params, setParams] = useSearchParams()
  const result = useQuery<DraftProject[]>(queryUrl(`${apiBase}/projects`, {
    page: overview ? undefined : params.get('page') ?? undefined, pageSize: overview ? 5 : undefined,
  }))
  return <>
    <PageTitle title={overview ? t('Developer center', '开发者中心') : t('Projects', '项目管理')}
      description={t('Manage drafts, releases, and review progress.', '管理草稿、版本和投稿审核进度。')}
      actions={<Link className="button button-primary" to={`${dashboardPath}/new`}><Plus size={17} />{t('New project', '创建项目')}</Link>} />
    {overview && <IncomingTransfer />}
    {result.loading ? <Loading /> : result.error ? <Failure error={result.error} retry={result.retry} />
      : result.data?.length ? <>
        <RowList>{result.data.map((project) => <li className="item-row" key={project.id}>
          <div className="project-main-row"><ProjectIcon media={project.icon} size={39} />
            <div className="item-copy">{project.role === 'invited' ? <strong>{project.name}</strong>
              : <Link className="action-link" to={draftPath(project.id)}>{project.name}<ArrowUpRight size={14} /></Link>}
              <small>{project.internalId ?? project.id}{project.updatedAt && <> · {date(project.updatedAt)}</>}</small></div></div>
          {project.role === 'invited' ? <InviteAccept project={project} refresh={result.retry} /> : <Pill value={project.status ?? project.state ?? project.role} />}
        </li>)}</RowList>
        {overview ? <Link className="action-link" to={dashboardPath}>{t('View all projects', '查看全部项目')}</Link>
          : <Pagination data={result.pagination} setPage={(page) => setParams({ page: String(page) })} />}
      </> : <Empty icon={FolderKanban} title={t('No projects yet', '还没有项目')} detail={t('Create a project to submit your first native mod.', '创建项目即可投稿第一个原生模组。')}>
        <Link className="button button-primary" to={`${dashboardPath}/new`}>{t('Create a project', '创建项目')}</Link>
      </Empty>}
  </>
}

function InviteAccept({ project, refresh }: { project: DraftProject; refresh: () => void }) {
  const { t } = usePreferences()
  const { write } = useSession()
  const action = useAction()
  return <div className="inline-action">
    <button className="button" type="button" disabled={action.pending} onClick={() =>
      void action.run(() => write(`${projectApi(project.id)}/members/accept`, { method: 'POST' }), refresh)}>{t('Accept invitation', '接受邀请')}</button>
    {Boolean(action.error) && <Failure error={action.error} />}
  </div>
}

function IncomingTransfer() {
  const { t } = usePreferences()
  const { user, write } = useSession()
  const [params] = useSearchParams()
  const transferId = params.get('transfer')
  const path = transferId ? `${apiBase}/submissions/${segment(transferId)}` : null
  const result = useQuery<Submission>(path)
  const action = useAction()
  if (!path) return null
  return <section className="form-panel form-stack">
    <h2>{t('Project transfer', '项目归属转移')}</h2>
    {result.loading ? <Loading rows={1} /> : result.error ? <Failure error={result.error} retry={result.retry} /> : result.data && <>
      <SubmissionDetails submission={result.data} />
      {result.data.kind === 'transfer' && result.data.status === 'pending_review' && !result.data.accepted
        && result.data.targetUsername?.toLowerCase() === user?.username.toLowerCase() && <div>
        <button className="button button-primary" type="button" disabled={action.pending} onClick={() =>
          void action.run(() => write(`${path}/accept-transfer`, { method: 'POST' }), result.retry)}>{t('Accept ownership transfer', '接受归属转移')}</button>
      </div>}
      <ActionFeedback action={action} />
    </>}
  </section>
}

export function DashboardPage() { return <ProjectsList overview /> }
export function ProjectsPage() { return <ProjectsList /> }

function ProjectFields({ project, categories }: { project?: DraftProject; categories?: Category[] }) {
  const { t, locale } = usePreferences()
  return <>
    <div className="form-grid">
      <Field label={t('Project name', '项目名称')}><input name="name" required maxLength={120} defaultValue={project?.name ?? ''} /></Field>
      <Field label={t('License', '许可证')} hint={t('Use the license identifier for the project.', '填写项目许可证标识。')}>
        <input name="license" required maxLength={128} defaultValue={project?.license ?? ''} autoCapitalize="none" />
      </Field>
      {!project ? <>
        <Field label={t('Registry ID', '注册中心 ID')} hint={t('The permanent ID in your community URL.', '用于社区链接的永久项目 ID。')}>
          <input name="id" required pattern="[a-z0-9][a-z0-9_\-]{0,63}" maxLength={64} autoCapitalize="none" spellCheck={false} />
        </Field>
        <Field label={t('Internal mod ID', '模组内部 ID')} hint={t('Use the ID from horizon-mod.toml.', '使用 horizon-mod.toml 内的模组 ID。')}>
          <input name="internalId" required maxLength={64} autoCapitalize="none" spellCheck={false} />
        </Field>
      </> : <dl className="key-values wide">
        <div><dt>{t('Registry ID', '注册中心 ID')}</dt><dd><code>{project.id}</code></dd></div>
        <div><dt>{t('Internal mod ID', '模组内部 ID')}</dt><dd><code>{project.internalId ?? '—'}</code></dd></div>
      </dl>}
    </div>
    <Field label={t('Summary', '简要介绍')}><input name="summary" required maxLength={240} defaultValue={project?.summary ?? ''} /></Field>
    <Field label={t('Description', '项目介绍')} hint={t('Markdown is supported.', '支持 Markdown。')}>
      <textarea name="description" rows={9} maxLength={24000} defaultValue={project?.description ?? ''} />
    </Field>
    {categories?.length ? <fieldset className="form-group"><legend>{t('Categories', '分类')}</legend>
      <div className="form-grid">{categories.map((category) => <label className="choice" key={category.id}>
        <input name="categories" type="checkbox" value={category.id} defaultChecked={project?.categories?.includes(category.id)} />
        {(locale === 'zh' && category.nameZh) || localized(category.name, locale) || category.id}
      </label>)}</div>
    </fieldset> : <Field label={t('Category IDs', '分类 ID')} hint={t('Optional, separated by commas.', '选填，多个 ID 用逗号分隔。')}>
      <input name="categoryList" maxLength={350} defaultValue={project?.categories?.join(', ') ?? ''} />
    </Field>}
    <Field label={t('Tags', '标签')} hint={t('Separate tags with commas.', '多个标签用逗号分隔。')}>
      <input name="tags" maxLength={350} defaultValue={project?.tags?.join(', ') ?? ''} />
    </Field>
    <div className="form-grid">
      <Field label={t('Source repository URL', '源码仓库地址')}><input name="sourceUrl" type="url" placeholder="https://" maxLength={512} defaultValue={project?.sourceUrl ?? ''} /></Field>
      <Field label={t('Issue tracker URL', '问题反馈地址')}><input name="issuesUrl" type="url" placeholder="https://" maxLength={512} defaultValue={project?.issuesUrl ?? ''} /></Field>
    </div>
  </>
}

function projectFields(fields: FormData) {
  return {
    name: String(fields.get('name')).trim(), summary: String(fields.get('summary')).trim(), description: String(fields.get('description')).trim(),
    license: String(fields.get('license')).trim(),
    categories: fields.has('categoryList') ? listValue(fields.get('categoryList')) : fields.getAll('categories').map(String),
    tags: listValue(fields.get('tags')),
    sourceUrl: String(fields.get('sourceUrl')).trim() || undefined, issuesUrl: String(fields.get('issuesUrl')).trim() || undefined,
  }
}

export function NewProjectPage() {
  const { t } = usePreferences()
  const { write } = useSession()
  const categories = useQuery<Category[]>(`${apiBase}/categories`)
  const action = useAction()
  const challenge = useChallenge()
  const navigate = useNavigate()

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!challenge.ready) return
    const fields = new FormData(event.currentTarget)
    void action.run(async () => {
      try {
        return await write<DraftProject>(`${apiBase}/projects`, {
          method: 'POST',
          json: { ...projectFields(fields), id: String(fields.get('id')).trim(), internalId: String(fields.get('internalId')).trim(), type: 'mod', turnstileToken: challenge.token },
        })
      } finally {
        challenge.reset()
      }
    }, (project) => navigate(draftPath(project.id)))
  }

  return <>
    <PageTitle title={t('Create a project', '创建项目')} description={t('Set up a draft for a native Horizon mod.', '为 Horizon 原生模组创建草稿。')}
      back={{ to: dashboardPath, label: t('Projects', '项目管理') }} />
    <form className="form-panel form-stack" onSubmit={submit}>
      <ProjectFields categories={categories.data} />
      <Turnstile {...challenge} action="project" />
      <ActionFeedback action={action} />
      <div className="action-row"><button className="button button-primary" disabled={action.pending || !challenge.ready} type="submit">{action.pending && <Spinner />}{t('Create project', '创建项目')}</button>
        <Link className="button button-quiet" to={dashboardPath}>{t('Cancel', '取消')}</Link></div>
    </form>
  </>
}

function EditForm({ project, refresh }: { project: DraftProject; refresh: () => void }) {
  const { t } = usePreferences()
  const { write } = useSession()
  const action = useAction()
  const categories = useQuery<Category[]>(`${apiBase}/categories`)

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = projectFields(new FormData(event.currentTarget))
    void action.run(() => write(projectApi(project.id), { method: 'PATCH', json: fields }), refresh)
  }

  return <form className="form-panel form-stack" onSubmit={save}>
    <h2>{t('Project details', '项目资料')}</h2>
    <ProjectFields project={project} categories={categories.data} />
    <ActionFeedback action={action} />
    <div><button className="button button-primary" type="submit" disabled={action.pending}>{action.pending && <Spinner />}{t('Save project', '保存项目')}</button></div>
  </form>
}

function MediaForm({ project, refresh }: { project: DraftProject; refresh: () => void }) {
  const { t, locale } = usePreferences()
  const { config, write } = useSession()
  const action = useAction()
  const fileProgress = useRef<UploadProgress | undefined>(undefined)
  const [purpose, setPurpose] = useState<Exclude<UploadPurpose, 'package'>>('icon')
  const disabled = config.uploadEnabled === false

  function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const candidate = form.querySelector<HTMLInputElement>('input[name="image"]')?.files?.[0]
    if (!candidate?.size) return
    if (!fileProgress.current || fileProgress.current.file !== candidate) fileProgress.current = { file: candidate }
    const progress = fileProgress.current
    void action.run(async () => {
      const staged = await stageUpload({ write, projectId: project.id, file: candidate, purpose, limit: config.mediaMaxBytes, progress, t })
      const json = purpose === 'icon' ? { iconUploadId: staged.id }
        : { screenshotUploadIds: [...(project.screenshotUploadIds ?? []), staged.id] }
      return write(projectApi(project.id), { method: 'PATCH', json })
    }, () => { fileProgress.current = undefined; form.reset(); setPurpose('icon'); refresh() })
  }

  return <form className="form-panel form-stack" onSubmit={upload}>
    <h2>{t('Project media', '项目媒体')}</h2>
    {project.icon && <ProjectIcon media={project.icon} />}
    {Boolean(project.screenshots?.length) && <div className="gallery">
      {project.screenshots?.map((image) => <ExternalLink url={image.url} key={image.url}>{image.alt || t('View screenshot', '查看截图')}</ExternalLink>)}
    </div>}
    {disabled ? <InlineNotice>{t('Upload storage is unavailable.', '投稿存储暂不可用。')}</InlineNotice> : <>
      {Boolean(project.iconUploadId || project.screenshotUploadIds?.length) && <p className="muted">
        {project.iconUploadId && t('An icon is staged for review.', '已有图标等待审核。')}{' '}
        {Boolean(project.screenshotUploadIds?.length) && t(`${project.screenshotUploadIds?.length} screenshots staged.`, `已有 ${project.screenshotUploadIds?.length} 张截图等待审核。`)}
      </p>}
      <Field label={t('Media type', '媒体类型')}><select value={purpose} disabled={action.pending} onChange={(event) => { 
        setPurpose(event.target.value as typeof purpose); fileProgress.current = undefined
      }}><option value="icon">{t('Project icon', '项目图标')}</option><option value="screenshot">{t('Screenshot', '截图')}</option></select></Field>
      <Field label={t('Image file', '图片文件')} hint={t(`PNG, JPEG, or WebP.${config.mediaMaxBytes ? ` Limit ${uploadLimit(config.mediaMaxBytes, locale)}.` : ''}`, 
        `支持 PNG、JPEG 或 WebP。${config.mediaMaxBytes ? `大小限制为 ${uploadLimit(config.mediaMaxBytes, locale)}。` : ''}`)}>
        <input name="image" type="file" accept="image/png,image/jpeg,image/webp" onChange={() => { fileProgress.current = undefined }} disabled={action.pending} required />
      </Field>
      <div><button type="submit" className="button" disabled={action.pending}>{action.pending ? <Spinner /> : <ImagePlus size={17} />}{t('Upload image', '上传图片')}</button></div>
    </>}
    <ActionFeedback action={action} />
  </form>
}

export function SubmissionDetails({ submission, showChecks = false }: { submission: Submission; showChecks?: boolean }) {
  const { t, date, locale } = usePreferences()
  const note = submission.reviewReason ?? submission.reason ?? submission.publicNote
  const prUrl = submission.pullRequestUrl ?? submission.prUrl
  return <div className="form-stack">
    <dl className="key-values">
      <div><dt>{t('Submission ID', '投稿 ID')}</dt><dd><code>{submission.id}</code></dd></div>
      {submission.projectId && <div><dt>{t('Project ID', '项目 ID')}</dt><dd><code>{submission.projectId}</code></dd></div>}
      {submission.version && <div><dt>{t('Version', '版本')}</dt><dd>{submission.version}</dd></div>}
      <div><dt>{t('Status', '状态')}</dt><dd><Pill value={submission.status ?? submission.state} /></dd></div>
      {submission.createdAt && <div><dt>{t('Submitted', '提交时间')}</dt><dd>{date(submission.createdAt)}</dd></div>}
    </dl>
    {submission.targetUsername && <p>{t('Transfer recipient', '转移接收人')} <strong>@{submission.targetUsername}</strong> · {submission.accepted ? t('Accepted', '已接受') : t('Awaiting acceptance', '等待接受')}</p>}
    {note && <p className="plain-text">{note}</p>}
    {showChecks && (submission.metadata || submission.checks || submission.data) ?
      <details className="definition-details" open><summary>{t('Package metadata and automated checks', '安装包元数据和自动校验')}</summary>
        <pre>{JSON.stringify(submission.metadata ?? submission.checks ?? submission.data, null, 2)}</pre>
        {submission.metadata && submission.checks ? <pre>{JSON.stringify(submission.metadata, null, 2)}</pre> : null}
      </details> : null}
    {submission.reviews?.map((review, index) => <p className="plain-text" key={index}>{valueLabel(t, review.action ?? review.decision)}{review.reason ?? review.note ? (locale === 'zh' ? '：' : ' — ') + (review.reason ?? review.note) : ''}</p>)}
    {prUrl && <ExternalLink className="action-link" url={prUrl}>{t('Registry pull request', '注册中心拉取请求')}<ArrowUpRight size={15} /></ExternalLink>}
  </div>
}

function Submissions({ project }: { project: DraftProject }) {
  const { t, date } = usePreferences()
  const [params] = useSearchParams()
  const selected = params.get('submission')
  const selectedResult = useQuery<Submission>(selected ? `${apiBase}/submissions/${segment(selected)}` : null)
  const entries = project.submissions ?? []

  return <section className="panel content-panel form-stack">
    <div className="section-heading"><h2>{t('Versions and submissions', '版本与投稿')}</h2>
      <Link className="section-link" to={`${draftPath(project.id)}/versions/new`}><Plus size={16} />{t('New version', '发布新版本')}</Link></div>
    {entries.length ? <RowList>{entries.map((submission) => <li className="item-row" key={submission.id}>
        <div className="item-copy"><Link className="action-link" to={queryUrl(draftPath(project.id), { submission: submission.id })}>
          {submission.version || valueLabel(t, submission.kind ?? submission.mode ?? 'project')}</Link>
          <small>{date(submission.createdAt)}</small></div>
        <Pill value={submission.status ?? submission.state} />
      </li>)}</RowList> : <Empty compact title={t('No versions submitted yet', '还没有版本投稿')} />}
    {selected && <div className="form-panel form-stack">
      <div className="section-heading"><h2>{t('Submission progress', '投稿进度')}</h2>
        <button className="button" type="button" onClick={selectedResult.retry}>{t('Refresh', '刷新')}</button></div>
      {selectedResult.loading ? <Loading rows={1} /> : selectedResult.error ? <Failure error={selectedResult.error} retry={selectedResult.retry} />
        : selectedResult.data && <SubmissionDetails submission={selectedResult.data} showChecks />}
    </div>}
    {Boolean(project.versions?.length) && <Link className="action-link" to={`/mods/${segment(project.id)}/versions`}>{t('Published versions', '公开历史版本')}</Link>}
  </section>
}

function Team({ project, refresh }: { project: DraftProject; refresh: () => void }) {
  const { t } = usePreferences()
  const { write } = useSession()
  const path = projectApi(project.id)
  const members = project.members ?? []
  const action = useAction()
  const owner = project.role === 'owner'

  function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const username = String(new FormData(form).get('username')).trim()
    void action.run(() => write(`${path}/members`, { method: 'POST', json: { username } }), () => { form.reset(); refresh() })
  }

  return <section className="panel content-panel form-stack">
    <h2><span className="icon-heading"><UsersRound size={19} />{t('Maintainers', '共同维护者')}</span></h2>
    {members.length ? <RowList>{members.map((member) => <li className="item-row" key={member.username}>
        <Link to={`/users/${segment(member.username)}`}>{member.displayName || member.username}</Link>
        <Pill value={member.role} />
      </li>)}</RowList> : <p className="muted">{t('No maintainers listed.', '暂未列出维护者。')}</p>}
    {owner && <form className="form-stack" onSubmit={invite}>
      <Field label={t('Invite by GitHub username', '通过 GitHub 用户名邀请')}><input name="username" required maxLength={39} autoCapitalize="none" /></Field>
      <div><button className="button" type="submit" disabled={action.pending}>{action.pending ? <Spinner /> : <Plus size={16} />}{t('Invite maintainer', '邀请共同维护者')}</button></div>
    </form>}
    <ActionFeedback action={action} message={t('Invitation saved.', '邀请已记录。')} />
  </section>
}

function MetadataSubmission({ project, kind, refresh }: { project: DraftProject; kind: 'project' | 'transfer'; refresh: () => void }) {
  const { t } = usePreferences()
  const { write } = useSession()
  const action = useAction()
  const challenge = useChallenge()
  const [entry, setEntry] = useState<Submission>()
  const [open, setOpen] = useState(false)
  const title = kind === 'transfer' ? t('Request ownership transfer', '申请转移项目归属') : t('Submit changes for review', '提交项目更改审核')
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!challenge.ready) return
    const form = event.currentTarget
    const target = new FormData(form).get('username')
    const targetUsername = target ? String(target).trim() : undefined
    void action.run(async () => {
      try {
        return await write<Submission>(`${projectApi(project.id)}/submissions`, { method: 'POST', json: { kind, targetUsername, turnstileToken: challenge.token } })
      } finally {
        challenge.reset()
      }
    }, (submission) => { form.reset(); setEntry(submission); refresh() })
  }
  return <section className="form-panel form-stack">
    <div className="section-heading"><h2>{title}</h2>
      <button className="button button-quiet" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? t('Close', '关闭') : t('Open form', '打开表单')}</button>
    </div>
    {open && <form className="form-stack" onSubmit={submit}>
      {kind === 'transfer' ? <Field label={t('New owner’s GitHub username', '新所有者的 GitHub 用户名')}><input name="username" required maxLength={39} autoCapitalize="none" /></Field>
        : <p className="muted">{t('Send the current project metadata and media to the registry review queue.', '将当前项目信息与媒体文件提交到注册中心审核队列。')}</p>}
      <Turnstile {...challenge} action="submission" />
      <div><button className="button button-primary" type="submit" disabled={action.pending || !challenge.ready}>{action.pending && <Spinner />}{title}</button></div>
      <ActionFeedback action={action} message={t('Request submitted for review.', '申请已提交审核。')} />
      {kind === 'transfer' && entry && <p>{t('Send this link to the recipient so they can accept the transfer.', '请将此链接发送给接收人，以便对方接受归属转移。')}{' '}
        <Link to={queryUrl('/dashboard', { transfer: entry.id })}>{t('Transfer acceptance', '接受归属转移')}</Link></p>}
    </form>}
  </section>
}

export function EditProjectPage() {
  const { id = '' } = useParams()
  const { t } = usePreferences()
  const result = useQuery<DraftProject>(projectApi(id))
  const project = result.data
  if (result.loading) return <Loading />
  if (result.error) return <Failure error={result.error} retry={result.retry} />
  if (!project) return null
  return <>
    <PageTitle title={project.name} back={{ to: dashboardPath, label: t('Projects', '项目管理') }} actions={<>
      <Link className="button" to={`${draftPath(id)}/analytics`}><ChartNoAxesColumn size={17} />{t('Analytics', '项目统计')}</Link>
      <Link className="button button-primary" to={`${draftPath(id)}/versions/new`}><UploadCloud size={17} />{t('New version', '发布新版本')}</Link>
    </>} />
    <Submissions project={project} />
    <EditForm key={project.id} project={project} refresh={result.retry} />
    <MediaForm key={`media-${project.id}`} project={project} refresh={result.retry} />
    <Team project={project} refresh={result.retry} />
    {Boolean(project.versions?.length) && <MetadataSubmission project={project} kind="project" refresh={result.retry} />}
    {project.role === 'owner' && Boolean(project.versions?.length) && <MetadataSubmission project={project} kind="transfer" refresh={result.retry} />}
  </>
}
