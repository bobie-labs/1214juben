import assert from 'node:assert/strict'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { startPreview } from '../../ops/preview/host.mjs'
import { bindDevice } from '../../apps/gateway/src/activation/device.mjs'
import { deviceKeyFromCredential } from '../../apps/gateway/src/activation/device-key.mjs'
import { openDeviceClient } from '../../apps/gateway/src/activation/device-client.mjs'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { deviceIdentity } from '../../apps/desktop/local/windows-device.mjs'
import { parseMap } from '../../apps/desktop/planning/story-map-core.mjs'

export async function structureJourney(page, shelf, shot, deviceDir) {
  const journal = openJournal(':memory:')
  const ledger = openLedger(':memory:')
  const owner = deviceIdentity(deviceDir)
  const calls = []
  const reply = async (input, output) => {
    calls.push(input.messages)
    if (calls.length === 1) {
      const system = input.messages[0].content
      assert.match(system, /只输出一个 JSON 对象/)
      assert.match(system, /不要机械等分/)
      const user = JSON.parse(input.messages[1].content.split('\n').slice(1).join('\n'))
      assert.equal(user['作者补充'], '先排两个不等长阶段，最后一段留给寻找父亲。')
      const entries = user['故事地图'].entries
      assert.ok(entries.some(entry => entry.kind === 'endpoint' && entry.position.episode === 300))
      assert.ok(entries.some(entry => entry.kind === 'stage' && entry.body.includes('失去住处')))
      assert.equal(entries.some(entry => entry.kind === 'episode'), false)
      output(JSON.stringify({ stages:[
        { name:'候选：失去住处', start:{ season:1, episode:1 }, end:{ season:1, episode:200 },
          goal:'候选目标一', completion:'候选完成标志一' },
        { name:'候选：寻找父亲', start:{ season:1, episode:201 }, end:{ season:1, episode:260 },
          goal:'候选目标二', completion:'候选完成标志二',
          milestones:[{ event:'发现车票', character:'妹妹决定说出真相', emotion:'紧张', at:{ season:1, episode:240 } }] },
        { name:'候选：回程', start:{ season:1, episode:261 }, end:{ season:1, episode:300 },
          goal:'候选目标三', completion:'候选完成标志三' },
      ] }))
    } else if (calls.length === 2) {
      const user = JSON.parse(input.messages[1].content.split('\n').slice(1).join('\n'))
      assert.equal(user['作者补充'], '格式坏一点，也要留原文。')
      output('这不是阶段 JSON')
      return { status:'written', usage:{ input:44, output:9 }, reported:'fixture' }
    } else if (calls.length === 3) {
      output(JSON.stringify({ directions:[{ choice:'沿车票找父亲', premise:'姐姐凭车票找父亲。' }] }))
    } else {
      throw new Error('不应追加第 ' + calls.length + ' 次调用')
    }
    return { status:'written', usage:{ input:40 + calls.length, output:10 }, reported:'fixture' }
  }
  const credits = openDeviceClient(bindDevice(ledger, owner, reply), deviceKeyFromCredential(owner), owner)
  await credits.redeem(ledger.issue())
  const agent = studioAgent({ shelf, journal, write:credits.write })
  const host = await startPreview({ shelf, agent, credits })
  const click = name => page.getByRole('button', { name, exact:true }).click()
  const readShelf = async request => {
    const { ok, value } = await shelf(request)
    assert.ok(ok, JSON.stringify(value))
    return value
  }
  try {
    await page.goto(host.origin)
    await click('新建作品')
    await page.getByLabel('作品名称').fill('站台结构')
    await page.getByLabel('中国', { exact:true }).check()
    await click('开始创作')
    await page.getByLabel('说说你的想法').waitFor()
    await page.locator('button[data-move="map"]').click()
    await page.locator('.map-tab[data-map-tab="structure"]').click()
    await page.locator('#str-add-stage').waitFor()
    await shot(page, 'structure-empty')
    await page.locator('#str-coverage').getByText('未定终点').waitFor()

    await page.locator('#str-endpoint-text').fill('第 300 集找回父亲并烧掉欠条。')
    await page.locator('[data-str-endpoint-pos="season"]').fill('1')
    await page.locator('[data-str-endpoint-pos="episode"]').fill('300')
    await page.locator('#str-coverage').getByText('还没有阶段；指定终点已定，可添加阶段边界。').waitFor()

    await page.locator('#str-add-stage').click()
    let card = page.locator('[data-stage-card]').first()
    await card.locator('[data-str-field="end-episode"]').fill('200')
    await card.locator('[data-str-field="name"]').fill('失去住处')
    await card.locator('[data-str-field="goal"]').fill('先保住今晚的住处。')
    await card.locator('[data-str-field="turns"]').fill('第 5 集交出欠条。')
    await card.locator('[data-str-field="completion"]').fill('拿到新租约。')
    await card.locator('[data-str-field="promise"]').fill('父亲还活着。')
    await card.locator('[data-str-field="unfinished"]').fill('还差房东签字。')
    await card.locator('[data-str-field="next"]').fill('下一阶段查清父亲下落。')
    await card.locator('[data-str-add-milestone]').click()
    card = page.locator('[data-stage-card]').filter({ hasText:'失去住处' })
    await card.locator('[data-str-ms="at-season"]').fill('1')
    await card.locator('[data-str-ms="at-episode"]').fill('5')
    await card.locator('[data-str-ms="event"]').fill('妹妹交出欠条')
    await card.locator('[data-str-ms="character"]').fill('从躲事转为主动交底')
    await card.locator('[data-str-ms="emotion"]').fill('紧张转为解脱')
    await card.locator('[data-str-ms="actual"]').selectOption('partial')
    await card.locator('[data-str-ms="actualNote"]').fill('第 5 集仍差房东签字。')
    await card.locator('[data-str-field="progress"]').selectOption('partial')

    await page.locator('#str-add-stage').click()
    card = page.locator('[data-stage-card]').first()
    await card.locator('[data-str-field="start-episode"]').fill('201')
    await card.locator('[data-str-field="end-episode"]').fill('300')
    await card.locator('[data-str-field="name"]').fill('寻找父亲')
    await card.locator('[data-str-field="goal"]').fill('查清父亲下落。')
    await card.locator('[data-str-field="completion"]').fill('找到父亲。')
    await page.locator('#str-coverage').getByText('阶段覆盖连续，指定终点已定。').waitFor()

    await page.locator('#str-lookup-episode').fill('199')
    await page.locator('#str-lookup-result').getByText('第 1 季第 199 集属于：失去住处').waitFor()
    assert.equal(await page.locator('#str-lookup-result').getByText('本集是阶段末集').count(), 0)
    await page.locator('#str-lookup-episode').fill('200')
    const ep200 = page.locator('#str-lookup-result')
    await ep200.getByText('第 1 季第 200 集属于：失去住处').waitFor()
    await ep200.getByText('阶段终点', { exact:true }).waitFor()
    await ep200.getByText('本集是阶段末集，按上面的完成标志核对；实绩由作者记录，不自动标成完成或改期。').waitFor()
    assert.match(await ep200.innerText(), /拿到新租约。/)
    assert.match(await ep200.innerText(), /父亲还活着。/)
    assert.match(await ep200.innerText(), /阶段目标/)
    assert.match(await ep200.innerText(), /关键转折/)
    assert.match(await ep200.innerText(), /长线承诺/)
    assert.match(await ep200.innerText(), /部分达成 · 未竟事项：还差房东签字。 · 后续承接：下一阶段查清父亲下落。/)
    assert.match(await ep200.innerText(), /妹妹交出欠条/)
    assert.match(await ep200.innerText(), /从躲事转为主动交底/)
    assert.match(await ep200.innerText(), /实绩：部分达成 · 第 5 集仍差房东签字。/)
    await page.locator('#str-lookup-episode').fill('201')
    const ep201 = page.locator('#str-lookup-result')
    await ep201.getByText('第 1 季第 201 集属于：寻找父亲').waitFor()
    await ep201.getByText('阶段起点', { exact:true }).waitFor()
    assert.equal(await ep201.getByText('本集是阶段末集').count(), 0)
    assert.match(await ep201.innerText(), /找到父亲。/)
    assert.doesNotMatch(await ep201.innerText(), /拿到新租约|失去住处/)

    card = page.locator('[data-stage-card]').filter({ hasText:'寻找父亲' })
    await card.locator('[data-str-field="start-episode"]').fill('205')
    await page.locator('#str-coverage').getByText('空档：第 1 季第 201–204 集没有阶段。').waitFor()
    await card.locator('[data-str-field="start-episode"]').fill('201')
    await page.locator('#str-coverage').getByText('阶段覆盖连续，指定终点已定。').waitFor()

    await page.locator('[data-str-endpoint-pos="episode"]').fill('260')
    await page.locator('#str-coverage').getByText(/阶段超出指定终点/).waitFor()
    assert.equal(await page.locator('[data-stage-card]').filter({ hasText:'寻找父亲' })
      .locator('[data-str-field="end-episode"]').inputValue(), '300')
    await page.locator('[data-str-endpoint-pos="episode"]').fill('300')

    await page.locator('#save').click()
    await page.getByText('已保存 · 第 1 版', { exact:true }).waitFor()
    const project = (await readShelf({ action:'list' })).find(item => item.title === '站台结构')
    const mapTarget = { project:project.id, document:'map' }
    const firstSaved = await readShelf({ action:'read', target:mapTarget })
    const firstDoc = parseMap(firstSaved.text, project.id)
    const handwritten = firstDoc.entries.filter(entry => entry.kind === 'stage')
    assert.equal(handwritten.length, 2)
    assert.deepEqual(handwritten.map(entry => entry.source.kind), ['author', 'author'])
    await shot(page, 'structure-handwritten')

    await page.reload()
    await page.locator('.cover').filter({ hasText:'站台结构' }).click()
    const mapEntry = page.locator('button[data-move="map"], button[data-doc="map"]')
    await mapEntry.first().click()
    await page.locator('.map-tab[data-map-tab="structure"]').click()
    await page.locator('[data-stage-card]').filter({ hasText:'失去住处' }).waitFor()
    assert.equal(await page.locator('#str-endpoint-text').inputValue(), '第 300 集找回父亲并烧掉欠条。')
    await page.locator('#str-lookup-episode').fill('200')
    await page.locator('#str-lookup-result').getByText('本集是阶段末集').waitFor()

    await page.locator('#str-prompt').fill('先排两个不等长阶段，最后一段留给寻找父亲。')
    await page.locator('#str-generate').click()
    const firstCandidate = page.locator('[data-str-candidate]').first()
    await firstCandidate.getByText('候选：失去住处').waitFor()
    assert.equal(calls.length, 1)
    const picks = firstCandidate.locator('[data-str-pick]')
    assert.equal(await picks.count(), 3)
    await picks.nth(0).uncheck()
    await picks.nth(2).uncheck()
    await firstCandidate.locator('[data-str-adopt]').click()
    await page.locator('[data-stage-card]').filter({ hasText:'候选：寻找父亲' }).waitFor()
    assert.equal(calls.length, 1)
    const secondSaved = await readShelf({ action:'read', target:mapTarget })
    assert.equal(secondSaved.revision.number, 2)
    const adoptedDoc = parseMap(secondSaved.text, project.id)
    const stagesAfter = adoptedDoc.entries.filter(entry => entry.kind === 'stage')
    assert.equal(stagesAfter.length, 3)
    for (const entry of handwritten) {
      const kept = stagesAfter.find(item => item.id === entry.id)
      assert.equal(kept.body, entry.body)
      assert.equal(kept.revision, entry.revision)
      assert.deepEqual(kept.range, entry.range)
    }
    const adoptedStage = stagesAfter.find(entry => entry.source.kind === 'ai')
    assert.match(adoptedStage.body, /候选：寻找父亲/)
    assert.deepEqual(adoptedStage.range, { start:{ season:1, episode:201 }, end:{ season:1, episode:260 } })
    assert.equal(adoptedDoc.entries.find(entry => entry.kind === 'endpoint').body, '第 300 集找回父亲并烧掉欠条。')
    await page.locator('[data-stage-card]').filter({ hasText:'候选：寻找父亲' }).waitFor()
    await page.locator('[data-str-candidate]').filter({ hasText:'已采用' }).waitFor()
    await shot(page, 'structure-candidate-adopted')

    await page.locator('#str-prompt').fill('格式坏一点，也要留原文。')
    await page.locator('#str-generate').click()
    await page.getByText('返回格式无法核对，原文已保留；可以手动整理到上面的阶段里，不会自动重试或另收费。').waitFor()
    const badCandidate = page.locator('[data-str-candidate]').first()
    await badCandidate.locator('pre').filter({ hasText:'这不是阶段 JSON' }).waitFor()
    assert.equal(await badCandidate.locator('[data-str-adopt]').count(), 0)
    assert.equal(calls.length, 2)
    assert.equal((await readShelf({ action:'read', target:mapTarget })).revision.number, 2)
    await shot(page, 'structure-candidate-bad')

    await page.locator('.map-tab[data-map-tab="premise"]').click()
    await page.locator('#map-prompt').fill('试写故事前提。')
    const lastStage = agent.room({ project:project.id, season:1, part:'map' }).turns.at(-1)
    assert.equal(lastStage.kind, 'structure')
    const [premiseRequest] = await Promise.all([
      page.waitForRequest('**/api/write'),
      page.locator('#map-generate').click(),
    ])
    assert.equal(premiseRequest.postDataJSON().after, lastStage.operation)
    await page.locator('[data-map-edit]').click()
    await page.locator('#map-core').fill('作者修改：妹妹凭车票找到父亲。')
    assert.equal(await page.locator('#save').isDisabled(), true)
    await page.locator('#map-core').press('Control+s')
    assert.equal((await readShelf({ action:'read', target:mapTarget })).revision.number, 2)
    const [accepted] = await Promise.all([
      page.waitForResponse('**/api/accept'),
      page.locator('[data-map-save-candidate]').click(),
    ])
    assert.equal(accepted.ok(), true)
    const intent = accepted.request().postDataJSON()
    assert.equal(intent.direction, 0)
    assert.equal(intent.edits.core, '作者修改：妹妹凭车票找到父亲。')
    assert.equal(Object.hasOwn(intent, 'text'), false)
    const premise = await readShelf({ action:'read', target:mapTarget })
    assert.equal(premise.revision.number, 3)
    assert.equal(premise.receipt.operation, intent.operation)
    const planned = parseMap(premise.text, project.id)
    assert.deepEqual(planned.entries.filter(entry => entry.kind !== 'core'), adoptedDoc.entries)
    assert.equal(calls.length, 3)
    console.log('Journey verified: hand arrange uneven stages, 199/200/201 lookup, endpoint edit keeps boundaries, candidate adopt only selected and bad format keeps raw with no extra call')
  } finally {
    await host.close()
    journal.close()
    ledger.close()
  }
}
