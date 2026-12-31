import { all, now, one } from '../database/index.ts'
import { cached, fail, router } from '../http.ts'
import { storage } from '../storage/local.ts'
import { fileResponse } from '../storage/transfer.ts'
import { rooms } from './rooms.ts'

/**
 * Public, read-only surface consumed by the NCLR launcher.
 * Only published notices whose optional start/expiry window includes the
 * current server time are returned. No website account is required.
 */
export const launcher = router()
launcher.route('/', rooms)

type NoticeRow = {
  id: string; title: string; body: string; level: string; pinned: number; priority: number
  actionLabel: string | null; actionUrl: string | null
  publishedAt: string | null; startsAt: string | null; expiresAt: string | null; updatedAt: string
}
type ImageRow = { noticeId: string; hash: string; width: number; height: number }

export function activeLauncherNotices(at: string) {
  const rows = all<NoticeRow>(`SELECT id,title,body,level,pinned,priority,
    action_label AS actionLabel,action_url AS actionUrl,published_at AS publishedAt,
    starts_at AS startsAt,expires_at AS expiresAt,updated_at AS updatedAt
    FROM launcher_notices
    WHERE status='published' AND (starts_at IS NULL OR starts_at<=?) AND (expires_at IS NULL OR expires_at>?)
    ORDER BY pinned DESC,priority DESC,COALESCE(published_at,created_at) DESC,id`, at, at)
  const images = all<ImageRow>(`SELECT i.notice_id AS noticeId,i.hash,i.width,i.height
    FROM launcher_notice_images i JOIN launcher_notices n ON n.id=i.notice_id
    WHERE n.status='published' AND (n.starts_at IS NULL OR n.starts_at<=?) AND (n.expires_at IS NULL OR n.expires_at>?)
    ORDER BY i.notice_id,i.position`, at, at)
  const byNotice = new Map<string, ImageRow[]>()
  for (const image of images) {
    const list = byNotice.get(image.noticeId) ?? []
    list.push(image)
    byNotice.set(image.noticeId, list)
  }
  return rows.map(row => ({
    id: row.id,
    title: row.title,
    body: row.body,
    level: row.level,
    pinned: !!row.pinned,
    priority: row.priority,
    action: row.actionUrl && row.actionLabel ? { label: row.actionLabel, url: row.actionUrl } : null,
    images: (byNotice.get(row.id) ?? []).map(image => ({
      url: '/api/v1/launcher/notices/images/' + image.hash + '.webp',
      width: image.width,
      height: image.height,
    })),
    publishedAt: row.publishedAt,
    startsAt: row.startsAt,
    expiresAt: row.expiresAt,
    updatedAt: row.updatedAt,
  }))
}

launcher.get('/notices', c => {
  const items = activeLauncherNotices(now())
  return cached(c, { version: 1, items }, 'public, max-age=30, stale-while-revalidate=60')
})

launcher.get('/notices/images/:file{[a-f0-9]{64}\\.webp}', c => {
  const file = c.req.param('file')
  const hash = file.slice(0, -5)
  const at = now()
  const visible = one(`SELECT 1 FROM launcher_notice_images i JOIN launcher_notices n ON n.id=i.notice_id
    WHERE i.hash=? AND n.status='published' AND (n.starts_at IS NULL OR n.starts_at<=?) AND (n.expires_at IS NULL OR n.expires_at>?)
    LIMIT 1`, hash, at, at)
  if (!visible) fail(404, 'not_found', 'Image not found.')
  return fileResponse(c, storage.image(hash), { type: 'image/webp', etag: hash, cache: 'public, max-age=300, stale-while-revalidate=60' })
})
