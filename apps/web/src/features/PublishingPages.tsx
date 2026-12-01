import { ChartNoAxesColumn, FileUp, GitFork, Send } from 'lucide-react'
import { useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ActionFeedback, Empty, Failure, Field, InlineNotice, Loading, PageTitle, Spinner } from '../components/ui'
import { Turnstile, useChallenge } from '../components/Turnstile'
import { queryUrl, useAction, useQuery } from '../lib/api'
import { usePreferences, valueLabel } from '../lib/localize'
import { useSession } from '../lib/session'
import { stageUpload, uploadLimit, type UploadProgress } from '../lib/uploads'
import type { Analytics, DraftProject, Submission } from '../lib/types'
import { draftPath, projectApi } from './DeveloperProjects'

export function SubmitVersionPage() {
  const { id = '' } = useParams()
  const { t, locale } = usePreferences()
  const { config, write } = useSession()
  const project = useQuery<DraftProject>(projectApi(id))
  const action = useAction()
  const challenge = useChallenge()
  const navigate = useNavigate()
  const directDisabled = config.uploadEnabled === false
  const [mode, setMode] = useState<'package' | 'github'>()
  const activeMode = mode ?? (directDisabled ? 'github' : 'package')
  const [stage, setStage] = useState<'package' | 'submission'>()
  const [checksum, setChecksum] = useState<string>()
  const upload = useRef<UploadProgress | undefined>(undefined)
  const platforms = config.filters?.platform ?? ['ios', 'ipados', 'macos', 'windows', 'linux', 'android']
  const channels = config.filters?.channel ?? ['stable', 'beta', 'alpha']

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!challenge.ready || (activeMode === 'package' && directDisabled)) return
    const form = event.currentTarget
    const inputs = new FormData(form)
    const gameVersions = [...new Set(String(inputs.get('gameVersions')).split(/[,，\s]+/).filter(Boolean))]
    const selected = inputs.getAll('platforms').map(String)
    if (!selected.length) {
      form.querySelector<HTMLInputElement>('input[name="platforms"]')?.focus()
    }
    void action.run(async () => {
      if (!gameVersions.length || gameVersions.length > 32 || gameVersions.some((version) => !/^[a-z0-9][a-z0-9._-]{0,47}$/i.test(version))) {
        throw new Error(t('Enter up to 32 valid game versions.', '请输入最多 32 个有效的游戏版本。'))
      }
      if (!selected.length) throw new Error(t('Select at least one supported platform.', '至少选择一个受支持的平台。'))
      const common = { gameVersions, platforms: selected, channel: inputs.get('channel'), changelog: String(inputs.get('changelog')).trim() }
      let source: { uploadId: string } | { releaseRepository: string; releaseTag: string; releaseAsset: string }
      if (activeMode === 'package') {
        const file = form.querySelector<HTMLInputElement>('input[name="package"]')?.files?.[0]
        if (!file) throw new Error(t('Select a package to upload.', '请选择要上传的安装包。'))
        if (!upload.current || upload.current.file !== file) upload.current = { file }
        setStage('package')
        const uploaded = await stageUpload({ write, projectId: id, file, purpose: 'package', limit: config.uploadMaxBytes, progress: upload.current, t })
        setChecksum(uploaded.sha256)
        source = { uploadId: uploaded.id }
      } else {
        source = {
          releaseRepository: String(inputs.get('releaseRepository')).trim(),
          releaseTag: String(inputs.get('releaseTag')).trim(),
          releaseAsset: String(inputs.get('releaseAsset')).trim(),
        }
      }
      setStage('submission')
      try {
        return await write<Submission>(`${projectApi(id)}/versions`, { method: 'POST', json: { ...source, ...common, turnstileToken: challenge.token } })
      } finally {
        challenge.reset()
      }
    }, (submission) => navigate(queryUrl(draftPath(id), { submission: submission.id })))
  }

  return <>
    <PageTitle title={t('Submit a new version', '投稿新版本')} description={project.data?.name}
      back={{ to: draftPath(id), label: t('Back to project', '返回项目') }} />
    {project.loading ? <Loading rows={2} /> : project.error ? <Failure error={project.error} retry={project.retry} /> :
      <form className="form-panel form-stack" onSubmit={submit}>
        <fieldset className="form-group" disabled={action.pending}><legend>{t('Package source', '安装包来源')}</legend>
          <label className="choice"><input type="radio" name="mode" checked={activeMode === 'package'} onChange={() => setMode('package')} disabled={directDisabled} /><FileUp size={17} />{t('Upload a .hmod file', '上传 .hmod 文件')}</label>
          <label className="choice"><input type="radio" name="mode" checked={activeMode === 'github'} onChange={() => setMode('github')} /><GitFork size={17} />{t('Use a GitHub Release asset', '使用 GitHub Release 附件')}</label>
        </fieldset>
        {directDisabled && <InlineNotice>{t('Direct uploads are unavailable on this deployment.', '当前站点暂不提供直接上传。')}</InlineNotice>}
        {activeMode === 'package' ? <>
          <Field label={t('Horizon package', 'Horizon 安装包')} hint={config.uploadMaxBytes ? t(
            `Maximum package size ${uploadLimit(config.uploadMaxBytes, locale)}.`, `安装包大小上限 ${uploadLimit(config.uploadMaxBytes, locale)}。`) : undefined}>
            <input name="package" type="file" accept=".hmod" disabled={action.pending || directDisabled} required onChange={() => { upload.current = undefined; setChecksum(undefined) }} />
          </Field>
          {checksum && <p className="small">SHA-256 <code className="hash">{checksum}</code></p>}
        </> : <>
          <p className="muted">{t('Enter an exact GitHub repository, release tag, and asset filename. The service verifies your repository permissions and the file before review.', '请填写确切的 GitHub 仓库、Release 标签和附件文件名。服务会在审核前验证你的仓库权限和文件。')}</p>
          <div className="form-grid">
            <Field label={t('GitHub repository', 'GitHub 仓库')}><input name="releaseRepository" placeholder="owner/repo" maxLength={140} required autoCapitalize="none" /></Field>
            <Field label={t('Release tag', 'Release 标签')}><input name="releaseTag" maxLength={96} required autoCapitalize="none" /></Field>
          </div>
          <Field label={t('Asset filename', '附件文件名')}><input name="releaseAsset" maxLength={120} required autoCapitalize="none" /></Field>
        </>}
        <div className="form-grid">
          <Field label={t('Game versions', '游戏版本')} hint={t('Enter exact versions separated by commas.', '填写确切版本号，多个版本用逗号分隔。')}>
            <input name="gameVersions" maxLength={600} required autoCapitalize="none" />
          </Field>
          <Field label={t('Release channel', '发布渠道')}><select name="channel" defaultValue="stable" required>
            {channels.map((channel) => <option value={channel} key={channel}>{valueLabel(t, channel)}</option>)}
          </select></Field>
        </div>
        <fieldset className="form-group"><legend>{t('Supported platforms', '支持平台')}</legend>
          <div className="form-grid">{platforms.map((platform) => <label className="choice" key={platform}>
            <input name="platforms" type="checkbox" value={platform} />{valueLabel(t, platform)}
          </label>)}</div>
        </fieldset>
        <Field label={t('Changelog', '更新日志')} hint={t('Markdown is supported.', '支持 Markdown。')}>
          <textarea name="changelog" rows={7} maxLength={16000} />
        </Field>
        <Turnstile {...challenge} action="submission" />
        <ActionFeedback action={action} />
        {action.pending && <p className="muted" role="status">{stage === 'package' ? t('Uploading and verifying file contents…', '正在上传并校验文件内容…') : t('Sending your submission…', '正在发送投稿…')}</p>}
        <div className="action-row">
          <button className="button button-primary" type="submit" disabled={action.pending || !challenge.ready || (activeMode === 'package' && directDisabled)}>
            {action.pending ? <Spinner /> : <Send size={16} />}{t('Submit for review', '提交审核')}
          </button>
          <Link className="button button-quiet" to={draftPath(id)}>{t('Cancel', '取消')}</Link>
        </div>
      </form>}
  </>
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
