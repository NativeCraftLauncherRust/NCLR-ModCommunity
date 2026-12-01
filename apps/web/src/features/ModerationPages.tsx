import { ArrowRight, ClipboardList, Flag, MessageCircleWarning, ShieldCheck, X } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ActionFeedback, Empty, Failure, Field, InlineNotice, Loading, PageTitle, Pagination, Pill, RowList, Spinner } from '../components/ui'
import { apiBase, queryUrl, segment, useAction, useQuery } from '../lib/api'
import { usePreferences, valueLabel } from '../lib/localize'
import { canAdminister, useSession } from '../lib/session'
import type { Submission } from '../lib/types'
import { SubmissionDetails } from './DeveloperProjects'

const reviewStates = ['pending_review', 'pending_scan', 'scanning', 'checks_failed', 'publishing', 'publish_failed', 'pr_open', 'merged', 'published', 'rejected']
const reportStates = ['open', 'resolved', 'dismissed', 'all']

export function AdministrationPage() {
  const { t } = usePreferences()
  const { user } = useSession()
  return <>
    <PageTitle title={t('Administration', '管理后台')} description={t('Review submissions and moderate the NCLR community.', '审核投稿并维护 NCLR 模组社区。')} />
    <RowList>
      <li className="item-row"><div className="item-copy"><h2><Link className="action-link" to="/admin/reviews"><ClipboardList size={19} />{t('Submission review', '投稿审核')}</Link></h2>
        <small>{t('Check packages and approve registry submissions.', '校验安装包并处理注册中心投稿。')}</small></div><Link className="icon-button" to="/admin/reviews" aria-label={t('Open review queue', '打开审核队列')}><ArrowRight size={18} /></Link></li>
      <li className="item-row"><div className="item-copy"><h2><Link className="action-link" to="/admin/reports"><Flag size={19} />{t('Reports', '举报管理')}</Link></h2>
        <small>{t('Handle community and copyright reports.', '处理社区违规及版权举报。')}</small></div><Link className="icon-button" to="/admin/reports" aria-label={t('Open reports', '打开举报管理')}><ArrowRight size={18} /></Link></li>
    </RowList>
    {canAdminister(user) && <div className="action-row">
      <Link className="button" to="/admin/users">{t('Manage users', '管理用户')}</Link>
      <Link className="button" to="/admin/projects">{t('Manage projects', '管理项目')}</Link>
      <Link className="button" to="/admin/audit">{t('View audit log', '查看审计日志')}</Link>
    </div>}
  </>
}

function ReviewDetails({ id, refresh }: { id: string; refresh: () => void }) {
  const { t } = usePreferences()
  const { user, write } = useSession()
  const result = useQuery<Submission>(`${apiBase}/submissions/${segment(id)}`)
  const action = useAction()
  const submission = result.data
  if (result.loading) return <Loading rows={2} />
  if (result.error) return <Failure error={result.error} retry={result.retry} />
  if (!submission) return null
  const status = submission.status ?? submission.state
  const protectedAction = submission.kind === 'revocation' || submission.kind === 'transfer'
  const mayApprove = (status === 'pending_review' || status === 'publish_failed') && (!protectedAction || canAdminister(user))
    && (submission.kind !== 'transfer' || submission.accepted)
  const mayReject = status === 'pending_review' || status === 'checks_failed'

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const button = (event.nativeEvent as SubmitEvent).submitter
    if (!(button instanceof HTMLButtonElement) || !['approve', 'reject'].includes(button.value)) return
    const note = String(new FormData(event.currentTarget).get('note')).trim()
    void action.run(async () => {
      if (button.value === 'reject' && !note) throw new Error(t('Enter a reason before rejecting this submission.', '拒绝投稿前请填写理由。'))
      return write<Submission>(`${apiBase}/admin/reviews/${segment(id)}/${button.value}`, { method: 'POST', json: { note } })
    }, () => { result.retry(); refresh() })
  }

  return <section className="form-panel form-stack">
    <div className="section-heading"><h2>{submission.projectName || submission.projectId || t('Submission', '投稿')}</h2>
      <Pill value={submission.kind} /></div>
    <SubmissionDetails submission={submission} showChecks />
    {submission.internalError && <InlineNotice tone="danger"><code>{submission.internalError}</code></InlineNotice>}
    {(mayApprove || mayReject) && <form className="form-stack" onSubmit={submit}>
      <Field label={t('Review note', '审核意见')} hint={t('A reason is required when rejecting a submission.', '拒绝投稿时必须填写理由。')}>
        <textarea name="note" rows={4} maxLength={1500} />
      </Field>
      <div className="action-row">
        {mayApprove && <button className="button button-primary" type="submit" value="approve" disabled={action.pending}>{action.pending ? <Spinner /> : <ShieldCheck size={16} />}{status === 'publish_failed' ? t('Retry publication', '重试发布') : t('Approve and open Registry PR', '通过并创建注册中心 PR')}</button>}
        {mayReject && <button className="button button-danger" type="submit" value="reject" disabled={action.pending}><X size={16} />{t('Reject submission', '拒绝投稿')}</button>}
      </div>
    </form>}
    <ActionFeedback action={action} message={t('Review recorded.', '审核结果已记录。')} />
  </section>
}

export function AdminReviewsPage() {
  const { t, date } = usePreferences()
  const [params, setParams] = useSearchParams()
  const status = params.get('status') ?? 'all'
  const selected = params.get('submission')
  const result = useQuery<Submission[]>(queryUrl(`${apiBase}/admin/reviews`, { status, page: params.get('page') ?? undefined }))

  return <>
    <PageTitle title={t('Submission review', '投稿审核')} />
    <section className="form-panel form-stack">
      <Field label={t('Review status', '审核状态')}><select value={status} onChange={(event) => setParams({ status: event.target.value })}>
        <option value="all">{t('All statuses', '全部状态')}</option>{reviewStates.map((state) => <option key={state} value={state}>{valueLabel(t, state)}</option>)}
      </select></Field>
      {result.loading ? <Loading /> : result.error ? <Failure error={result.error} retry={result.retry} /> : result.data?.length
        ? <RowList>{result.data.map((submission) => <li className="item-row" key={submission.id}>
          <div className="item-copy"><Link className="action-link" aria-current={submission.id === selected ? 'true' : undefined}
            to={queryUrl('/admin/reviews', { status, submission: submission.id, page: params.get('page') ?? undefined })}>{submission.projectName ?? submission.projectId ?? submission.id}</Link>
            <small>{submission.version || valueLabel(t, submission.kind)} · {date(submission.createdAt)}</small></div>
          <Pill value={submission.status ?? submission.state} />
        </li>)}</RowList> : <Empty compact icon={ClipboardList} title={t('No matching submissions', '没有符合条件的投稿')} />}
      <Pagination data={result.pagination} setPage={(page) => setParams({ status, page: String(page) })} />
    </section>
    {selected && <ReviewDetails key={selected} id={selected} refresh={result.retry} />}
  </>
}

interface Report {
  id: string
  targetType: string
  targetId: string | null
  category: string
  reason: string
  status: string
  resolution?: string
  reporterUsername: string
  createdAt: string
}

function ReportRow({ report, refresh }: { report: Report; refresh: () => void }) {
  const { t, date } = usePreferences()
  const { write } = useSession()
  const action = useAction()
  const [decision, setDecision] = useState<'resolved' | 'dismissed'>('resolved')
  const targetLink = report.targetType === 'project' && report.targetId ? `/mods/${segment(report.targetId)}`
    : report.targetType === 'user' && report.targetId ? `/users/${segment(report.targetId)}` : undefined

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    void action.run(() => write(`${apiBase}/admin/reports/${segment(report.id)}`, {
      method: 'PATCH', json: { status: decision, resolution: String(form.get('resolution')).trim(), hideComment: decision === 'resolved' && form.has('hideComment') },
    }), refresh)
  }

  return <li className="admin-record">
    <div className="section-heading"><h2>{valueLabel(t, report.category)}</h2><Pill value={report.status} /></div>
    <dl className="key-values">
      <div><dt>{t('Target', '举报对象')}</dt><dd>{valueLabel(t, report.targetType)} {targetLink ? <Link to={targetLink}>{report.targetId}</Link> : report.targetId}</dd></div>
      <div><dt>{t('Submitted by', '举报者')}</dt><dd>@{report.reporterUsername} · {date(report.createdAt)}</dd></div>
    </dl>
    <p className="plain-text">{report.reason}</p>
    {report.resolution && <p className="plain-text muted">{report.resolution}</p>}
    {report.status === 'open' && <details className="definition-details">
      <summary>{t('Resolve report', '处理举报')}</summary>
      <form className="form-stack" onSubmit={submit}>
        <Field label={t('Decision', '处理结果')}><select value={decision} onChange={(event) => setDecision(event.target.value as typeof decision)}>
          <option value="resolved">{t('Resolve', '处理')}</option><option value="dismissed">{t('Dismiss', '驳回')}</option></select></Field>
        {report.targetType === 'comment' && decision === 'resolved' && <label className="choice"><input type="checkbox" name="hideComment" />{t('Hide the reported comment', '隐藏被举报的评论')}</label>}
        <Field label={t('Resolution note', '处理说明')}><textarea name="resolution" rows={3} maxLength={2000} required /></Field>
        <div><button className="button button-primary" type="submit" disabled={action.pending}>{action.pending && <Spinner />}{t('Save decision', '保存处理结果')}</button></div>
      </form>
    </details>}
    <ActionFeedback action={action} />
  </li>
}

export function AdminReportsPage() {
  const { t } = usePreferences()
  const [params, setParams] = useSearchParams()
  const status = params.get('status') ?? 'open'
  const result = useQuery<Report[]>(queryUrl(`${apiBase}/admin/reports`, { status, page: params.get('page') ?? undefined }))
  return <>
    <PageTitle title={t('Reports', '举报管理')} />
    <div className="form-panel">
      <Field label={t('Report status', '举报状态')}><select value={status} onChange={(event) => setParams({ status: event.target.value })}>
        {reportStates.map((item) => <option value={item} key={item}>{item === 'all' ? t('All statuses', '全部状态') : valueLabel(t, item)}</option>)}</select>
      </Field>
    </div>
    {result.loading ? <Loading /> : result.error ? <Failure error={result.error} retry={result.retry} /> : result.data?.length
      ? <RowList>{result.data.map((report) => <ReportRow report={report} key={report.id} refresh={result.retry} />)}</RowList>
      : <Empty compact icon={MessageCircleWarning} title={t('No matching reports', '没有符合条件的举报')} />}
    <Pagination data={result.pagination} setPage={(page) => setParams({ status, page: String(page) })} />
  </>
}
