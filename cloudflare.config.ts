import { bindings, defineConfig, triggers } from 'cf/config'
import * as entrypoint from './worker/index.ts' with { type: 'cf-worker' }

const names = {
  worker: 'nclr-mod-community',
  database: 'nclr-mod-community-db',
  uploads: 'nclr-mod-uploads',
  media: 'nclr-mod-media',
  org: 'NativeCraftLauncherRust',
  registry: 'NCLR-ModRegistry',
  assets: 'NCLR-ModAssets',
  community: 'NCLR-ModCommunity',
  staging: 'NCLR-ModStaging',
}

export default defineConfig(({ mode }) => {
  const production = mode !== 'development' && mode !== 'test'
  const site = process.env.PUBLIC_SITE_URL || (production ? 'https://mods.nclr.cc.cd' : 'http://localhost:5173')
  const databaseId = process.env.D1_DATABASE_ID || '357acae9-5a9d-40cf-a156-b48ee940432c'
  const r2Enabled = process.env.NCLR_STORAGE === 'r2'
  const workerExists = process.env.NCLR_WORKER_EXISTS === '1'
  return {
    worker: {
      name: names.worker,
      compatibilityDate: '2026-11-25',
      // Credential-bearing outbound fetches must fail closed on redirects.
      compatibilityFlags: ['fetch_redirect_error'],
      entrypoint,
      domains: production && process.env.NCLR_SKIP_CUSTOM_DOMAIN !== '1' ? [new URL(site).hostname] : [],
      triggers: [triggers.scheduled({schedule:'*/10 * * * *'})],
      observability: {enabled: true, headSamplingRate: 0.1},
      assets: {
        htmlHandling: 'none',
        notFoundHandling: 'none',
        runWorkerFirst: true
      },
      // `cf` publishes every field below as Worker bindings. Database IDs remain
      // separate from public configuration and rotate through deployment env.
      env: {
        ASSETS: bindings.assets(),
        DB: bindings.d1(production || workerExists ? {name:names.database,id:databaseId} : {name:names.database}),
        ...(r2Enabled ? {
          UPLOADS: bindings.r2({name:names.uploads}),
          MEDIA: bindings.r2({name:names.media})
        } : {}),
        PUBLIC_SITE_URL: bindings.text(site),
        TURNSTILE_SITE_KEY: bindings.text(process.env.TURNSTILE_SITE_KEY || ''),
        BUILD_SHA: bindings.text(process.env.GITHUB_SHA || process.env.BUILD_SHA || 'local'),
        GITHUB_ORG: bindings.text(names.org),
        GITHUB_REGISTRY_REPO: bindings.text(names.registry),
        GITHUB_ASSETS_REPO: bindings.text(names.assets),
        GITHUB_COMMUNITY_REPO: bindings.text(names.community),
        GITHUB_COMMUNITY_REPO_ID: bindings.text(process.env.GITHUB_COMMUNITY_REPO_ID || '1479658112'),
        GITHUB_STAGING_REPO: bindings.text(names.staging),
        STORAGE_DRIVER: bindings.text(r2Enabled ? 'r2' : 'github'),
        ADMIN_GITHUB_USER_IDS: bindings.text(production ? '265815339' : (process.env.ADMIN_GITHUB_USER_IDS || '')),
        REGISTRY_ROOT_URL: bindings.text(process.env.REGISTRY_ROOT_URL || `https://raw.githubusercontent.com/${names.org}/${names.registry}/index/index/root.json`),
        REGISTRY_MIRROR_HOSTS: bindings.text(process.env.REGISTRY_MIRROR_HOSTS || ''),
        PUBLIC_REGISTRY_PUBLIC_KEY: bindings.text(process.env.REGISTRY_PUBLIC_KEY ?? ''),
        ...(workerExists ? {} : {
          GITHUB_OAUTH_CLIENT_ID: bindings.secret(),
          GITHUB_OAUTH_CLIENT_SECRET: bindings.secret(),
          GITHUB_APP_ID: bindings.secret(),
          GITHUB_APP_PRIVATE_KEY: bindings.secret(),
          GITHUB_INSTALLATION_ID: bindings.secret(),
          GITHUB_WEBHOOK_SECRET: bindings.secret(),
          SESSION_SECRET: bindings.secret(),
          TURNSTILE_SECRET_KEY: bindings.secret()
        })
      }
    }
  }
})
