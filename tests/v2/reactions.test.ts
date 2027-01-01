import { mkdtempSync,rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect,test,vi } from 'vitest'

test('likes are shared by app and web, isolated by kind, and independent of bookmarks',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'nclr-likes-'))
  const origin='http://localhost:8080'
  vi.stubEnv('DATA_DIR',dir).stubEnv('PUBLIC_ORIGIN',origin).stubEnv('ENABLE_COMMENTS','1').stubEnv('ENABLE_POSTS','1')
  const {db,id,now,run,dbPath}=await import('../../server/database/index.ts')
  try {
    expect(dbPath.startsWith(dir+'/')).toBe(true)
    const {default:app}=await import('../../server/app.ts')
    const {fixtureSession}=await import('./session-fixture.ts')
    const user=await fixtureSession('like-reader','app'),other=await fixtureSession('like-author')
    const bearer={authorization:'Bearer '+user.accessToken}
    const web={origin,cookie:other.cookie!,'x-csrf-token':other.csrf!}
    const key=id(),base=origin+'/api/v1/'
    for (const status of ['published','draft']) {
      run("INSERT INTO projects(id,slug,internal_id,owner_id,name,summary,description,license,status,created_at,updated_at) VALUES(?,?,?,?,'Demo','','','MIT',?,?,?)",
        status==='published'?key:id(),status,status,other.userId,status,now(),now())
    }
    run("INSERT INTO posts(id,user_id,project_id,kind,body,created_at) VALUES(?,?,?,'release','',?)",key,other.userId,key,now())
    run("INSERT INTO comments(id,author,project_id,body,created_at,updated_at) VALUES(?,?,?,'Review',?,?)",key,other.userId,key,now(),now())
    const get=(path:string,headers:Record<string,string>={})=>app.request(base+path,{headers})
    const put=(path:string,enabled=true,headers:Record<string,string>=bearer)=>app.request(base+path,{
      method:'PUT',headers:{...headers,'content-type':'application/json'},body:JSON.stringify({enabled}),
    })
    const project='reactions/project/'+key, post='reactions/post/'+key
    const before=await get('projects/published')
    expect((await put(project,true,{})).status).toBe(401)
    expect((await put('reactions/project/draft')).status).toBe(404)
    expect((await put('reactions/project/missing')).status).toBe(404)
    expect((await put('reactions/unknown/'+key)).status).toBe(422)
    expect(await (await put(project)).json()).toEqual({enabled:true,likes:1})
    expect(await (await put('reactions/project/published')).json()).toEqual({enabled:true,likes:1})
    expect(await (await put(project,true,web)).json()).toEqual({enabled:true,likes:2})
    const updated=await get('projects/published',{'if-none-match':before.headers.get('etag')!})
    expect(updated.status).toBe(200)
    expect(await updated.json()).toMatchObject({project:{likes:2,favorites:0}})
    expect((await put('projects/published/favorite')).ok).toBe(true)
    expect(await (await get('me/library',bearer)).json()).toMatchObject({items:[{id:key,likes:2}]})
    expect(await (await put(post)).json()).toEqual({enabled:true,likes:1})
    expect(await (await put('reactions/comment/'+key)).json()).toEqual({enabled:true,likes:1})
    const row={id:key,projectId:key,slug:'published',projectName:'Demo',likes:1}
    expect(await (await get('feed')).json()).toMatchObject({items:[row]})
    expect(await (await get('users/like-author')).json()).toMatchObject({activity:[row],projects:[{likes:2}]})
    expect(await (await put(project,false)).json()).toEqual({enabled:false,likes:1})
    expect(await (await put(project,false)).json()).toEqual({enabled:false,likes:1})
    expect(await (await put(post,false)).json()).toEqual({enabled:false,likes:0})
    expect(await (await get('me/interactions',bearer)).json()).toMatchObject({favorites:[key],reactions:[{kind:'comment',target:key}]})
    expect(await (await get('me/interactions',web)).json()).toMatchObject({favorites:[],reactions:[{kind:'project',target:key}]})
    run("UPDATE posts SET status='hidden' WHERE id=?",key)
    expect((await put(post)).status).toBe(404)
    expect(await (await get('users/like-author')).json()).toMatchObject({activity:[]})
  } finally {
    db.close()
    vi.unstubAllEnvs()
    rmSync(dir,{recursive:true,force:true})
  }
})
