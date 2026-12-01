import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import { cloudflare } from '@cloudflare/vite-plugin'
import { fileURLToPath } from 'node:url'

export default defineConfig(({ mode }) => {
  const { VITE_API_PROXY } = loadEnv(mode, process.cwd())
  return {
    plugins: [react(), tailwindcss(), cloudflare()],
    envDir: fileURLToPath(new URL('.', import.meta.url)),
    build: { target: 'safari16' },
    server: VITE_API_PROXY ? { proxy: { '/api': { target: VITE_API_PROXY } } } : undefined,
  }
})
