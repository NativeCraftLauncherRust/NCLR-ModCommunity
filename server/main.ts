import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { isIP } from 'node:net'
import { config } from './config.ts'
import { flush,record } from './projects/stats.ts'
import app from './app.ts'
import { normalizeLegacyFilenames } from './registry/index.ts'

// Repair legacy upload/version rows before serving or signing catalog metadata.
normalizeLegacyFilenames()

const server=createServer({requestTimeout:185000,headersTimeout:10000,keepAliveTimeout:5000,maxHeaderSize:12*1024},async(req,res)=>{
  const abort=new AbortController()
  res.once('close',()=>abort.abort())
  const headers=new Headers()
  for (const [name,value] of Object.entries(req.headers)) {
    if (typeof value==='string') headers.set(name,value)
    else if (value) for (const item of value) headers.append(name,item)
  }
  const remote=req.socket.remoteAddress?.replace(/^::ffff:/,'')??''
  if (!config.trustedProxy) headers.delete('x-nclr-client')
  if ((!config.trustedProxy || !headers.has('x-nclr-client')) && isIP(remote)) headers.set('x-nclr-client',remote)
  try {
    if (!req.url?.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) {
      res.writeHead(400).end();return
    }
    const method=req.method??'GET'
    const input = ['GET','HEAD'].includes(method) ? undefined : Readable.toWeb(req) as ReadableStream<Uint8Array>
    const url=config.origin+req.url
    const response=await app.fetch(new Request(url,{ method,headers,signal:abort.signal,body:input,...(input?{duplex:'half'}:{}) } as RequestInit))
    if (res.destroyed) return
    const transfer=response.headers.get('X-NCLR-Internal-Transfer')
    if (transfer) {
      const [project,version]=transfer.split(':')
      res.once('finish',()=>record(project,version,'transfers'))
    }
    const output:Record<string,string|string[]>={}
    for (const [name,value] of response.headers)
      if (name!=='set-cookie' && name!=='x-nclr-internal-transfer') output[name]=value
    const cookies=response.headers.getSetCookie()
    if (cookies.length) output['set-cookie']=cookies
    res.writeHead(response.status,output)
    if (response.body && method!=='HEAD')
      await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream),res)
    else {
      if (response.body) await response.body.cancel()
      res.end()
    }
  } catch {
    if (!res.headersSent && !res.destroyed) res.writeHead(500,{'Content-Type':'application/json'}).end('{"error":{"code":"transport_error","message":"Transfer interrupted."}}')
    else if (!res.destroyed) res.destroy()
  }
})
server.maxConnections=256
server.listen(config.port,config.hostname,()=>console.log(JSON.stringify({event:'listening',url:config.origin+'/mods/',bind:config.hostname,port:config.port})))
const timer=setInterval(()=>{try {flush()} catch {console.log('{"event":"analytics_flush_failed"}')}},3000)
timer.unref()
for (const signal of ['SIGTERM','SIGINT'] as const) process.once(signal,()=>{
  clearInterval(timer)
  server.close(()=>{flush();process.exit(0)})
  setTimeout(()=>server.closeAllConnections(),8000).unref()
})
