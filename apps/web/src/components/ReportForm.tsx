import { Flag } from 'lucide-react'
import { useId, useState, type FormEvent } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { apiBase, queryUrl, useAction } from '../lib/api'
import { usePreferences, valueLabel } from '../lib/localize'
import { useSession } from '../lib/session'
import { ActionFeedback, Field, Spinner } from './ui'

const reportCategories = ['spam', 'abuse', 'copyright', 'security', 'other']

export function ReportForm({ targetType, targetId }: { targetType: 'project' | 'comment' | 'user' | 'version'; targetId: string }) {
  const { user, write } = useSession()
  const { t } = usePreferences()
  const { pathname, search } = useLocation()
  const id = useId()
  const [open, setOpen] = useState(false)
  const action = useAction()
  if (!user) return <Link className="button button-quiet" to={queryUrl('/login', { returnTo: pathname + search })}><Flag size={16} />{t('Sign in to report', '登录后举报')}</Link>

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    void action.run(
      () => write(`${apiBase}/reports`, {
        method: 'POST',
        json: { targetType, targetId, category: fields.get('category'), reason: String(fields.get('reason')).trim() },
      }),
      () => setOpen(false),
    )
  }

  return <div className="report-control">
    <button className="button button-quiet" type="button" aria-expanded={open} aria-controls={id} onClick={() => { action.reset(); setOpen(!open) }}><Flag size={16} />{t('Report', '举报')}</button>
    {open && <form className="form-panel report-form" id={id} onSubmit={submit}>
      <Field label={t('Category', '类别')}>
        <select name="category" required defaultValue=""><option value="" disabled>{t('Select a reason', '选择举报类别')}</option>
          {reportCategories.map((category) => <option value={category} key={category}>{valueLabel(t, category)}</option>)}
        </select>
      </Field>
      <Field label={t('Details for the moderators', '提交给审核员的说明')}>
        <textarea name="reason" rows={4} minLength={10} maxLength={1600} required />
      </Field>
      <button className="button button-primary" type="submit" disabled={action.pending}>{action.pending ? <Spinner /> : <Flag size={16} />}{t('Submit report', '提交举报')}</button>
    </form>}
    <ActionFeedback action={action} message={t('Report sent to the moderation queue.', '举报已提交给审核团队。')} />
  </div>
}
