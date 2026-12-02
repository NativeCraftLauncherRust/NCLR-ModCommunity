import { now,run,transaction } from '../database/index.ts'

type Metric='requests'|'transfers'|'views'
const batch=new Map<string,{day:string;project:string;version:string;metric:Metric;count:number}>()
export function record(project:string,version:string,metric:Metric) {
  const day=now().slice(0,10), key=JSON.stringify([day,project,version,metric])
  const item=batch.get(key)
  if (item) item.count++
  else batch.set(key,{day,project,version,metric,count:1})
  if (batch.size>=250) flush()
}
export function flush() {
  transaction(()=>{
    for (const x of batch.values()) {
      run(`INSERT INTO analytics(day,project_id,version_id,${x.metric}) VALUES(?,?,?,?)
        ON CONFLICT(day,project_id,version_id) DO UPDATE SET ${x.metric}=${x.metric}+excluded.${x.metric}`,x.day,x.project,x.version,x.count)
    }
  })
  batch.clear()
}
