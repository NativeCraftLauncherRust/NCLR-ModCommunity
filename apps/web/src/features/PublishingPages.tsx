import { ChartNoAxesColumn, FileUp, Send } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ActionFeedback, Empty, Failure, Field, InlineNotice, Loading, PageTitle, Spinner } from '../components/ui'
import { Turnstile, useChallenge } from '../components/Turnstile'
import { apiBase, queryUrl, useAction, useQuery } from '../lib/api'
import { localized, usePreferences, valueLabel } from '../lib/localize'
import { useSession } from '../lib/session'
import { cancelUpload, stageUpload, uploadLimit, type UploadProgress } from '../lib/uploads'
import type { Analytics, Category, DraftProject, PackageMetadata, Submission, Upload } from '../lib/types'
import { draftPath, projectApi } from './DeveloperProjects'

const projectsPath = '/dashboard/projects'
const imageTypes = 'image/png,image/jpeg,image/webp'
const slugPattern = '[a-z0-9]+(?:(?:-|_)[a-z0-9]+)*'
const csv = (value: string) => [...new Set(value.split(/[,，\s]+/).filter(Boolean))]

function fileSize(bytes: number, locale: string) {
  const unit = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  if (bytes < 1024) return `${unit.format(bytes)} B`
  if (bytes < 1024 ** 2) return `${unit.format(bytes / 1024)} KiB`
  return uploadLimit(bytes, locale)
}

export function NewProjectPage() {
  const { t } = usePreferences()
  return <>
    <PageTitle title={t('Publish a mod', '发布模组')} back={{ to: projectsPath, label: t('Projects', '项目管理') }} />
    <PublishingForm />
  </>
}

export function SubmitVersionPage() {
  const { id = '' } = useParams()
  const { t } = usePreferences()
  const project = useQuery<DraftProject>(projectApi(id))
  return <>
    <PageTitle title={t('Submit a new version', '投稿新版本')} description={project.data?.name}
      back={{ to: draftPath(id), label: t('Back to project', '返回项目') }} />
    {project.loading ? <Loading rows={2} /> : project.error ? <Failure error={project.error} retry={project.retry} />
      : project.data && <PublishingForm key={id} project={project.data} />}
  </>
}

function PublishingForm({ project }: { project?: DraftProject }) {
  const { t, locale } = usePreferences()
  const { config, configuration, write } = useSession()
  const categories = useQuery<Category[]>(project ? null : `${apiBase}/categories`)
  const navigate = useNavigate()
  const action = useAction()
  const transfer = useAction()
  const challenge = useChallenge()
  const picker = useRef<HTMLInputElement>(null)
  const uploading = useRef<AbortController | null>(null)
  const staged = useRef<UploadProgress | undefined>(undefined)
  const media = useRef<{ icon?: UploadProgress; screenshots: UploadProgress[] }>({ screenshots: [] })
  const requestId = useRef<string | undefined>(undefined)
  const [file, setFile] = useState<File>()
  const [upload, setUpload] = useState<Upload>()
  const [advanced, setAdvanced] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [progress, setProgress] = useState(0)
  const [parsing, setParsing] = useState(false)
  const [mediaStatus, setMediaStatus] = useState('')
  const [fieldError, setFieldError] = useState('')
  const directEnabled = config.uploadEnabled === true
  const metadata = upload?.metadata
  const compatible = project?.versions?.[0]
  const back = project ? draftPath(project.id) : projectsPath
  const canSubmit = advanced || Boolean(metadata)
  const sameProject = !metadata || !project || metadata.id === project.internalId

  useEffect(() => () => uploading.current?.abort(), [])

  function clearPackage() {
    uploading.current?.abort()
    uploading.current = null
    void cancelUpload(write, staged.current).catch(() => { /* scheduled expiry covers disconnected clients */ })
    staged.current = undefined
    void cancelUpload(write, media.current.icon).catch(() => {})
    for (const item of media.current.screenshots) void cancelUpload(write, item).catch(() => {})
    media.current = { screenshots: [] }
    requestId.current = undefined
    setUpload(undefined)
    setFile(undefined)
    setProgress(0)
    setParsing(false)
    transfer.reset()
    if (picker.current) picker.current.value = ''
  }
  function startUpload(chosen: File, retry = false) {
    if (!directEnabled || uploading.current || action.pending) return
    if (!retry) {
      clearPackage()
      staged.current = { file: chosen }
      setFile(chosen)
      setFieldError('')
    }
    const current = staged.current!
    const controller = new AbortController()
    uploading.current = controller
    setProgress(0)
    setParsing(false)
    void transfer.run(async () => {
      try {
        return await stageUpload({ write, projectId: project?.id, file: chosen, purpose: 'package',
          limit: config.uploadMaxBytes, progress: current, t, signal: controller.signal,
          onUpload: (loaded, total) => setProgress(Math.round(100 * loaded / total)),
          onUploadSent: () => setParsing(true),
        })
      } catch (error) {
        if (!controller.signal.aborted) throw error
      } finally {
        if (uploading.current === controller) {
          uploading.current = null
          setParsing(false)
        }
      }
    }, (ready) => {
      if (ready && !controller.signal.aborted) {
        staged.current = current
        setUpload(ready)
      }
    })
  }

  function replaceMedia(kind: 'icon' | 'screenshots', files: FileList | null) {
    if (kind === 'icon') {
      void cancelUpload(write, media.current.icon).catch(() => {})
      media.current.icon = files?.[0] ? { file: files[0] } : undefined
    } else {
      for (const item of media.current.screenshots) void cancelUpload(write, item).catch(() => {})
      media.current.screenshots = Array.from(files ?? [], (file) => ({ file }))
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!challenge.ready || !canSubmit || !sameProject) return
    const fields = new FormData(event.currentTarget)
    const value = (key: string) => String(fields.get(key) ?? '').trim()
    const gameVersions = csv(value('gameVersions'))
    const platforms = fields.getAll('platforms').map(String)
    if (!platforms.length || !gameVersions.length || gameVersions.length > 32 ||
        gameVersions.some(version => !/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/.test(version))) {
      setFieldError(t('Enter up to 32 exact game versions and select the platforms you tested.', '请填写最多 32 个确切的游戏版本，并选择实际测试过的平台。'))
      return
    }
    if (media.current.screenshots.length > 12) {
      setFieldError(t('Choose up to 12 screenshots.', '最多选择 12 张截图。'))
      return
    }
    const source = advanced ? { releaseRepository: value('releaseRepository'), releaseTag: value('releaseTag'), releaseAsset: value('releaseAsset') }
      : { uploadId: upload?.id }
    const release = { ...source, gameVersions, platforms, channel: value('channel'), changelog: value('changelog') }
    setFieldError('')
    requestId.current ??= crypto.randomUUID()
    const key = requestId.current
    void action.run(async () => {
      if (project) {
        try {
          return await write<Submission>(`${projectApi(project.id)}/versions`, {
            method: 'POST', json: { ...release, requestId: key, turnstileToken: challenge.token },
          })
        } finally { challenge.reset() }
      }
      const uploadMedia = async (entry: UploadProgress, purpose: 'icon' | 'screenshot') => {
        setMediaStatus(t(`Uploading ${entry.file.name}…`, `正在上传 ${entry.file.name}…`))
        return (await stageUpload({ write, file: entry.file, purpose, t, progress: entry, limit: config.mediaMaxBytes })).id
      }
      try {
        const iconUploadId = media.current.icon ? await uploadMedia(media.current.icon, 'icon') : undefined
        const screenshotUploadIds: string[] = []
        for (const item of media.current.screenshots) screenshotUploadIds.push(await uploadMedia(item, 'screenshot'))
        setMediaStatus(t('Submitting for review…', '正在提交审核…'))
        return await write<Submission>(`${apiBase}/projects/first-release`, { method: 'POST', json: {
          requestId: key, id: value('id') || undefined, internalId: advanced ? value('internalId') : undefined,
          draft: {
            name: value('name'), summary: value('summary'), description: value('description'), license: value('license'),
            categories: fields.getAll('categories').map(String), sourceUrl: value('sourceUrl'), issuesUrl: value('issuesUrl'),
            iconUploadId, screenshotUploadIds,
          },
          release, turnstileToken: challenge.token,
        } })
      } finally { setMediaStatus(''); challenge.reset() }
    }, (submission) => navigate(queryUrl(draftPath(submission.projectId ?? project!.id), { submission: submission.id })))
  }

  return <form className="publishing-form form-stack" onSubmit={submit}>
    {!advanced && <div className={`package-drop${dragging ? ' package-drop-active' : ''}`}
      onDragOver={(event) => { event.preventDefault(); if (directEnabled && !transfer.pending && !action.pending) setDragging(true) }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
      onDrop={(event) => {
        event.preventDefault()
        setDragging(false)
        if (event.dataTransfer.files.length === 1 && !transfer.pending) startUpload(event.dataTransfer.files[0])
      }}>
      <FileUp size={25} aria-hidden="true" />
      <strong>{file?.name ?? t('Upload a Horizon .hmod file', '上传 Horizon .hmod 文件')}</strong>
      <span className="small muted">{file ? fileSize(file.size, locale) : t('Choose a file or drag it here.', '选择文件，或将文件拖到这里。')}
        {!file && config.uploadMaxBytes ? ` · ${uploadLimit(config.uploadMaxBytes, locale)}` : ''}</span>
      <input ref={picker} hidden type="file" accept=".hmod,application/octet-stream,application/zip"
        onChange={(event) => { if (event.currentTarget.files?.[0]) startUpload(event.currentTarget.files[0]) }} />
      <div className="action-row">
        {!transfer.pending && <button className="button" type="button" onClick={() => picker.current?.click()}
          disabled={!directEnabled || action.pending}>{file ? t('Choose another file', '更换文件') : t('Choose file', '选择文件')}</button>}
        {file && <button className="button" type="button" disabled={action.pending} onClick={clearPackage}>
          {transfer.pending ? t('Cancel upload', '取消上传') : t('Remove file', '移除文件')}</button>}
        {file && Boolean(transfer.error) && <button className="button" type="button" onClick={() => startUpload(file, true)}>
          {t('Retry upload', '重试上传')}</button>}
      </div>
      {transfer.pending && file && <div className="upload-progress">
        <progress max={100} value={parsing ? undefined : progress} aria-label={t('Package upload progress', '安装包上传进度')} />
        <span role="status">{parsing ? t('Reading package and securing the upload…', '正在解析并暂存安装包…')
          : t(`Uploading ${progress}%`, `正在上传 ${progress}%`)}</span>
      </div>}
    </div>}
    {!advanced && !directEnabled && !configuration.loading && <InlineNotice>{t('Direct uploads are temporarily unavailable.', '直接上传暂不可用。')}</InlineNotice>}
    <ActionFeedback action={transfer} />
    {upload && metadata && <PackageFacts upload={upload} metadata={metadata} />}
    {!sameProject && <InlineNotice tone="danger">{t('This package belongs to a different mod ID.', '该安装包的模组 ID 与当前项目不一致。')}</InlineNotice>}
    <details className="publishing-advanced">
      <summary>{t('Advanced options', '高级设置')}</summary>
      <label className="choice"><input type="checkbox" checked={advanced} disabled={transfer.pending || action.pending} onChange={(event) => {
        clearPackage()
        setAdvanced(event.target.checked)
      }} />{t('Import a GitHub Release asset', '导入 GitHub Release 附件')}</label>
      {advanced && <fieldset className="form-group" disabled={action.pending}>
        <legend>{t('GitHub Release asset', 'GitHub Release 附件')}</legend>
        <div className="form-grid">
          <Field label={t('GitHub repository', 'GitHub 仓库')}><input name="releaseRepository" placeholder="owner/repo" maxLength={140} required autoCapitalize="none" /></Field>
          <Field label={t('Release tag', 'Release 标签')}><input name="releaseTag" maxLength={96} required autoCapitalize="none" /></Field>
        </div>
        <Field label={t('Asset filename', '附件文件名')}><input name="releaseAsset" maxLength={120} required autoCapitalize="none" /></Field>
      </fieldset>}
    </details>
    {canSubmit && <fieldset className="form-group" disabled={action.pending} key={upload?.id ?? 'github'}>
      <legend>{project ? t('Version details', '版本信息') : t('Mod details', '模组信息')}</legend>
      {!project && <>
        <div className="form-grid">
          <Field label={t('Mod name', '模组名称')}><input name="name" required maxLength={120} defaultValue={metadata?.name} /></Field>
          <Field label={t('License', '许可证')} hint={t('Enter the license identifier.', '填写许可证标识。')}>
            <input name="license" required maxLength={128} defaultValue={metadata?.license} readOnly={Boolean(metadata?.license)} autoCapitalize="none" />
          </Field>
        </div>
        {(advanced || !metadata?.projectId) && <div className="form-grid">
          <Field label={t('Registry ID', '注册中心 ID')} hint={t('Choose a permanent URL ID.', '填写用于社区链接的永久 ID。')}>
            <input name="id" required maxLength={64} pattern={slugPattern} autoCapitalize="none" />
          </Field>
          {advanced && <Field label={t('Internal mod ID', '模组内部 ID')}><input name="internalId" required maxLength={64} autoCapitalize="none" /></Field>}
        </div>}
        <Field label={t('Short summary', '简短介绍')}>
          <input name="summary" required maxLength={240} defaultValue={metadata?.description && metadata.description.length <= 240 && !metadata.description.includes('\n') ? metadata.description : undefined} />
        </Field>
        <Field label={t('Description', '详细介绍')} hint={t('Markdown is supported.', '支持 Markdown。')}>
          <textarea name="description" rows={5} maxLength={24000} defaultValue={metadata?.description} />
        </Field>
        {Boolean(categories.data?.length) && <fieldset className="form-group"><legend>{t('Categories', '分类')}</legend>
          <div className="form-grid">{categories.data?.map((category) => <label key={category.id} className="choice">
            <input type="checkbox" name="categories" value={category.id} />
            {(locale === 'zh' && category.nameZh) || localized(category.name, locale) || category.id}
          </label>)}</div>
        </fieldset>}
        {directEnabled && <div className="form-grid">
          <Field label={t('Icon', '图标')} hint={metadata?.hasIcon ? t('The package icon is selected unless you upload another.', '默认使用包内图标，可上传替换。') : t('Optional · PNG, JPEG, WebP', '选填 · PNG、JPEG、WebP')}>
            <input type="file" accept={imageTypes} onChange={(event) => replaceMedia('icon', event.target.files)} />
          </Field>
          <Field label={t('Screenshots', '截图')} hint={t('Optional · Up to 12 images', '选填 · 最多 12 张')}>
            <input type="file" multiple accept={imageTypes} onChange={(event) => replaceMedia('screenshots', event.target.files)} />
          </Field>
        </div>}
        <details className="publishing-advanced"><summary>{t('Project links', '项目链接')}</summary>
          <div className="form-grid">
            <Field label={t('Source repository URL', '源码仓库地址')}><input name="sourceUrl" type="url" maxLength={512} /></Field>
            <Field label={t('Issue tracker URL', '问题反馈地址')}><input name="issuesUrl" type="url" maxLength={512} defaultValue={metadata?.issuesUrl} /></Field>
          </div>
          {metadata?.homepage && <p className="small">
            <a href={metadata.homepage} target="_blank" rel="noopener noreferrer">{t('Package homepage', '包内声明的主页')}</a>
            {' · '}{t('Other links can be included in the Markdown description.', '其他链接可以写在 Markdown 详细介绍中。')}
          </p>}
        </details>
      </>}
      <div className="form-grid">
        <Field label={t('Game versions', '游戏版本')} hint={t('Enter tested versions, separated by commas.', '填写已测试的版本，多个版本用逗号分隔。')}>
          <input name="gameVersions" maxLength={1600} required defaultValue={compatible?.gameVersions?.join(', ')} autoCapitalize="none" />
        </Field>
        <Field label={t('Release channel', '发布渠道')}><select name="channel" defaultValue={compatible?.channel ?? 'stable'} required>
          {(config.filters?.channel ?? ['stable', 'beta', 'alpha']).map((channel) => <option value={channel} key={channel}>{valueLabel(t, channel)}</option>)}
        </select></Field>
      </div>
      <fieldset className="form-group"><legend>{t('Tested platforms', '已测试平台')}</legend>
        <div className="form-grid">{(config.filters?.platform ?? []).map((platform) => <label className="choice" key={platform}>
          <input name="platforms" type="checkbox" value={platform} defaultChecked={compatible?.platforms?.includes(platform)} />{valueLabel(t, platform)}
        </label>)}</div>
      </fieldset>
      {compatible?.gameVersions?.length && <label className="choice"><input type="checkbox" required />
        {t('I confirmed the game versions and platforms for this release.', '我已确认此版本支持上面填写的游戏版本和平台。')}</label>}
      {fieldError && <InlineNotice tone="danger">{fieldError}</InlineNotice>}
      <Field label={t('Changelog', '更新日志')} hint={t('Markdown is supported.', '支持 Markdown。')}>
        <textarea name="changelog" rows={4} maxLength={16000} required />
      </Field>
    </fieldset>}
    {canSubmit && <Turnstile {...challenge} action="submission" />}
    <ActionFeedback action={action} />
    {mediaStatus && <p className="muted" role="status">{mediaStatus}</p>}
    <div className="action-row">
      {canSubmit && <button className="button button-primary" type="submit" disabled={action.pending || !challenge.ready || !sameProject}>
        {action.pending ? <Spinner /> : <Send size={16} />}{t('Submit for review', '提交审核')}
      </button>}
      {!action.pending && <Link className="button button-quiet" to={back} onClick={clearPackage}>{t('Cancel', '取消')}</Link>}
    </div>
  </form>
}

function PackageFacts({ upload, metadata }: { upload: Upload; metadata: PackageMetadata }) {
  const { t } = usePreferences()
  return <section className="package-facts" aria-label={t('Detected package information', '识别到的安装包信息')}>
    <strong>{metadata.name}</strong>
    <dl className="key-values">
      <div><dt>{t('Mod ID', '模组 ID')}</dt><dd><code>{metadata.id}</code></dd></div>
      <div><dt>{t('Version', '版本')}</dt><dd>{metadata.version}</dd></div>
      <div><dt>Horizon API</dt><dd>{metadata.api}</dd></div>
      {Boolean(metadata.authors.length) && <div><dt>{t('Declared authors', '声明的作者')}</dt><dd>{metadata.authors.join(', ')}</dd></div>}
      {Boolean(metadata.dependencies.length) && <div><dt>{t('Dependencies', '依赖')}</dt>
        <dd>{metadata.dependencies.map(({ id, version }) => [id, version].filter(Boolean).join(' ')).join(', ')}</dd></div>}
      {metadata.hasIcon && <div><dt>{t('Package icon', '包内图标')}</dt><dd>icon.png</dd></div>}
      {upload.sha256 && <div><dt>SHA-256</dt><dd><code className="hash">{upload.sha256}</code></dd></div>}
    </dl>
  </section>
}

export function ProjectAnalyticsPage() {
  const { id = '' } = useParams()
  const { t, number, date } = usePreferences()
  const result = useQuery<Analytics>(`${projectApi(id)}/analytics`)
  const stats = result.data
  const metric = (value?: number | null) => typeof value === 'number' ? number(value) : '—'

  return <>
    <PageTitle title={t('Project analytics', '项目统计')} description={t('Download activity for the last 30 days.', '最近 30 天的下载活动。')}
      back={{ to: draftPath(id), label: t('Back to project', '返回项目') }} />
    {result.loading ? <Loading /> : result.error ? <Failure error={result.error} retry={result.retry} /> : stats && <>
      <section className="panel content-panel form-stack">
        <h2>{t('Activity summary', '活动摘要')}</h2>
        <dl className="key-values">
          <div><dt>{t('Download link requests', '下载链接请求')}</dt><dd>{metric(stats.downloadRequests)}</dd></div>
          <div><dt>{t('Favorites', '收藏')}</dt><dd>{metric(stats.favoriteCount)}</dd></div>
        </dl>
        <p className="muted small">{t('Download link requests count deduplicated visits to a package link. GitHub asset downloads and confirmed transfers are shown when reported.', '下载链接请求指对模组链接的去重访问次数。GitHub 附件下载和已确认传输在有数据时分别展示。')}</p>
      </section>
      {stats.days?.length ? <section className="panel content-panel form-stack">
        <h2>{t('Daily activity', '每日活动')}</h2>
        <table className="data-table">
          <thead><tr><th scope="col">{t('Date', '日期')}</th><th scope="col">{t('Link requests', '链接请求')}</th><th scope="col">{t('GitHub downloads', 'GitHub 下载')}</th><th scope="col">{t('Confirmed transfers', '确认传输')}</th></tr></thead>
          <tbody>{stats.days.map((day) => <tr key={day.date}><th scope="row"><time dateTime={day.date}>{date(day.date)}</time></th>
            <td>{metric(day.downloadRequests)}</td><td>{metric(day.githubAssetDownloads)}</td><td>{metric(day.confirmedTransfers)}</td></tr>)}</tbody>
        </table>
      </section> : <Empty compact icon={ChartNoAxesColumn} title={t('No daily download data', '暂无每日下载数据')} />}
    </>}
  </>
}
