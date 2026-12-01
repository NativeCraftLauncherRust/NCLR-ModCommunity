import { LockKeyhole, ShieldAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Empty, Failure, Loading, Meta } from './ui'
import { queryUrl } from '../lib/api'
import { usePreferences } from '../lib/localize'
import { useSession } from '../lib/session'
import type { User } from '../lib/types'

export function SessionGate({ children, check }: { children: ReactNode; check?: (user: User | null) => boolean }) {
  const { user, me } = useSession()
  const { t } = usePreferences()
  const { pathname, search } = useLocation()
  if (me.loading || (me.error && !user) || !user || (check && !check(user))) {
    return <div className="container narrow standalone page-flow">
      <Meta title={t('Account access', '账户访问')} noIndex />
      {me.loading ? <Loading rows={2} /> : me.error ? <Failure error={me.error} retry={me.retry} /> : !user
        ? <Empty icon={LockKeyhole} title={t('Sign in to continue', '登录后继续')} detail={t('Use your GitHub account to access this page.', '请使用 GitHub 账户访问此页面。')}>
          <Link className="button button-primary" to={queryUrl('/login', { returnTo: pathname + search })}>{t('Sign in with GitHub', '使用 GitHub 登录')}</Link>
        </Empty>
        : <Empty icon={ShieldAlert} title={t('Access restricted', '访问受限')} detail={t('Your account does not have access to this page.', '你的账户没有此页面的访问权限。')}>
          <Link className="button" to="/">{t('Back to the community', '返回社区')}</Link>
        </Empty>}
    </div>
  }
  return children
}
