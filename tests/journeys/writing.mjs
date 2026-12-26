import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { openShelf } from '../../ops/preview/shelf.mjs'
import { startPreview } from '../../ops/preview/host.mjs'
import { controlledPreviewDirectory, workspaceRoot } from '../../ops/verify/temp.mjs'
import { inspirationJourney } from './inspiration.mjs'
import { structureJourney } from './structure.mjs'
import { arcJourney } from './arc.mjs'
import { impactJourney } from './impact.mjs'
import { continuousJourney } from './continuous.mjs'
import { legacyJourney } from './legacy.mjs'
import { planReviewJourney } from './plan-review.mjs'
import { polishJourney } from './polish.mjs'
import { gatewayJourney } from './gateway.mjs'
import { openJourney } from './window.mjs'
import { exportJourney } from './export.mjs'
import { backupJourney } from './backup.mjs'
import { longStoryJourney } from './long-story.mjs'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { deviceIdentity } from '../../apps/desktop/local/windows-device.mjs'
import { activeCredits, inactiveCredits } from './activation-harness.mjs'

// Reject other directories and linked parents before loading this run's dependency or writing.
const dir = controlledPreviewDirectory(
  workspaceRoot,
  process.argv[2],
  process.env.GITHUB_RUN_ID,
  process.env.GITHUB_RUN_ATTEMPT,
)
const { chromium } = createRequire(join(dir,'package.json'))('playwright-core')
const images = join(dir,'screens')
await mkdir(images)
const root = await mkdtemp(join(dir,'fixture-'))
const errors = []
const viewport = {width:1370,height:957}
const button = (page,name) => page.getByRole('button',{name,exact:true})
const shot = async (page,name) => {
  await page.screenshot({ path:join(images,name+'.png'), animations:'disabled' })
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),page.viewportSize().width,name+' 页面横向溢出')
}

async function write(page, text, version) {
  await page.locator('#text').fill(text)
  await page.locator('#save').click()
  await page.getByText('已保存 · 第 '+version+' 版',{exact:true}).waitFor()
  assert.equal(await page.locator('#text').inputValue(),text)
}

async function journey(page, shelf, origin) {
  const first = '末班车'
  const note = '一张车票能找回父亲。'
  const original = '林夏翻过车票，票号 17。\n落款写着「<陶> & 梁」。'
  const revision = '林夏翻过车票，票号 71。'
  await page.goto(origin)
  await button(page,'新建第一部作品').waitFor()
  await shot(page,'empty')
  assert.equal(await page.locator('.cover').count(),0)
  await button(page,'新建作品').click()
  await page.getByLabel('作品名称').fill(first)
  await page.getByLabel('中国',{exact:true}).check()
  await button(page,'开始创作').click()
  await page.getByLabel('创作灵感').waitFor()
  await shot(page,'inspiration')
  await write(page,note,1)
  await button(page,'进入稿纸').click()
  await page.getByRole('heading',{name:'第 1 季 · 第 1 集'}).waitFor()
  await write(page,original,1)
  // Lose the receipt after Rust has committed. The retry must reuse the same operation.
  const operations = []
  const loseReply = async route => {
    const body = route.request().postDataJSON()
    if (body.action === 'save') {
      operations.push(body.operation)
      if (operations.length === 1) {
        assert.equal((await route.fetch()).status(),200)
        return route.abort()
      }
    }
    return route.continue()
  }
  await page.route('**/api/save',loseReply)
  await page.locator('#text').fill(revision)
  await page.locator('#save').click()
  await page.getByText('保存待核对',{exact:true}).waitFor()
  await button(page,'核对保存').click()
  await page.getByText('已保存 · 第 2 版',{exact:true}).waitFor()
  await page.unroute('**/api/save',loseReply)
  assert.ok(operations[0])
  assert.deepEqual(operations,[operations[0],operations[0]])
  await shot(page,'paper')
  await page.reload()
  await page.locator('.cover').click()
  await page.getByText('已保存 · 第 2 版',{exact:true}).waitFor()
  assert.equal(await page.locator('#text').inputValue(),revision)
  await button(page,'历史版本').click()
  await page.getByRole('combobox').selectOption('1')
  await page.locator('pre').filter({hasText:original}).waitFor()
  await button(page,'恢复这一版').click()
  await page.getByText('已保存 · 第 3 版',{exact:true}).waitFor()
  assert.equal(await page.locator('#text').inputValue(),original)
  await exportJourney(page,button,shot,original,note)

  const call = async req => {
    const { ok, value } = await shelf(req)
    assert.ok(ok,JSON.stringify(value))
    return value
  }
  const [book] = await call({action:'catalog'})
  const [episode,inspiration] = book.entries
  assert.equal((await call({action:'read',target:inspiration})).text,note)
  assert.equal((await call({action:'read',target:episode})).text,original)
  const base = (await call({action:'read',target:episode})).revision
  await page.locator('#text').fill('草稿仍留在输入框。')
  await button(page,'导出剧本').click()
  await page.getByText('请先保存手里的修改，再导出正式稿。',{exact:true}).waitFor()
  assert.equal(await page.locator('dialog[open]').count(),0)
  await call({action:'save',target:episode,base,text:revision,operation:crypto.randomUUID()})
  await page.locator('#save').click()
  await button(page,'继续编辑我的修改').click()
  assert.equal(await page.locator('#text').inputValue(),'草稿仍留在输入框。')
  assert.equal((await call({action:'read',target:episode})).text,revision)
  await button(page,'作品首页').click()
  await button(page,'放弃修改').click()
  await page.locator('.cover').waitFor()
  assert.equal((await call({action:'catalog'}))[0].entries.length,2)
  console.log('Journey verified: inspiration, revisions, reload, restore and concurrent edits')

  const examples = [['雾港来信','NA',3],['我把昨天寄给你','CN',5],['山海便利店','CN',4],
    ['星期八侦探社','NA',2],['长安拾梦录','CN',7]]
  for (const [title,market,count] of examples) {
    const {id} = await call({action:'create',title,market})
    for (let n=1;n<=count;n++) {
      const target = {project:id,season:1,episode:n}
      const base = (await call({action:'read',target})).revision
      await call({action:'save',target,operation:crypto.randomUUID(),base,text:`第 ${n} 集\n雨声盖住了脚步声。`})
    }
  }
  await page.reload()
  await page.locator('.cover').nth(5).waitFor()
  await page.mouse.move(1,1)
  await shot(page,'home')
  await button(page,'北美').click()
  assert.equal(await page.locator('.cover').count(),2)
  await page.getByLabel('搜索作品').fill(first)
  await page.getByText('没有符合条件的作品').waitFor()
  await shot(page,'zero')
  await button(page,'查看全部作品').click()
  await page.setViewportSize({width:900,height:600})
  await shot(page,'compact')
  await page.setViewportSize({width:640,height:400})
  await shot(page,'half-width')
  await page.locator('.cover').last().click()
  await page.getByRole('heading',{name:'第 1 季 · 第 1 集'}).waitFor()
  assert.equal(await page.locator('#text').inputValue(),revision)
  await shot(page,'small-editor')
  await button(page,'展开作品目录').click()
  await page.locator('button[data-move=season]').click()
  await page.getByRole('spinbutton').fill('2')
  await button(page,'打开').click()
  await page.getByLabel('创作灵感').waitFor()
  await write(page,'第二季从票箱打开开始。',1)
  assert.equal((await call({action:'read',target:inspiration})).text,note)
  await button(page,'作品首页').click()
  await page.setViewportSize(viewport)
  await call({action:'create',title:'如果明天世界上所有人的影子都不肯再跟着主人回家'.repeat(4),market:'NA'})
  await page.reload()
  await page.locator('.cover').nth(5).waitFor()
  await shot(page,'long-title')
  await backupJourney(page,button,shot,call,book.project,revision)
  // A truncated manifest stays visible on home but cannot be opened, searched, or backed up.
  const manifestPath = join(root, book.project.id, 'project.json')
  const manifestBytes = await readFile(manifestPath)
  await writeFile(manifestPath, '{"format":1,"history":')
  try {
    await page.goto(origin)
    await page.locator('.damaged').waitFor()
    assert.match(await page.locator('.damaged').innerText(), /清单损坏暂时无法打开/)
    assert.equal(await page.locator('[data-project="' + book.project.id + '"]').count(), 0)
    await page.getByLabel('搜索作品').fill('查不到的作品名')
    await page.getByText('没有符合条件的作品').waitFor()
    await page.locator('.damaged').waitFor()
    assert.match(await page.locator('.damaged').innerText(), /清单损坏暂时无法打开/)
    await button(page, '查看全部作品').click()
    await button(page, '本机存储').click()
    await page.getByLabel('要备份的作品').waitFor()
    const options = await page.getByLabel('要备份的作品')
      .evaluate(select => [...select.options].map(option => option.value))
    assert.ok(!options.includes(book.project.id), '备份下拉不得出现坏作品')
    await button(page, '关闭').click()
  } finally {
    await writeFile(manifestPath, manifestBytes)
  }
  await page.goto(origin)
  await page.locator('.cover').first().waitFor()
  assert.equal(await page.locator('.damaged').count(), 0)
  console.log('Journey verified: six covers, region, no result, narrow view, season and long title')
}

let browser, server, page
const ledger = openLedger(':memory:')
try {
  const shelf = await openShelf(join(dir,'studio-local.exe'),root)
  const owner = deviceIdentity(root)
  browser = await chromium.launch({
    headless:true, timeout:30000, args:['--disable-background-networking'],
  })
  console.log('Isolated browser', browser.version())
  page = await browser.newPage({viewport, locale:'zh-CN',reducedMotion:'reduce'})
  page.setDefaultTimeout(10000)
  page.on('pageerror', e => errors.push(e.message))
  const inactiveHost = await startPreview({shelf, credits:inactiveCredits(ledger,owner)})
  await page.goto(inactiveHost.origin)
  await page.getByRole('dialog').waitFor()
  await button(page,'新建第一部作品').waitFor({ state:'detached' })
  await button(page,'市场情报').waitFor({ state:'detached' })
  await inactiveHost.close()
  const credits = await activeCredits(ledger,owner)
  server = await startPreview({shelf, credits})
  await page.goto(server.origin)
  await button(page,'新建第一部作品').waitFor()
  await journey(page,shelf,server.origin)
  await inspirationJourney(page,shelf,shot,dir)
  await structureJourney(page,shelf,shot,dir)
  await arcJourney(page,shelf,shot,dir)
  await impactJourney(page,shelf,shot,server.origin)
  await continuousJourney(page,shelf,shot,server.origin)
  await legacyJourney(page,shelf,shot,server.origin)
  await planReviewJourney(page,shelf,shot,dir)
  await polishJourney(page,shelf,shot)
  await gatewayJourney(page,dir)
  await openJourney(page,dir)
  await longStoryJourney(join(dir,'studio-local.exe'))
  assert.deepEqual(errors,[])
} catch (e) {
  if (page && !page.isClosed()) {
    console.error('Page errors',errors)
    await page.screenshot({path:join(images,'failure.png')})
  }
  throw e
} finally {
  try { await browser?.close() }
  finally {
    await server?.close()
    ledger.close()
    await rm(root,{recursive:true,force:true,maxRetries:2})
  }
}
