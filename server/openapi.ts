import type { Hono } from 'hono'
import type { Env } from './http.ts'
import { config } from './config.ts'

const verbs=new Set(['GET','POST','PUT','PATCH','DELETE'])
const paging=['/projects','/projects/{slug}/versions','/collections','/feed','/notifications','/workspace/projects','/admin/reviews','/me/library']
const queries:Record<string,string[]>={
  '/api/v1/projects':['q','author','category','tag','api','platform','nclr','game','sort','since','official'],
  '/api/v1/projects/{slug}/versions':['api','platform','nclr','game','channel'],
  '/api/v1/projects/{slug}/versions/{version}':['api','platform','nclr','game'],
  '/api/v1/projects/{slug}/dependencies':['version','api','platform','nclr','game'],
  '/api/v1/updates':['api','platform','nclr','game'],
  '/api/v1/feed':['following'],
  '/api/v1/collections':['featured'],
}
const object=(properties:Record<string,unknown>,required=Object.keys(properties))=>({type:'object',properties,required})
const string={type:'string'},boolean={type:'boolean'},integer={type:'integer'},strings={type:'array',items:string}
const nullable={type:['string','null']}
const ref=(name:string)=>({$ref:'#/components/schemas/'+name})
const arr=(items:unknown)=>({type:'array',items})
const page=(items:unknown)=>object({ items:arr(items),page:integer,limit:integer,hasMore:boolean })
const confirm={const:true}
const credential={...string,format:'password'}
const newCredential={...credential,minLength:8,maxLength:256}
const state=object({enabled:boolean})
const reactionKind={type:'string',enum:['comment','post','project']}
const likes={type:'integer',minimum:0}
const project=object({slug:string,name:string,summary:string,description:string,category:string,license:string,tags:strings,screenshots:strings,
  icon:{type:['string','null']},sourceUrl:{type:['string','null']},issuesUrl:{type:['string','null']}},['slug','name','summary','description','category','license'])
const version=object({uploadId:string,name:string,changelog:string,channel:{enum:['stable','beta','alpha']},platforms:strings,gameVersions:strings,nclrVersions:strings},['uploadId','platforms'])
const collection=object({name:string,description:string,cover:nullable,public:boolean},['name','description','public'])
const reason=object({reason:string,confirm})
const moderation=object({status:string,reason:string,confirm})
const account=object({displayName:string,bio:string,private:boolean,avatar:nullable,preferences:{type:'object',additionalProperties:boolean}})
const comment=object({body:string,parent:string},['body'])
const requiredMod=object({id:{...string,minLength:1,maxLength:64},version:{...string,minLength:1,maxLength:64},side:{enum:['both','server']}},['id','version','side'])
const launcherRoom=object({
  id:{...string,pattern:'^\\d{8}$'},
  host:object({username:string,displayName:string}),
  gameVersion:nullable,
  status:{enum:['starting','open','closed','failed']},
  passwordProtected:boolean,
  hidden:boolean,
  capacity:{...integer,minimum:2,maximum:16},
  memberCount:integer,lobby:boolean,
  requiredMods:arr(ref('RequiredMod')),
  isHost:boolean,
  joined:boolean,
  createdAt:integer,
  updatedAt:integer,
  expiresAt:integer,
},['id','host','status','passwordProtected','capacity','memberCount','requiredMods','isHost','joined'])
const seat={...string,pattern:'^[a-f0-9]{32}$'}
const roomHash={...string,pattern:'^[a-f0-9]{64}$'}
const roomPerson={username:string,displayName:string,avatar:nullable}
const schemas={
  LobbyMember:object({...roomPerson,seat,role:{enum:['host','member']},ready:boolean}),
  LobbyMessage:object({...roomPerson,id:integer,text:string,sentAt:integer}),
  Error:object({error:object({code:string,message:string,requestId:string})}),
  Project:object({id:string,slug:string,internalId:string,name:string,summary:string,description:string,category:nullable,
    tags:strings,license:string,icon:nullable,screenshots:strings,sourceUrl:nullable,issuesUrl:nullable,authors:strings,username:string,
    status:string,official:boolean,createdAt:string,updatedAt:string,publishedAt:nullable,favorites:integer,likes,downloadRequests:integer,transfers:integer,
    api:string,platforms:strings,nclrVersions:strings},['id','slug','internalId','name','summary','description','status','createdAt','updatedAt']),
  File:object({name:string,size:integer,sha256:{type:'string',pattern:'^[a-f0-9]{64}$'},url:nullable}),
  Version:object({id:string,name:string,version:string,changelog:string,channel:{enum:['stable','beta','alpha']},api:string,
    gameVersions:strings,nclrVersions:strings,platforms:strings,side:string,dependencies:arr({type:'object'}),conflicts:arr({type:'object'}),
    file:ref('File'),status:string,note:nullable,publishedAt:nullable,createdAt:string}),
  Upload:object({id:string,name:string,size:integer,sha256:nullable,status:{enum:['receiving','received','ready','failed','consumed','cancelled']},
    error:nullable,icon:nullable,metadata:{type:['object','null']},expires:integer}),
  Session:object({user:{type:['object','null']},csrf:nullable,sessionId:string,recoveryCodes:strings},['user','csrf']),
  AppCredentials:object({accessToken:string,refreshToken:string,expiresIn:integer}),
  RegistryEnvelope:object({payload:string,signature:string}),
  RequiredMod:requiredMod,
  LauncherRoom:launcherRoom,
}
const replies:Record<string,unknown>={
  'GET /api/v1/projects':page(ref('Project')),
  'GET /api/v1/feed':page(object({id:string,kind:string,body:nullable,createdAt:string,username:nullable,
    displayName:nullable,avatar:nullable,projectId:nullable,slug:nullable,projectName:nullable,version:nullable,likes})),
  'GET /api/v1/me/interactions':object({favorites:strings,following:strings,reactions:arr(object({kind:reactionKind,target:string}))}),
  'PUT /api/v1/reactions/{kind}/{id}':object({enabled:boolean,likes}),
  'GET /api/v1/projects/{slug}':object({project:ref('Project'),maintainers:arr({type:'object'}),latestStable:{anyOf:[ref('Version'),{type:'null'}]}}),
  'GET /api/v1/projects/{slug}/versions':page(ref('Version')),
  'GET /api/v1/projects/{slug}/versions/{version}':{allOf:[
    ref('Version'),object({projectId:string,slug:string,appUrl:nullable}),
  ]},
  'GET /api/v1/home':object({featured:arr(ref('Project')),trending:arr(ref('Project')),recent:arr(ref('Project')),newest:arr(ref('Project')),official:arr(ref('Project')),
    categories:arr({type:'object'}),announcements:arr({type:'object'})}),
  'GET /api/auth/session':ref('Session'),
  'POST /api/auth/register':ref('Session'),
  'POST /api/auth/login':{anyOf:[ref('Session'),ref('AppCredentials')]},
  'POST /api/auth/refresh':ref('AppCredentials'),
  'POST /api/auth/github/exchange':ref('AppCredentials'),
  'GET /api/v1/workspace/projects/{slug}/publish-tokens':arr(object({id:string,name:string,created:integer,expires:integer,lastUsed:{type:['integer','null']}})),
  'POST /api/v1/workspace/projects/{slug}/publish-tokens':object({id:string,name:string,token:credential,expires:integer}),
  'POST /api/v1/ci/projects/{slug}/uploads':ref('Upload'),
  'GET /api/v1/ci/projects/{slug}/uploads/{id}':ref('Upload'),
  'POST /api/v1/ci/projects/{slug}/versions':object({id:string,status:string}),
  'POST /api/v1/uploads':ref('Upload'),
  'GET /api/v1/uploads/{id}':ref('Upload'),
  'POST /api/v1/workspace/projects':object({id:string,versionId:string}),
  'POST /api/v1/workspace/projects/{slug}/versions':object({id:string}),
  'GET /api/v1/workspace/projects':page(ref('Project')),
  'GET /api/v1/me/library':page(ref('Project')),
  'GET /api/v1/registry/public-key':object({key:string,algorithm:{const:'Ed25519'},schemaVersion:{const:2}}),
  'POST /api/v1/updates':object({items:arr(object({project:string,version:string,
    available:{anyOf:[ref('Version'),{type:'null'}]},revoked:boolean}))}),
  'GET /api/v1/launcher/rooms':object({version:{const:1},items:arr(ref('LauncherRoom')),page:integer,limit:integer,hasMore:boolean,serverTime:integer}),
  'GET /api/v1/launcher/rooms/{id}':object({room:ref('LauncherRoom')}),
  'POST /api/v1/launcher/rooms':object({room:ref('LauncherRoom'),roomToken:string,seat}),
  'POST /api/v1/launcher/rooms/{id}/join':object({room:ref('LauncherRoom'),code:nullable,seat,
    passwordBypassed:boolean,requiredMods:arr(ref('RequiredMod'))}),
  'POST /api/v1/launcher/rooms/{id}/lobby':object({room:{...launcherRoom,required:launcherRoom.required.filter(k=>k!=='requiredMods')},
    modRevision:roomHash,members:arr(ref('LobbyMember')),messages:arr(ref('LobbyMessage'))}),
  'POST /api/v1/launcher/rooms/{id}/launch':object({room:ref('LauncherRoom'),code:string,ticket:nullable},['room']),
  'POST /api/v1/launcher/rooms/{id}/access':object({allowed:arr(roomHash)}),
  'POST /api/v1/launcher/rooms/{id}/report':object({roomId:string,status:{enum:['open','closed','failed']},expiresAt:integer}),
}
const payloads:Record<string,unknown>={
  'POST /api/auth/register':object({username:string,password:newCredential,email:{...string,format:'email'},captcha:string},['username','password','email']),
  'POST /api/auth/login':object({username:string,password:credential,kind:{enum:['web','app']},label:string},['username','password']),
  'POST /api/auth/refresh':object({refreshToken:string}),
  'PATCH /api/auth/password':object({current:credential,password:newCredential}),
  'POST /api/auth/recovery-codes':object({password:credential}),
  'POST /api/auth/recover':object({username:string,password:newCredential,code:string}),
  'POST /api/auth/email':object({email:{...string,format:'email'}}),
  'POST /api/auth/email/verify':object({code:string}),
  'POST /api/auth/github/app':object({challenge:string}),
  'POST /api/auth/github/exchange':object({code:string,verifier:string,label:string},['code','verifier']),
  'POST /api/v1/workspace/projects':object({project,version}),
  'POST /api/v1/workspace/projects/draft':object({project,version}),
  'POST /api/v1/workspace/projects/{slug}/publish-tokens':object({name:{type:'string',minLength:1,maxLength:64}}),
  'POST /api/v1/ci/projects/{slug}/versions':version,
  'POST /api/v1/workspace/projects/{slug}/versions':version,
  'PATCH /api/v1/workspace/projects/{slug}':project,
  'PUT /api/v1/projects/{slug}/favorite':state,
  'PUT /api/v1/users/{username}/follow':state,
  'PUT /api/v1/reactions/{kind}/{id}':state,
  'PUT /api/v1/collections/{id}/projects/{slug}':state,
  'POST /api/v1/updates':object({installed:{type:'array',items:object({project:string,version:string})}}),
  'POST /api/v1/feed':object({body:string,kind:string,project:string},['body','kind']),
  'POST /api/v1/reports':object({kind:string,target:string,reason:string}),
  'POST /api/v1/notifications/read':object({id:string,all:boolean},[]),
  'PATCH /api/auth/profile':account,
  'POST /api/auth/close-account':object({action:{enum:['disable','request-deletion']},confirm}),
  'POST /api/v1/collections':collection,
  'PATCH /api/v1/collections/{id}':collection,
  'POST /api/v1/projects/{slug}/comments':comment,
  'POST /api/v1/feed/{id}/comments':comment,
  'PATCH /api/v1/comments/{id}':object({body:string}),
  'POST /api/v1/projects/{slug}/feedback':object({category:{enum:['bug','request','compatibility','other']},body:string}),
  'POST /api/v1/feedback/{id}':object({body:string,status:string},[]),
  'PUT /api/v1/workspace/projects/{slug}/members/{username}':object({maintainer:boolean}),
  'PATCH /api/v1/workspace/projects/{slug}/status':object({status:{enum:['published','unlisted','archived']}}),
  'POST /api/v1/admin/reviews/{id}':object({decision:{enum:['approve','reject','changes']},note:string,confirm}),
  'POST /api/v1/admin/versions/{id}/revoke':reason,
  'PATCH /api/v1/admin/features':object({key:string,enabled:boolean,confirm}),
  'PATCH /api/v1/admin/users/{id}':object({roles:strings,disabled:boolean,reason:string,confirm},['reason','confirm']),
  'PATCH /api/v1/admin/collections/{id}':object({featured:{type:['integer','null']},reason:string,confirm}),
  'PATCH /api/v1/admin/projects/{id}':object({status:string,featured:{type:['integer','null']},official:boolean,reason:string,confirm},['reason','confirm']),
  'PATCH /api/v1/admin/{target}/{id}':moderation,
  'POST /api/v1/admin/jobs':object({kind:string,confirm}),
  'POST /api/v1/admin/jobs/{id}/retry':object({confirm}),
  'PUT /api/v1/admin/taxonomy/{kind}/{id}':object({name:string,nameZh:string,confirm},['name','confirm']),
  'PUT /api/v1/admin/announcements/{id}':object({title:string,body:string,active:boolean,notify:boolean,confirm},['title','body','active','confirm']),
  'POST /api/v1/launcher/rooms':object({password:{...nullable,maxLength:64},gameVersion:nullable,lobby:boolean,hidden:boolean,requiredMods:arr(ref('RequiredMod'))},[]),
  'POST /api/v1/launcher/rooms/{id}/join':object({password:{...string,maxLength:64},lobby:boolean},[]),
  'POST /api/v1/launcher/rooms/{id}/lobby':object({seat,after:integer,knownMods:roomHash},['seat']),
  'POST /api/v1/launcher/rooms/{id}/chat':object({seat,text:{...string,minLength:1,maxLength:300}}),
  'POST /api/v1/launcher/rooms/{id}/ready':object({seat,ready:boolean}),
  'POST /api/v1/launcher/rooms/{id}/kick':object({seat,target:seat}),
  'POST /api/v1/launcher/rooms/{id}/leave':object({seat}),
  'POST /api/v1/launcher/rooms/{id}/launch':object({seat}),
  'POST /api/v1/launcher/rooms/{id}/access':object({code:string,connected:arr(roomHash),kick:roomHash},['code','connected']),
  'POST /api/v1/launcher/rooms/{id}/report':object({status:{enum:['open','closed','failed']},code:{anyOf:[{...string,pattern:'^\\d{6}$'},nullable]},
    requiredMods:arr(ref('RequiredMod'))},['status']),
}
export function openapi(app:Hono<Env>) {
  const paths:Record<string,Record<string,unknown>>={}
  for (const r of app.routes) {
    if (!verbs.has(r.method)||!/^\/(api|files)\//.test(r.path)||r.path.includes('*')) continue
    const path=r.path.replace(/:([a-zA-Z_]+)(?:\{[^}]*\})?/g,'{$1}')
    const endpoint=r.method+' '+path
    const ci=path.startsWith('/api/v1/ci/')
    const upload=endpoint==='POST /api/v1/uploads'||endpoint==='POST /api/v1/ci/projects/{slug}/uploads'
    const binary=upload || endpoint==='POST /api/v1/media'
    const avatar=endpoint==='POST /api/v1/media/avatar'
    const fileDownload=path.startsWith('/files/') || (r.method==='GET'&&path==='/api/v1/admin/reviews/{id}/download')
    const tags=path.startsWith('/api/auth/')?'Authentication':path.includes('/admin/')?'Administration':path.includes('/workspace/')?'Creator workspace':
      path.startsWith('/api/v1/launcher/rooms')?'Multiplayer':path.startsWith('/files')?'Files':'Community'
    const parameters:unknown[]=[...path.matchAll(/\{(\w+)\}/g)].map(x=>({
      name:x[1],in:'path',required:true,schema:path==='/api/v1/reactions/{kind}/{id}' && x[1]==='kind' ? reactionKind : string,
    }))
    if (avatar) parameters.push({name:'Content-Type',in:'header',required:true,schema:{enum:['image/jpeg','image/png','image/webp']}})
    for (const q of queries[path]??[]) parameters.push({name:q,in:'query',schema:string})
    if (r.method==='GET'&&(paging.includes(path.slice(7))||path==='/api/v1/launcher/rooms'))
      for (const q of ['page','limit']) parameters.push({name:q,in:'query',schema:{type:'integer',minimum:1}})
    if (upload) {
      for (const name of ['X-File-Name','Idempotency-Key']) parameters.push({name,in:'header',required:true,schema:string})
      parameters.push({name:'Content-Length',in:'header',required:true,schema:{type:'integer',minimum:22}})
    }
    const engineReport=['POST /api/v1/launcher/rooms/{id}/report','POST /api/v1/launcher/rooms/{id}/access'].includes(endpoint)
    if (engineReport) parameters.push({name:'X-NCLR-Room-Token',in:'header',required:true,schema:string})
    const publicGet=r.method==='GET' && !path.startsWith('/api/v1/launcher/rooms') && (!/\/(me|workspace|admin|notifications|uploads|feedback|sessions)(\/|$)/.test(path))
    const publicMutation=/^POST \/api\/auth\/(register|login|recover|refresh|github\/app|github\/exchange)$/.test(endpoint)||endpoint==='POST /api/v1/updates'
    const payload=payloads[endpoint]
    const model=replies[endpoint]
    const content=model ? {content:{'application/json':{schema:model}}} : {}
    if (fileDownload) {
      parameters.push({name:'Range',in:'header',schema:string},{name:'If-Range',in:'header',schema:string})
    }
    const methods=paths[path]??={}
    const imageContent={content:{'image/png':{schema:{type:'string',format:'binary',maxLength:153600}},'image/jpeg':{schema:{type:'string',format:'binary',maxLength:153600}},'image/webp':{schema:{type:'string',format:'binary',maxLength:153600}}}}
    const operation={ operationId:(r.method.toLowerCase()+path).replace(/[^a-zA-Z0-9]+/g,'_'),tags:[tags],parameters,
      security:ci?[{ProjectPublishToken:[]}]:engineReport?[{RoomToken:[]}]:publicGet||publicMutation?[]:[{AppBearer:[]},{WebCookie:[],CSRF:[]}],
      ...(binary||avatar||payload?{requestBody:{required:true,content:binary?{'application/octet-stream':{schema:{type:'string',format:'binary'}}}:
        avatar?imageContent.content:
        {'application/json':{schema:payload}}}}:{}),
      responses:{200:{description:'Successful response',...content},201:{description:'Created',...content},202:{description:'Accepted',...content},204:{description:'Completed'},304:{description:'Unchanged'},
        ...(fileDownload?{200:{description:path.startsWith('/files/')?'Complete HMOD file':'Pending HMOD package for review',
          content:{'application/octet-stream':{schema:{type:'string',format:'binary'}}}},
          206:{description:'Byte range'},416:{description:'Invalid byte range'}}:{}),
        default:{description:'API error',content:{'application/json':{schema:{$ref:'#/components/schemas/Error'}}}}}}
    methods[r.method.toLowerCase()]=operation
    if (fileDownload) methods.head={...operation,operationId:operation.operationId.replace(/^get/,'head')}
  }
  paths['/api/v1/registry/root.json']={get:{operationId:'get_v2_registry_root',tags:['Registry'],responses:{
    200:{description:'Signed catalog envelope',content:{'application/json':{schema:ref('RegistryEnvelope')}}},
    503:{description:'Signed snapshot is pending'},
  }}}
  for (const [artifact,media] of [['catalog.json','application/json'],['catalog.json.zst','application/zstd'],
    ['revocations.json','application/json'],['mods/{projectId}.json.zst','application/zstd']]) {
    paths['/api/v1/registry/snapshots/{revision}/'+artifact]={get:{
      operationId:'get_registry_'+artifact.replace(/[^a-zA-Z]+/g,'_'),tags:['Registry'],
      parameters:[{name:'revision',in:'path',required:true,schema:{type:'integer',minimum:1}},
        ...(artifact.includes('{projectId}')?[{name:'projectId',in:'path',required:true,schema:string}]:[])],
      responses:{200:{description:'Snapshot artifact verified against the signed root descriptor',
        content:{[media]:{schema:media==='application/json'?{type:'object'}:{type:'string',format:'binary'}}}},
      304:{description:'Unchanged'},404:{description:'Snapshot artifact unavailable'}},
    }}
  }
  return { openapi:'3.1.0',info:{title:'NCLR Mods',version:'2.0.0'},servers:[{url:config.origin}],paths,
    components:{ securitySchemes:{ProjectPublishToken:{type:'http',scheme:'bearer',description:'Project-scoped CI submission only'},AppBearer:{type:'http',scheme:'bearer'},
      RoomToken:{type:'apiKey',in:'header',name:'X-NCLR-Room-Token',description:'Room-scoped token held only by the host engine'},
      WebCookie:{type:'apiKey',in:'cookie',name:config.secure?'__Host-nclr':'nclr_local'},
      CSRF:{type:'apiKey',in:'header',name:'X-CSRF-Token'}},schemas} }
}
