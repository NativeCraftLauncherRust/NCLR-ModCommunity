import { one, run } from '../database/index.ts'

/**
 * Keep a project's icon aligned with its newest published version that ships
 * its own icon. A version without embedded artwork inherits the icon that is
 * already on the project; generated letter fallbacks are not project icons.
 */
export function syncProjectIcon(projectId:string) {
  const icon=one<{icon:string}>(
    `SELECT u.embedded_icon AS icon FROM versions v JOIN uploads u ON u.id=v.upload_id
     WHERE v.project_id=? AND v.status='published' AND u.embedded_icon IS NOT NULL
     ORDER BY v.published_at DESC,v.id DESC LIMIT 1`,projectId)?.icon
  if (icon) run('UPDATE projects SET icon=? WHERE id=?',icon,projectId)
  return icon ?? null
}
