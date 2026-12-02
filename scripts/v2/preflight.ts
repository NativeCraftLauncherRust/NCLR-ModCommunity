import app from '../../server/app.ts'
for(const path of ['/healthz','/','/download/','/mods/','/mods/discover','/api/v1/capabilities','/docs/community/openapi.json']) {
  const response=await app.request('http://localhost:8080'+path)
  if(response.status!==200)throw new Error('Preflight route '+path+' returned '+response.status)
  await response.body?.cancel()
}
console.log('NCLR preflight passed.')
