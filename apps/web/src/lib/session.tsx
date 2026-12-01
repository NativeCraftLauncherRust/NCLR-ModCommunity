import { createContext, useContext, type ReactNode } from 'react'
import { apiBase, request, useQuery, type RequestOptions } from './api'
import type { SiteConfig, User } from './types'

export const defaultBrand = 'NCLR Mods'
export const defaultSite = 'https://mods.nclr.cc.cd'

type SessionContextValue = ReturnType<typeof useSessionData>
const SessionContext = createContext<SessionContextValue | null>(null)

function useSessionData() {
  const me = useQuery<User | null>(`${apiBase}/me`)
  const configuration = useQuery<SiteConfig>(`${apiBase}/config`)
  const user = me.data ?? null
  const config = configuration.data ?? {}
  async function write<T>(path: string, options: RequestOptions) {
    if (!user?.csrfToken) throw new Error('Session is unavailable')
    return (await request<T>(path, { ...options, csrf: user.csrfToken })).data
  }
  async function logout() {
    await write('/api/auth/logout', { method: 'POST' })
    // Refresh the entire shell so signed-in UI never survives a revoked session.
    window.location.assign('/')
  }
  return { me, user, config, configuration, brand: config.brandName || defaultBrand, write, logout }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const session = useSessionData()
  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>
}

export function useSession() {
  const value = useContext(SessionContext)
  if (!value) throw new Error('SessionProvider is missing')
  return value
}

export function canReview(user: User | null) {
  return hasRole(user, ['reviewer', 'admin', 'community_admin', 'super_admin', 'superadmin'])
}

export function canAdminister(user: User | null) {
  return hasRole(user, ['admin', 'community_admin', 'super_admin', 'superadmin'])
}

export function canGrantRoles(user: User | null) {
  return hasRole(user, ['super_admin', 'superadmin'])
}

function hasRole(user: User | null, roles: string[]) {
  return Boolean(user?.roles?.some((role) => roles.includes(role.toLowerCase().replaceAll('-', '_'))))
}
