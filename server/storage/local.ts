import { createReadStream, createWriteStream, mkdirSync, statSync, statfsSync, linkSync, unlinkSync, existsSync, openSync, fsyncSync, closeSync, chmodSync, chownSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { createHash } from 'node:crypto'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { config } from '../config.ts'
import { fail } from '../http.ts'

export const hashPattern = /^[a-f0-9]{64}$/
const safe = (value: string, pattern: RegExp) => {
  if (!pattern.test(value)) fail(404,'invalid_storage_id','File not found.')
  return value
}
export interface StorageProvider {
  stage(id:string): string
  receive(id:string, stream:Readable, size:number, signal:AbortSignal): Promise<string>
  promote(id:string, hash:string): void
  object(hash:string): string
  image(hash:string): string
  free(): number
}
export function remove(path: string) {
  try { unlinkSync(path) } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
}
export function syncPath(path: string) {
  const fd = openSync(path,'r')
  try { fsyncSync(fd) } finally { closeSync(fd) }
}
export class LocalStorageProvider implements StorageProvider {
  root = join(config.data,'storage')
  constructor() {
    for (const folder of ['objects','staging','media','quarantine']) mkdirSync(join(this.root,folder),{recursive:true,mode:0o700})
  }
  stage(id:string) { return join(this.root,'staging',safe(id,/^[0-9a-f-]{36}$/)+'.hmod') }
  object(hash:string) {
    safe(hash,hashPattern)
    return join(this.root,'objects',hash.slice(0,2),hash.slice(2,4),hash+'.hmod')
  }
  image(hash:string) { return join(this.root,'media',safe(hash,hashPattern)+'.webp') }
  free() { const stats = statfsSync(this.root); return stats.bavail * stats.bsize }
  async receive(id:string, input:Readable, size:number, signal:AbortSignal) {
    const dest = this.stage(id), temporary = dest+'.part'
    const hash = createHash('sha256')
    let written = 0
    try {
      await pipeline(input,new Transform({
        transform(chunk:Buffer,_encoding,callback) {
          written += chunk.length
          if (written > size) { callback(new Error('length_limit')); return }
          hash.update(chunk)
          callback(null,chunk)
        },
      }),createWriteStream(temporary,{flags:'wx',mode:0o600}),{ signal })
      if (written !== size) fail(400,'incomplete_upload','The uploaded size does not match Content-Length.')
      syncPath(temporary)
      linkSync(temporary,dest)
      syncPath(dirname(dest))
      return hash.digest('hex')
    } catch (error) {
      if (error instanceof Error && error.message === 'length_limit') fail(413,'upload_too_large','Upload exceeds Content-Length.')
      throw error
    } finally { remove(temporary) }
  }
  promote(id:string, hash:string) {
    const source = this.stage(id), dest = this.object(hash)
    mkdirSync(dirname(dest),{recursive:true,mode:0o750})
    if (config.objectGroup !== undefined) {
      for (const folder of [join(this.root,'objects'),dirname(dirname(dest)),dirname(dest)]) {
        chownSync(folder,process.getuid?.() ?? 0,config.objectGroup)
        chmodSync(folder,0o750)
      }
    }
    if (!existsSync(dest)) {
      linkSync(source,dest)
      syncPath(dirname(dest))
    }
    if (config.objectGroup !== undefined) {
      chownSync(dest,process.getuid?.() ?? 0,config.objectGroup)
      chmodSync(dest,0o640)
      syncPath(dest)
    }
    if (statSync(source).size !== statSync(dest).size) fail(409,'storage_conflict','Stored file size differs.')
  }
}
export const storage = new LocalStorageProvider()
export async function fileDigest(path: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}
