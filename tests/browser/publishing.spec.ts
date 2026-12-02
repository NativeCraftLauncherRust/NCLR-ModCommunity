import { test, expect } from '@playwright/test'
import { hmod } from '../helpers/hmod'

test('uploads the first file and sends a version in the same publishing flow', async ({ page, context, baseURL, isMobile, browserName }, testInfo) => {
  const cjk = testInfo.project.name.includes('iPad')
  await context.addCookies([{ name: '__Host-nclr_session', value: 'P'.repeat(43), url: baseURL!, secure: true }])
  if (cjk) await page.addInitScript(() => { localStorage.setItem('nclr.mods.language', 'zh'); localStorage.setItem('nclr.mods.theme', 'dark') })
  await page.goto('/dashboard/projects/new')
  const id = 'browser_' + testInfo.project.name.split(' ')[0].toLowerCase()
  const file = {name:'sample.hmod',mimeType:'application/octet-stream',buffer:hmod({id,extras:'license = "MIT"'})}
  const picker = page.locator('input[accept^=".hmod"]')
  if (isMobile || browserName==='webkit') {
    await picker.setInputFiles(file)
  } else {
    const transfer = await page.evaluateHandle(({name,bytes}) => {
      const data = new DataTransfer()
      data.items.add(new File([new Uint8Array(bytes)],name,{type:'application/octet-stream'}))
      return data
    },{name:file.name,bytes:[...file.buffer]})
    await page.locator('.package-drop').dispatchEvent('drop',{dataTransfer:transfer})
  }
  await expect(page.locator('.package-facts')).toContainText(id)
  await expect(page.locator('[name=name]')).toHaveValue('Sample Mod')
  await expect(page.locator('[name=summary]')).toHaveValue('')
  await expect(page.locator('[name=license]')).toHaveValue('MIT')
  await expect(page.locator('[name=releaseRepository]')).toHaveCount(0)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true)
  await page.locator('[name=summary]').fill('Browser publishing test')
  await page.locator('textarea[name=description]').fill('First release with no personal repository.')
  await page.locator('[name=gameVersions]').fill('1.21.1')
  await page.locator('[name=platforms][value=ios]').check()
  await page.locator('[name=changelog]').fill('First release.')
  await page.locator('.publishing-form button[type=submit]').click()
  await expect(page).toHaveURL(new RegExp('/dashboard/projects/'+id+'\\?submission='))
  await expect(page.locator('.item-row').filter({hasText:'1.0.0'})).toBeVisible()
  await page.goto('/dashboard/projects/'+id+'/versions/new')
  await page.locator('input[accept^=".hmod"]').setInputFiles({...file,buffer:hmod({id,version:'1.1.0'})})
  await expect(page.locator('.package-facts')).toContainText('1.1.0')
  await expect(page.locator('[name=summary]')).toHaveCount(0)
  await page.locator('[name=gameVersions]').fill('1.21.1')
  await page.locator('[name=platforms][value=ios]').check()
  await page.locator('[name=changelog]').fill('Updated version.')
  await page.locator('.publishing-form button[type=submit]').click()
  await expect(page).toHaveURL(new RegExp('/dashboard/projects/'+id+'\\?submission='))
  await expect(page.locator('.item-row').filter({hasText:'1.1.0'})).toBeVisible()
})

test('can retry a failed transfer and cancel a pending flight', async ({ page, context, baseURL }) => {
  await context.addCookies([{ name: '__Host-nclr_session', value: 'P'.repeat(43), url: baseURL!, secure: true }])
  await page.goto('/dashboard/projects/new')
  await page.getByRole('button', {name:'Choose file', exact:true}).waitFor()
  const picker = page.locator('input[accept^=".hmod"]')
  const file = {name:'retry.hmod',mimeType:'application/octet-stream',buffer:hmod()}
  let attempts = 0
  await page.route('**/api/v1/uploads/*/content', async (route) => {
    attempts += 1
    if (attempts===1) { await route.abort('failed'); return }
    await route.continue()
  })
  await picker.setInputFiles(file)
  await page.getByRole('button',{name:'Retry upload'}).click()
  await expect(page.locator('.package-facts')).toBeVisible()
  expect(attempts).toBe(2)
  await page.getByRole('button',{name:'Remove file'}).click()
  await expect(page.locator('.package-facts')).toHaveCount(0)
  await page.unroute('**/api/v1/uploads/*/content')
  let release!: () => void
  const waiting = new Promise<void>((resolve)=>{ release = resolve })
  await page.route('**/api/v1/uploads/*/content',async (route)=>{
    await waiting
    await route.abort('aborted').catch(()=>{})
  })
  await picker.setInputFiles(file)
  try {
    await page.getByRole('button',{name:'Cancel upload'}).click()
    await expect(page.getByRole('button',{name:'Choose file',exact:true})).toBeVisible()
    await expect(page.locator('.package-facts')).toHaveCount(0)
  } finally { release() }
})
