import { ClipboardList, FolderKanban, LayoutDashboard, LogOut, Shield, UsersRound, type LucideIcon } from 'lucide-react'
import { NavLink, Outlet } from 'react-router-dom'
import { SessionGate } from '../components/SessionGate'
import { Meta } from '../components/ui'
import { usePreferences } from '../lib/localize'
import { canAdminister, canReview, useSession } from '../lib/session'

interface WorkspaceLink { to: string; label: string; icon: LucideIcon; end?: boolean }

function Workspace({ pages, name }: { pages: WorkspaceLink[]; name: string }) {
  return <div className="container standalone workspace">
    <Meta title={name} noIndex />
    <nav className="workspace-nav" aria-label={name}>
      {pages.map(({ to, label, icon: Icon, end }) =>
        <NavLink className="rail-link" end={end} key={to} to={to}><Icon size={17} />{label}</NavLink>)}
    </nav>
    <div className="workspace-content"><Outlet /></div>
  </div>
}

export function DeveloperLayout() {
  const { t } = usePreferences()
  return <SessionGate><Workspace name={t('Developer center', '开发者中心')} pages={[
    { to: '/dashboard', label: t('Overview', '概览'), icon: LayoutDashboard, end: true },
    { to: '/dashboard/projects', label: t('Projects', '项目管理'), icon: FolderKanban },
  ]} /></SessionGate>
}

export function AdminLayout() {
  const { t } = usePreferences()
  const { user } = useSession()
  const fullAdmin = canAdminister(user)
  return <SessionGate check={canReview}><Workspace name={t('Administration', '管理后台')} pages={[
    { to: '/admin', label: t('Overview', '概览'), icon: Shield, end: true },
    { to: '/admin/reviews', label: t('Submission review', '投稿审核'), icon: ClipboardList },
    { to: '/admin/reports', label: t('Reports', '举报管理'), icon: LogOut },
    ...(fullAdmin ? [
      { to: '/admin/users', label: t('Users', '用户管理'), icon: UsersRound, end: false },
      { to: '/admin/projects', label: t('Projects', '项目管理'), icon: FolderKanban, end: false },
      { to: '/admin/audit', label: t('Audit log', '审计日志'), icon: ClipboardList, end: false },
    ] : []),
  ]} /></SessionGate>
}
