import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'

type Locale = 'en' | 'zh'
export type LanguageSetting = Locale | 'system'
export type Theme = 'system' | 'light' | 'dark'
export type Translate = (en: string, zh: string) => string

function read(key: string) {
  try { return window.localStorage.getItem(key) } catch { return null }
}

function store(key: string, value: string) {
  try { window.localStorage.setItem(key, value) } catch { /* Browsing remains available without local storage. */ }
}

export function browserLocale(): Locale {
  // The first browser preference may take precedence over an English fallback.
  return (navigator.languages?.[0] ?? navigator.language ?? 'en').toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

interface Preferences {
  locale: Locale
  language: LanguageSetting
  theme: Theme
  t: Translate
  setLanguage: (language: LanguageSetting) => void
  setTheme: (theme: Theme) => void
  date: (value?: string | null) => string
  number: (value: number) => string
}

const PreferencesContext = createContext<Preferences | null>(null)

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState<LanguageSetting>(() => {
    const value = read('nclr.mods.language')
    return value === 'en' || value === 'zh' ? value : 'system'
  })
  const [theme, setTheme] = useState<Theme>(() => {
    const value = read('nclr.mods.theme')
    return value === 'light' || value === 'dark' ? value : 'system'
  })
  const [systemLanguage, setSystemLanguage] = useState(browserLocale)
  const locale = language === 'system' ? systemLanguage : language

  useEffect(() => {
    const onChange = () => setSystemLanguage(browserLocale())
    window.addEventListener('languagechange', onChange)
    return () => window.removeEventListener('languagechange', onChange)
  }, [])
  useEffect(() => {
    document.documentElement.lang = locale === 'zh' ? 'zh-Hans' : 'en'
    store('nclr.mods.language', language)
  }, [locale, language])
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    store('nclr.mods.theme', theme)
  }, [theme])

  const context = useMemo<Preferences>(() => {
    const region = locale === 'zh' ? 'zh-CN' : 'en'
    const dates = new Intl.DateTimeFormat(region, { dateStyle: 'medium' })
    const numbers = new Intl.NumberFormat(region)
    return {
      locale, language, theme, setLanguage, setTheme,
      t: (en, zh) => locale === 'zh' ? zh : en,
      date: (value) => {
        if (!value) return '—'
        const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(value) ? value.replace(' ', 'T') + 'Z' : value
        const parsed = new Date(normalized)
        return Number.isNaN(parsed.valueOf()) ? '—' : dates.format(parsed)
      },
      number: (value) => numbers.format(value),
    }
  }, [locale, language, theme])

  return <PreferencesContext.Provider value={context}>{children}</PreferencesContext.Provider>
}

export function usePreferences() {
  const value = useContext(PreferencesContext)
  if (!value) throw new Error('PreferencesProvider is missing')
  return value
}

export function localized(value: string | { en?: string; zh?: string } | undefined, locale: Locale) {
  return typeof value === 'string' ? value : value?.[locale] ?? value?.en ?? value?.zh ?? ''
}

const valueNames: Record<string, [string, string]> = {
  mod: ['Mod', '模组'], plugin: ['Plugin', '扩展'], resource: ['Resource', '资源'],
  utility: ['Utility', '实用工具'], gameplay: ['Gameplay', '游戏玩法'], ui: ['User interface', '用户界面'],
  ios: ['iOS', 'iOS'], ipados: ['iPadOS', 'iPadOS'], macos: ['macOS', 'macOS'], windows: ['Windows', 'Windows'], linux: ['Linux', 'Linux'], android: ['Android', 'Android'],
  client: ['Client', '客户端'], universal: ['Universal', '通用'],
  stable: ['Stable', '稳定'], release: ['Release', '正式版'], beta: ['Beta', '测试版'], alpha: ['Alpha', '早期测试版'],
  compatible: ['Compatible', '兼容'], incompatible: ['Incompatible', '不兼容'],
  verified: ['Verified file', '文件已校验'], unknown: ['Unknown', '未知'],
  published: ['Published', '已发布'], active: ['Active', '正常'], approved: ['Approved', '已审核'],
  pending: ['Pending', '待处理'], draft: ['Draft', '草稿'], denied: ['Denied', '已拒绝'],
  validating: ['Validating', '校验中'], validated: ['Validated', '已校验'],
  pending_review: ['Awaiting review', '待审核'], submitted: ['Submitted', '已提交'],
  in_review: ['In review', '审核中'], rejected: ['Rejected', '已拒绝'],
  failed: ['Failed', '失败'], publishing: ['Publishing', '发布中'],
  pr_open: ['Publishing · Registry review', '发布中 · 注册中心审核'], merged: ['Publishing · awaiting signed index', '发布中 · 等待签名索引'],
  revoked: ['Revoked', '已撤销'], delisted: ['Delisted', '已下架'], archived: ['Archived', '已归档'], suspended: ['Suspended', '已停用'],
  operational: ['Operational', '运行正常'], ok: ['Operational', '运行正常'],
  degraded: ['Degraded', '部分异常'], partial: ['Partially configured', '部分配置'],
  configured: ['Configured', '已配置'], awaiting_credentials: ['Awaiting credentials', '等待凭据'],
  awaiting_trust_configuration: ['Awaiting registry trust configuration', '等待配置注册中心信任根'],
  awaiting_index: ['Awaiting a signed index', '等待签名索引'],
  last_verified_snapshot: ['Serving last verified snapshot', '使用上一份已验证快照'],
  pending_scan: ['Awaiting package scan', '等待安装包校验'], scanning: ['Scanning package', '正在校验安装包'],
  checks_failed: ['Checks failed', '校验未通过'], publish_failed: ['Publication failed', '发布失败'],
  unavailable: ['Unavailable', '不可用'],
  open: ['Open', '待处理'], resolved: ['Resolved', '已处理'], dismissed: ['Dismissed', '已驳回'],
  private: ['Private', '私有'], public: ['Public', '公开'], unlisted: ['Unlisted', '不在目录显示'],
  user: ['User', '普通用户'], developer: ['Developer', '开发者'], reviewer: ['Reviewer', '审核员'],
  admin: ['Administrator', '管理员'], superadmin: ['Super administrator', '超级管理员'], super_admin: ['Super administrator', '超级管理员'],
  owner: ['Owner', '所有者'], maintainer: ['Maintainer', '共同维护者'],
  project: ['Project', '项目'], comment: ['Comment', '评论'], version: ['Version', '版本'],
  spam: ['Spam', '垃圾信息'], abuse: ['Abuse', '滥用'], copyright: ['Copyright', '版权'], security: ['Security', '安全'],
  other: ['Other', '其他'], read: ['Read', '已读'], unread: ['Unread', '未读'],
}

export function valueLabel(t: Translate, value?: string | null) {
  if (!value) return '—'
  const labels = valueNames[value.toLowerCase()]
  return labels ? t(...labels) : value
}
