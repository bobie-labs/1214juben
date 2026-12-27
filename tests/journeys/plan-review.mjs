import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { startPreview } from '../../ops/preview/host.mjs'
import { bindDevice } from '../../apps/gateway/src/activation/device.mjs'
import { deviceKeyFromCredential } from '../../apps/gateway/src/activation/device-key.mjs'
import { openDeviceClient } from '../../apps/gateway/src/activation/device-client.mjs'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { deviceIdentity } from '../../apps/desktop/local/windows-device.mjs'
import { emptyMap, serializeMap } from '../../apps/desktop/planning/story-map-core.mjs'
import { setEpisodePlan } from '../../apps/desktop/planning/episode-plan-core.mjs'

export async function planReviewJourney(page, shelf, shot, deviceDir) {
  const call = async request => {
    const result = await shelf(request)
    assert.ok(result.ok, JSON.stringify(result.value))
    return result.value
  }
  const read = target => call({ action:'read', target })
  const save = async (target, text) => {
    const before = await read(target)
    await call({ action:'save', target, operation:randomUUID(), base:before.revision, text, dependencies:[] })
  }
  const mapTarget = { project:'', document:'map' }
  const ledger = openLedger(':memory:')
  const owner = deviceIdentity(deviceDir)
  const calls = []
  let phase = 'planned'
  const credits = openDeviceClient(bindDevice(ledger, owner, async (input, output) => {
    calls.push(input)
    const payload = JSON.parse(input.messages[1].content)
    const pages = payload.本集及参考原文
    assert.ok(Array.isArray(pages))
    const planPage = pages.find(item => item.part === '本集计划')
    assert.ok(planPage, '查稿请求要带上当前本集计划页')
    const planProof = `${pages.indexOf(planPage)}-1`
    if (phase === 'planned') {
      assert.match(planPage.text, /第6集烧毁欠条/)
      assert.match(planPage.text, /本集行动：第6集烧毁欠条/)
      const characters = pages.findIndex(item => item.part === 'characters')
      assert.ok(characters >= 0)
      assert.match(pages[characters].text, /只听得到铃声/)
      output(JSON.stringify({
        对照:[
          { 类型:'未兑现', 计划:'第6集烧毁欠条。', 原句:'妹妹把火柴举到欠条上方，又停住了。',
            说明:'正文只举起火柴并停住，尚无烧毁结果。' },
          { 类型:'知情依据不足', 计划:'第6集烧毁欠条。', 原句:'妹妹听清门外只有铃响，却点头说她知道欠条是假的。',
            说明:'本集只听见铃响，尚无被告知欠条真假的原文。', proof:`${characters}-1` },
        ],
        edits:[{ change:'0-1', proof:planProof, reason:'把停住改成实际烧毁结果。', after:'妹妹把欠条点着，欠条烧成灰。' }],
      }))
    } else {
      assert.match(planPage.text, /明确留白/)
      output(JSON.stringify({
        对照:[{ 类型:'刻意延期', 计划:'明确留白', 原句:'妹妹把欠条点着，欠条烧成灰。',
          说明:'本集已改为明确留白，不再要求完成烧毁。' }],
      }))
    }
    return { status:'written', usage:{ input:40, output:25 }, reported:'fixture' }
  }), deviceKeyFromCredential(owner), owner)
  credits.redeem(ledger.issue())

  const created = await call({ action:'create', title:'对照计划', market:'CN' })
  const project = created.id
  mapTarget.project = project
  let doc = emptyMap(project)
  doc = setEpisodePlan(doc, {
    season:1, episode:6,
    fields:{
      from:'第5集欠条在房东手里。', action:'第6集烧毁欠条。', result:'欠条烧成灰。',
      defer:'妹妹暂时不告诉姐姐。', constraint:'第7集房东来讨债。',
    },
  })
  await save(mapTarget, serializeMap(doc, project))
  await save({ project, document:'characters' }, '妹妹的设定：隔着门只听得到铃声，听不清屋里说话，也不知道欠条真假。')
  const beforeText = '妹妹把火柴举到欠条上方，又停住了。\n妹妹听清门外只有铃响，却点头说她知道欠条是假的。'
  const afterText = '妹妹把欠条点着，欠条烧成灰。\n妹妹听清门外只有铃响，却点头说她知道欠条是假的。'
  await save({ project, season:1, episode:6 }, beforeText)
  const mapBefore = await read(mapTarget)
  const epBefore = await read({ project, season:1, episode:6 })

  const journal = openJournal(':memory:')
  const agent = studioAgent({ journal, shelf, write:credits.write })
  const host = await startPreview({ shelf, agent, credits })
  const startBalance = ledger.balance(owner).balance_tokens
  const click = name => page.getByRole('button', { name, exact:true }).click()
  try {
    await page.goto(host.origin)
    await page.locator(`.cover[data-project="${project}"]`).click()
    await page.locator('[data-ep="6"]').click()
    await page.getByRole('heading', { name:'第 1 季 · 第 6 集' }).waitFor()
    assert.equal(await page.locator('#text').inputValue(), beforeText)
    await page.getByLabel('审稿线路').selectOption('backup')
    const prompt = page.getByLabel('告诉编剧')
    await prompt.fill('对照本集计划看看这一版。')
    await click('查本集穿帮 · 另计积分')
    await page.locator('.finding').first().waitFor()
    assert.equal(await page.locator('.finding').count(), 2)
    assert.match(await page.locator('.plan-basis').innerText(), /本集行动：第6集烧毁欠条/)
    const firstFinding = page.locator('.finding').nth(0)
    const firstText = await firstFinding.innerText()
    assert.match(firstText, /未兑现/)
    assert.match(firstText, /第6集烧毁欠条/)
    assert.match(firstText, /妹妹把火柴举到欠条上方，又停住了/)
    assert.match(firstText, /尚无烧毁结果/)
    const knowledge = page.locator('.finding').nth(1)
    const knowledgeText = await knowledge.innerText()
    assert.match(knowledgeText, /知情依据不足/)
    assert.match(knowledgeText, /只听得到铃声/)
    assert.match(knowledgeText, /尚无被告知/)
    assert.equal(await page.locator('#text').inputValue(), beforeText, '查稿不自动改正文')
    assert.match(await page.locator('.exchange > small').first().innerText(), /65 Token/)
    assert.equal(ledger.balance(owner).balance_tokens, startBalance - 65)
    assert.equal((await read({ project, document:'map' })).text, mapBefore.text, '诊断不改计划')
    assert.equal((await read({ project, season:1, episode:6 })).text, beforeText)
    await shot(page, 'plan-review-planned')

    const keep = firstFinding.locator('[data-keep-finding]')
    await keep.click()
    await firstFinding.locator('[data-finding-state]').filter({ hasText:'已保留原稿' }).waitFor()
    assert.equal(await page.locator('#text').inputValue(), beforeText)
    assert.equal((await read({ project, season:1, episode:6 })).text, beforeText, '保留原稿不触发保存')

    const use = page.locator('[data-use]')
    await use.waitFor()
    await use.click()
    await page.getByText('已保存 · 第 2 版', { exact:true }).waitFor()
    assert.equal(await page.locator('#text').inputValue(), afterText)
    assert.equal((await read({ project, season:1, episode:6 })).text, afterText)
    assert.equal((await read({ project, document:'map' })).text, mapBefore.text, '采用改写只改正文')
    console.log('Journey verified: plan review shows side-by-side gap, keeps draft untouched, adopts only on author choice')

    let blank = emptyMap(project)
    blank = setEpisodePlan(blank, { season:1, episode:6, blank:true })
    await save(mapTarget, serializeMap(blank, project))
    const blankMap = await read(mapTarget)
    await page.reload()
    await page.locator(`.cover[data-project="${project}"]`).click()
    await page.locator('[data-ep="6"]').click()
    await page.getByRole('heading', { name:'第 1 季 · 第 6 集' }).waitFor()
    await page.locator('.finding').first().waitFor()
    assert.equal(await page.locator('.finding').count(), 2, '修改依据后旧意见仍能回看')
    assert.equal(await page.locator('.finding').first().locator('summary').innerText(), '未兑现 · 对照计划与原稿')
    assert.match(await page.locator('.plan-basis').first().innerText(), /本集行动：第6集烧毁欠条/, '旧意见保留旧计划摘要')
    phase = 'blank'
    await page.getByLabel('审稿线路').selectOption('backup')
    await prompt.fill('这一集先不烧，再对照看看。')
    await click('查本集穿帮 · 另计积分')
    const latest = page.locator('.exchange').last()
    await latest.locator('.finding').filter({ hasText:'刻意延期' }).waitFor()
    assert.match(await latest.locator('.plan-basis').innerText(), /明确留白/)
    assert.match(await latest.locator('.finding').innerText(), /已改为明确留白/)
    assert.equal(await latest.locator('.finding').count(), 1)
    assert.equal(await page.locator('#text').inputValue(), afterText, '新查稿也不自动改正文')
    assert.equal(await page.locator('.finding').count(), 3, '旧意见和新意见并存')
    assert.equal(calls.length, 2)
    assert.equal(ledger.balance(owner).balance_tokens, startBalance - 130)
    assert.equal((await read({ project, document:'map' })).text, blankMap.text, '诊断不改计划')
    assert.equal((await read({ project, season:1, episode:6 })).text, afterText)
    await page.getByLabel('审稿线路').selectOption('backup')
    await page.reload()
    await page.locator(`.cover[data-project="${project}"]`).click()
    await page.locator('[data-ep="6"]').click()
    await page.getByRole('heading', { name:'第 1 季 · 第 6 集' }).waitFor()
    await page.locator('.exchange').last().locator('.finding').filter({ hasText:'刻意延期' }).waitFor()
    assert.equal(calls.length, 2, '重开回看旧意见不重新请求模型')
    assert.equal(await page.locator('.finding').count(), 3)
    const changePlan = page.locator('.exchange').last().locator('[data-change-plan]')
    await changePlan.waitFor()
    await changePlan.click()
    await page.locator('#story-map-root').waitFor()
    await shot(page, 'plan-review-blank-map')
    console.log('Journey verified: changed plan shows new intent, old opinions stay readable, no auto change or extra request')
  } finally {
    journal.close()
    await host.close()
  }
}
