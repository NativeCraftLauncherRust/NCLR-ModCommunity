import {cp, mkdir, readFile, writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'

const root = fileURLToPath(new URL('../', import.meta.url))
const source = join(root, 'apps/web/.cloudflare/output/v1/workers/default/assets')
const target = join(root, '.cloudflare/output/v1/workers/default/assets')
const configPath = join(root, '.cloudflare/output/v1/workers/default/worker.config.json')
const sourceConfigPath = join(root, 'apps/web/.cloudflare/output/v1/workers/default/worker.config.json')
await mkdir(target, {recursive: true})
await cp(source, target, {recursive: true, force: true})
const config = JSON.parse(await readFile(sourceConfigPath, 'utf8'))
config.assets = {htmlHandling: 'none', notFoundHandling: 'none', runWorkerFirst: true}
await writeFile(configPath, JSON.stringify(config))
