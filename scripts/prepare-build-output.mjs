import {readFile, writeFile, stat} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {build} from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const output = join(root, '.cloudflare/output/v1/workers/default')
const configPath = join(output, 'worker.config.json')
const config = JSON.parse(await readFile(configPath, 'utf8'))
const assets = join(output, 'assets')

// The root Vite project bundles the Worker only. Build the independent React
// application as a browser project into cf Build Output's static assets folder.
await build({
  configFile: false,
  root: join(root, 'apps/web'),
  plugins: [react(), tailwindcss()],
  build: {
    target: 'safari16',
    outDir: assets,
    emptyOutDir: true,
    sourcemap: false,
  },
})

const html = await readFile(join(assets, 'index.html'), 'utf8')
const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="(\/assets\/[^"]+\.js)"/g)].map(match => match[1])
const styles = [...html.matchAll(/<link\b[^>]*\bhref="(\/assets\/[^"]+\.css)"/g)].map(match => match[1])
if (!scripts.length || !styles.length || html.includes('/src/main.tsx')) {
  throw new Error('Production HTML is missing compiled JavaScript or CSS')
}
for (const path of [...scripts, ...styles, '/brand/nclr-light.webp', '/brand/nclr-dark.webp', '/brand/apple-touch-icon.png', '/robots.txt']) {
  const file = await stat(join(assets, path))
  if (!file.isFile() || file.size === 0) throw new Error('Missing or empty production asset: ' + path)
}
config.assets = {...config.assets, htmlHandling: 'none', notFoundHandling: 'none', runWorkerFirst: true}
await writeFile(configPath, JSON.stringify(config))
console.log('Verified Worker static assets: index.html, compiled JS/CSS, brand images and robots.txt')
