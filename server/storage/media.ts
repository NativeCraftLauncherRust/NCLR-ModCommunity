import { existsSync, renameSync, writeFileSync } from 'node:fs'
import sharp from 'sharp'
import { config } from '../config.ts'
import { one, run, transaction } from '../database/index.ts'
import { digest, fail, permits, requireSession, router, secret, throttle, type C } from '../http.ts'
import { fileResponse } from './transfer.ts'
import { hashPattern, remove, storage, syncPath } from './local.ts'

const mediaLimit = 5 * 1024 ** 2
export const avatarLimit = 150 * 1024
const avatarDimension = 512
type ImageRules = { limit: number; width: number; height: number; code: string; description: string }
const standard: ImageRules = { limit: mediaLimit, width: 1600, height: 1600, code: 'media_too_large', description: '5 MiB' }
const avatar: ImageRules = { limit: avatarLimit, width: avatarDimension, height: avatarDimension, code: 'avatar_too_large', description: '150 KiB' }
sharp.cache(false)
sharp.concurrency(1)
let active = 0
async function convert(input: Buffer, rules: ImageRules) {
  let info
  try { info = await sharp(input, { limitInputPixels: 16_000_000, failOn: 'warning' }).metadata() }
  catch { fail(422, 'invalid_image', 'Use a valid PNG, JPEG or WebP still image.') }
  if (!['jpeg', 'png', 'webp'].includes(info.format ?? '') || (info.pages ?? 1) !== 1)
    fail(422, 'invalid_image', 'Use a valid PNG, JPEG or WebP still image.')
  if (rules !== avatar)
    return sharp(input).rotate().resize({ width: rules.width, height: rules.height, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 84 }).toBuffer()
  const longest = Math.max(info.width ?? rules.width, info.height ?? rules.height)
  let dimension = Math.min(rules.width, longest)
  for (let round = 0; round < 4; round++) {
    const image = sharp(input).rotate().resize({ width: dimension, height: dimension, fit: 'inside', withoutEnlargement: true })
    for (const quality of [88, 76, 64]) {
      const bytes = await image.clone().webp({ quality }).toBuffer()
      if (bytes.length <= rules.limit) return bytes
    }
    dimension = Math.round(dimension * 0.8)
  }
  return undefined
}
export async function storeImage(input: Buffer, owner: string, rules: ImageRules = standard) {
  if (active >= 2) fail(429,'media_busy','Image processing is busy.')
  active++
  try {
    if (input.length > rules.limit) fail(413, rules.code, 'Images must be at most ' + rules.description + '.')
    const bytes = await convert(input, rules)
    if (!bytes || bytes.length > rules.limit) fail(413, rules.code, 'Images must be at most ' + rules.description + '.')
    const hash = digest(bytes)
    const dest = storage.image(hash)
    transaction(() => {
      if (!existsSync(dest)) {
        const used = one<{size:number}>('SELECT coalesce(sum(size),0) size FROM media')?.size ?? 0
        if (used+bytes.length > config.mediaMax || storage.free() < config.diskFree + bytes.length)
          fail(507,'disk_capacity','Media storage capacity is limited.')
        const temporary = dest+'.'+secret(8)+'.part'
        try {
          writeFileSync(temporary,bytes,{flag:'wx',mode:0o600})
          syncPath(temporary)
          renameSync(temporary,dest)
          syncPath(storage.root+'/media')
        } finally { remove(temporary) }
      }
      run('INSERT INTO media(hash,size,owner_id) VALUES(?,?,?) ON CONFLICT DO NOTHING',hash,bytes.length,owner)
      run('INSERT INTO media_owners VALUES(?,?) ON CONFLICT DO NOTHING',hash,owner)
    })
    return hash
  } finally { active-- }
}
export async function imageInfo(hash: string) {
  try {
    const info = await sharp(storage.image(hash)).metadata()
    return { width: info.width ?? 0, height: info.height ?? 0 }
  } catch { return null }
}
export const mediaApi = router()
async function receiveImage(c: C, rules: ImageRules) {
  const { user_id } = requireSession(c)
  throttle('media',user_id,24,3600)
  const input = c.req.raw.body?.getReader()
  if (!input) fail(400,'invalid_image','Select an image.')
  let size = 0
  const blocks: Uint8Array[] = []
  while (true) {
    const part = await input.read()
    if (part.done) break
    size += part.value.length
    if (size > rules.limit) {
      void input.cancel().catch(() => {})
      fail(413,rules.code,'Images must be at most '+rules.description+'.')
    }
    blocks.push(part.value)
  }
  const hash = await storeImage(Buffer.concat(blocks),user_id,rules)
  return c.json({ hash,url:'/media/'+hash+'.webp' },201)
}
mediaApi.post('/media',c=>receiveImage(c,standard))
mediaApi.post('/media/avatar',c=>receiveImage(c,avatar))
export const mediaFiles = router()
mediaFiles.get('/:file{[a-f0-9]{64}\\.webp}', c => {
  const name = c.req.param('file')
  const hash = name.endsWith('.webp') ? name.slice(0,-5) : ''
  if (!hashPattern.test(hash)) fail(404,'not_found','Image not found.')
  const publicMedia = one(`SELECT 1 FROM users WHERE avatar=? AND private=0 AND disabled=0 UNION ALL
    SELECT 1 FROM users WHERE profile_background=? AND private=0 AND disabled=0 UNION ALL
    SELECT 1 FROM projects p WHERE p.status IN ('published','unlisted') AND (p.icon=? OR EXISTS(SELECT 1 FROM json_each(p.screenshots) WHERE value=?)) UNION ALL
    SELECT 1 FROM collections c JOIN users u ON u.id=c.user_id WHERE c.cover=? AND c.public=1 AND u.private=0 AND u.disabled=0 LIMIT 1`,hash,hash,hash,hash,hash)
  const owner = c.get('session')?.user_id
  const reviewer = permits(c.get('session'),'reviewer')
  if (!publicMedia && !reviewer && (!owner || !one('SELECT 1 FROM media_owners WHERE hash=? AND user_id=?',hash,owner)))
    fail(404,'not_found','Image not found.')
  return fileResponse(c,storage.image(hash),{ type:'image/webp',etag:hash,cache:'private, max-age=0, must-revalidate' })
})
