import {
  ArrowRight, ArrowUpRight, Blocks, BookOpen, Clock3, Compass, Flame, Grid2X2, List, PackageOpen, Plus,
  SearchX, SlidersHorizontal, Sparkles, Star, X,
} from 'lucide-react'
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Link, NavLink, useNavigate, useSearchParams } from 'react-router-dom'
import { Empty, Failure, Loading, Meta, PageTitle, Pagination } from '../components/ui'
import { ProjectList } from '../components/ProjectList'
import { apiBase, queryUrl, useQuery } from '../lib/api'
import { localized, usePreferences, valueLabel, type Translate } from '../lib/localize'
import { useSession } from '../lib/session'
import type { Category, Project } from '../lib/types'

const catalogArguments = ['q', 'type', 'category', 'tag', 'gameVersion', 'apiVersion', 'platform', 'compatibility', 'license', 'channel', 'sort', 'page', 'pageSize'] as const
const filterNames = ['type', 'category', 'tag', 'gameVersion', 'apiVersion', 'platform', 'compatibility', 'license', 'channel'] as const
type FilterName = typeof filterNames[number]

const sortOptions = [
  ['relevance', 'Relevance', '相关性'], ['updated', 'Recently updated', '最近更新'],
  ['newest', 'Newest', '最新发布'], ['downloads', 'Download requests', '下载链接请求'],
  ['favorites', 'Most saved', '最多收藏'], ['trending', 'Trending', '近期热度'],
] as const

function filterLabel(t: Translate, name: FilterName) {
  const labels: Record<FilterName, [string, string]> = {
    type: ['Resource type', '资源类型'], category: ['Category', '分类'], tag: ['Tag', '标签'],
    gameVersion: ['Game version', '游戏版本'], apiVersion: ['Mod API', '模组 API'],
    platform: ['Platform', '平台'], compatibility: ['Compatibility', '兼容性'],
    license: ['License', '许可证'], channel: ['Release channel', '发布渠道'],
  }
  return t(...labels[name])
}

function categoryName(category: Category, locale: 'zh' | 'en') {
  return (locale === 'zh' && category.nameZh) || localized(category.name, locale) || category.id
}

function Filters({ current, categories, onApply }: {
  current: URLSearchParams; categories: Category[]; onApply: (fields: Record<string, string>) => void
}) {
  const { locale, t } = usePreferences()
  const { config } = useSession()
  const [advanced, setAdvanced] = useState(() => ['apiVersion', 'compatibility', 'license', 'channel'].some((key) => current.has(key)))
  const choices = {
    type: config.filters?.type ?? ['mod'],
    platform: config.filters?.platform ?? ['ios', 'ipados', 'macos'],
    channel: config.filters?.channel ?? ['stable', 'beta', 'alpha'],
    compatibility: config.filters?.compatibility ?? ['compatible', 'incompatible'],
    license: config.filters?.license,
  }
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    onApply(Object.fromEntries(filterNames.map((name) => [name, String(form.get(name) ?? '').trim()])))
  }

  function select(name: keyof typeof choices | 'category') {
    const value = current.get(name) ?? ''
    const entries = name === 'category'
      ? categories.map((category) => [category.id, categoryName(category, locale)])
      : (choices[name] ?? []).map((option) => [option, valueLabel(t, option)])
    if (value && !entries.some(([key]) => value === key)) entries.push([value, valueLabel(t, value)])
    return <label className="field filter-field"><span className="field-label">{filterLabel(t, name)}</span>
      <select name={name} defaultValue={value}>
        <option value="">{t('Any', '不限')}</option>
        {entries.map(([key, label]) => <option value={key} key={key}>{label}</option>)}
      </select>
    </label>
  }

  function input(name: FilterName, hint?: string) {
    return <label className="field filter-field"><span className="field-label">{filterLabel(t, name)}</span>
      <input name={name} defaultValue={current.get(name) ?? ''} maxLength={64} placeholder={hint || t('Any', '不限')} />
    </label>
  }

  return <form className="filter-form" onSubmit={apply}>
    {select('category')}{select('type')}{input('gameVersion')}{select('platform')}{input('tag')}
    <details className="more-filters" open={advanced} onToggle={(event) => setAdvanced(event.currentTarget.open)}>
      <summary>{t('More filters', '更多筛选')}</summary>
      <div className="more-filter-fields">
        {input('apiVersion')}{select('compatibility')}{choices.license ? select('license') : input('license')}{select('channel')}
      </div>
    </details>
    <button className="button filter-submit" type="submit"><SlidersHorizontal size={15} />{t('Apply filters', '应用筛选')}</button>
  </form>
}

function CatalogLayout({ home, current, children, onApply, categories, categoryError, retryCategories }: {
  home: boolean; current: URLSearchParams; children: ReactNode; categories: Category[]
  onApply: (fields: Record<string, string>) => void; categoryError?: unknown; retryCategories: () => void
}) {
  const { t, locale } = usePreferences()
  const [mobileFilters, setMobileFilters] = useState(false)
  const sort = current.get('sort')
  const presets = [
    { to: '/discover', label: t('All resources', '全部资源'), icon: Blocks, active: !home && !sort && !current.has('category') },
    { to: '/discover?sort=updated', label: t('Recently updated', '最近更新'), icon: Clock3, active: !home && sort === 'updated' },
    { to: '/discover?sort=newest', label: t('New releases', '最新发布'), icon: Sparkles, active: !home && sort === 'newest' },
    { to: '/discover?sort=trending', label: t('Trending', '近期热门'), icon: Flame, active: !home && sort === 'trending' },
  ]
  const activeCount = filterNames.filter((name) => current.has(name)).length
  return <div className="container catalog-layout">
    <button className="button mobile-filter-toggle" aria-expanded={mobileFilters} aria-controls="catalog-sidebar" type="button" onClick={() => setMobileFilters(!mobileFilters)}>
      <SlidersHorizontal size={17} />{t('Browse and filter', '浏览与筛选')}{activeCount > 0 && <span className="pill">{activeCount}</span>}
    </button>
    <aside className={`catalog-sidebar${mobileFilters ? ' is-open' : ''}`} id="catalog-sidebar">
      <nav className="rail-group" aria-label={t('Browse resources', '浏览资源')}>
        <h2>{t('Browse', '资源导航')}</h2>
        <NavLink className="rail-link" end to="/"><Compass size={17} />{t('Overview', '社区首页')}</NavLink>
        {presets.map(({ to, label, icon: Icon, active }) =>
          <Link className={`rail-link${active ? ' active' : ''}`} aria-current={active ? 'page' : undefined} key={to} to={to}><Icon size={16} />{label}</Link>
        )}
      </nav>
      {(categories.length > 0 || Boolean(categoryError)) && <nav className="rail-group category-rail" aria-label={t('Categories', '资源分类')}>
        <h2>{t('Categories', '分类')}</h2>
        {Boolean(categoryError) && <Failure error={categoryError} retry={retryCategories} />}
        {categories.map((category) => {
          const active = current.get('category') === category.id
          return <Link className={`rail-link${active ? ' active' : ''}`} aria-current={active ? 'page' : undefined} key={category.id} to={queryUrl('/discover', { category: category.id })}>
            <span className="category-marker" aria-hidden="true" />{categoryName(category, locale)}
          </Link>
        })}
      </nav>}
      <section className="rail-group" aria-label={t('Filter results', '筛选结果')}>
        <h2>{t('Filters', '筛选条件')}</h2>
        <Filters key={current.toString()} current={current} categories={categories} onApply={(fields) => { onApply(fields); setMobileFilters(false) }} />
      </section>
    </aside>
    <div className="catalog-content">{children}</div>
  </div>
}

function FeaturedSection({ result }: { result: ReturnType<typeof useQuery<Project[]>> }) {
  const { t } = usePreferences()
  return <section className="catalog-section" aria-labelledby="featured-title">
    <div className="section-heading">
      <h2 id="featured-title"><Star size={19} />{t('Editor’s picks', '编辑精选')}</h2>
    </div>
    {result.loading ? <Loading rows={1} /> : result.error ? <Failure error={result.error} retry={result.retry} />
      : result.data?.length ? <ProjectList projects={result.data} view="grid" />
        : <div className="featured-empty">
          <span className="featured-symbol" aria-hidden="true"><PackageOpen size={29} strokeWidth={1.55} /></span>
          <div className="featured-copy">
            <h3>{t('No featured mods yet', '暂时没有精选模组')}</h3>
            <p>{t('Projects appear in this directory after review and publication in the NCLR Registry.', '通过审核并发布到 NCLR 注册中心的项目会出现在这里。')}</p>
            <div className="action-row">
              <Link className="button button-primary" to="/dashboard/projects/new"><Plus size={17} />{t('Create a project', '创建项目')}</Link>
              <Link className="button button-quiet" to="/docs"><BookOpen size={17} />{t('Publishing guide', '发布指南')}</Link>
            </div>
          </div>
        </div>}
  </section>
}

function ResourceSection({ title, sort, icon: Icon, compact = false }: {
  title: string; sort: string; icon: typeof Star; compact?: boolean
}) {
  const { t } = usePreferences()
  const result = useQuery<Project[]>(queryUrl(`${apiBase}/mods`, { sort, pageSize: compact ? 3 : 5 }))
  return <section className="catalog-section">
    <div className="section-heading">
      <h2><Icon size={19} />{title}</h2>
      <Link className="section-link" to={queryUrl('/discover', { sort })}>{t('Browse', '查看全部')}<ArrowRight size={15} /></Link>
    </div>
    {result.loading ? <Loading rows={1} /> : result.error ? <Failure error={result.error} retry={result.retry} />
      : result.data?.length ? <ProjectList projects={result.data} />
        : <p className="quiet-empty">{t('No published resources yet.', '暂时没有已发布的资源。')}</p>}
  </section>
}

function HomeContents({ categories }: { categories: Category[] }) {
  const { t, locale } = usePreferences()
  const featured = useQuery<Project[]>(`${apiBase}/featured`)
  return <>
    <FeaturedSection result={featured} />
    {categories.length > 0 && <section className="catalog-section mobile-categories">
      <div className="section-heading"><h2><Blocks size={19} />{t('Categories', '分类')}</h2></div>
      <div className="tag-list">{categories.map((entry) =>
        <Link className="tag" key={entry.id} to={queryUrl('/discover', { category: entry.id })}>{categoryName(entry, locale)}</Link>
      )}</div>
    </section>}
    <ResourceSection title={t('Recently updated', '最近更新')} sort="updated" icon={Clock3} />
    <div className="catalog-split">
      <ResourceSection title={t('New releases', '最新发布')} sort="newest" icon={Sparkles} compact />
      <ResourceSection title={t('Popular resources', '热门资源')} sort="downloads" icon={Flame} compact />
    </div>
  </>
}

function BrowseContents({ current, categories, setValue, clear }: {
  current: URLSearchParams; categories: Category[]
  setValue: (name: string, value: string) => void; clear: () => void
}) {
  const { t, locale, number } = usePreferences()
  const search = current.get('q')?.trim()
  const sort = current.get('sort') ?? (search ? 'relevance' : 'updated')
  const view = current.get('view') === 'grid' ? 'grid' : 'list'
  const fields = Object.fromEntries(catalogArguments.map((key) => [key, current.get(key) ?? undefined]))
  const result = useQuery<Project[]>(queryUrl(`${apiBase}/${search ? 'search' : 'mods'}`, { ...fields, sort }))
  const active = filterNames.filter((name) => current.get(name))
  const title = typeof result.pagination?.total === 'number'
    ? t(`${number(result.pagination.total)} results`, `${number(result.pagination.total)} 个结果`)
    : t('Resources', '资源')
  const hasFilters = active.length > 0 || Boolean(search)

  return <section className="catalog-section results" aria-labelledby="results-title">
    <div className="catalog-toolbar">
      <h2 id="results-title" aria-live="polite">{title}</h2>
      <div className="catalog-controls">
        <label className="sort">
          <span>{t('Sort by', '排序')}</span>
          <select value={sort} onChange={(event) => setValue('sort', event.target.value)}>
            {sortOptions.map(([value, en, zh]) => <option key={value} value={value}>{t(en, zh)}</option>)}
          </select>
        </label>
        <div className="segmented" role="group" aria-label={t('Results view', '结果视图')}>
          <button type="button" className="icon-button" aria-pressed={view === 'list'} aria-label={t('List view', '列表视图')} onClick={() => setValue('view', '')}><List size={17} /></button>
          <button type="button" className="icon-button" aria-pressed={view === 'grid'} aria-label={t('Grid view', '网格视图')} onClick={() => setValue('view', 'grid')}><Grid2X2 size={16} /></button>
        </div>
      </div>
    </div>
    {hasFilters && <div className="applied-filters" aria-label={t('Applied filters', '已应用的筛选条件')}>
      {search && <button className="filter-chip" type="button" onClick={() => setValue('q', '')}
        aria-label={t(`Clear search ${search}`, `清除搜索词 ${search}`)}><span>{search}</span><X size={14} /></button>}
      {active.map((name) => {
        const currentValue = current.get(name) ?? ''
        const category = name === 'category' ? categories.find((entry) => currentValue === entry.id) : undefined
        const value = category ? categoryName(category, locale) : valueLabel(t, currentValue)
        return <button key={name} className="filter-chip" type="button" onClick={() => setValue(name, '')}
          aria-label={t(`Remove ${filterLabel(t, name)} filter ${value}`, `移除${filterLabel(t, name)}筛选 ${value}`)}><span>{value}</span><X size={14} /></button>
      })}
      <button className="text-button" type="button" onClick={clear}>{t('Clear all', '清除全部')}</button>
    </div>}
    {result.loading ? <Loading /> : result.error ? <Failure error={result.error} retry={result.retry} />
      : result.data?.length ? <ProjectList projects={result.data} view={view} /> : <Empty
        icon={hasFilters ? SearchX : PackageOpen}
        title={hasFilters ? t('No matching resources', '找不到匹配的资源') : t('No published mods yet', '暂时没有已发布的模组')}
        detail={hasFilters ? t('Try using fewer filters or a different search term.', '请减少筛选条件或换一个关键词。') : t('Be the first to submit a mod to the community.', '欢迎向社区提交第一个模组。')}>
        {hasFilters ? <button type="button" className="button" onClick={clear}>{t('Clear filters', '清除筛选')}</button>
          : <Link className="button button-primary" to="/dashboard/projects/new"><Plus size={17} />{t('Create a project', '创建项目')}</Link>}
      </Empty>}
    <Pagination data={result.pagination} setPage={(page) => setValue('page', String(page))} />
  </section>
}

function Catalog({ home }: { home: boolean }) {
  const { t } = usePreferences()
  const categories = useQuery<Category[]>(`${apiBase}/categories`)
  const [current, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  useEffect(() => { if (home && current.has('q')) navigate(`/discover?${current.toString()}`, { replace: true }) }, [current, home, navigate])

  function update(fields: Record<string, string>) {
    const next = new URLSearchParams(current)
    for (const [name, value] of Object.entries(fields)) {
      if (value) next.set(name, value)
      else next.delete(name)
    }
    if (!Object.hasOwn(fields, 'page') && !Object.hasOwn(fields, 'view')) next.delete('page')
    if (home) navigate({ pathname: '/discover', search: next.toString() })
    else setSearchParams(next)
  }

  return <CatalogLayout home={home} current={current} categories={categories.data ?? []} onApply={update} categoryError={categories.error} retryCategories={categories.retry}>
    <Meta title={home ? undefined : t('Discover mods', '发现模组')} description={t('Find and publish native .hmod packages for NCLR.', '寻找和发布适用于 NCLR 的原生 .hmod 模组。')} />
    <PageTitle title={home ? t('Mod community', '模组社区') : t('Discover mods', '发现模组')}
      description={home ? t('Browse, download, and publish native NCLR mods.', '浏览、下载和发布 NCLR 原生模组。') : t('Find mods by game version, platform, and Mod API.', '按游戏版本、平台和模组 API 查找资源。')}
      actions={home ? <Link className="button catalog-heading-link" to="/discover">{t('Explore all mods', '浏览全部模组')}<ArrowUpRight size={15} /></Link> : undefined} />
    {home ? <HomeContents categories={categories.data ?? []} /> : <BrowseContents current={current} categories={categories.data ?? []}
      setValue={(name, value) => update({ [name]: value })}
      clear={() => setSearchParams(current.get('view') === 'grid' ? { view: 'grid' } : {})} />}
  </CatalogLayout>
}

export function HomePage() { return <Catalog home /> }
export function DiscoverPage() { return <Catalog home={false} /> }
