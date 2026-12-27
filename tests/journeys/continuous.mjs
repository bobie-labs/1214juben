import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { openGoals } from '../../apps/desktop/agent/goals/engine.mjs'
import { openIndex } from '../../apps/desktop/agent/memory/index.mjs'
import { storyMemory } from '../../apps/desktop/agent/memory/service.mjs'
import { bindDevice } from '../../apps/gateway/src/activation/device.mjs'
import { deviceKeyFromCredential } from '../../apps/gateway/src/activation/device-key.mjs'
import { openDeviceClient } from '../../apps/gateway/src/activation/device-client.mjs'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { startPreview } from '../../ops/preview/host.mjs'
import {
  emptyMap, setField, serializeMap, parseMap,
} from '../../apps/desktop/planning/story-map-core.mjs'
import {
  setEpisodePlan, resolveEpisodeDependencies,
} from '../../apps/desktop/planning/episode-plan-core.mjs'

function contextOf(messages) {
  const raw = messages?.[1]?.content ?? ''
  return JSON.parse(raw.slice(raw.indexOf('\n') + 1))
}

export async function continuousJourney(page, shelf, shot, origin) {
  const click = name => page.getByRole('button', { name, exact:true }).click()
  const readShelf = async request => {
    const { ok, value } = await shelf(request)
    assert.ok(ok, JSON.stringify(value))
    return value
  }
  const saveShelf = async (target, text, dependencies = []) => {
    const before = await readShelf({ action:'read', target })
    return readShelf({
      action:'save', target, operation:randomUUID(), base:before.revision, text, dependencies,
    })
  }
  const title = '连写欠条'
  const reviewTitle = '改纲连写'
  const ready = Promise.withResolvers()
  const release = Promise.withResolvers()
  const calls = []
  const journal = openJournal(':memory:')
  const ledger = openLedger(':memory:')
  const owner = 'd'.repeat(64)
  const credits = openDeviceClient(bindDevice(ledger, owner, async (input, output) => {
    calls.push(input.messages)
    const context = contextOf(input.messages)
    if (context.title === title) {
      if (context.part === 5) output('第5集正文：欠条压在票箱下。')
      else if (context.part === 7) output('第7集正文：债主上门。')
      return { status:'written', usage:{ input:20, output:6 }, reported:'fixture' }
    }
    if (context.part === 1) {
      output('第1集旧纲正文：烧欠条。')
      return { status:'written', usage:{ input:20, output:6 }, reported:'fixture' }
    }
    const second = calls.filter(messages => contextOf(messages).title === reviewTitle && contextOf(messages).part === 2).length
    if (second === 1) {
      ready.resolve()
      await release.promise
      output('第2集旧纲候选：还没核对新纲。')
    } else output('第2集新纲正文：按新纲。')
    return { status:'written', usage:{ input:20, output:6 }, reported:'fixture' }
  }), deviceKeyFromCredential(owner), owner)
  credits.redeem(ledger.issue())
  const index = openIndex(':memory:', shelf)
  const memory = storyMemory(index, credits.write)
  const agent = studioAgent({ shelf, journal, write:credits.write, memory, taskUsage:credits.taskUsage })
  agent.goals = openGoals({ file:':memory:', journal, agent, shelf, credits, memory })
  const host = await startPreview({ shelf, agent, credits })
  try {
    await page.goto(host.origin)
    const first = await readShelf({ action:'create', title, market:'CN' })
    const project = first.id
    let doc = emptyMap(project)
    doc = setField(doc, 'core', '一张欠条牵出旧账。')
    doc = setEpisodePlan(doc, { season:1, episode:5, fields:{ action:'第5集烧掉欠条，向债主摊牌。', result:'欠条成灰。' } })
    doc = setEpisodePlan(doc, { season:1, episode:7, fields:{ action:'第7集债主带人上门。', result:'门被堵住。' } })
    const mapTarget = { project, document:'map' }
    await saveShelf(mapTarget, serializeMap(doc, project))
    await page.reload()
    await page.locator('.cover').filter({ hasText:title }).click()
    await page.locator('button[data-move="goal"]').waitFor()
    await click('连续写作')
    await page.locator('[data-goal-map-hint]').filter({ hasText:'第 5、7 集' }).waitFor()
    assert.match(await page.locator('[data-goal-map-hint]').innerText(), /缺第 6 集/)
    await page.getByLabel('从第几集开始').fill('5')
    await page.getByLabel('写到第几集').fill('7')
    const prompt = '按故事地图写第 5 到 7 集。'
    await page.getByLabel('告诉编剧你的打算').fill(prompt)
    await click('开始连续写作')
    await page.locator('.goal-progress').filter({ hasText:'已暂停' }).waitFor()
    const pausedText = await page.locator('.goal').innerText()
    assert.match(pausedText, /已写到第 5 集/)
    assert.match(pausedText, /第 6 集缺安排/)
    assert.equal(calls.length, 1)
    const firstContext = contextOf(calls[0])
    assert.equal(firstContext.part, 5)
    assert.match(firstContext.plan.episode.action, /第5集烧掉欠条/)
    assert.equal(JSON.stringify(calls[0]).includes('第7集债主带人上门'), false)
    assert.equal(calls[0].at(-1).content, prompt)
    const firstFive = await readShelf({ action:'read', target:{ project, season:1, episode:5 } })
    assert.match(firstFive.text, /第5集正文/)
    assert.equal((await readShelf({ action:'read', target:{ project, season:1, episode:7 } })).text, '')
    await shot(page, 'continuous-gap')
    const storedPlan = agent.goals.execute({ action:'status', project, season:1 })
    assert.equal(storedPlan.usage.paid, 26)
    await click('关闭')

    await saveShelf({ project, season:1, episode:6 }, '作者手写第6集：向邻居借钱。')
    await click('连续写作')
    await page.locator('.goal-progress').filter({ hasText:'已暂停' }).waitFor()
    await click('继续写')
    await page.locator('.goal-progress').filter({ hasText:'已交稿' }).waitFor()
    assert.equal(calls.length, 2)
    const secondContext = contextOf(calls[1])
    assert.equal(secondContext.part, 7)
    assert.equal(secondContext.material.find(row => row.name === 6).text, '作者手写第6集：向邻居借钱。')
    assert.equal(calls[1].at(-1).content, prompt)
    assert.equal((await readShelf({ action:'read', target:{ project, season:1, episode:5 } })).receipt.operation, firstFive.receipt.operation)
    assert.equal((await readShelf({ action:'read', target:{ project, season:1, episode:6 } })).text, '作者手写第6集：向邻居借钱。')
    assert.equal((await readShelf({ action:'read', target:{ project, season:1, episode:7 } })).text, '第7集正文：债主上门。')
    const donePlan = agent.goals.execute({ action:'status', project, season:1 })
    assert.equal(donePlan.state, 'done')
    assert.equal(donePlan.saved, 2)
    assert.equal(donePlan.skipped, 1)
    assert.equal(donePlan.usage.paid, 52)
    await shot(page, 'continuous-done')
    await click('关闭')

    const secondProject = (await readShelf({ action:'create', title:reviewTitle, market:'CN' })).id
    let reviewDoc = emptyMap(secondProject)
    reviewDoc = setField(reviewDoc, 'core', '欠条牵出旧账。')
    reviewDoc = setEpisodePlan(reviewDoc, { season:1, episode:1, fields:{ action:'第1集烧欠条。', result:'欠条成灰。' } })
    reviewDoc = setEpisodePlan(reviewDoc, {
      season:1, episode:2, fields:{ action:'第2集拿证据。', result:'证据到手。' },
      dependencies:resolveEpisodeDependencies(reviewDoc, 1, [1], 2),
    })
    const reviewMapTarget = { project:secondProject, document:'map' }
    await saveShelf(reviewMapTarget, serializeMap(reviewDoc, secondProject))
    await page.reload()
    await page.locator('.cover').filter({ hasText:reviewTitle }).click()
    await page.locator('button[data-move="goal"]').waitFor()
    await click('连续写作')
    await page.locator('[data-goal-map-hint]').filter({ hasText:'第 1、2 集' }).waitFor()
    await page.getByLabel('从第几集开始').fill('1')
    await page.getByLabel('写到第几集').fill('2')
    const reviewPrompt = '按故事地图写第 1 到 2 集。'
    await page.getByLabel('告诉编剧你的打算').fill(reviewPrompt)
    await click('开始连续写作')
    await ready.promise
    const beforeMap = await readShelf({ action:'read', target:reviewMapTarget })
    const edited = setEpisodePlan(parseMap(beforeMap.text, secondProject), {
      season:1, episode:1, fields:{ action:'第1集改成拿账本逼债主认账。', result:'债主认账。' },
    })
    await saveShelf(reviewMapTarget, serializeMap(edited, secondProject))
    release.resolve()
    await page.locator('.goal-progress').filter({ hasText:'已暂停' }).waitFor()
    assert.match(await page.locator('.goal').innerText(), /已有修改/)
    const review = page.locator('[data-goal-review]')
    await review.getByText('需要重看的安排').waitFor()
    const reviewText = await review.innerText()
    assert.match(reviewText, /第 1 季第 1 集正式稿/)
    assert.match(reviewText, /第 1 季第 2 集集纲/)
    assert.equal((await readShelf({ action:'read', target:{ project:secondProject, season:1, episode:1 } })).text, '第1集旧纲正文：烧欠条。')
    assert.equal((await readShelf({ action:'read', target:{ project:secondProject, season:1, episode:2 } })).text, '')
    assert.equal(calls.length, 4)
    const pausedPlan = agent.goals.execute({ action:'status', project:secondProject, season:1 })
    assert.equal(pausedPlan.state, 'paused')
    assert.equal(pausedPlan.last, 1)
    assert.equal(pausedPlan.usage.paid, 52)
    await shot(page, 'continuous-review')
    await click('关闭')

    await click('连续写作')
    await page.locator('.goal-progress').filter({ hasText:'已暂停' }).waitFor()
    assert.match(await page.locator('[data-goal-review]').innerText(), /第 1 季第 1 集正式稿/)
    await click('继续写')
    await page.locator('.goal-progress').filter({ hasText:'已交稿' }).waitFor()
    assert.equal(calls.length, 5)
    assert.equal((await readShelf({ action:'read', target:{ project:secondProject, season:1, episode:1 } })).text, '第1集旧纲正文：烧欠条。')
    assert.equal((await readShelf({ action:'read', target:{ project:secondProject, season:1, episode:2 } })).text, '第2集新纲正文：按新纲。')
    const resumedPlan = agent.goals.execute({ action:'status', project:secondProject, season:1 })
    assert.equal(resumedPlan.state, 'done')
    assert.equal(resumedPlan.saved, 2)
    assert.equal(resumedPlan.usage.paid, 78)
    const turns = journal.page({ project:secondProject, season:1 }, 2)
    assert.equal(turns.some(turn => turn.body === '第2集旧纲候选：还没核对新纲。'), true)
    assert.equal(turns.at(-1).body, '第2集新纲正文：按新纲。')
    await click('关闭')
    console.log('Journey verified: map range hint, gap pause and handwrite resume, review visible after reopen, old manuscript kept and new outline resumed once')
  } finally {
    await host.close()
    await agent.goals.close()
    journal.close()
    index.close()
    ledger.close()
  }
}
