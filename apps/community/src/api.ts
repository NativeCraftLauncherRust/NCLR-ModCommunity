export type Lang='zh'|'en'
export type Project={id:string;slug:string;name:string;summary:string;description:string;category:string;tags:string[];license:string;
  icon:string|null;screenshots:string[];sourceUrl:string|null;issuesUrl:string|null;authors:string[];username:string;titleAuthor:string;
  platform?:string;platforms:string[];api?:string;nclrVersions:string[];status:string;featured:number|null;createdAt:string;updatedAt:string;
  publishedAt:string|null;favorites:number;downloadRequests:number;transfers:number;internalId:string}
export type Version={id:string;version:string;name:string;channel:string;changelog:string;api:string;gameVersions:string[];nclrVersions:string[];platforms:string[];
  dependencies:{internalId:string;version:string;kind:string}[];conflicts:{internalId:string;version:string;kind:string}[];status:string;
  file:{url:string|null;name:string;size:number;sha256:string};publishedAt:string|null;note:string|null;manifest?:unknown}
export type User={id:string;username:string;displayName:string;bio:string;avatar:string|null;private:number;
  roles:string[];email:string|null;emailVerified:number;passwordConfigured:number;preferences:Record<string,boolean>;githubBound:boolean}
export type Category={id:string;name:string;nameZh:string}
export type Paged<T>={items:T[];hasMore:boolean;page:number;limit:number}
export type Session={user:User|null;csrf:string|null;sessionId?:string;recoveryCodes?:string[]}
export type Capabilities={features:Record<string,boolean>;oauth:boolean;email:boolean;maxUploadBytes:number;turnstile:string|null;operator:string|null;contact:string|null}
export class RequestError extends Error {
  status:number
  code:string
  requestId:string
  constructor(status:number,code:string,message:string,requestId='') {
    super(message);this.status=status;this.code=code;this.requestId=requestId
  }
}
let csrf:string|null=null
export function setCSRF(value:string|null) { csrf=value }
export function csrfToken() { return csrf }
export async function api<T>(path:string,options:{method?:string;data?:unknown;raw?:BodyInit;signal?:AbortSignal}={}):Promise<T> {
  const {method='GET',data,raw,signal}=options
  const headers:Record<string,string>={}
  if (method!=='GET'&&csrf) headers['X-CSRF-Token']=csrf
  if (data!==undefined) headers['Content-Type']='application/json'
  if (raw instanceof Blob && raw.type) headers['Content-Type']=raw.type
  const response=await fetch(path.startsWith('/api/')?path:'/api/v1'+path,{method,headers,credentials:'same-origin',
    body:data!==undefined?JSON.stringify(data):raw, signal })
  if (!response.ok) {
    const x=await response.json().catch(()=>null) as {error?:{code:string;message:string;requestId:string}}|null
    throw new RequestError(response.status,x?.error?.code??'service_error',x?.error?.message??'Service unavailable.',x?.error?.requestId)
  }
  return response.status===204 ? undefined as T : response.json() as Promise<T>
}
export function fileImage(hash:string|null|undefined) {return hash ? '/media/'+hash+'.webp' : ''}
export function bytes(value:number) {return value<1024 ? value+' B' : value<1024**2 ? (value/1024).toFixed(1)+' KiB':(value/1024**2).toFixed(1)+' MiB'}
