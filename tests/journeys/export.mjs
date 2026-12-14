import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'

export async function exportJourney(page,button,shot,expected,privateNote) {
  const open=()=>button(page,'导出剧本').click()
  const download=async name=>{
    const [file]=await Promise.all([page.waitForEvent('download'),button(page,name).click()])
    assert.equal(await file.failure(),null)
    const content=await readFile(await file.path(),'utf8')
    await file.delete()
    return content
  }
  await open()
  await page.getByLabel('收录范围').selectOption({label:'全剧'})
  await shot(page,'delivery')
  const html=await download('保存阅读版')
  const plain=await download('存为纯文本')
  const digest=createHash('sha256').update(expected).digest('hex')
  for (const book of [html,plain]) {
    assert.ok(book.includes(digest))
    assert.ok(book.includes('第 1 季 · 第 1 集　·　第 3 版'))
    assert.ok(!book.includes(privateNote))
    assert.ok(!book.includes('票号 71'))
  }
  assert.ok(plain.includes(expected))
  assert.ok(html.includes('&lt;陶&gt; &amp; 梁'))
  const copy=await page.context().browser().newPage({viewport:page.viewportSize(),offline:true})
  try {
    await copy.setContent(html)
    await copy.locator('nav a').first().click()
    assert.equal(await copy.locator('article div').textContent(),expected)
    await shot(copy,'edition')
  } finally {await copy.close()}
  await button(page,'关闭').click()
  assert.equal(await page.locator('#text').inputValue(),expected)
  console.log('Journey verified: offline reading copy and text match revision three without private notes or old versions')
}
