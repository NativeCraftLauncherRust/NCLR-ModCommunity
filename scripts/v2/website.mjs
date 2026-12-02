import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pathToFileURL } from 'node:url'

export function buildWebsite() {
  const website=resolve(process.env.WEBSITE_DIR??fileURLToPath(new URL('../../..',import.meta.url)))
  const astro=resolve(website,'node_modules/astro/astro.js')
  const alternative=resolve(website,'node_modules/astro/bin/astro.mjs')
  const cli=existsSync(astro)?astro:alternative
  if (!existsSync(cli)) throw new Error('Install the existing Astro website dependencies or set WEBSITE_DIST to its build.')
  const result=spawnSync(process.execPath,[cli,'build'],{cwd:website,stdio:'inherit',
    env:{...process.env,SITE_URL:process.env.PUBLIC_ORIGIN??'http://localhost:8080'}})
  if (result.status!==0) throw new Error('The existing website build failed.')
}
if (process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) buildWebsite()
