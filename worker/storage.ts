import { fetchNoRedirect } from './fetch-no-redirect'
import { ApiError, type Env, readBounded, sha256 } from './context'
import { createGitHubInstallationToken } from './github/app'
import { githubJson, repoPath } from './github/client'

export const packageLimit = 16 * 1024 * 1024
export const mediaLimit = 1024 * 1024
const commonHeaders = {'User-Agent':'NCLR-ModCommunity','X-GitHub-Api-Version':'2022-11-28'}
const githubOptions = {}
const assetName = (id:string, contentType:string) => id + (contentType.startsWith('image/') ? '.img' : '.hmod')
const dropBody = async (response: Response) => { await response.body?.cancel().catch(() => {}) }
const stagingTag = 'community-quarantine'
const identifiers = /^[a-z0-9-]{36}$/
const privateAsset = /^gh:([1-9][0-9]{0,18})$/
const r2Object = /^r2:(staged\/[a-z0-9-]{36})$/

export interface StagingStorage {
  put(id: string, contentType: string, bytes: Uint8Array<ArrayBuffer>, digest: string): Promise<string>
  get(pointer: string, limit: number): Promise<Uint8Array<ArrayBuffer>>
  delete(pointer: string): Promise<void>
  deletePending(id: string, contentType: string): Promise<void>
}

export function appEnabled(env: Env) {
  return Boolean(env.GITHUB_APP_ID && env.GITHUB_INSTALLATION_ID && env.GITHUB_APP_PRIVATE_KEY)
}
const githubDriver = (env:Env) => !env.STORAGE_DRIVER || env.STORAGE_DRIVER==='github'
export const storageEnabled = (env: Env) => env.STORAGE_DRIVER === 'r2' ? Boolean(env.UPLOADS && env.MEDIA) : githubDriver(env) && appEnabled(env)

async function stageRepo(env: Env) {
  const repo = env.GITHUB_STAGING_REPO ?? 'NCLR-ModStaging'
  const path = repoPath(env.GITHUB_ORG, repo)
  const {token} = await createGitHubInstallationToken(env,{capability:'staging'},githubOptions)
  const info = await githubJson<{private:boolean;visibility:string;full_name:string}>(path,{token},githubOptions)
  if (!info.private || info.visibility !== 'private' || info.full_name.toLowerCase() !== (env.GITHUB_ORG+'/'+repo).toLowerCase()) {
    throw new ApiError(503,'staging_not_private','The upload service requires its designated private GitHub repository.')
  }
  return {token,path}
}

export async function checkGitHubStaging(env:Env) {
  await stageRepo(env)
  return {driver:'github',visibility:'private',contents:'write'} as const
}

async function stagingRelease(path: string, token: string) {
  try {
    return await githubJson<{id:number}>(path + '/releases/tags/' + stagingTag,{token},githubOptions)
  } catch (error) {
    if (!(error instanceof Error) || !('status' in error) || error.status !== 404) throw error
  }
  try {
    return await githubJson<{id:number}>(path+'/releases',{token,method:'POST',body:{
      tag_name:stagingTag,name:'Private submission quarantine',draft:false,prerelease:true,
      body:'Staging objects expire automatically. Production distribution uses NCLR-ModAssets.'
    }},githubOptions)
  } catch (error) {
    if (!(error instanceof Error) || !('status' in error) || error.status !== 422) throw error
    return githubJson<{id:number}>(path + '/releases/tags/' + stagingTag,{token},githubOptions)
  }
}

function ghStorage(env: Env): StagingStorage {
  let scoped:ReturnType<typeof stageRepo>|undefined
  const repo = () => scoped ??= stageRepo(env)
  type Asset = {id:number;name:string;size:number;digest?:string;state:string}
  async function assets(path:string,token:string,releaseId:number) {
    const results:Asset[] = []
    for (let page=1;page<=10;page++) {
      const items = await githubJson<Asset[]>(path+'/releases/'+releaseId+'/assets?per_page=100&page='+page,{token},githubOptions)
      results.push(...items)
      if (items.length<100) break
    }
    return results
  }
  async function remove(path:string,token:string,id:string|number) {
    const response = await fetchNoRedirect('https://api.github.com'+path+'/releases/assets/'+id,{method:'DELETE',
      headers:{...commonHeaders,Authorization:'Bearer '+token},signal:AbortSignal.timeout(8000)})
    await dropBody(response)
    if (!response.ok && response.status!==404) throw new ApiError(502,'staging_cleanup','GitHub could not remove an expired asset.')
  }
  let inventory:Promise<{path:string;token:string;assets:Asset[]}>|undefined
  return {
    async put(id,contentType,bytes,digest) {
      if (!identifiers.test(id)) throw new ApiError(400,'invalid_upload','The upload identifier is invalid.')
      const {token,path} = await repo()
      const release = await stagingRelease(path,token)
      if (!Number.isSafeInteger(release.id) || release.id <= 0) throw new ApiError(502,'staging_release','GitHub did not return the quarantine release.')
      const name = assetName(id,contentType)
      const address = 'https://uploads.github.com' + path + '/releases/' + release.id + '/assets?name=' + encodeURIComponent(name)
      const response = await fetchNoRedirect(address,{method:'POST',headers:{...commonHeaders,Authorization:'Bearer '+token,
        Accept:'application/vnd.github+json','Content-Type':'application/octet-stream'},body:bytes,signal:AbortSignal.timeout(30000)})
      if (response.ok) {
        const asset = await response.json<{id:number;size:number;digest?:string;state:string}>()
        if (Number.isSafeInteger(asset.id) && asset.id > 0 && asset.size === bytes.length && asset.state === 'uploaded' &&
            (!asset.digest || asset.digest === 'sha256:'+digest)) return 'gh:'+asset.id
        if (Number.isSafeInteger(asset.id) && asset.id > 0) {
          await fetchNoRedirect('https://api.github.com'+path+'/releases/assets/'+asset.id,{method:'DELETE',
            headers:{...commonHeaders,Authorization:'Bearer '+token},signal:AbortSignal.timeout(8000)}).then(dropBody).catch(()=>{})
        }
        throw new ApiError(502,'staging_upload','GitHub did not confirm the staged file.')
      }
      await dropBody(response)
      if (response.status === 422) {
        // Recover a completed upload whose response was lost. Only accept identical bytes.
        const existing = (await assets(path,token,release.id)).find(asset=>asset.name===name)
        if (existing && Number.isSafeInteger(existing.id) && existing.id>0) {
          if (existing.state==='starter') {
            await remove(path,token,existing.id)
            throw new ApiError(503,'staging_retry','GitHub reclaimed an incomplete upload. Please retry.')
          }
          if (existing.state==='uploaded' && existing.size===bytes.length && existing.digest==='sha256:'+digest) return 'gh:'+existing.id
          throw new ApiError(409,'staging_conflict','The upload identifier is already in use.')
        }
      }
      throw new ApiError(502,'staging_upload','GitHub could not store the staged file.')
    },
    async get(pointer,limit) {
      const asset = privateAsset.exec(pointer)?.[1]
      if (!asset) throw new ApiError(404,'upload_missing','The staged file is unavailable.')
      const {token,path} = await repo()
      const signal = AbortSignal.timeout(25000)
      let response = await fetch('https://api.github.com'+path+'/releases/assets/'+asset,{
        headers:{...commonHeaders,Authorization:'Bearer '+token,Accept:'application/octet-stream'},redirect:'manual',signal})
      if ([301,302,303,307,308].includes(response.status)) {
        const address = response.headers.get('location')
        await dropBody(response)
        if (!address || address.length>8192) throw new ApiError(502,'staging_download','GitHub did not return a valid asset address.')
        const url = new URL(address)
        if (url.protocol!=='https:' || url.port || url.username || url.password || url.hash ||
          !['release-assets.githubusercontent.com','objects.githubusercontent.com','github-releases.githubusercontent.com'].includes(url.hostname)) {
          throw new ApiError(502,'staging_download','GitHub returned an unexpected asset host.')
        }
        response = await fetchNoRedirect(url,{headers:{Accept:'application/octet-stream'},signal})
      }
      const mime = response.headers.get('content-type')?.split(';')[0]
      if (!response.ok || Number(response.headers.get('content-length') ?? 0)>limit || mime === 'application/json') {
        await dropBody(response)
        throw new ApiError(502,'staging_download','The private GitHub asset is unavailable.')
      }
      return readBounded(response.body,limit)
    },
    async delete(pointer) {
      const asset = privateAsset.exec(pointer)?.[1]
      if (!asset) return
      const {token,path} = await repo()
      await remove(path,token,asset)
    },
    async deletePending(id,contentType) {
      if (!identifiers.test(id)) return
      inventory ??= (async () => {
        const {path,token} = await repo()
        try {
          const release = await githubJson<{id:number}>(path+'/releases/tags/'+stagingTag,{token},githubOptions)
          return {path,token,assets:await assets(path,token,release.id)}
        } catch (error) {
          if (!(error instanceof Error) || !('status' in error) || error.status!==404) throw error
          return {path,token,assets:[]}
        }
      })()
      const found = await inventory
      const asset = found.assets.find(item=>item.name===assetName(id,contentType))
      if (asset && Number.isSafeInteger(asset.id) && asset.id>0) await remove(found.path,found.token,asset.id)
    }
  }
}

function r2Storage(bucket: R2Bucket): StagingStorage {
  return {
    async put(id,contentType,bytes,digest) {
      if (!identifiers.test(id)) throw new ApiError(400,'invalid_upload','The upload identifier is invalid.')
      const key = 'staged/'+id
      await bucket.put(key,bytes,{httpMetadata:{contentType},customMetadata:{sha256:digest}})
      return 'r2:'+key
    },
    async get(pointer,limit) {
      const key = r2Object.exec(pointer)?.[1]
      const object = key ? await bucket.get(key) : null
      if (!object) throw new ApiError(404,'upload_missing','The staged file is unavailable.')
      if (object.size>limit) throw new ApiError(413,'body_too_large','The staged object exceeds the size limit.')
      return readBounded(object.body,limit)
    },
    async delete(pointer) {
      const key = r2Object.exec(pointer)?.[1]
      if (key) await bucket.delete(key)
    },
    async deletePending(id) {
      if (identifiers.test(id)) await bucket.delete('staged/'+id)
    }
  }
}

export function stagingStorage(env: Env, pointer?: string) {
  if (!pointer && env.STORAGE_DRIVER!=='r2' && !githubDriver(env)) throw new ApiError(503,'storage_unavailable','Upload storage has not been configured.')
  const useR2 = pointer ? pointer.startsWith('r2:') : env.STORAGE_DRIVER === 'r2'
  if (useR2 && env.UPLOADS) return r2Storage(env.UPLOADS)
  if (!useR2 && appEnabled(env)) return ghStorage(env)
  throw new ApiError(503,'storage_unavailable','Upload storage has not been configured.')
}

const mediaTypes = {'image/png':'png','image/jpeg':'jpg','image/webp':'webp'} as const
export type MediaContentType = keyof typeof mediaTypes
export function imageType(bytes: Uint8Array) : MediaContentType | null {
  const matches = (offset:number,type:number[]) => type.every((byte,i)=>bytes[offset+i]===byte)
  if (bytes.length>=24 && matches(0,[137,80,78,71,13,10,26,10]) && matches(12,[73,72,68,82])) {
    const dimensions = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
    if ([dimensions.getUint32(16),dimensions.getUint32(20)].every(size=>size>0 && size<=8192)) return 'image/png'
  }
  if (bytes.length>=24 && matches(0,[255,216,255]) && matches(bytes.length-2,[255,217])) return 'image/jpeg'
  if (bytes.length>=20 && matches(0,[82,73,70,70]) && matches(8,[87,69,66,80]) &&
      new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint32(4,true)+8===bytes.length) return 'image/webp'
  return null
}
function base64(bytes: Uint8Array) {
  const chunks: string[] = []
  for (let offset=0; offset<bytes.length; offset+=12288) chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset,offset+12288))))
  return chunks.join('')
}
export async function publishImage(env: Env, bytes: Uint8Array<ArrayBuffer>, expected: string){
  const type = imageType(bytes)
  if (!type || bytes.length>mediaLimit || await sha256(bytes)!==expected) throw new ApiError(422,'invalid_image','The reviewed image no longer matches its fingerprint.')
  const mediaPath = 'media/'+expected+'.'+mediaTypes[type]
  if (env.STORAGE_DRIVER === 'r2' && env.MEDIA) {
    await env.MEDIA.put(mediaPath,bytes,{httpMetadata:{contentType:type},customMetadata:{sha256:expected}})
    return {url:new URL('/api/v1/media/'+mediaPath.split('/')[1],env.PUBLIC_SITE_URL).href,sha256:expected}
  }
  const repo = repoPath(env.GITHUB_ORG,env.GITHUB_ASSETS_REPO)
  const {token} = await createGitHubInstallationToken(env,{capability:'asset-publish'})
  let commit: string
  try {
    const output = await githubJson<{commit:{sha:string}}>(repo+'/contents/'+mediaPath,{token,method:'PUT',body:{
      message:'Add reviewed NCLR mod image '+expected.slice(0,12),content:base64(bytes),branch:'main'
    }},githubOptions)
    commit = output.commit.sha
  } catch (error) {
    if (!(error instanceof Error) || !('status' in error) || (error.status!==422 && error.status!==409)) throw error
    const current = await githubJson<{sha:string}>(repo+'/git/ref/heads/main',{token},githubOptions).catch(()=>null)
    const ref = current as {object?:{sha?:string}} | null
    const result = await githubJson<{content?:string;sha:string}>(repo+'/contents/'+mediaPath+'?ref='+ref?.object?.sha,{token},githubOptions)
    if (!ref?.object?.sha || !result.content || result.content.replace(/\s/g,'')!==base64(bytes)) throw error
    commit = ref.object.sha
  }
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new ApiError(502,'media_publish','GitHub did not return the image commit.')
  return {url:'https://raw.githubusercontent.com/'+env.GITHUB_ORG+'/'+env.GITHUB_ASSETS_REPO+'/'+commit+'/'+mediaPath,sha256:expected}
}
