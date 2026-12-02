import { defineConfig, devices } from '@playwright/test'

const origin = 'https://localhost:4193'
export default defineConfig({
  testDir: 'tests/browser',
  use: { baseURL: origin, ignoreHTTPSErrors: true },
  webServer: {
    command: 'node tests/browser/worker.mjs',
    url: origin + '/api/health',
    ignoreHTTPSErrors: true,
    timeout: 30_000,
  },
  projects: [
    { name: 'Desktop Chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'iPhone WebKit', use: { ...devices['iPhone 13'] } },
    { name: 'iPad WebKit', use: { ...devices['iPad Mini'] } },
  ],
})
