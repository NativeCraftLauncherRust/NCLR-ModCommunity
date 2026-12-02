import { type RequestOptions, apiBase, segment } from './api'
import type { Translate } from './localize'
import type { Upload } from './types'

type Write = <T>(path: string, options: RequestOptions) => Promise<T>
export type UploadPurpose = 'package' | 'icon' | 'screenshot'
export interface UploadProgress { file: File; id?: string; ready?: Upload }

export function uploadLimit(bytes: number, language: string) {
  return `${new Intl.NumberFormat(language, { maximumFractionDigits: 2 }).format(bytes / 1024 ** 2)} MiB`
}

export async function stageUpload({
  write, projectId, file, purpose, limit, progress, t, signal, onUpload, onUploadSent,
}: {
  write: Write; projectId?: string; file: File; purpose: UploadPurpose; limit?: number; progress: UploadProgress; t: Translate
  signal?: AbortSignal; onUpload?: RequestOptions['onUpload']; onUploadSent?: () => void
}) {
  if (progress.ready) return progress.ready
  if (!file.size || (limit && file.size > limit)) throw new Error(t('The selected file is empty or exceeds the upload limit.', '所选文件为空或超过上传大小限制。'))
  const isPackage = purpose === 'package'
  const mediaTypes = ['image/png', 'image/jpeg', 'image/webp']
  const contentType = isPackage ? 'application/octet-stream' : file.type
  if (isPackage && !/\.hmod$/i.test(file.name)) throw new Error(t('Select a Horizon .hmod archive.', '请选择 Horizon .hmod 安装包。'))
  if (!isPackage && !mediaTypes.includes(contentType)) throw new Error(t('Use a PNG, JPEG, or WebP image.', '请使用 PNG、JPEG 或 WebP 图片。'))
  progress.id ??= crypto.randomUUID()
  const endpoint = `${apiBase}/uploads/${segment(progress.id)}`
  const upload = await write<Upload>(`${apiBase}/uploads`, {
    method: 'POST', json: { id: progress.id, projectId, name: isPackage && file.name.length > 120 ? 'package.hmod' : file.name, size: file.size, purpose, contentType }, signal,
  })
  if (upload.status !== 'ready' && upload.status !== 'received') {
    await write(`${endpoint}/content`, { method: 'PUT', body: file, contentType, signal, onUpload, onUploadSent })
  }
  const verified = upload.status === 'ready' ? upload : await write<Upload>(`${endpoint}/complete`, { method: 'POST', signal })
  progress.ready = verified
  return verified
}

export async function cancelUpload(write: Write, progress?: UploadProgress) {
  if (!progress?.id) return
  await write(`${apiBase}/uploads/${segment(progress.id)}`, { method: 'DELETE' })
}
