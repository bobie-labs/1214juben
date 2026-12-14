import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

export async function backupJourney(page,button,shot,call,project,revision) {
  const open=async()=>{
    await button(page,'本机存储').click()
    await page.getByLabel('要备份的作品').waitFor()
  }
  const upload=buffer=>page.locator('.store-tools input[type=file]').setInputFiles({
    name:'我的第一部.juben',mimeType:'application/json',buffer,
  })
  const count=async()=>(await call({action:'list'})).length
  const before=await count()
  await open()
  await page.getByLabel('要备份的作品').selectOption(project.id)
  await shot(page,'backup')
  const [file]=await Promise.all([page.waitForEvent('download'),button(page,'下载作品备份').click()])
  assert.ok(file.suggestedFilename().endsWith('.juben'))
  const content=await readFile(await file.path())
  await file.delete()
  assert.ok(content.includes('第二季从票箱打开开始。'))
  assert.ok(content.includes('票号 17'))
  assert.ok(!content.includes('草稿仍留在输入框'))
  const bad=JSON.parse(content)
  bad.data.texts[0]='字节已变'
  await upload(Buffer.from(JSON.stringify(bad)))
  await page.locator('.store-tools [role=alert]').filter({hasText:'不完整'}).waitFor()
  assert.equal(await page.getByLabel('副本名称').count(),0)
  await upload(content)
  await page.getByLabel('副本名称').waitFor()
  await button(page,'关闭').click()
  assert.equal(await count(),before)
  await open()
  await upload(content)
  await page.getByLabel('副本名称').fill('旧车库的夏天')
  await shot(page,'restore')
  await button(page,'恢复为新作品').click()
  const copy=page.locator('.cover').filter({hasText:'旧车库的夏天'})
  await copy.waitFor()
  assert.equal(await count(),before+1)
  await page.reload()
  await copy.click()
  await page.getByLabel('创作灵感').waitFor()
  assert.equal(await page.locator('#text').inputValue(),'第二季从票箱打开开始。')
  const replacement=(await call({action:'list'})).find(p=>p.title==='旧车库的夏天')
  assert.notEqual(replacement.id,project.id)
  const target={project:replacement.id,season:1,episode:1}
  const prior=await call({action:'read',target})
  assert.equal(prior.text,revision)
  await call({action:'restore',target,operation:crypto.randomUUID(),from:1,base:prior.revision})
  assert.equal((await call({action:'read',target:{...target,project:project.id}})).text,revision)
  console.log('Journey verified: backup, reject tampering, cancel, recover seasons and history without changing original')
}
