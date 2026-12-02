import { createReadStream, statSync } from 'node:fs'
import { Readable } from 'node:stream'
import { fail, type C } from '../http.ts'

export function fileResponse(c:C, path:string, options:{type:string; etag:string;cache?:string;disposition?:string;accel?:string}) {
  let size: number
  try {
    const file = statSync(path)
    if (!file.isFile()) throw new Error('file')
    size = file.size
  } catch { fail(503,'file_unavailable','The file is temporarily unavailable.') }
  const etag = '"' + options.etag + '"'
  c.header('Content-Type', options.type)
  c.header('ETag',etag)
  c.header('Accept-Ranges','bytes')
  c.header('Cache-Control',options.cache ?? 'private, no-store')
  if (options.disposition) c.header('Content-Disposition',options.disposition)
  const none = c.req.header('if-none-match')?.split(',').map(x => x.trim().replace(/^W\//,''))
  if (none?.includes(etag) || none?.includes('*')) return c.body(null,304)
  if (options.accel) {
    c.header('X-Accel-Redirect',options.accel)
    return c.body(null,200)
  }
  const range = !c.req.header('if-range') || c.req.header('if-range') === etag ? c.req.header('range') : undefined
  let start = 0, end = size - 1
  if (range) {
    const match = /^bytes=(\d{0,16})-(\d{0,16})$/.exec(range)
    if (match && (match[1] || match[2])) {
      if (match[1]) {
        start = Number(match[1])
        if (match[2]) end = Math.min(end,Number(match[2]))
      } else start = Math.max(0,size-Number(match[2]))
    }
    if (!match || (!match[1] && !match[2]) || start >= size || end < start) {
      c.header('Content-Range','bytes */'+size)
      return c.body(null,416)
    }
    c.header('Content-Range',`bytes ${start}-${end}/${size}`)
  }
  c.header('Content-Length',String(end-start+1))
  const status = range ? 206 : 200
  if (c.req.method === 'HEAD' || size===0) return c.body(null,status)
  return c.body(Readable.toWeb(createReadStream(path,{start,end,signal:c.req.raw.signal})) as ReadableStream<Uint8Array>,status)
}
