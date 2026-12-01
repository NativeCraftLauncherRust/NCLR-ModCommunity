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
  write, projectId, file, purpose, limit, progress, t,
}: {
  write: Write; projectId: string; file: File; purpose: UploadPurpose; limit?: number; progress: UploadProgress; t: Translate
}) {
  if (progress.ready) return progress.ready
  if (!file.size || (limit && file.size > limit)) throw new Error(t('The selected file is empty or exceeds the upload limit.', '所选文件为空或超过上传大小限制。'))
  const isPackage = purpose === 'package'
  const mediaTypes = ['image/png', 'image/jpeg', 'image/webp']
  const contentType = isPackage ? 'application/octet-stream' : file.type
  if (isPackage && !/^[a-z0-9][a-z0-9._+-]*\.hmod$/i.test(file.name)) throw new Error(t('Select a Horizon .hmod archive.', '请选择 Horizon .hmod 安装包。'))
  if (!isPackage && !mediaTypes.includes(contentType)) throw new Error(t('Use a PNG, JPEG, or WebP image.', '请使用 PNG、JPEG 或 WebP 图片。'))
  if (!progress.id) {
    const upload = await write<Upload>(`${apiBase}/uploads`, {
      method: 'POST', json: { projectId, name: file.name, size: file.size, purpose, contentType },
    })
    progress.id = upload.id
  }
  const endpoint = `${apiBase}/uploads/${segment(progress.id)}`
  await write(`${endpoint}/content`, { method: 'PUT', body: file, contentType })
  const verified = await write<Upload>(`${endpoint}/complete`, { method: 'POST' })
  progress.ready = verified
  return verified
}
