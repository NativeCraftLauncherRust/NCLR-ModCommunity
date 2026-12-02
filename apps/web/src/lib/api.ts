import { useCallback, useEffect, useRef, useState } from 'react'
import type { Envelope } from './types'

export const apiBase = '/api/v1'
export const segment = (value: string | number) => encodeURIComponent(value)

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId?: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT'
  json?: unknown
  body?: BodyInit
  contentType?: string
  csrf?: string
  signal?: AbortSignal
  onUpload?: (loaded: number, total: number) => void
  onUploadSent?: () => void
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<Envelope<T>> {
  if (!path.startsWith('/api/')) throw new Error('Expected a same-origin API path')

  const method = options.method ?? 'GET'
  const headers = new Headers({ Accept: 'application/json' })
  if (options.json !== undefined) headers.set('Content-Type', 'application/json')
  if (options.contentType) headers.set('Content-Type', options.contentType)
  if (options.csrf && method !== 'GET') headers.set('X-CSRF-Token', options.csrf)

  const response = options.onUpload && options.body instanceof Blob && method === 'PUT'
    ? await uploadRequest(path, headers, options.body, options)
    : await fetch(path, {
    method,
    headers,
    body: options.json === undefined ? options.body : JSON.stringify(options.json),
    credentials: 'same-origin',
    signal: options.signal,
    redirect: 'error',
  })
  const payload = (response.headers.get('Content-Type')?.includes('json') ? await response.json() : null) as
    (Envelope<T> & { error?: { code?: string; message?: string; requestId?: string } }) | null
  if (!response.ok) {
    throw new ApiError(response.status, payload?.error?.code ?? 'HTTP_ERROR',
      payload?.error?.message ?? response.statusText, payload?.error?.requestId ?? response.headers.get('X-Request-ID') ?? undefined)
  }
  if (response.status === 204) return { data: undefined as T }
  if (!payload || !Object.hasOwn(payload, 'data')) {
    throw new ApiError(502, 'INVALID_RESPONSE', '', response.headers.get('X-Request-ID') ?? undefined)
  }
  return payload as Envelope<T>
}

function uploadRequest(path: string, headers: Headers, file: Blob, options: RequestOptions): Promise<Response> {
  return new Promise((resolve, reject) => {
    const signal = options.signal
    if (signal?.aborted) { reject(signal.reason); return }
    const xhr = new XMLHttpRequest()
    const abort = () => xhr.abort()
    xhr.open('PUT', path)
    xhr.timeout = 130_000
    headers.forEach((value, key) => xhr.setRequestHeader(key, value))
    xhr.upload.onprogress = (event) => options.onUpload?.(event.loaded, event.total || file.size)
    xhr.upload.onload = () => options.onUploadSent?.()
    xhr.onload = () => {
      if (xhr.responseURL !== new URL(path, location.origin).href) {
        reject(new TypeError('Unexpected upload response address'))
        return
      }
      resolve(new Response(xhr.responseText, { status: xhr.status, headers: {
        'Content-Type': xhr.getResponseHeader('Content-Type') ?? '',
        'X-Request-ID': xhr.getResponseHeader('X-Request-ID') ?? '',
      } }))
    }
    xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'))
    xhr.onerror = xhr.ontimeout = () => reject(new TypeError('Upload connection interrupted'))
    xhr.onloadend = () => signal?.removeEventListener('abort', abort)
    signal?.addEventListener('abort', abort, { once: true })
    xhr.send(file)
  })
}

export function queryUrl(path: string, values: Record<string, string | number | undefined>) {
  const params = new URLSearchParams()
  for (const [name, value] of Object.entries(values)) {
    if (value !== undefined && value !== '') params.set(name, String(value))
  }
  return params.toString() ? `${path}?${params.toString()}` : path
}

type QueryState<T> = { path: string; data?: T; pagination?: Envelope<T>['pagination']; error?: unknown }

export function useQuery<T>(path?: string | null) {
  const [state, setState] = useState<QueryState<T>>()
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => setAttempt((value) => value + 1), [])

  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    setState((previous) => previous?.path === path ? { ...previous, error: undefined } : undefined)
    request<T>(path, { signal: controller.signal }).then(
      (result) => {
        if (!controller.signal.aborted) setState({ path, ...result })
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setState((previous) => ({
          ...(previous?.path === path ? previous : undefined),
          path,
          error,
        }))
      },
    )
    return () => controller.abort()
  }, [path, attempt])

  const current = state && state.path === path ? state : undefined
  return { ...current, loading: Boolean(path) && !current?.error && current?.data === undefined, retry }
}

export function useAction() {
  const lock = useRef(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<unknown>()
  const [success, setSuccess] = useState(false)

  async function run<T>(task: () => Promise<T>, onSuccess?: (result: T) => void) {
    if (lock.current) return
    lock.current = true
    setPending(true)
    setError(undefined)
    setSuccess(false)
    try {
      const result = await task()
      onSuccess?.(result)
      setSuccess(true)
      return result
    } catch (failure) {
      setError(failure)
    } finally {
      lock.current = false
      setPending(false)
    }
  }

  function reset() {
    setError(undefined)
    setSuccess(false)
  }

  return { pending, error, success, run, reset }
}

const publishingErrors: Record<string, readonly [string, string]> = {
  invalid_package: ['Choose a valid Horizon .hmod archive. Check its TOML manifest and package contents.', '请选择有效的 Horizon .hmod 文件，并检查 TOML 清单及包内文件。'],
  invalid_manifest_identity: ['Provide a valid mod ID, name, SemVer version and Horizon API 0.2 in horizon-mod.toml, then rebuild the package.', '请在 horizon-mod.toml 中补齐有效的模组 ID、名称、语义版本号和 Horizon API 0.2，然后重新打包。'],
  invalid_image: ['Choose a valid PNG, JPEG or WebP image.', '请选择有效的 PNG、JPEG 或 WebP 图片。'],
  body_too_large: ['The file exceeds the size limit.', '文件超过大小限制。'],
  upload_busy: ['An upload is still in progress. Wait a moment and retry.', '文件仍在上传，请稍后重试。'],
  upload_incomplete: ['Finish uploading the selected files before submitting.', '请先完成所选文件的上传。'],
  upload_conflict: ['Choose the file again to start a new upload.', '请重新选择文件并开始上传。'],
  upload_size: ['The upload was interrupted. Retry the same file.', '文件上传不完整，请重试。'],
  staging_quota: ['Staging is full. Cancel unused uploads or wait for cleanup.', '暂存空间已满。请取消闲置上传，或等待系统清理。'],
  project_reserved: ['This project or mod ID is already in use.', '此项目 ID 或模组 ID 已被占用。'],
  duplicate_submission: ['This package or version already has a submission.', '此安装包或版本已有投稿记录。'],
  version_immutable: ['This version is already published.', '此版本已经发布。'],
  package_identity: ['The package ID and declared license must match this project.', '包内模组 ID 和声明的许可证须与当前项目一致。'],
  license_mismatch: ['Use the license declared in horizon-mod.toml.', '请使用 horizon-mod.toml 中声明的许可证。'],
}

export function errorText(error: unknown, t: (en: string, zh: string) => string) {
  if (error instanceof ApiError) {
    const publishing = publishingErrors[error.code]
    if (publishing) return t(...publishing)
    if (error.status === 401) return t('Sign in again and retry.', '请重新登录后再试。')
    if (error.status === 403) return t('You do not have permission to perform this action.', '你没有执行此操作的权限。')
    if (error.status === 404) return t('This resource could not be found.', '找不到此资源。')
    if (error.status === 429) return t('Too many requests. Wait a moment and try again.', '请求过于频繁，请稍后重试。')
    if (error.status >= 500) return t('The service could not complete this request. Try again shortly.', '服务暂时无法完成请求，请稍后重试。')
    if (error.message) return error.message
  }
  if (error instanceof Error && !(error instanceof TypeError) && error.message) return error.message
  return t('Check your connection and try again.', '请检查网络连接后重试。')
}

export function safeLink(value?: string | null) {
  if (!value || /[\\\u0000-\u0020]/.test(value)) return undefined // eslint-disable-line no-control-regex
  if (value.startsWith('/') && !value.startsWith('//')) return value
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href
  } catch {
    return undefined
  }
}

export function sameOriginPath(value?: string | null, fallback = '/') {
  if (!value?.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u001f]/.test(value)) return fallback // eslint-disable-line no-control-regex
  try {
    const url = new URL(value, window.location.origin)
    if (url.origin !== window.location.origin || /^\/(?:api|login)(?:\/|$)/.test(url.pathname) || /^\/%(?:2f|5c)/i.test(url.pathname)) return fallback
    return url.pathname + url.search + url.hash
  } catch {
    return fallback
  }
}

export function byId<T extends { id: string }>(list: T[] | undefined) {
  return new Map((list ?? []).map((item) => [item.id, item]))
}
