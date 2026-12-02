import { randomBytes } from 'node:crypto'
import { defineConfig,devices } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const port=process.env.NCLR_TEST_PORT??'18080'
const baseURL='http://localhost:'+port
const data=process.env.NCLR_TEST_DATA??mkdtempSync(join(tmpdir(),'nclr-v2-e2e-'))
process.env.NCLR_TEST_DATA=data
process.env.NCLR_E2E_ADMIN_PASSWORD??=randomBytes(25).toString('base64url')
const browsers=process.env.NCLR_TEST_WEBKIT==='1'?[{name:'iPad WebKit',use:{...devices['iPad Mini']}},{name:'iPhone WebKit',use:{...devices['iPhone 13']}}]:[]
export default defineConfig({testDir:'tests/v2/browser',workers:1,timeout:120000,reporter:'list',
  use:{baseURL,trace:'retain-on-failure',actionTimeout:8000,screenshot:'only-on-failure'},
  projects:[{name:'Desktop Chromium',use:{...devices['Desktop Chrome']}},...browsers],
  webServer:{
    command:'node scripts/v2/test-server.mjs',url:baseURL+'/healthz',timeout:60000,reuseExistingServer:false,
    env:{ NODE_ENV:'test',DATA_DIR:data,PUBLIC_ORIGIN:baseURL,PORT:port },
    gracefulShutdown:{signal:'SIGTERM',timeout:8000},
  },
})
