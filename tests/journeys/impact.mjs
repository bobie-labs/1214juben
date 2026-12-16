import assert from 'node:assert/strict'
import {
  entryMeaning, parseMap, serializeMap,
} from '../../apps/desktop/ui/board/story-map-core.mjs'
import { entryRef } from '../../apps/desktop/ui/board/impact-core.mjs'

function entry(project, id, layer, kind, overrides = {}) {
  return {
    id, project, layer, kind, body:JSON.stringify({ name:id }),
    parent:null, status:'planned', source:{ kind:'author' }, revision:1, dependencies:[],
    ...overrides,
  }
}

export async function impactJourney(page, shelf, shot) {
  const click = name => page.getByRole('button', { name, exact:true }).click()
  const readShelf = async request => {
    const { ok, value } = await shelf(request)
    assert.ok(ok, JSON.stringify(value))
    return value
  }
  const saveShelf = async (target, text, references) => {
    const before = await readShelf({ action:'read', target })
    return readShelf({
      action:'save', target, operation:crypto.randomUUID(), base:before.revision, text,
      ...(references ? { references } : {}),
    })
  }
  const waitFor = async (fn, what) => {
    for (let attempt = 0; attempt < 60; attempt++) {
      const value = await fn()
      if (value) return value
      await page.waitForTimeout(100)
    }
    throw new Error('等待超时：' + what)
  }
  const waitRevision = async (target, revision) => {
    await page.getByText('已保存 · 第 ' + revision + ' 版', { exact:true }).waitFor()
    return await waitFor(async () => {
      const pageValue = await readShelf({ action:'read', target })
      return pageValue.revision?.number === revision ? pageValue : null
    }, '第 ' + revision + ' 版')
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
    await page.goto(new URL(page.url()).origin)
    await click('新建作品')
    await page.getByLabel('作品名称').fill('改纲影响')
    await page.getByLabel('中国', { exact:true }).check()
    await click('开始创作')
    await page.getByLabel('说说你的想法').waitFor()
    const project = await waitFor(async () => {
      const found = (await readShelf({ action:'list' })).find(item => item.title === '改纲影响')
      return found ?? null
    }, '作品出现')
    const p = project.id
    const stage = entry(p, 'stage-1', 'structure', 'stage', {
      body:JSON.stringify({ name:'失去住处', goal:'先找到住处' }),
      range:{ start:{ season:1, episode:1 }, end:{ season:1, episode:12 } },
    })
    const arc = entry(p, 'arc-1', 'arc', 'arc', {
      parent:stage.id, body:JSON.stringify({ name:'债务上门', goal:'撑过月底催债' }),
    })
    const ep6 = entry(p, 'ep-6', 'episode', 'episode', {
      parent:arc.id, position:{ season:1, episode:6 },
      body:JSON.stringify({ name:'烧欠条', from:'债务上门', action:'第 6 集烧欠条。', result:'债主失去凭据。', defer:'', constraint:'' }),
    })
    const ep7 = entry(p, 'ep-7', 'episode', 'episode', {
      parent:arc.id, position:{ season:1, episode:7 },
      body:JSON.stringify({ from:'第 6 集烧欠条的结果。', action:'第 7 集债主上门。', result:'债主翻不出凭据。', defer:'', constraint:'' }),
      dependencies:[entryRef(p, 1, ep6)],
    })
    const beat7 = entry(p, 'beat-7-1', 'beat', 'beat', {
      parent:ep7.id,
      body:JSON.stringify({ content:'第 7 集场次：债主翻账本。', audience:'看见债主心虚。', known:'债主知道欠条没了。', choice:'先保住住处。' }),
    })
    const ep5 = entry(p, 'ep-5', 'episode', 'episode', {
      parent:arc.id, position:{ season:1, episode:5 },
      body:JSON.stringify({ from:'开场。', action:'第 5 集旁支。', result:'铺人物。', defer:'', constraint:'' }),
    })
    const premise = entry(p, 'premise-core', 'premise', 'core', { body:'欠条决定一家人的住处。' })
    const doc = parseMap(JSON.stringify({
      format:1, project:p, entries:[premise, stage, arc, ep6, ep7, beat7, ep5],
    }), p)
    const mapTarget = { project:p, document:'map' }
    await saveShelf(mapTarget, serializeMap(doc, p))
    const manuscriptTarget = { project:p, season:1, episode:7 }
    const firstManuscript = await saveShelf(manuscriptTarget, '第 7 集旧稿：债主拿不出欠条。', [
      entryRef(p, 1, ep7), entryRef(p, 1, ep6),
    ])
    assert.equal(firstManuscript.revision.number, 1)
    assert.equal(firstManuscript.receipt.references.length, 2)
    assert.equal(firstManuscript.receipt.references[1].revision.number, 1)

    await page.reload()
    await page.locator('.cover').filter({ hasText:'改纲影响' }).click()
    await page.locator('button[data-move="map"], button[data-doc="map"]').first().click()
    await page.locator('.map-tab[data-map-tab="impact"]').click()
    await page.locator('#impact-summary').getByText(/实质改动 0 项/).waitFor()
    await page.locator('[data-impact-clean="1"]').waitFor()
    assert.match(await page.locator('#impact-report').innerText(), /没有待处理的依据版本差异/)
    await shot(page, 'impact-clean')

    // 改第 6 集结果：第 7 集、场次和引用它的正式稿都应出现
    await page.locator('.map-tab[data-map-tab="plan"]').click()
    await page.locator('#plan-start').fill('6')
    await page.locator('#plan-end').fill('6')
    await page.locator('#plan-show').click()
    const ep6Box = page.locator('[data-plan-episode="6"]')
    await ep6Box.waitFor()
    await ep6Box.locator('[data-plan-field="result"][data-plan-ep="6"]').fill('第 8 集才失去凭据。')
    await page.locator('.map-tab[data-map-tab="impact"]').click()
    await page.locator('#impact-summary').getByText(/实质改动 1 项/).waitFor()
    const reportText = await page.locator('#impact-report').innerText()
    assert.match(reportText, /第 7 集集纲/)
    assert.match(reportText, /第 7 集场次/)
    assert.match(reportText, /第 1 季第 7 集正式稿/)
    assert.match(reportText, /引用第 1 次修订/)
    assert.doesNotMatch(reportText, /第 5 集集纲/)
    await shot(page, 'impact-report')

    // 取消改纲（不保存直接重开）：影响归零，原稿完全不变
    await page.reload()
    await page.locator('.cover').filter({ hasText:'改纲影响' }).click()
    await page.locator('button[data-move="map"], button[data-doc="map"]').first().click()
    await page.locator('.map-tab[data-map-tab="impact"]').click()
    await page.locator('[data-impact-clean="1"]').waitFor()
    assert.equal((await readShelf({ action:'read', target:mapTarget })).revision.number, 1)

    // 再次改纲，作者确认改用新依据：正式稿新修订保存引用与历史，旧版出处不变
    await page.locator('.map-tab[data-map-tab="plan"]').click()
    await page.locator('#plan-start').fill('6')
    await page.locator('#plan-end').fill('6')
    await page.locator('#plan-show').click()
    await page.locator('[data-plan-episode="6"] [data-plan-field="result"][data-plan-ep="6"]').fill('债主当场撕掉欠条。')
    await page.locator('.map-tab[data-map-tab="impact"]').click()
    await page.locator('#impact-summary').getByText(/实质改动 1 项/).waitFor()
    await page.locator('[data-impact-manuscript][data-impact-choice="updated"]').first().click()
    await page.getByText('已改用新依据并记入版本记录，新版本保留旧稿出处。', { exact:true }).waitFor()
    const history = await waitFor(async () => {
      const items = await readShelf({ action:'history', target:manuscriptTarget })
      return items.length === 2 ? items : null
    }, '正式稿新修订')
    const second = history[1]
    const updatedRef = second.references.find(ref => ref.target.entry === ep6.id)
    assert.ok(updatedRef)
    assert.equal(updatedRef.revision.number, 2)
    assert.equal(updatedRef.revision.history.at(-1).choice, 'updated')
    assert.equal(history[0].references.find(ref => ref.target.entry === ep6.id).revision.history, undefined,
      '旧版历史出处不变')
    const latestManuscript = await readShelf({ action:'read', target:manuscriptTarget })
    assert.equal(latestManuscript.text, '第 7 集旧稿：债主拿不出欠条。')
    assert.equal(latestManuscript.revision.number, 2)
    assert.equal(latestManuscript.receipt.references.find(ref => ref.target.entry === ep6.id).revision.number, 2)

    // 作者对地图引用的旧依据也改用新依据，并手写补一条明确引用
    await page.locator('[data-impact-entry-decision][data-impact-choice="updated"]').first().click()
    await selectByText('#impact-source', '第 1 季第 7 集集纲')
    await selectByText('#impact-target', '第 1 季第 5 集集纲')
    await page.locator('#impact-add-ref').click()
    await page.locator('[data-impact-deps]').getByText(/第 1 季第 5 集集纲/).waitFor()
    await page.locator('#save').click()
    const savedMap2 = await waitRevision(mapTarget, 2)
    const savedDoc2 = parseMap(savedMap2.text, p)
    const ep7Now = savedDoc2.entries.find(one => one.id === ep7.id)
    const ep6Now = savedDoc2.entries.find(one => one.id === ep6.id)
    assert.equal(ep7Now.dependencies.some(dep => dep.target.entry === ep5.id), true)
    assert.equal(ep7Now.dependencies.find(dep => dep.target.entry === ep6.id).revision.number, ep6Now.revision)
    assert.equal(ep7Now.dependencies.find(dep => dep.target.entry === ep6.id).revision.meaning, entryMeaning(ep6Now))

    // 恢复旧版前先给出影响提示
    await page.getByRole('button', { name:'历史版本', exact:true }).click()
    await page.locator('dialog[open] select[name="version"]').evaluate(node => {
      const option = [...node.options].find(item => item.textContent.includes('第 1 版'))
      node.value = option.value
      node.dispatchEvent(new Event('change', { bubbles:true }))
    })
    await page.locator('[data-restore-impact]').getByText(/恢复这一版会影响/).waitFor()
    await page.locator('dialog[open]').evaluate(node => node.close())

    // 再删去手写的引用并保存
    await page.locator('.map-tab[data-map-tab="impact"]').click()
    await selectByText('#impact-source', '第 1 季第 7 集集纲')
    const ep5Row = page.locator('[data-impact-deps] li').filter({ hasText:'第 1 季第 5 集集纲' })
    await ep5Row.getByRole('button', { name:'删去引用', exact:true }).click()
    await page.locator('#save').click()
    const savedMap3 = await waitRevision(mapTarget, 3)
    const ep7Final = parseMap(savedMap3.text, p).entries.find(one => one.id === ep7.id)
    assert.equal(ep7Final.dependencies.some(dep => dep.target.entry === ep5.id), false)
    assert.equal(ep7Final.dependencies.some(dep => dep.target.entry === ep6.id), true)
    console.log('Journey verified: impact clean/edit/cancel, manuscript decision version history, map entry decision and manual reference add/remove, restore impact hint')
  } finally {}
}