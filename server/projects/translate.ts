import { fromMarkdown } from 'mdast-util-from-markdown'
import type { Nodes } from 'mdast'
import { one } from '../database/index.ts'
import { fail,found,throttle,type C } from '../http.ts'

const cache=new Map<string,Promise<string>>()
let active=0
const waiting:Array<()=>void>=[]

async function request(text:string,lang:string) {
  if(active>=6)await new Promise<void>(resolve=>waiting.push(resolve))
  else active++
  try {
    const url=new URL('https://translate.googleapis.com/translate_a/single')
    url.search=new URLSearchParams({client:'gtx',sl:'auto',tl:lang==='zh'?'zh-CN':'en',dt:'t',q:text}).toString()
    const response=await fetch(url,{signal:AbortSignal.timeout(6000),redirect:'error'})
    if(!response.ok)throw new Error('Translation unavailable')
    const [parts]=await response.json() as [Array<[string]>]
    const result=parts.map(([value])=>value).join('').trim()
    if(!result)throw new Error('Empty translation')
    return result
  } finally {
    const next=waiting.shift()
    if(next)next()
    else active--
  }
}

function translate(text:string,lang:string) {
  const key=lang+':'+text
  const hit=cache.get(key)
  if(hit)return hit
  if(waiting.length>=120)fail(503,'translation_busy','Translation busy.')
  if(cache.size>=2000)cache.delete(cache.keys().next().value!)
  const task=request(text,lang).catch(()=>{
    setTimeout(()=>{if(cache.get(key)===task)cache.delete(key)},30000).unref()
    return text
  })
  cache.set(key,task)
  return task
}

export function prose(source:string,markdown:boolean,lang:string) {
  const values=new Set<string>()
  function add(value:string) {
    const text=value.trim()
    if(!text||/^https?:\/\//i.test(text))return
    const han=text.match(/\p{Script=Han}/gu)?.length??0
    const words=text.match(/[a-z]{2,}/gi)?.length??0
    if(lang==='zh'?words<=han/2:!han)return
    values.add(text)
  }
  function visit(node:Nodes) {
    if(node.type==='text')add(node.value)
    if('children' in node)node.children.forEach(visit)
  }
  if(markdown)visit(fromMarkdown(source))
  else add(source)
  return [...values]
}

export async function translation(c:C) {
  const lang=c.req.param('lang'),field=c.req.param('field')
  if((lang!=='zh'&&lang!=='en')||(field!=='summary'&&field!=='description'))fail(404,'not_found','Unknown translation.')
  const project=found(one<{summary:string;description:string}>(
    "SELECT summary,description FROM projects WHERE id=? AND status='published'",c.req.param('id')??''))
  const texts=prose(project[field],field==='description',lang)
  if(texts.length)throttle('project-translation',c.get('ip'),240,60)
  const entries: [string,string][]=[]
  let budget=40
  const deadline=Date.now()+12000
  for(const text of texts) {
    if(!budget||Date.now()>deadline)break
    const chunks=text.match(/.{1,600}(?:\s+|$)|.{1,600}/gsu)??[]
    if(chunks.length>budget)continue
    budget-=chunks.length
    const result=await Promise.all(chunks.map(part=>translate(part,lang)))
    entries.push([text,result.join(' ')])
  }
  c.header('Cache-Control','private, no-store')
  return c.json({entries})
}
