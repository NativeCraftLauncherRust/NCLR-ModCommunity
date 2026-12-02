import { openSync,readSync,fstatSync,closeSync } from 'node:fs'
import { config } from '../config.ts'
import { now,one,run,transaction } from '../database/index.ts'

type Entry={version?:string;status?:number;method?:string;bytes?:number;completion?:string;day?:string}
export function ingestTransfers() {
  if (!config.transferLog) return
  // Read the previous inode first. Offsets are keyed by identity and committed with counters.
  for (const path of [config.transferLog+'.1',config.transferLog]) {
    let fd:number
    try {fd=openSync(path,'r')} catch(e) {
      if ((e as NodeJS.ErrnoException).code==='ENOENT') continue
      throw e
    }
    try {
      const info=fstatSync(fd,{bigint:true})
      if (!info.isFile()) continue
      const key=info.dev+':'+info.ino
      transaction(()=>{
        const prior=one<{bytes:number}>('SELECT bytes FROM log_offsets WHERE source=?',key)?.bytes??0
        const start=prior<=Number(info.size)?prior:0
        const data=Buffer.alloc(256*1024)
        const length=readSync(fd,data,0,data.length,start)
        const end=data.subarray(0,length).lastIndexOf(10)
        if (end<0) return
        for (const line of data.subarray(0,end).toString('utf8').split('\n')) {
          let entry:Entry
          try {entry=JSON.parse(line) as Entry} catch {continue}
          if (!entry || entry.status!==200 || entry.method!=='GET' || entry.completion!=='OK' ||
            !entry.version || !/^[a-z0-9-]{3,96}$/.test(entry.version) || !entry.day || !/^\d{4}-\d{2}-\d{2}$/.test(entry.day)) continue
          const v=one<{project_id:string;size:number}>('SELECT project_id,size FROM versions WHERE id=?',entry.version)
          if (!v||entry.bytes!==v.size) continue
          run(`INSERT INTO analytics(day,project_id,version_id,transfers) VALUES(?,?,?,1)
            ON CONFLICT(day,project_id,version_id) DO UPDATE SET transfers=transfers+1`,entry.day,v.project_id,entry.version)
        }
        run('INSERT INTO log_offsets VALUES(?,?,?) ON CONFLICT(source) DO UPDATE SET bytes=excluded.bytes,updated_at=excluded.updated_at',key,start+end+1,now())
        run("DELETE FROM log_offsets WHERE updated_at<datetime('now','-14 day')")
      })
    } finally {closeSync(fd)}
  }
}
