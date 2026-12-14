import { workstation } from '../../ops/preview/workstation.mjs'
import assert from 'node:assert/strict'
import { join } from 'node:path'

// Keep the real local host, device protection, and portable work library.
// Only the window opener is substituted by the isolated CI browser.
export async function openJourney(page,dir) {
  const folder=join(dir,'创作 体验')
  const bin=join(dir,'studio-local.exe')
  const button=name=>page.getByRole('button',{name,exact:true})
  const first=Promise.withResolvers(), second=Promise.withResolvers()
  let opens=0
  const awake=Promise.withResolvers()
  function show(origin) {
    opens++
    if (opens===1) {
      awake.resolve(origin)
      return first.promise
    }
    second.resolve(origin)
  }
  process.env.STUDIO_MODELS_FILE=join(folder,'missing-test-config')
  const app=await workstation({folder,bin,show})
  delete process.env.STUDIO_MODELS_FILE
  assert.equal(app.existing,false)
  try {
    const origin=await awake.promise
    await page.goto(origin)
    await button('新建第一部作品').waitFor()
    await button('新建作品').click()
    await page.getByLabel('作品名称').fill('山海记')
    await page.getByLabel('中国',{exact:true}).check()
    await button('开始创作').click()
    await page.getByText(/模型配置不可用/).waitFor()
    await page.locator('#text').fill('赶海的人在礁石后听见了钟声。')
    await page.locator('#save').click()
    await page.getByText('已保存 · 第 1 版',{exact:true}).waitFor()
    const another=await workstation({folder,bin,show})
    assert.equal(another.existing,true)
    assert.equal(await second.promise,origin)
    assert.equal(opens,2)
  } finally {
    first.resolve()
    await app.finished
  }
  const again=Promise.withResolvers()
  const close=Promise.withResolvers()
  const reopened=await workstation({folder,bin,show(origin){again.resolve(origin);return close.promise}})
  try {
    await page.goto(await again.promise)
    await page.locator('.cover').filter({hasText:'山海记'}).click()
    assert.match(await page.locator('#text').inputValue(),/礁石后/)
    console.log('Journey verified: desktop entry, second click, final exit and reopen with saved inspiration')
  } finally {
    close.resolve()
    await reopened.finished
  }
}
