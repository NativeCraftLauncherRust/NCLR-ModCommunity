export interface Pagination {
  page: number
  pageSize: number
  total: number
}

export interface Envelope<T> {
  data: T
  pagination?: Pagination
}

export interface Person {
  name: string
  username?: string
}

export interface Media {
  url: string
  sha256: string
  alt?: string
}

export interface ReleaseFile {
  id: string
  name: string
  size: number
  sha256: string
  url: string
  mirrors: { url: string; sha256: string; name?: string }[]
}

export type Relation = string | { id?: string; projectId?: string; modId?: string; version?: string; name?: string; reason?: string; optional?: boolean }

export interface Version {
  version: string
  gameVersions: string[]
  apiVersion: string | number
  wasm?: Record<string, unknown> | string
  platforms: string[]
  capabilities: string[]
  dependencies: Relation[]
  conflicts: Relation[]
  channel: string
  changelog?: string
  file: ReleaseFile
  publishedAt: string
  revoked?: boolean | { reason?: string; revokedAt?: string }
}

export interface Project {
  id: string
  internalId: string
  name: string
  summary: string
  description: string
  type: string
  authors: Person[]
  maintainers: Person[]
  categories: string[]
  tags: string[]
  license: string
  icon?: Media
  screenshots: Media[]
  sourceUrl?: string
  issuesUrl?: string
  status: string
  createdAt: string
  updatedAt: string
  favoriteCount?: number
  downloadRequests?: number
  versions?: Version[]
}

export interface Category {
  id: string
  nameZh?: string
  name?: string | { en?: string; zh?: string }
  description?: string | { en?: string; zh?: string }
}

export interface User {
  id: string
  username: string
  displayName?: string
  avatarUrl?: string
  bio?: string
  roles: string[]
  csrfToken: string
}

export interface PublicUser extends Pick<User, 'username' | 'displayName' | 'avatarUrl' | 'bio'> {
  projects?: Project[]
  collections?: Collection[]
  following?: boolean
  followerCount?: number
  projectCount?: number
  collectionCount?: number
}

export interface Collection {
  id: string
  name: string
  description?: string
  visibility: 'public' | 'private'
  owner?: Person
  projects?: Project[]
  items?: (Project | { projectId: string; project?: Project })[]
  itemCount?: number
}

export interface Comment {
  id: string
  body: string
  author?: PublicUser & { id?: string }
  authorId?: string
  username?: string
  createdAt: string
  canDelete?: boolean
}

export interface Notification {
  id: string
  title?: string
  body?: string
  message?: string
  url?: string
  type?: string
  createdAt: string
  readAt?: string | null
  read?: boolean
}

export interface SiteConfig {
  brandName?: string
  publicSiteUrl?: string
  registryUrl?: string
  registryIndexUrl?: string
  openApiUrl?: string
  githubOauthConfigured?: boolean
  oauthEnabled?: boolean
  turnstileSiteKey?: string
  clientDeepLinkEnabled?: boolean
  uploadEnabled?: boolean
  uploadMaxBytes?: number
  mediaMaxBytes?: number
  filters?: Partial<Record<'type' | 'license' | 'platform' | 'channel' | 'compatibility', string[]>>
}

export interface Status {
  status?: string
  build?: string
  registry?: { revision?: number; checkedAt?: string | null; syncedAt?: string | null; status?: string; indexUrl?: string }
  registryRevision?: number
  revision?: number
  lastSyncedAt?: string | null
  services?: Record<string, string | boolean | { status?: string }>
}

export interface DraftProject {
  id: string
  internalId?: string
  name: string
  summary?: string
  description?: string
  type?: string
  categories?: string[]
  tags?: string[]
  license?: string
  icon?: Media
  screenshots?: Media[]
  iconUploadId?: string
  screenshotUploadIds?: string[]
  sourceUrl?: string
  issuesUrl?: string
  repository?: string
  status?: string
  state?: string
  role?: string
  updatedAt?: string
  versions?: DraftVersion[]
  submissions?: Submission[]
  members?: { username: string; displayName?: string; role: string }[]
}

export interface DraftVersion {
  id?: string
  version?: string
  status?: string
  state?: string
  channel?: string
  createdAt?: string
  submissionId?: string
  platforms?: string[]
  gameVersions?: string[]
}

export interface Submission {
  id: string
  projectId?: string
  projectName?: string
  version?: string
  versionId?: string
  status?: string
  state?: string
  mode?: string
  kind?: string
  targetUsername?: string
  accepted?: boolean
  internalError?: string
  publicNote?: string
  reason?: string
  reviewReason?: string
  pullRequestUrl?: string
  prUrl?: string
  createdAt?: string
  updatedAt?: string
  metadata?: Record<string, unknown>
  checks?: unknown
  data?: unknown
  reviews?: { action?: string; decision?: string; reason?: string; note?: string; createdAt?: string }[]
}

export interface PackageMetadata {
  id: string
  version: string
  name: string
  api: string
  authors: string[]
  dependencies: { id: string; version?: string }[]
  description?: string
  projectId?: string
  license?: string
  issuesUrl?: string
  homepage?: string
  hasIcon: boolean
}

export interface Upload {
  size?: number
  metadata?: PackageMetadata
  id: string
  state?: string
  status?: string
  url?: string
  sha256?: string
  manifest?: Record<string, unknown>
}

export interface Analytics {
  downloadRequests?: number
  favoriteCount?: number
  confirmedTransfers?: number
  githubAssetDownloads?: number
  days?: { date: string; downloadRequests: number; githubAssetDownloads?: number | null; confirmedTransfers?: number | null }[]
}
