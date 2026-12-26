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
import { parseMap, serializeMap } from '../../apps/desktop/planning/story-map-core.mjs'
import { parseArcBody } from '../../apps/desktop/planning/arc-core.mjs'
import { episodeEntryAt, episodeFields, setEpisodePlan } from '../../apps/desktop/planning/episode-plan-core.mjs'

export async function arcJourney(page, shelf, shot, deviceDir) {
  const journal = openJournal(':memory:')
  const ledger = openLedger(':memory:')
  const owner = deviceIdentity(deviceDir)
  const calls = []
  const reply = async (input, output) => {
    calls.push(input.messages)
    if (calls.length === 1) {
      const system = input.messages[0].content
      assert.match(system, /只使用提供的作品前提、指定终点、选中阶段/)
      assert.match(system, /不要为其他阶段生成篇章全文/)
      assert.match(system, /独立回报或关系变化/)
      assert.match(system, /不强迫每篇以胜果变麻烦收尾/)
      assert.match(system, /当前揭露的部分/)
      assert.match(system, /留待后续的答案/)
      assert.match(system, /只输出一个 JSON 对象/)
      const user = JSON.parse(input.messages[1].content.split('\n').slice(1).join('\n'))
      assert.equal(user['作者补充'], '只展开寻找父亲，不要动失去住处。')
      assert.equal(user['选中阶段'].name, '寻找父亲')
      assert.equal(user['选中阶段'].goal, '查清父亲下落。')
      assert.deepEqual(user['阶段内已有篇章'], [])
      const wire = JSON.stringify(user)
      assert.equal(JSON.stringify(user['选中阶段']).includes('失去住处'), false)
      assert.equal(wire.includes('今晚有住处'), false)
      assert.equal(wire.includes('先解决今晚住哪'), false)
      assert.equal(wire.includes('平静吃完一顿饭'), false)
      assert.equal(wire.includes('先保住今晚住处'), false)
      output(JSON.stringify({ arcs:[
        { name:'候选：查父亲', start:{ season:1, episode:26 }, end:{ season:1, episode:30 },
          goal:'先拿到父亲留下的线索。', result:'找到一张旧车票。', cost:'暴露了姐妹的行踪。',
          reveal:'父亲曾在站台出现。', later:'父亲为什么离开。', emotion:'紧张里带一点盼望。' },
        { name:'候选：站台', start:{ season:1, episode:31 }, end:{ season:1, episode:40 },
          goal:'追上带走车票的人。', result:'赶到下一站。' },
      ] }))
    } else if (calls.length === 2) {
      const user = JSON.parse(input.messages[1].content.split('\n').slice(1).join('\n'))
      assert.equal(user['作者补充'], '格式坏一点，也要留原文。')
      assert.equal(user['选中阶段'].name, '寻找父亲')
      output('这不是篇章 JSON')
      return { status:'written', usage:{ input:47, output:9 }, reported:'fixture' }
    } else if (calls.length === 3 || calls.length === 4) {
      output(JSON.stringify({ episodes:[11, 12, 13].map(episode => ({
        episode, action:'候选第 ' + episode + ' 集拿着欠条去找人',
      })) }))
    } else {
      throw new Error('不应追加第 ' + calls.length + ' 次调用')
    }
    return { status:'written', usage:{ input:43 + calls.length, output:12 }, reported:'fixture' }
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
  const waitRevision = async (target, revision) => {
    await page.getByText('已保存 · 第 ' + revision + ' 版', { exact:true }).waitFor()
    for (let attempt = 0; attempt < 50; attempt++) {
      const pageValue = await readShelf({ action:'read', target })
      if (pageValue.revision?.number === revision) return pageValue
      await page.waitForTimeout(100)
    }
    throw new Error('等待故事地图第 ' + revision + ' 版超时')
  }
  const selectByText = async (selector, text) => {
    const value = await page.locator(selector).evaluate((node, needle) => {
      const option = [...node.options].find(item => item.textContent.includes(needle))
      return option?.value ?? ''
    }, text)
    assert.ok(value, '找不到选项：' + text)
    await page.locator(selector).selectOption(value)
  }
  try {
    await page.goto(host.origin)
    await click('新建作品')
    await page.getByLabel('作品名称').fill('篇章结构')
    await page.getByLabel('中国', { exact:true }).check()
    await click('开始创作')
    await page.getByLabel('说说你的想法').waitFor()
    await page.locator('button[data-move="map"]').click()
    await page.locator('.map-tab[data-map-tab="structure"]').click()
    await page.locator('#str-add-stage').waitFor()

    await page.locator('#str-endpoint-text').fill('第 40 集找到父亲并烧掉欠条。')
    await page.locator('[data-str-endpoint-pos="season"]').fill('1')
    await page.locator('[data-str-endpoint-pos="episode"]').fill('40')
    await page.locator('#str-add-stage').click()
    let card = page.locator('[data-stage-card]').first()
    await card.locator('[data-str-field="end-episode"]').fill('25')
    await card.locator('[data-str-field="name"]').fill('失去住处')
    await card.locator('[data-str-field="goal"]').fill('先保住今晚住处。')
    await card.locator('[data-str-field="completion"]').fill('拿到新租约。')
    await page.locator('#str-add-stage').click()
    card = page.locator('[data-stage-card]').first()
    await card.locator('[data-str-field="start-episode"]').fill('26')
    await card.locator('[data-str-field="end-episode"]').fill('40')
    await card.locator('[data-str-field="name"]').fill('寻找父亲')
    await card.locator('[data-str-field="goal"]').fill('查清父亲下落。')
    await card.locator('[data-str-field="completion"]').fill('找到父亲。')
    await page.locator('#save').click()
    const project = (await (async () => {
      for (let attempt = 0; attempt < 50; attempt++) {
        const found = (await readShelf({ action:'list' })).find(item => item.title === '篇章结构')
        if (found) return found
        await page.waitForTimeout(100)
      }
      throw new Error('作品未出现在作品库')
    })())
    const mapTarget = { project:project.id, document:'map' }
    await waitRevision(mapTarget, 1)

    await page.locator('.map-tab[data-map-tab="arc"]').click()
    await page.locator('#arc-add').waitFor()
    await shot(page, 'arc-empty')
    await page.locator('#arc-notices').getByText(/留空：所属阶段「失去住处」第 1 季第 1 集至第 1 季第 25 集还没有篇章安排/).waitFor()

    await page.locator('#arc-add').click()
    card = page.locator('[data-arc-card]').last()
    await card.locator('[data-arc-field="start-season"]').fill('1')
    await card.locator('[data-arc-field="start-episode"]').fill('1')
    await card.locator('[data-arc-field="end-season"]').fill('1')
    await card.locator('[data-arc-field="end-episode"]').fill('10')
    await card.locator('[data-arc-field="name"]').fill('今晚有住处')
    await card.locator('[data-arc-field="goal"]').fill('先解决今晚住哪。')
    await card.locator('[data-arc-field="turn"]').fill('房东拿出欠条。')
    await card.locator('[data-arc-field="result"]').fill('拿到能过夜的钥匙。')
    await card.locator('[data-arc-field="cost"]').fill('欠条转到姐妹名下。')
    await card.locator('[data-arc-field="promise"]').fill('欠条会兑现。')
    await card.locator('[data-arc-field="reveal"]').fill('房东只是经手人。')
    await card.locator('[data-arc-field="later"]').fill('父亲把欠条交给谁。')
    await card.locator('[data-arc-field="impact"]').fill('债务落到妹妹身上。')
    await card.locator('[data-arc-field="character"]').fill('妹妹从躲事转为交底。')
    await card.locator('[data-arc-field="emotion"]').fill('紧张里带一点解脱。')

    await page.locator('#arc-add').click()
    card = page.locator('[data-arc-card]').last()
    await card.locator('[data-arc-field="start-season"]').fill('1')
    await card.locator('[data-arc-field="start-episode"]').fill('11')
    await card.locator('[data-arc-field="end-season"]').fill('1')
    await card.locator('[data-arc-field="end-episode"]').fill('15')
    await card.locator('[data-arc-field="name"]').fill('债务上门')
    await card.locator('[data-arc-field="goal"]').fill('撑过月底的催债。')
    await card.locator('[data-arc-field="result"]').fill('暂时保住钥匙。')
    await card.locator('[data-arc-field="cost"]').fill('妹妹答应替人跑腿。')
    await card.locator('[data-arc-field="character"]').fill('姐姐不再替妹妹挡在前面。')

    await page.locator('#arc-add').click()
    card = page.locator('[data-arc-card]').last()
    await card.locator('[data-arc-field="start-season"]').fill('1')
    await card.locator('[data-arc-field="start-episode"]').fill('16')
    await card.locator('[data-arc-field="end-season"]').fill('1')
    await card.locator('[data-arc-field="end-episode"]').fill('25')
    await card.locator('[data-arc-field="name"]').fill('告别篇')
    await card.locator('[data-arc-field="emotion"]').fill('平静吃完一顿饭，深化离别。')
    await page.locator('#arc-notices').getByText('篇章覆盖连续，承接清楚。').waitFor()

    await page.locator('#arc-lookup-episode').fill('12')
    const lookup12 = page.locator('#arc-lookup-result')
    await lookup12.getByText('所属阶段：失去住处').waitFor()
    await lookup12.getByText(/债务上门/).first().waitFor()
    assert.match(await lookup12.innerText(), /撑过月底的催债。/)
    assert.match(await lookup12.innerText(), /尚未指定主要归属|还没有由作者指定主要归属/)
    await page.locator('#arc-lookup-episode').fill('20')
    const lookup20 = page.locator('#arc-lookup-result')
    await lookup20.getByText(/告别篇/).first().waitFor()
    assert.match(await lookup20.innerText(), /平静吃完一顿饭，深化离别。/)
    assert.doesNotMatch(await lookup20.innerText(), /局部目标或难题/)
    await page.locator('#arc-lookup-episode').fill('5')
    assert.match(await page.locator('#arc-lookup-result').innerText(), /今晚有住处/)
    assert.match(await page.locator('#arc-lookup-result').innerText(), /父亲把欠条交给谁。/)

    await page.locator('[data-arc-lens="emotion"]').click()
    const lensBox = page.locator('#arc-lens-result')
    await lensBox.getByText(/平静吃完一顿饭，深化离别。/).waitFor()
    assert.doesNotMatch(await lensBox.innerText(), /撑过月底的催债/)
    await page.locator('[data-arc-lens="character"]').click()
    await lensBox.getByText(/妹妹从躲事转为交底。/).waitFor()
    assert.doesNotMatch(await lensBox.innerText(), /撑过月底的催债/)
    await page.locator('[data-arc-lens="plot"]').click()
    assert.match(await lensBox.innerText(), /当前揭露的部分/)
    assert.match(await lensBox.innerText(), /留待后续的答案/)
    assert.equal(calls.length, 0)

    let homeCard = page.locator('[data-arc-card]').filter({ hasText:'今晚有住处' }).first()
    await homeCard.locator('[data-arc-split="episode"]').fill('4')
    await homeCard.locator('[data-arc-split-btn]').click()
    await page.locator('[data-arc-card]').filter({ hasText:'今晚有住处' }).nth(1).waitFor()
    assert.equal(await page.locator('[data-arc-card]').count(), 4)
    assert.match(await page.locator('#arc-notices').innerText(), /篇章覆盖连续，承接清楚。/)
    homeCard = page.locator('[data-arc-card]').filter({ hasText:'今晚有住处' }).first()
    await homeCard.locator('[data-arc-merge-btn]').click()
    await page.waitForFunction(() => document.querySelectorAll('[data-arc-card]').length === 3)
    homeCard = page.locator('[data-arc-card]').filter({ hasText:'今晚有住处' }).first()
    assert.equal(await homeCard.locator('[data-arc-field="end-episode"]').inputValue(), '10')
    assert.match(await page.locator('#arc-notices').innerText(), /篇章覆盖连续，承接清楚。/)
    await shot(page, 'arc-manual')

    await page.locator('#save').click()
    const manualSaved = await waitRevision(mapTarget, 2)
    const manualDoc = parseMap(manualSaved.text, project.id)
    const stageEntriesNow = manualDoc.entries.filter(entry => entry.kind === 'stage')
    const stage1 = stageEntriesNow.find(entry => JSON.parse(entry.body).name === '失去住处')
    const stage2 = stageEntriesNow.find(entry => JSON.parse(entry.body).name === '寻找父亲')
    const manualArcs = manualDoc.entries.filter(entry => entry.layer === 'arc' && entry.parent === stage1.id)
    assert.equal(manualArcs.length, 3)
    assert.deepEqual(manualArcs.map(entry => parseArcBody(entry.body).name), ['今晚有住处', '债务上门', '告别篇'])
    assert.equal(parseArcBody(manualArcs[0].body).reveal, '房东只是经手人。')
    assert.equal(parseArcBody(manualArcs[0].body).later, '父亲把欠条交给谁。')
    assert.equal(parseArcBody(manualArcs[2].body).goal, '')
    assert.match(parseArcBody(manualArcs[2].body).emotion, /平静吃完一顿饭/)
    const manualArcsSnapshot = manualArcs.map(entry => ({ id:entry.id, revision:entry.revision, body:entry.body, range:entry.range }))
    const stageSnapshots = stageEntriesNow.map(entry => ({ id:entry.id, revision:entry.revision, body:entry.body }))

    await page.reload()
    await page.locator('.cover').filter({ hasText:'篇章结构' }).click()
    const mapEntry = page.locator('button[data-move="map"], button[data-doc="map"]')
    await mapEntry.first().click()
    await page.locator('.map-tab[data-map-tab="arc"]').click()
    await page.locator('#arc-add').waitFor()
    await page.locator('#arc-lookup-episode').fill('12')
    await page.locator('#arc-lookup-result').getByText(/债务上门/).first().waitFor()
    await page.locator('#arc-lookup-episode').fill('20')
    await page.locator('#arc-lookup-result').getByText(/告别篇/).first().waitFor()

    await page.locator('.map-tab[data-map-tab="plan"]').click()
    await page.locator('#plan-start').waitFor()
    await page.locator('#plan-start').fill('12')
    await page.locator('#plan-end').fill('12')
    await page.locator('#plan-show').click()
    const ep12Box = page.locator('[data-plan-episode="12"]')
    await ep12Box.waitFor()
    await ep12Box.locator('[data-plan-field="action"][data-plan-ep="12"]').fill('第 12 集被催债，拿欠条周旋。')
    await ep12Box.locator('[data-plan-field="result"][data-plan-ep="12"]').fill('暂时保住钥匙。')
    await page.locator('#save').click()
    const planSaved = await waitRevision(mapTarget, 3)
    const planDoc = parseMap(planSaved.text, project.id)
    const episodeBefore = episodeEntryAt(planDoc, 1, 12)
    assert.ok(episodeBefore)
    assert.equal(episodeBefore.parent, null)
    const episodeBeforeSnapshot = { ...episodeBefore }

    await page.locator('.map-tab[data-map-tab="arc"]').click()
    await page.locator('#arc-add').waitFor()
    await selectByText('#arc-stage-select', '失去住处')
    await page.locator('#arc-lookup-episode').fill('12')
    await page.locator('#arc-lookup-result').getByText(/还没有由作者指定主要归属/).waitFor()
    await selectByText('#arc-attach-select', '债务上门')
    await page.locator('#arc-attach-save').click()
    await page.locator('#arc-lookup-result').getByText('主要归属', { exact:true }).waitFor()
    await page.locator('#save').click()
    const attachedSaved = await waitRevision(mapTarget, 4)
    const attachedDoc = parseMap(attachedSaved.text, project.id)
    const attachedEpisode = episodeEntryAt(attachedDoc, 1, 12)
    const debtArc = attachedDoc.entries.find(entry => entry.layer === 'arc' && parseArcBody(entry.body).name === '债务上门')
    assert.equal(attachedEpisode.id, episodeBeforeSnapshot.id)
    assert.equal(attachedEpisode.body, episodeBeforeSnapshot.body)
    assert.deepEqual(attachedEpisode.position, episodeBeforeSnapshot.position)
    assert.equal(attachedEpisode.parent, debtArc.id)
    assert.equal(attachedEpisode.revision, episodeBeforeSnapshot.revision + 1)
    await page.locator('#arc-list-body').getByText(/第 12 集集纲/).waitFor()

    await page.locator('[data-arc-detach="1:12"]').click()
    await page.locator('#save').click()
    const detachedSaved = await waitRevision(mapTarget, 5)
    const detachedDoc = parseMap(detachedSaved.text, project.id)
    const detachedEpisode = episodeEntryAt(detachedDoc, 1, 12)
    assert.equal(detachedEpisode.id, episodeBeforeSnapshot.id)
    assert.equal(detachedEpisode.body, episodeBeforeSnapshot.body)
    assert.deepEqual(detachedEpisode.position, episodeBeforeSnapshot.position)
    assert.equal(detachedEpisode.parent, null)
    assert.equal(detachedEpisode.revision, episodeBeforeSnapshot.revision + 2)
    assert.deepEqual(detachedDoc.entries.filter(entry => entry.layer === 'arc' && entry.parent === stage1.id)
      .map(entry => entry.id), manualArcsSnapshot.map(item => item.id))
    await page.locator('#arc-lookup-result').getByText(/还没有由作者指定主要归属/).waitFor()

    await selectByText('#arc-stage-select', '寻找父亲')
    await page.locator('#arc-prompt').fill('只展开寻找父亲，不要动失去住处。')
    await page.locator('#arc-generate').click()
    const candidate = page.locator('[data-arc-candidate]').first()
    await candidate.getByText('候选：查父亲').waitFor()
    assert.equal(calls.length, 1)
    const picks = candidate.locator('[data-arc-pick]')
    assert.equal(await picks.count(), 2)
    await picks.nth(1).uncheck()
    await candidate.locator('[data-arc-adopt]').click()
    await page.locator('#arc-stage-select').waitFor()
    await page.locator('[data-arc-card]').filter({ hasText:'候选：查父亲' }).waitFor()
    assert.equal(calls.length, 1)
    const candidateSaved = await waitRevision(mapTarget, 6)
    const candidateDoc = parseMap(candidateSaved.text, project.id)
    const stage2Arcs = candidateDoc.entries.filter(entry => entry.layer === 'arc' && entry.parent === stage2.id)
    assert.equal(stage2Arcs.length, 1)
    assert.equal(parseArcBody(stage2Arcs[0].body).name, '候选：查父亲')
    assert.equal(stage2Arcs[0].source.kind, 'ai')
    assert.match(stage2Arcs[0].source.operation, /^[0-9a-f-]{36}$/)
    assert.deepEqual(parseArcBody(stage2Arcs[0].body).goal, '先拿到父亲留下的线索。')
    for (const snapshot of manualArcsSnapshot) {
      const kept = candidateDoc.entries.find(entry => entry.id === snapshot.id)
      assert.equal(kept.body, snapshot.body)
      assert.equal(kept.revision, snapshot.revision)
      assert.deepEqual(kept.range, snapshot.range)
    }
    for (const snapshot of stageSnapshots) {
      const kept = candidateDoc.entries.find(entry => entry.id === snapshot.id)
      assert.equal(kept.body, snapshot.body)
      assert.equal(kept.revision, snapshot.revision)
    }
    await page.locator('[data-arc-candidate]').filter({ hasText:'已采用' }).waitFor()
    await shot(page, 'arc-candidate-adopted')

    await page.locator('#arc-prompt').fill('格式坏一点，也要留原文。')
    await page.locator('#arc-generate').click()
    await page.getByText('返回格式无法核对，原文已保留；可以手动整理到上面的篇章里，不会自动重试或另收费。').waitFor()
    const badCandidate = page.locator('[data-arc-candidate]').first()
    await badCandidate.locator('pre').filter({ hasText:'这不是篇章 JSON' }).waitFor()
    assert.equal(await badCandidate.locator('[data-arc-adopt]').count(), 0)
    assert.equal(calls.length, 2)
    assert.equal((await readShelf({ action:'read', target:mapTarget })).revision.number, 6)
    await shot(page, 'arc-candidate-bad')

    await page.locator('.map-tab[data-map-tab="plan"]').click()
    await page.locator('#plan-start').fill('11')
    await page.locator('#plan-end').fill('13')
    await page.locator('#plan-show').click()
    await page.locator('#plan-prompt').fill('只准备第十一到十三集。')
    await page.locator('#plan-generate').click()
    const planCandidate = page.locator('[data-plan-candidate]').filter({ hasText:'只准备第十一到十三集。' })
    const adoptPlan = planCandidate.locator('[data-plan-adopt-turn]')
    await adoptPlan.waitFor()
    await planCandidate.locator('[data-plan-pick-ep="12"]').uncheck()
    let release
    const held = new Promise(resolve => { release = resolve })
    const holdAdoption = async route => {
      await held
      await route.continue()
    }
    await page.route('**/api/accept', holdAdoption)
    let response
    try {
      await Promise.all([page.waitForRequest('**/api/accept'), adoptPlan.click()])
      assert.equal(await page.locator('#story-map-root').evaluate(node => node.inert), true)
      assert.equal(await page.locator('#save').isDisabled(), true)
      assert.equal(await page.locator('[data-move="versions"]').isDisabled(), true)
      response = page.waitForResponse('**/api/accept')
    } finally {
      release()
    }
    const accepted = await response
    await page.unroute('**/api/accept', holdAdoption)
    assert.equal(accepted.ok(), true)
    const intent = accepted.request().postDataJSON()
    assert.deepEqual(Object.keys(intent).sort(), ['operation', 'part', 'project', 'season', 'selected'])
    assert.deepEqual(intent.selected, [11, 13])
    const planAdopted = await waitRevision(mapTarget, 7)
    const adoptedDoc = parseMap(planAdopted.text, project.id)
    assert.deepEqual(episodeEntryAt(adoptedDoc, 1, 12), episodeEntryAt(detachedDoc, 1, 12))
    for (const episode of [11, 13]) {
      assert.equal(episodeFields(episodeEntryAt(adoptedDoc, 1, episode)).action, '候选第 ' + episode + ' 集拿着欠条去找人')
    }

    await page.locator('#plan-prompt').fill('再构思一版，作者同时改稿。')
    await page.locator('#plan-generate').click()
    const stale = page.locator('[data-plan-candidate]').filter({ hasText:'再构思一版，作者同时改稿。' })
    const adoptStale = stale.locator('[data-plan-adopt-turn]')
    await adoptStale.waitFor()
    const authorDoc = setEpisodePlan(adoptedDoc, { season:1, episode:12,
      fields:{ action:'作者在别处重新安排第十二集。' } })
    const authorText = serializeMap(authorDoc, project.id)
    await readShelf({ action:'save', target:mapTarget, operation:randomUUID(), base:planAdopted.revision, text:authorText })
    const failMapRead = async route => {
      const command = route.request().postDataJSON()
      if (command.action === 'read' && command.target?.document === 'map') {
        await route.fulfill({ status:409, json:{ code:'offline', message:'本机作品库暂时无法读取。' } })
      } else await route.continue()
    }
    await page.route('**/api/shelf', failMapRead)
    try {
      await adoptStale.click()
      const problem = page.locator('#plan-problem')
      await problem.filter({ hasText:/故事地图已有更新.*刷新最新地图失败.*本机作品库暂时无法读取/ }).waitFor()
      await stale.waitFor()
      const latest = await readShelf({ action:'read', target:mapTarget })
      assert.equal(latest.revision.number, 8)
      assert.equal(latest.text, authorText)
      assert.equal(calls.length, 4)
    } finally {
      await page.unroute('**/api/shelf', failMapRead)
    }
    console.log('Journey verified: arcs hand arrange/split/merge/lookup/lenses, episode attach/detach keeps manuscript identity, selected-stage candidate isolated, adopt keeps handwritten, bad format raw with no extra call')
  } finally {
    await host.close()
    journal.close()
    ledger.close()
  }
}
