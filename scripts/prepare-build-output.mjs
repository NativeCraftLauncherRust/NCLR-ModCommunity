import {readFile, writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'

const root = fileURLToPath(new URL('../', import.meta.url))
const configPath = join(root, '.cloudflare/output/v1/workers/default/worker.config.json')
const config = JSON.parse(await readFile(configPath, 'utf8'))
config.assets = {htmlHandling: 'none', notFoundHandling: 'none', runWorkerFirst: true}
await writeFile(configPath, JSON.stringify(config))
