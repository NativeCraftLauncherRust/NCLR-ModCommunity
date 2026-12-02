import { parse } from 'smol-toml'
import { ApiError, httpsUrlSchema, readBounded } from './context'
import { INTERNAL_ID, PROJECT_ID, REGISTRY_VERSION } from './github/client'

const manifestName = 'horizon-mod.toml'
const iconName = 'icon.png'
const KiB = 1024
const MiB = KiB * KiB
const specialLimits = new Map([[manifestName, 256 * KiB], [iconName, 256 * KiB], ['mod.wasm', 64 * MiB],
  ['uses.json', 4 * MiB], ['layouts.json', MiB]])
const pathPart = /^[A-Za-z0-9._ +()@-]+$/
const device = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i
const blockedPart = /^(?:\.git|target|\.horizon|native|rust|horizon-native\.json|horizon-mixin\.toml)$/i
export const validInternalId = (value:string) => INTERNAL_ID.test(value) && !device.test(value) &&
  !['std','minecraft','horizon','c'].includes(value) && /^[a-z]/.test(value)

type PreviewEntry = { offset:number; end:number; size:number; method:number }
function invalid(message:string): never { throw new ApiError(422,'invalid_package',message) }
function zipIndex(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  const u16 = (i:number) => view.getUint16(i,true)
  const u32 = (i:number) => view.getUint32(i,true)
  let footer = bytes.length - 22
  for (; footer>=Math.max(0,bytes.length-65557); footer--) {
    if (u32(footer)===0x06054b50 && footer+22+u16(footer+20)===bytes.length) break
  }
  if (footer<Math.max(0,bytes.length-65557)) invalid('The package is missing a valid ZIP directory.')
  const start = u32(footer+16)
  const count = u16(footer+10)
  const directorySize = u32(footer+12)
  if (!count || count>8192 || u32(footer+4)!==0 || u16(footer+8)!==count ||
      start+directorySize!==footer || directorySize<46*count || directorySize>4*MiB) invalid('The ZIP directory exceeds package limits.')
  const decoder = new TextDecoder('utf-8',{fatal:true})
  const entries = new Map<string,PreviewEntry>()
  const spans: {start:number;end:number}[] = []
  let total = 0
  let position = start
  for (let i=0;i<count;i++) {
    if (position+46>footer || u32(position)!==0x02014b50) invalid('The ZIP directory record is invalid.')
    const nameLength = u16(position+28)
    const extraLength = u16(position+30)
    const commentLength = u16(position+32)
    const next = position+46+nameLength+extraLength+commentLength
    const local = u32(position+42)
    const flags = u16(position+8)
    const method = u16(position+10)
    if (next>footer || !nameLength || nameLength>240 || extraLength>1024 || commentLength>1024 ||
        u16(position+34)!==0 || local+30>start || u32(local)!==0x04034b50 ||
        (method!==0 && method!==8) || flags & ~(0x808 | (method===8 ? 6 : 0)) ||
        u16(local+6)!==flags || u16(local+8)!==method || u16(local+26)!==nameLength || u16(local+28)>1024) {
      invalid('The ZIP record uses unsupported metadata or compression.')
    }
    const filename = bytes.subarray(position+46,position+46+nameLength)
    if (filename.some((value,index)=>value!==bytes[local+30+index])) invalid('The ZIP filenames disagree.')
    const name = decoder.decode(filename)
    const directory = name.endsWith('/')
    const parts = (directory ? name.slice(0,-1) : name).split('/')
    const key = name.replace(/\/$/,'').toLowerCase()
    const attributes = u32(position+38)
    const mode = attributes>>>16
    const kind = mode & 0xf000
    if (parts.length>32 || parts.some(part=>!pathPart.test(part) || /[. ]$/.test(part) || device.test(part) || blockedPart.test(part)) ||
        entries.has(key) || (kind!==0 && kind!==(directory ? 0x4000 : 0x8000)) ||
        (!directory && (mode & 0o7111)) || attributes & 0x400) invalid('The ZIP contains an unsafe or duplicate path.')
    const compressed = u32(position+20)
    const size = u32(position+24)
    const crc = u32(position+16)
    const offset = local+30+nameLength+u16(local+28)
    const end = offset+compressed
    total += size
    if (end>start || total>160*MiB || size>(specialLimits.get(name) ?? 16*MiB) ||
        size>Math.max(64*KiB,256*compressed) || (method===0 && size!==compressed) || (directory && size)) {
      invalid('The ZIP expansion exceeds package limits.')
    }
    const localMatches = u32(local+14)===crc && u32(local+18)===compressed && u32(local+22)===size
    let recordEnd = end
    if (flags & 8) {
      if (!localMatches && (u32(local+14) || u32(local+18) || u32(local+22))) invalid('The ZIP local sizes disagree.')
      if (end+4<=start && u32(end)===0x08074b50) recordEnd+=4
      if (recordEnd+12>start || u32(recordEnd)!==crc || u32(recordEnd+4)!==compressed || u32(recordEnd+8)!==size) {
        invalid('The ZIP data descriptor is invalid.')
      }
      recordEnd+=12
    } else if (!localMatches) invalid('The ZIP local sizes disagree.')
    spans.push({start:local,end:recordEnd})
    entries.set(key,{offset,end,size,method})
    // Special entries are case-sensitive under Horizon.
    if (specialLimits.has(key) && key!==name) invalid('Horizon package filenames are case-sensitive.')
    position = next
  }
  let end = 0
  for (const span of spans.sort((a,b)=>a.start-b.start)) {
    if (span.start!==end) invalid('The ZIP contains overlapping records or unaccounted bytes.')
    end = span.end
  }
  if (position!==footer || end!==start || !entries.get(manifestName)?.size || !entries.get('mod.wasm')?.size) {
    invalid('Include horizon-mod.toml and mod.wasm at the root of the package.')
  }
  return entries
}

async function extract(bytes:Uint8Array<ArrayBuffer>, entry:PreviewEntry) {
  const raw = bytes.subarray(entry.offset,entry.end)
  const data = entry.method===0 ? raw : await readBounded(
    new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw')), entry.size)
  if (data.length!==entry.size) invalid('The expanded package metadata differs from the ZIP directory.')
  return data
}

const text = (value:unknown,limit:number) => typeof value==='string' && value.length<=limit && value.trim() ? value.trim() : undefined
const url = (value:unknown) => {
  const checked = httpsUrlSchema.safeParse(value)
  return checked.success ? checked.data : undefined
}

export async function inspectPackage(bytes:Uint8Array<ArrayBuffer>) {
  try {
    const entries = zipIndex(bytes)
    const raw = await extract(bytes,entries.get(manifestName)!)
    const manifest = parse(new TextDecoder('utf-8',{fatal:true}).decode(raw),{maxDepth:32,unsafeKeyBehaviour:'throw'})
    const id = text(manifest.id,64)
    const version = text(manifest.version,96)
    const name = text(manifest.name,120)
    if (!id || id!==manifest.id || !validInternalId(id) || !version || version!==manifest.version ||
        !REGISTRY_VERSION.test(version) || !name || manifest.api!=='0.2') {
      throw new ApiError(422,'invalid_manifest_identity','The manifest needs a valid mod ID, name, SemVer version and Horizon API 0.2. Correct horizon-mod.toml and rebuild the package.')
    }
    const authors = Array.isArray(manifest.authors) ? manifest.authors.slice(0,32).flatMap(value=>text(value,120) ?? []) : []
    const relations = manifest.dependencies
    const dependencies = relations && typeof relations==='object' && !Array.isArray(relations) ?
      Object.entries(relations).slice(0,64).flatMap(([id,value])=>{
        if (!INTERNAL_ID.test(id)) return []
        const rule = value && typeof value==='object' && 'version' in value ? value.version : value
        return [{id,version:text(rule,128)}]
      }) : []
    return {id,version,name,api:manifest.api,authors,dependencies,description:text(manifest.description,24000),
      projectId:PROJECT_ID.test(id) ? id : undefined,license:text(manifest.license,200),issuesUrl:url(manifest.issues),
      homepage:url(manifest.homepage),hasIcon:entries.has(iconName)}
  } catch (error) {
    if (error instanceof ApiError && ['invalid_package','invalid_manifest_identity'].includes(error.code)) throw error
    return invalid('The package ZIP or horizon-mod.toml cannot be read safely.')
  }
}

export type PackagePreview = Awaited<ReturnType<typeof inspectPackage>>
export async function packageIcon(bytes:Uint8Array<ArrayBuffer>) {
  const entry = zipIndex(bytes).get(iconName)
  return entry ? extract(bytes,entry) : null
}
