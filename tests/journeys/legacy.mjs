import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

export async function legacyJourney(page, shelf, shot, origin) {
  const call = async request => {
    const result = await shelf(request)
    assert.ok(result.ok, JSON.stringify(result.value))
    return result.value
  }
  const read = target => call({ action:'read', target })
  const save = async (target, text) => {
    const before = await read(target)
    const saved = await call({
      action:'save', target, operation:randomUUID(), base:before.revision, text, dependencies:[],
    })
    assert.equal(saved.revision.number, before.revision.number + 1)
    return saved
  }
  const waitFor = async (probe, message) => {
    let last
    for (let index = 0; index < 80; index++) {
      last = await probe()
      if (last) return last
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    throw new Error(message)
  }
  const selectText = async (text) => {
    await page.locator('[data-legacy-text]').evaluate((node, needle) => {
      const start = node.value.indexOf(needle)
      if (start < 0) throw new Error('原文中找不到要选的段落')
      node.focus()
      node.setSelectionRange(start, start + needle.length)
      node.dispatchEvent(new Event('select', { bubbles:true }))
    }, text)
  }
  const selectOptionByText = async (selector, text) => {
    const value = await page.locator(selector).evaluate((node, needle) => {
      const option = [...node.options].find(item => item.textContent.includes(needle))
      return option?.value ?? ''
    }, text)
    assert.ok(value, '找不到选项：' + text)
    await page.locator(selector).selectOption(value)
  }
  const mapTarget = project => ({ project, document:'map' })
  const mapText = async project => (await read(mapTarget(project))).text
  // 让同一轮响应的事件处理与界面更新先跑完，再断言旧响应没有留下可采用结果。
  const settle = () => page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)))

  const title = '旧稿欠条'
  const first = '第一段：第 1 集交出欠条。'
  const second = '第二段：第 3 集债主上门。'
  const third = '第三段：第 4 集翻开账本。'
  const fourth = '第四段：第 5 集写下新欠条。'
  const seasonOneOutline = [first, second, third, fourth].join('\n')
  const seasonTwoOutline = '第二季旧纲：新账房起风。'
  const shortIdea = '一个靠欠条找回家人的短构思。'
  const epOne = '旧稿第 1 集：她把欠条按在桌上。'
  const epThree = '旧稿第 3 集：债主在雨里敲门。'

  const project = await call({ action:'create', title, market:'CN' })
  const seed = [
    [{ project:project.id, document:'map' }, null],
    [{ project:project.id, season:1, document:'outline' }, seasonOneOutline],
    [{ project:project.id, season:1, document:'summary' }, '旧总结：欠条还没有被烧掉。'],
    [{ project:project.id, season:1, document:'inspiration' }, shortIdea],
    [{ project:project.id, season:2, document:'outline' }, seasonTwoOutline],
    [{ project:project.id, season:1, episode:1 }, epOne],
    [{ project:project.id, season:1, episode:3 }, epThree],
  ]
  for (const [target, text] of seed) {
    if (text !== null) await save(target, text)
  }
  const oldEpOne = await read({ project:project.id, season:1, episode:1 })
  const oldEpThree = await read({ project:project.id, season:1, episode:3 })
  const oldOutline = await read({ project:project.id, season:1, document:'outline' })
  const oldOutlineHistory = await call({
    action:'history', target:{ project:project.id, season:1, document:'outline' },
  })

  const backup = await call({ action:'backup', project:project.id })
  await call({ action:'inspect_backup', backup })
  const imported = await call({ action:'import_copy', backup, title })
  assert.notEqual(imported.id, project.id)
  assert.equal(imported.title, title)
  const sameName = (await call({ action:'catalog' })).filter(book => book.project.title === title)
  assert.equal(sameName.length, 2, '同名作品应各自存在')
  const copyId = imported.id
  for (const [target, text] of [
    [{ project:copyId, season:1, document:'outline' }, seasonOneOutline],
    [{ project:copyId, season:1, document:'summary' }, '旧总结：欠条还没有被烧掉。'],
    [{ project:copyId, season:1, document:'inspiration' }, shortIdea],
    [{ project:copyId, season:2, document:'outline' }, seasonTwoOutline],
    [{ project:copyId, season:1, episode:1 }, epOne],
    [{ project:copyId, season:1, episode:3 }, epThree],
  ]) {
    const restored = await read(target)
    assert.equal(restored.text, text)
    assert.equal(restored.revision.number, 1)
  }
  assert.equal((await read({ project:copyId, season:1, episode:2 })).status, 'empty')
  const copyEpOneBefore = await read({ project:copyId, season:1, episode:1 })
  const copyEpThreeBefore = await read({ project:copyId, season:1, episode:3 })
  const copyOutlineBefore = await read({ project:copyId, season:1, document:'outline' })
  const copyEpOneHistory = await call({ action:'history', target:{ project:copyId, season:1, episode:1 } })
  const copyEpThreeHistory = await call({ action:'history', target:{ project:copyId, season:1, episode:3 } })

  await page.goto(origin)
  await page.locator(`.cover[data-project="${copyId}"]`).click()
  await page.locator('button[data-move="map"], button[data-doc="map"]').first().click()
  await page.locator('.map-tab[data-map-tab="legacy"]').click()
  await page.locator('[data-legacy-text]').waitFor()
  assert.match(await page.locator('[data-legacy-text]').inputValue(), new RegExp(first))
  assert.match(await page.locator('[data-legacy-doc]').innerText(), /故事大纲/)
  assert.match(await page.locator('[data-legacy-doc]').innerText(), /本季灵感总结/)
  assert.equal(await page.locator('[data-legacy-doc] option').count(), 3)
  await shot(page, 'legacy-old-sources')

  // 选第一段，预览来源和目标后采用到一句话前提，再保存
  await page.locator('[data-legacy-type]').selectOption('premise')
  await page.locator('[data-legacy-premise-kind]').selectOption('core')
  await selectText(first)
  await page.locator('[data-legacy-preview]').click()
  await page.locator('[data-legacy-preview-quote]').waitFor()
  assert.equal(await page.locator('[data-legacy-preview-quote]').innerText(), first)
  assert.match(await page.locator('.legacy-preview-card').innerText(), /故事大纲 · 第 1 季 · 第 1 版/)
  assert.match(await page.locator('.legacy-preview-card').innerText(), /一句话前提/)
  assert.equal(await page.locator('[data-legacy-adopt]').isEnabled(), true)
  await page.locator('[data-legacy-adopt]').click()
  await page.locator('[data-legacy-status]').filter({ hasText:'已采用到地图草稿' }).waitFor()
  await page.locator('#save').click()
  await waitFor(async () => (await mapText(copyId)).includes(first), '旧稿片段保存进地图')
  const savedMap = JSON.parse(await mapText(copyId))
  const adopted = savedMap.entries.find(entry => entry.kind === 'core')
  assert.equal(adopted.body, first)
  assert.deepEqual(adopted.source, {
    kind:'legacy', document:'outline', documentLabel:'故事大纲', season:1,
    revision:1, operation:copyOutlineBefore.receipt.operation, quote:first,
  })
  assert.equal((await read({ project:copyId, season:1, document:'outline' })).text, seasonOneOutline)
  assert.equal((await call({ action:'history', target:{ project:copyId, season:1, document:'outline' } })).length, oldOutlineHistory.length)
  assert.equal((await read({ project:copyId, season:1, episode:1 })).text, epOne)
  assert.equal((await read({ project:copyId, season:1, episode:3 })).text, epThree)
  assert.equal((await read({ project:copyId, season:1, episode:2 })).status, 'empty')

  // 重复同一段不写入，也不替换现有内容
  await selectText(first)
  await page.locator('[data-legacy-preview]').click()
  await page.locator('.legacy-preview-card').getByText(/未重复写入/).waitFor()
  assert.equal(await page.locator('[data-legacy-adopt]').isDisabled(), true)

  // 目标已有内容时必须明确追加或替换；取消预览不改地图
  await selectText(second)
  await page.locator('[data-legacy-preview]').click()
  await page.locator('.legacy-preview-card').getByText(/请明确选择追加/).waitFor()
  assert.equal(await page.locator('[data-legacy-adopt]').isDisabled(), true)
  // 点选后界面收起选择区，改用 click 触发 change；追加语义由下一行 adopt 可点及保存后的正文断言覆盖。
  await page.locator('input[name="legacy-mode"][value="append"]').click()
  await waitFor(async () => await page.locator('[data-legacy-adopt]').isEnabled(), '选择追加后可采用')
  await page.locator('[data-legacy-cancel]').click()
  assert.match(await page.locator('[data-legacy-status]').innerText(), /已取消预览/)
  assert.equal(JSON.parse(await mapText(copyId)).entries.find(entry => entry.kind === 'core').body, first)
  await page.locator('[data-legacy-preview]').click()
  await page.locator('.legacy-preview-card').getByText(/请明确选择追加/).waitFor()
  await page.locator('input[name="legacy-mode"][value="append"]').click()
  await waitFor(async () => await page.locator('[data-legacy-adopt]').isEnabled(), '追加可再次采用')
  await page.locator('[data-legacy-adopt]').click()
  await page.locator('[data-legacy-status]').filter({ hasText:'已采用到地图草稿' }).waitFor()
  await page.locator('#save').click()
  await waitFor(async () => (await mapText(copyId)).includes(second), '追加保存到地图')
  assert.equal(JSON.parse(await mapText(copyId)).entries.find(entry => entry.kind === 'core').body, first + '\n' + second)

  // 原文改过（版次变化）后采用要停住并刷新来源，地图不被改动
  await page.locator('[data-legacy-type]').selectOption('premise')
  await page.locator('[data-legacy-premise-kind]').selectOption('world')
  await selectText(third)
  await page.locator('[data-legacy-preview]').click()
  await page.locator('[data-legacy-preview-quote]').waitFor()
  const beforeOutlineChange = await mapText(copyId)
  const changedOutline = seasonOneOutline + '\n补记：旧稿后来多写了一句。'
  await save({ project:copyId, season:1, document:'outline' }, changedOutline)
  await page.locator('[data-legacy-adopt]').click()
  await page.locator('[data-legacy-status]').filter({ hasText:'旧稿原文或版本已有变化' }).waitFor()
  assert.equal(await mapText(copyId), beforeOutlineChange)
  assert.match(await page.locator('[data-legacy-text]').inputValue(), /补记/)
  assert.match(await page.locator('[data-legacy-meta]').innerText(), /第 2 版/)

  // 第 1 集已有正式稿，旧大纲不能转入覆盖；空闲第 2 集可转入
  await page.locator('[data-legacy-type]').selectOption('episode')
  await page.locator('[data-legacy-ep-season]').fill('1')
  await page.locator('[data-legacy-episode]').fill('1')
  await selectText(third)
  await page.locator('[data-legacy-preview]').click()
  await page.locator('.legacy-preview-card').getByText(/已有正式稿/).waitFor()
  assert.equal(await page.locator('[data-legacy-adopt]').isDisabled(), true)
  await page.locator('[data-legacy-episode]').fill('2')
  await selectText(third)
  await page.locator('[data-legacy-preview]').click()
  await page.locator('[data-legacy-preview-quote]').waitFor()
  await page.locator('[data-legacy-adopt]').click()
  await page.locator('[data-legacy-status]').filter({ hasText:'已采用到地图草稿' }).waitFor()
  await page.locator('#save').click()
  await waitFor(async () => (await mapText(copyId)).includes(third), '第 2 集集纲转入保存')
  const withEpisode = JSON.parse(await mapText(copyId))
  const episodeEntry = withEpisode.entries.find(entry => entry.kind === 'episode' && entry.position?.episode === 2)
  assert.equal(JSON.parse(episodeEntry.body).action, third)
  assert.equal(episodeEntry.source.revision, 2)
  assert.equal((await read({ project:copyId, season:1, episode:1 })).text, epOne)
  assert.equal((await read({ project:copyId, season:1, episode:3 })).text, epThree)

  // 新阶段可接收另一段旧稿，并在地图里回看原始版本；旧稿历史独立保留
  await page.locator('[data-legacy-type]').selectOption('stage')
  await page.locator('[data-legacy-name]').fill('旧账第一阶段')
  await selectText(fourth)
  await page.locator('[data-legacy-preview]').click()
  await page.locator('[data-legacy-preview-quote]').waitFor()
  assert.match(await page.locator('.legacy-preview-card').innerText(), /阶段「旧账第一阶段」/)
  await page.locator('[data-legacy-adopt]').click()
  await page.locator('[data-legacy-status]').filter({ hasText:'已采用到地图草稿' }).waitFor()
  await page.locator('#save').click()
  await waitFor(async () => (await mapText(copyId)).includes(fourth), '阶段转入保存')
  const record = page.locator('.legacy-record').filter({ hasText:'阶段「旧账第一阶段」' })
  await record.waitFor()
  assert.match(await record.innerText(), /第 1 季 · 第 2 版/)
  await record.locator('[data-legacy-lookup]').click()
  await page.locator('#dismiss').waitFor()
  assert.equal(await page.locator('.version-text').innerText(), changedOutline)
  assert.match(await page.locator('dialog').innerText(), /历史版本里独立恢复/)
  await page.locator('#dismiss').click()

  // 分集快照故障、预览后新增正文与迟到预览；失败不改地图，恢复后有效空目录仍可显式保存。
  const fault = { fail:false, hold:false, held:null }
  const shelfFault = async route => {
    const body = route.request().postDataJSON()
    if (body?.action === 'legacy_snapshot') {
      if (fault.fail) {
        return route.fulfill({
          status:409, contentType:'application/json',
          body:JSON.stringify({ code:'storage', message:'分集目录暂时不可读。' }),
        })
      }
      if (fault.hold) {
        fault.held = route
        return
      }
    }
    return route.continue()
  }
  await page.route('**/api/shelf', shelfFault)
  const beforeFaultMap = await mapText(copyId)
  const beforeFaultEpOne = await read({ project:copyId, season:1, episode:1 })
  const snippet = '补记：旧稿后来多写了一句。'
  await page.locator('[data-legacy-type]').selectOption('episode')
  await page.locator('[data-legacy-ep-season]').fill('1')
  await page.locator('[data-legacy-episode]').fill('1')
  await selectText(snippet)
  fault.fail = true
  await page.locator('[data-legacy-preview]').click()
  await page.locator('[data-legacy-status]').filter({ hasText:'分集目录' }).waitFor()
  assert.equal(await page.locator('.legacy-preview-card').count(), 0)
  assert.equal(await mapText(copyId), beforeFaultMap)
  const afterFaultEpOne = await read({ project:copyId, season:1, episode:1 })
  assert.equal(afterFaultEpOne.text, beforeFaultEpOne.text)
  assert.equal(afterFaultEpOne.receipt.operation, beforeFaultEpOne.receipt.operation)

  fault.fail = false
  await page.locator('[data-legacy-episode]').fill('5')
  await selectText(snippet)
  await page.locator('[data-legacy-preview]').click()
  await page.locator('[data-legacy-preview-quote]').waitFor()
  assert.equal(await page.locator('[data-legacy-adopt]').isEnabled(), true)
  fault.fail = true
  await page.locator('[data-legacy-adopt]').click()
  await page.locator('[data-legacy-status]').filter({ hasText:'分集目录' }).waitFor()
  assert.equal(await page.locator('.legacy-preview-card').count(), 0)
  assert.equal(await mapText(copyId), beforeFaultMap)

  fault.fail = false
  await page.locator('[data-legacy-episode]').fill('5')
  await selectText(snippet)
  await page.locator('[data-legacy-preview]').click()
  await page.locator('[data-legacy-preview-quote]').waitFor()
  const epFiveText = '作品库在预览后新写下的第 5 集。'
  await save({ project:copyId, season:1, episode:5 }, epFiveText)
  await page.locator('[data-legacy-adopt]').click()
  await page.locator('.legacy-preview-card').getByText(/已有正式稿/).waitFor()
  assert.equal(await page.locator('[data-legacy-adopt]').isDisabled(), true)
  assert.equal(await mapText(copyId), beforeFaultMap)
  assert.equal((await read({ project:copyId, season:1, episode:5 })).text, epFiveText)

  await page.locator('[data-legacy-episode]').fill('4')
  await selectText(snippet)
  await page.locator('[data-legacy-preview]').click()
  await page.locator('[data-legacy-preview-quote]').waitFor()
  assert.equal(await page.locator('[data-legacy-adopt]').isEnabled(), true)
  await page.locator('[data-legacy-adopt]').click()
  await page.locator('[data-legacy-status]').filter({ hasText:'已采用到地图草稿' }).waitFor()
  assert.equal(await mapText(copyId), beforeFaultMap)
  await page.locator('#save').click()
  await waitFor(async () => (await mapText(copyId)).includes(snippet), '有效空目录转入后显式保存')
  const savedEpFour = JSON.parse(await mapText(copyId)).entries
    .find(entry => entry.kind === 'episode' && entry.position?.episode === 4)
  assert.equal(JSON.parse(savedEpFour.body).action, snippet)

  // 保存成功会重建整个看板，目标类型回到默认前提；等保存渲染完成再重新选回集纲。
  await page.locator('#state').filter({ hasText:/已保存/ }).waitFor()
  await page.locator('[data-legacy-type]').selectOption('episode')
  await page.locator('[data-legacy-episode]').fill('6')
  await selectText(snippet)
  fault.hold = true
  await page.locator('[data-legacy-preview]').click()
  await waitFor(() => fault.held !== null, '迟到预览请求已拦截')
  const held = fault.held
  fault.held = null
  fault.hold = false
  const snapshotResponse = page.waitForResponse(response =>
    response.url().endsWith('/api/shelf') && response.request().postDataJSON()?.action === 'legacy_snapshot')
  await page.locator('[data-legacy-episode]').fill('7')
  await held.continue()
  await snapshotResponse
  await settle()
  // 先证明旧快照响应不能留下可采用预览，再发起新预览；不只看新卡出现。
  assert.equal(await page.locator('.legacy-preview-card').count(), 0, '旧快照响应返回后不能留下可采用预览')
  assert.equal(await page.locator('[data-legacy-adopt]').count(), 0)
  await page.locator('[data-legacy-preview]').click()
  await page.locator('.legacy-preview-card').filter({ hasText:'第 7 集' }).waitFor()

  // 在途预览改选段落：旧选段返回后先确认不可采用，再重新预览乙段，以新卡内容和目标作为可观测结果。
  await page.locator('[data-legacy-episode]').fill('8')
  await selectText(first)
  fault.hold = true
  await page.locator('[data-legacy-preview]').click()
  await waitFor(() => fault.held !== null, '改选前预览请求已拦截')
  const selectionHeld = fault.held
  fault.held = null
  fault.hold = false
  const selectionResponse = page.waitForResponse(response =>
    response.url().endsWith('/api/shelf') && response.request().postDataJSON()?.action === 'legacy_snapshot')
  await selectText(second)
  await selectionHeld.continue()
  await selectionResponse
  await settle()
  assert.equal(await page.locator('.legacy-preview-card').count(), 0, '改选后旧选段快照不能留下可采用预览')
  await page.locator('[data-legacy-preview]').click()
  await page.locator('[data-legacy-preview-quote]').filter({ hasText:second }).waitFor()
  assert.match(await page.locator('.legacy-preview-card').innerText(), /第 8 集/)

  // 采用期间切出旧作视图再进入：旧采用不写地图草稿，新视图记录和保存状态保持原样。
  await page.locator('[data-legacy-episode]').fill('9')
  await selectText(fourth)
  await page.locator('[data-legacy-preview]').click()
  await page.locator('.legacy-preview-card').filter({ hasText:'第 9 集' }).waitFor()
  fault.hold = true
  await page.locator('[data-legacy-adopt]').click()
  await waitFor(() => fault.held !== null, '切出前采用快照请求已拦截')
  const adoptHeld = fault.held
  fault.held = null
  fault.hold = false
  const adoptResponse = page.waitForResponse(response =>
    response.url().endsWith('/api/shelf') && response.request().postDataJSON()?.action === 'legacy_snapshot')
  await page.locator('.map-tab[data-map-tab="premise"]').click()
  await adoptHeld.continue()
  await adoptResponse
  await settle()
  await page.locator('.map-tab[data-map-tab="legacy"]').click()
  await page.locator('[data-legacy-text]').waitFor()
  await page.locator('.legacy-record').filter({ hasText:'阶段「旧账第一阶段」' }).waitFor()
  assert.equal(await page.locator('.legacy-record').filter({ hasText:'第 9 集' }).count(), 0)
  assert.equal(await page.locator('#save').isDisabled(), true)
  assert.match(await page.locator('#state').innerText(), /已保存/)
  await page.unroute('**/api/shelf', shelfFault)

  // 未保存转入的保存依据：采用后来源换版，显式保存被拒绝并保留草稿，磁盘地图、历史与正文不变。
  const beforeSaveConflictMap = await mapText(copyId)
  const beforeSaveConflictHistory = await call({ action:'history', target:{ project:copyId, document:'map' } })
  await page.locator('.map-tab[data-map-tab="legacy"]').click()
  await page.locator('[data-legacy-text]').waitFor()
  await page.locator('[data-legacy-type]').selectOption('episode')
  await page.locator('[data-legacy-ep-season]').fill('1')
  await page.locator('[data-legacy-episode]').fill('11')
  await selectText(snippet)
  await page.locator('[data-legacy-preview]').click()
  await page.locator('.legacy-preview-card').filter({ hasText:'第 11 集' }).waitFor()
  await page.locator('[data-legacy-adopt]').click()
  await page.locator('[data-legacy-status]').filter({ hasText:'已采用到地图草稿' }).waitFor()
  assert.equal(await page.locator('#state').innerText(), '未保存')
  const outlineV3 = changedOutline + '\n外部又补一句。'
  await save({ project:copyId, season:1, document:'outline' }, outlineV3)
  await page.locator('#save').click()
  await page.locator('#problem').filter({ hasText:/重新预览|来源|依据/ }).waitFor()
  assert.equal(await page.locator('#state').innerText(), '未保存')
  assert.equal(await mapText(copyId), beforeSaveConflictMap)
  assert.deepEqual(await call({ action:'history', target:{ project:copyId, document:'map' } }), beforeSaveConflictHistory)
  assert.equal((await read({ project:copyId, season:1, document:'outline' })).text, outlineV3)

  // 不重开页面丢草稿：直接在当前草稿上重新预览同一段，来源换版时先刷新，再显式确认沿用当前版本。
  await page.locator('[data-legacy-type]').selectOption('episode')
  await page.locator('[data-legacy-ep-season]').fill('1')
  await page.locator('[data-legacy-episode]').fill('11')
  await selectText(snippet)
  await page.locator('[data-legacy-preview]').click()
  await page.locator('[data-legacy-status]').filter({ hasText:'旧稿原文或版本已有变化' }).waitFor()
  assert.match(await page.locator('[data-legacy-meta]').innerText(), /第 3 版/)
  await selectText(snippet)
  await page.locator('[data-legacy-preview]').click()
  await page.locator('[data-legacy-reconfirm]').waitFor()
  await page.locator('[data-legacy-reconfirm]').click()
  await page.locator('[data-legacy-status]').filter({ hasText:'已确认沿用当前旧稿版本' }).waitFor()
  await page.locator('#save').click()
  await waitFor(async () => {
    const text = await mapText(copyId)
    return text.includes('"episode":11') || text.includes('"episode": 11')
  }, '第 11 集集纲保存进地图')
  await page.locator('#state').filter({ hasText:/已保存/ }).waitFor()
  const outlineV4 = outlineV3 + '\n保存后外部又改一次。'
  await save({ project:copyId, season:1, document:'outline' }, outlineV4)
  await page.locator('.map-tab[data-map-tab="premise"]').click()
  const coreInput = page.locator('[data-map-kind="core"]')
  await coreInput.waitFor()
  const coreBefore = await coreInput.inputValue()
  await coreInput.fill(coreBefore + '（保存后手改）')
  await page.locator('#save').click()
  await page.locator('#state').filter({ hasText:/已保存/ }).waitFor()
  await waitFor(async () => (await mapText(copyId)).includes('（保存后手改）'), '保存成功后再次手改仍能保存')
  await page.reload()
  await page.locator(`.cover[data-project="${copyId}"]`).click()
  await page.locator('button[data-move="map"], button[data-doc="map"]').first().click()
  await page.locator('[data-map-kind="core"]').waitFor()
  assert.match(await page.locator('[data-map-kind="core"]').inputValue(), /保存后手改/)

  const targetMap = mapTarget(copyId)
  const versionBefore = await read(targetMap)
  const formatOldMap = body => {
    const doc = JSON.parse(versionBefore.text)
    const core = doc.entries.find(entry => entry.kind === 'core')
    core.body = body
    core.revision += 1
    return JSON.stringify(doc, null, 2)
  }
  const oldFormat = await save(targetMap, formatOldMap('旧版格式的前提'))
  await page.reload()
  await page.locator(`.cover[data-project="${copyId}"]`).click()
  await page.locator('button[data-move="map"], button[data-doc="map"]').first().click()
  await page.locator('#state').filter({ hasText:/已保存/ }).waitFor()
  assert.equal(await page.locator('#save').isDisabled(), true)

  await coreInput.fill('留在草稿中的手改')
  await page.locator('.map-tab[data-map-tab="structure"]').click()
  await page.locator('.map-tab[data-map-tab="arc"]').click()
  await page.locator('.map-tab[data-map-tab="premise"]').click()
  assert.equal(await coreInput.inputValue(), '留在草稿中的手改')
  assert.equal((await read(targetMap)).text, oldFormat.text)

  const theirs = await save(targetMap, formatOldMap('另一处保存的新版'))
  await page.locator('#save').click()
  await page.locator('dialog #mine').click()
  assert.equal(await coreInput.inputValue(), '留在草稿中的手改')
  assert.equal((await read(targetMap)).receipt.operation, theirs.receipt.operation)

  let heldSave
  const saveFault = route => {
    const request = route.request().postDataJSON()
    if (!heldSave && request.action === 'save' && request.target.document === 'map') {
      heldSave = { route, request }
      return
    }
    return route.continue()
  }
  await page.route('**/api/shelf', saveFault)
  await page.locator('#save').click()
  await waitFor(() => heldSave, '地图保存请求已拦截')
  assert.equal(await coreInput.evaluate(node => Boolean(node.closest('[inert]'))), true)
  const savedResponse = await heldSave.route.fetch()
  assert.ok(savedResponse.ok())
  await heldSave.route.abort()
  await page.locator('#save').filter({ hasText:'核对保存' }).waitFor()
  await page.locator('#save').click()
  await page.locator('#state').filter({ hasText:/已保存/ }).waitFor()
  const mine = await read(targetMap)
  assert.equal(mine.receipt.operation, heldSave.request.operation)
  assert.equal(mine.revision.number, theirs.revision.number + 1)
  assert.equal(JSON.parse(mine.text).entries.find(entry => entry.kind === 'core').body, '留在草稿中的手改')
  await page.unroute('**/api/shelf', saveFault)

  const later = await save(targetMap, formatOldMap('再一次外部新版'))
  await coreInput.fill('选择采用新版时放弃')
  await page.locator('#save').click()
  await page.locator('dialog #saved').click()
  assert.equal(await coreInput.inputValue(), '再一次外部新版')
  assert.equal((await read(targetMap)).receipt.operation, later.receipt.operation)

  await page.locator('[data-move="versions"]').click()
  const oldVersion = page.locator('dialog select[name="version"]')
  await oldVersion.selectOption({ label:`第 ${mine.revision.number} 版` })
  await page.getByRole('button', { name:'恢复这一版' }).click()
  await page.locator('#state').filter({ hasText:`第 ${later.revision.number + 1} 版` }).waitFor()
  const restoredMap = await read(targetMap)
  assert.equal(restoredMap.text, mine.text)
  assert.equal(restoredMap.receipt.restored_from, mine.revision.number)
  const mapHistory = await call({ action:'history', target:targetMap })
  assert.ok(mapHistory.some(change => change.operation === later.receipt.operation))

  // 旧作原稿、旧备份本体、未写集和既有历史仍保持原样；恢复副本没有自动调用模型
  assert.equal((await read({ project:project.id, season:1, document:'outline' })).text, seasonOneOutline)
  assert.equal((await read({ project:project.id, season:1, episode:1 })).text, oldEpOne.text)
  assert.equal((await read({ project:project.id, season:1, episode:3 })).text, oldEpThree.text)
  const copyEpOneAfter = await read({ project:copyId, season:1, episode:1 })
  const copyEpThreeAfter = await read({ project:copyId, season:1, episode:3 })
  assert.equal(copyEpOneAfter.receipt.operation, copyEpOneBefore.receipt.operation)
  assert.equal(copyEpThreeAfter.receipt.operation, copyEpThreeBefore.receipt.operation)
  assert.deepEqual(await call({ action:'history', target:{ project:copyId, season:1, episode:1 } }), copyEpOneHistory)
  assert.deepEqual(await call({ action:'history', target:{ project:copyId, season:1, episode:3 } }), copyEpThreeHistory)
  assert.equal(oldOutline.text, seasonOneOutline)
  assert.equal(oldOutlineHistory.length, 1)
  await shot(page, 'legacy-transferred')
  console.log('Journey verified: old backup restore, optional snippet transfer, preview guards, source lookup and untouched old drafts')
}
