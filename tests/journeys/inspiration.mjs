import assert from 'node:assert/strict'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { startPreview } from '../../ops/preview/host.mjs'

// No provider credentials on CI. Pause after the first delta to prove it appears before completion.
export async function inspirationJourney(page, shelf, shot) {
  let resume
  const paused = new Promise(resolve => { resume = resolve })
  const journal = openJournal(':memory:')
  const sample = '车票是 71 号。票面有一滴蓝漆。'
  const calls = []
  const agent = studioAgent({ shelf, journal, write:async (input,output) => {
    calls.push(input.messages)
    if (calls.length === 1) {
      output('妹妹捏紧车票，')
      await paused
      output('她是怕姐姐看见谁的名字？')
    } else if (calls.length === 2) output('你定下的\n车票是 71 号。\n\n还没聊到\n妹妹为什么藏起车票。')
    else output('你定下的\n'+sample+'\n\n创作补充\n姐妹俩坐在末班车最后一排。')
    return { status:'written', usage:{input:20,output:6}, reported:'fixture' }
  } })
  const host = await startPreview({ shelf, agent })
  const click = name => page.getByRole('button',{name,exact:true}).click()
  try {
    await page.goto(host.origin)
    await click('新建作品')
    await page.getByLabel('作品名称').fill('车票上的海')
    await page.getByLabel('中国',{exact:true}).check()
    await click('开始创作')
    const input = page.getByLabel('说说你的想法')
    await input.waitFor()
    await shot(page,'conversation')
    await input.fill('姐妹俩坐末班车，妹妹手里拿着 71 号票。')
    await click('发送')
    await page.getByText('妹妹捏紧车票，',{exact:true}).waitFor()
    await page.getByRole('button',{name:'停一下'}).waitFor()
    resume()
    await page.getByText(/谁的名字/).waitFor()
    await click('聊完了，整理简报')
    await click('再聊聊')
    assert.equal(calls.length,1)
    await click('聊完了，整理简报')
    await click('整理简报')
    await page.getByLabel('编辑简报').fill(sample)
    await shot(page,'brief')
    await click('确认简报，写总结')
    await page.getByLabel('编辑总结').waitFor()
    assert.ok(calls.at(-1).some(turn=>turn.content.includes(sample)))
    await shot(page,'summary')
    await click('采用这份总结')
    await page.getByRole('heading',{name:'第 1 季 · 灵感总结'}).waitFor()
    assert.ok((await page.locator('#text').inputValue()).includes(sample))
    await page.reload()
    await page.getByText('车票上的海',{exact:true}).first().click()
    await page.getByRole('heading',{name:'第 1 季 · 灵感总结'}).waitFor()
    await click('灵感')
    await click('打开灵感总结')
    await page.getByRole('heading',{name:'第 1 季 · 灵感总结'}).waitFor()
    assert.equal(calls.length,3)
    console.log('Journey verified: visible delta, pause, brief edit, summary, saved reopen and no replay')
  } finally {
    resume()
    await host.close()
    journal.close()
  }
}
