import { ArrowUpRight, BookOpen, Braces, CircleHelp, GitFork, Radio } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Empty, ExternalLink, Failure, Loading, Meta, PageTitle, Pill } from '../components/ui'
import { apiBase, useQuery } from '../lib/api'
import { usePreferences } from '../lib/localize'
import { useSession } from '../lib/session'
import type { Status } from '../lib/types'

const nclrSource = 'https://github.com/NativeCraftLauncherRust/NCLR'
const registrySource = 'https://github.com/NativeCraftLauncherRust/NCLR-ModRegistry'

function InfoLayout({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return <div className="container narrow page-flow standalone">
    <Meta title={title} description={description} />
    <PageTitle title={title} description={description} />
    <div className="content-panel panel prose-page">{children}</div>
  </div>
}

export function DocsPage() {
  const { config } = useSession()
  const { t } = usePreferences()
  return <InfoLayout title={t('Developer documentation', '开发者文档')} description={t('Package, submit, and maintain a native NCLR mod.', '打包、投稿和维护 NCLR 原生模组。')}>
    <div className="action-row">
      <ExternalLink className="button" url={config.openApiUrl ?? '/api/v1/openapi.json'}><Braces size={17} />{t('OpenAPI', 'OpenAPI 文档')}<ArrowUpRight size={15} /></ExternalLink>
      <ExternalLink className="button" url={config.registryUrl ?? registrySource}><GitFork size={17} />{t('Registry protocol', '注册中心协议')}<ArrowUpRight size={15} /></ExternalLink>
      <ExternalLink className="button" url={nclrSource}><BookOpen size={17} />{t('NCLR source', 'NCLR 源码')}<ArrowUpRight size={15} /></ExternalLink>
    </div>
    <section>
      <h2>{t('Build a native package', '构建原生模组包')}</h2>
      <p>{t('Build your mod for the Horizon Mod API. Package the WASM module and its horizon-mod.toml manifest as an .hmod archive using the loader’s documented layout. Keep the internal mod ID stable across releases.', '以 Horizon 模组 API 为目标编译模组。按加载器文档的布局，将 WASM 模块及 horizon-mod.toml 清单打包为 .hmod 文件。不同版本应保留同一个模组内部 ID。')}</p>
      <p>{t('Choose game versions, platforms, and a release channel. Document dependencies, conflicts, required capabilities, and changes before submitting.', '选择游戏版本、平台和发布渠道，并在提交前记录依赖、冲突、能力声明及版本变更。')}</p>
    </section>
    <section>
      <h2>{t('Submit a version', '提交版本')}</h2>
      <ol>
        <li>{t('Sign in with GitHub and create a project in the developer dashboard.', '使用 GitHub 登录，在开发者中心创建项目。')}</li>
        <li>{t('Upload your .hmod package or select an existing GitHub Release asset that you maintain.', '上传 .hmod 安装包，或指定你有权维护的 GitHub Release 附件。')}</li>
        <li>{t('Send the version for validation and review. Track review notes and the registry pull request from the developer dashboard.', '提交版本以接受校验和审核，在开发者中心查看审核意见与注册中心 PR。')}</li>
        <li>{t('Publish fixes with a new version number so that released package hashes remain stable.', '请用新版本号发布修复，以保持已发布安装包的哈希稳定。')}</li>
      </ol>
      <Link className="button button-primary" to="/dashboard/projects/new">{t('Create a project', '创建项目')}</Link>
    </section>
    <section>
      <h2>{t('Read the registry', '读取注册中心')}</h2>
      <p>{t('Use the signed registry index to resolve packages. Verify signatures, revisions, and package hashes before installing, and honor registry revocations.', '通过签名注册中心索引定位安装包。安装前校验签名、索引版本号和安装包哈希，并遵守注册中心撤销记录。')}</p>
      {config.registryIndexUrl && <ExternalLink className="action-link" url={config.registryIndexUrl}>{t('Signed index', '签名索引')}<ArrowUpRight size={15} /></ExternalLink>}
    </section>
  </InfoLayout>
}

export function StatusPage() {
  const { t, date, number } = usePreferences()
  const { config } = useSession()
  const result = useQuery<Status>(`${apiBase}/status`)
  const registry = result.data?.registry
  const revision = registry?.revision ?? result.data?.registryRevision ?? result.data?.revision
  const syncedAt = registry?.syncedAt ?? result.data?.lastSyncedAt
  const services = Object.entries(result.data?.services ?? {})
  const serviceNames: Record<string, [string, string]> = {
    api: ['API', 'API'], database: ['Database', '数据库'], d1: ['D1 database', 'D1 数据库'],
    registry: ['Registry', '注册中心'], uploads: ['Uploads', '上传服务'], media: ['Media', '媒体服务'],
    oauth: ['GitHub sign-in', 'GitHub 登录'], githubOAuth: ['GitHub sign-in', 'GitHub 登录'],
    github: ['GitHub integration', 'GitHub 集成'], githubApp: ['GitHub App', 'GitHub App'], staging: ['Upload storage', '投稿存储'],
  }
  return <InfoLayout title={t('Service status', '服务状态')} description={t('Current API and registry synchronization status.', '查看当前 API 与注册中心同步状态。')}>
    {result.loading ? <Loading rows={2} /> : result.error ? <Failure error={result.error} retry={result.retry} /> : result.data &&
      <section className="status-panel">
        <div className="section-heading"><h2><Radio size={19} />{t('Current status', '当前状态')}</h2>
          {result.data.status && <Pill value={result.data.status} tone={/^(ok|operational)$/i.test(result.data.status) ? 'positive' : undefined} />}</div>
        {services.length > 0 && <dl className="key-values">{services.map(([service, value]) => {
          const status = typeof value === 'boolean' ? (value ? 'operational' : 'unavailable') : typeof value === 'string' ? value : value.status
          return <div key={service}><dt>{serviceNames[service] ? t(...serviceNames[service]) : service}</dt><dd><Pill value={status ?? 'unknown'} /></dd></div>
        })}</dl>}
        <dl className="key-values">
          {registry?.status && <div><dt>{t('Registry synchronization', '注册中心同步')}</dt><dd><Pill value={registry.status} /></dd></div>}
          <div><dt>{t('Registry revision', '注册中心版本号')}</dt><dd>{revision && revision > 0 ? number(revision) : t('Waiting for first sync', '等待首次同步')}</dd></div>
          {syncedAt && <div><dt>{t('Last successful sync', '最近成功同步')}</dt><dd><time dateTime={syncedAt}>{date(syncedAt)}</time></dd></div>}
        </dl>
        <div className="action-row"><button className="button" type="button" onClick={result.retry}>{t('Refresh status', '刷新状态')}</button>
          <ExternalLink className="button button-quiet" url={registry?.indexUrl ?? config.registryIndexUrl}>{t('Signed registry index', '已签名注册中心索引')}<ArrowUpRight size={15} /></ExternalLink></div>
      </section>}
  </InfoLayout>
}

export function AboutPage() {
  const { brand, config } = useSession()
  const { t } = usePreferences()
  return <InfoLayout title={t(`About ${brand}`, `关于 ${brand}`)} description={t('The community directory for native Horizon mods.', '面向 Horizon 原生模组的社区资源目录。')}>
    <section><h2>{t('Community and registry', '社区与注册中心')}</h2>
      <p>{t('Use this site to find mods, read release details, and submit projects for review. The public NCLR Registry maintains release metadata, file hashes, and revocations. A signed static index serves clients independently of this site.', '你可以在本站发现模组、阅读版本详情并提交项目审核。公开的 NCLR 注册中心保存发布元数据、文件哈希及撤销记录，客户端可独立访问签名静态索引。')}</p>
      <div className="action-row"><ExternalLink className="button" url={config.registryUrl ?? registrySource}><GitFork size={16} />{t('Registry on GitHub', 'GitHub 注册中心')}</ExternalLink>
        <Link className="button" to="/docs">{t('Developer documentation', '开发者文档')}</Link></div>
    </section>
  </InfoLayout>
}

export function GuidelinesPage() {
  const { t } = usePreferences()
  return <InfoLayout title={t('Community guidelines', '社区规范')}>
    <section><h2>{t('Publish responsibly', '负责任地发布')}</h2>
      <ul>
        <li>{t('Submit packages and media you have permission to distribute. Include license terms and credit contributors.', '请投稿有权分发的安装包与媒体，并提供许可证条款和贡献者署名。')}</li>
        <li>{t('Disclose required permissions, compatibility limits, and material changes. Upload a new version when any distributed file changes.', '说明所需权限、兼容性限制及重要改动。已分发文件有改动时，请提交新版本。')}</li>
        <li>{t('Keep comments relevant and respectful. Avoid harassment, spam, and disclosure of private information.', '评论应相关且尊重他人。禁止骚扰、垃圾信息和泄露私人信息。')}</li>
      </ul>
    </section>
    <section><h2>{t('Report a problem', '举报问题')}</h2><p>{t('Use the report action on a project or comment for moderation, copyright, or safety concerns. Include the specific item and information needed to review it.', '遇到社区违规、版权或安全问题时，请使用项目或评论中的举报入口，并说明具体项目与审核所需的信息。')}</p></section>
  </InfoLayout>
}

export function PrivacyPage() {
  const { t } = usePreferences()
  return <InfoLayout title={t('Privacy policy', '隐私政策')}>
    <section><h2>{t('Account and community information', '账户与社区信息')}</h2><p>{t('GitHub sign-in links your account to a stable GitHub ID. Your public profile can show your username, display name, avatar, bio, projects, and public collections. Comments and published project information are visible to other visitors.', 'GitHub 登录会将账户与稳定的 GitHub ID 绑定。公开主页可以显示用户名、显示名称、头像、简介、项目及公开合集。评论和已发布的项目信息对其他访客可见。')}</p></section>
    <section><h2>{t('Session and operational data', '会话与运营数据')}</h2><p>{t('The service uses a session cookie for sign-in. It stores submission and moderation records, deduplicates download link requests, and keeps operational logs to maintain security and service reliability.', '本站使用会话 Cookie 维持登录，保存投稿与审核记录，对下载链接请求进行去重，并保留运营日志以维护服务安全与稳定。')}</p></section>
    <section><h2>{t('Your settings', '你的设置')}</h2><p>{t('Edit your display name and bio in account settings. Choose visibility when creating a collection. GitHub and configured download mirrors handle requests sent to their services under their own policies.', '你可以在账户设置中编辑显示名称和简介，并在创建合集时选择可见性。GitHub 与已配置的镜像按各自政策处理发往其服务的请求。')}</p><Link to="/settings">{t('Account settings', '账户设置')}</Link></section>
  </InfoLayout>
}

export function TermsPage() {
  const { t } = usePreferences()
  return <InfoLayout title={t('Terms of service', '服务条款')}>
    <section><h2>{t('Using and sharing mods', '使用与分享模组')}</h2><p>{t('Follow the license of each mod. By submitting content, you confirm that you have the necessary rights for it to be distributed under its declared terms. Keep your GitHub account and access to your projects secure.', '请遵守各模组的许可证条款。投稿即确认你有权按声明的条款分发所提交的内容。请妥善管理 GitHub 账户及项目访问权限。')}</p></section>
    <section><h2>{t('Review and removal', '审核与下架')}</h2><p>{t('Community operators may reject submissions or revoke releases for safety, licensing, or policy reasons. Verify that a package is compatible and comes from an author you trust before installing.', '社区运营方可以因安全、许可证或社区规范原因拒绝投稿或撤销发布。安装前，请确认模组的兼容性并核对作者来源。')}</p><Link to="/guidelines">{t('Community guidelines', '社区规范')}</Link></section>
  </InfoLayout>
}

export function UnavailableSection({ title }: { title: string }) {
  const { t } = usePreferences()
  return <Empty compact icon={CircleHelp} title={title} detail={t('Check the service status and try again shortly.', '请查看服务状态，稍后再试。')}><Link className="button" to="/status">{t('Service status', '服务状态')}</Link></Empty>
}
