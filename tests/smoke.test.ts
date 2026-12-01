import {readFileSync} from 'node:fs'
import {describe,expect,it} from 'vitest'

describe('production smoke contract',()=>{
  it('ships executable checks for frontend and API routing',()=>{
    const smoke=readFileSync(new URL('../scripts/smoke.mjs',import.meta.url),'utf8')
    expect(smoke).toContain("/api/health")
    expect(smoke).toContain("/api/v1/not-an-endpoint")
    expect(smoke).toContain('application/json')
  })
  it('keeps the Cloudflare deploy token out of the repository',()=>{
    const workflow=readFileSync(new URL('../.github/workflows/deploy.yml',import.meta.url),'utf8')
    expect(workflow).toContain('secrets.CLOUDFLARE_API_TOKEN')
    expect(workflow).not.toMatch(/CLOUDFLARE_API_TOKEN\s*:\s*[A-Za-z0-9_-]{20,}/)
  })
})
