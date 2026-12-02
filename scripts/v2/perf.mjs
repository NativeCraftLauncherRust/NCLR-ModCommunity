import { performance } from 'node:perf_hooks'

const origin=new URL(process.argv[2]??'http://localhost:8080')
if (!['127.0.0.1','[::1]','localhost'].includes(origin.hostname)||!['http:','https:'].includes(origin.protocol)||
    origin.username||origin.password||origin.pathname!=='/'||origin.search||origin.hash)
  throw new Error('Use a loopback development instance.')
const paths=['/healthz','/api/v1/home','/api/v1/projects?q=%E6%A8%A1%E7%BB%84','/mods/discover']
const parallel=8
for (const path of paths) {
  const measurements=[]
  const status={}
  await Promise.all(Array.from({length:parallel},async()=>{
    for(let i=0;i<12;i++) {
      const a=performance.now()
      const response=await fetch(origin.origin+path,{signal:AbortSignal.timeout(4000),redirect:'error'})
      await response.arrayBuffer()
      measurements.push(performance.now()-a)
      status[response.status]=(status[response.status]??0)+1
    }
  }))
  measurements.sort((a,b)=>a-b)
  const percentile=p=>Number(measurements[Math.ceil(measurements.length*p)-1].toFixed(2))
  console.log(JSON.stringify({path,requests:measurements.length,parallel,status,medianMs:percentile(.5),p95Ms:percentile(.95)}))
}
