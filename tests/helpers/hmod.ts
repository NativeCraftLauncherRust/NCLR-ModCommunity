import { crc32, deflateRawSync } from 'node:zlib'

function zip(members: {name:string;bytes:Buffer;expanded?:number}[]) {
  const local:Buffer[] = []
  const central:Buffer[] = []
  let offset = 0
  for (const member of members) {
    const name = Buffer.from(member.name)
    const compressed = deflateRawSync(member.bytes)
    const crc = crc32(member.bytes)
    const size = member.expanded ?? member.bytes.length
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50)
    header.writeUInt16LE(20,4)
    header.writeUInt16LE(8,8)
    header.writeUInt32LE(crc,14)
    header.writeUInt32LE(compressed.length,18)
    header.writeUInt32LE(size,22)
    header.writeUInt16LE(name.length,26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50)
    entry.writeUInt16LE(20,6)
    entry.writeUInt16LE(8,10)
    entry.writeUInt32LE(crc,16)
    entry.writeUInt32LE(compressed.length,20)
    entry.writeUInt32LE(size,24)
    entry.writeUInt16LE(name.length,28)
    entry.writeUInt32LE(offset,42)
    local.push(header,name,compressed)
    central.push(entry,name)
    offset += header.length+name.length+compressed.length
  }
  const trailer = Buffer.alloc(22)
  trailer.writeUInt32LE(0x06054b50)
  trailer.writeUInt16LE(members.length,8)
  trailer.writeUInt16LE(members.length,10)
  trailer.writeUInt32LE(central.reduce((size,entry)=>size+entry.length,0),12)
  trailer.writeUInt32LE(offset,16)
  return Buffer.concat([...local,...central,trailer])
}

export function hmod({ id='sample_mod',version='1.0.0',extras='',missingVersion=false,
  otherMembers=[] as Parameters<typeof zip>[0] } = {}) {
  const wasm = Buffer.from([0,97,115,109,1,0,0,0])
  const manifest = [
    `id = "${id}"`, 'name = "Sample Mod"', ...(missingVersion ? [] : [`version = "${version}"`]),
    'api = "0.2"', 'authors = ["Package Author"]', 'capabilities = ["registries"]', extras,
    '[wasm]', 'sha512 = "d41d8cd98f00b204e9800998ecf8427e"',
  ].join('\n')
  return zip([{name:'horizon-mod.toml',bytes:Buffer.from(manifest)},{name:'mod.wasm',bytes:wasm},...otherMembers])
}
