import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixture } from './goal-book.mjs'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { createTempDirectory, removeTempDirectory } from '../../ops/verify/temp.mjs'
import {
  emptyMap, setField, serializeMap,
} from '../../apps/desktop/planning/story-map-core.mjs'
import {
  setEpisodePlan, resolveEpisodeDependencies,
} from '../../apps/desktop/planning/episode-plan-core.mjs'
import { setStage } from '../../apps/desktop/planning/structure-core.mjs'
import { planReferences } from '../../apps/desktop/planning/impact-core.mjs'
import {
  episodePlanGap, mapRangeHint, reviewRequired, seasonUsesPlan,
} from '../../apps/desktop/planning/continuous-core.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))

function putMap(fx, doc, revision = 1) {
  const project = fx.request.project
  fx.pages.set('map', {
    text: serializeMap(doc, project), status: 'saved',
    revision: { project, season: 'series', entry: 'map', number: revision },
    receipt: { operation: randomUUID(), target: { project, document: 'map' } },
  })
}

function contextOf(messages) {
  const raw = messages?.[1]?.content ?? ''
  return JSON.parse(raw.slice(raw.indexOf('\n') + 1))
}

function planDoc(project, episodes, { stages = [], endpoint = null } = {}) {
  let doc = emptyMap(project)
  doc = setField(doc, 'core', '一个欠条牵出三代人的账。')
  if (endpoint) doc = setField(doc, 'endpoint', endpoint.text, { position: endpoint.position })
  for (const stage of stages) doc = setStage(doc, stage)
  for (const item of episodes) {
    const dependencies = item.depends
      ? resolveEpisodeDependencies(doc, item.season ?? 1, item.depends, item.episode)
      : undefined
    doc = setEpisodePlan(doc, {
      season: item.season ?? 1, episode: item.episode,
      ...(item.blank ? { blank: true } : { fields: item.fields }),
      ...(dependencies ? { dependencies } : {}),
    })
  }
  return doc
}

test('P10 按已采用范围连写，缺集停下不跳写，手写或补纲后接续不重写旧稿', async t => {
  assert.equal(seasonUsesPlan(planDoc(randomUUID(), []), 1), false)

  {
    const fx = fixture(t, async (_, n) => '第' + (n === 1 ? 5 : 7) + '集正文：仍按已采用集纲落笔。')
    const request = { ...fx.request, start: 5, end: 7, prompt: '按已采用范围写第5到7集。' }
    const status = () => fx.goals.execute({ ...request, action: 'status' })
    const doc = planDoc(fx.request.project, [
      { episode: 5, fields: { action: '第5集烧掉欠条，向债主摊牌。', result: '欠条成灰。' } },
      { episode: 7, fields: { action: '第7集债主带人上门。', result: '门被堵住。' } },
    ])
    putMap(fx, doc, 1)
    const hint = mapRangeHint(doc, 1)
    assert.match(hint, /第 5、7 集/)
    assert.match(hint, /缺第 6 集/)

    fx.goals.execute(request)
    await fx.goals.wait()
    const paused = status()
    assert.equal(fx.calls.length, 1)
    assert.equal(paused.state, 'paused')
    assert.equal(paused.cursor, 6)
    assert.equal(paused.last, 5)
    assert.equal(paused.saved, 1)
    assert.equal(paused.usage.paid, 30)
    assert.match(paused.message, /已写到第 5 集/)
    assert.match(paused.message, /第 6 集缺安排/)
    assert.equal(fx.pages.has(7), false)
    assert.match(fx.pages.get(5).text, /第5集正文/)
    const firstContext = contextOf(fx.calls[0].messages)
    assert.equal(firstContext.part, 5)
    assert.match(firstContext.plan.episode.action, /第5集烧掉欠条/)
    assert.equal(JSON.stringify(fx.calls[0].messages).includes('第7集债主带人上门'), false)
    assert.equal(fx.calls[0].messages.at(-1).content, request.prompt)

    const firstPage = fx.pages.get(5)
    const handwrittenOperation = randomUUID()
    fx.pages.set(6, {
      text: '作者手写第6集：她向邻居借到一笔钱。', status: 'saved', revision: { number: 1 },
      receipt: { operation: handwrittenOperation, target: { project: fx.request.project, season: 1, episode: 6 }, references: [] },
    })
    fx.goals.execute({ ...paused, action: 'resume' })
    await fx.goals.wait()
    const done = status()
    assert.equal(fx.calls.length, 2)
    assert.equal(done.state, 'done')
    assert.equal(done.saved, 2)
    assert.equal(done.skipped, 1)
    assert.equal(done.last, 7)
    assert.equal(done.usage.paid, 60)
    assert.equal(fx.pages.get(5), firstPage)
    assert.match(fx.pages.get(6).text, /作者手写第6集/)
    assert.equal(fx.pages.get(6).receipt.operation, handwrittenOperation)
    assert.match(fx.pages.get(7).text, /第7集正文/)
    const secondContext = contextOf(fx.calls[1].messages)
    assert.equal(secondContext.part, 7)
    assert.equal(secondContext.material.find(row => row.name === 6).text, '作者手写第6集：她向邻居借到一笔钱。')
  }

  {
    const fx = fixture(t, async (_, n) => '第' + (n === 1 ? 5 : n === 2 ? 6 : 7) + '集正文：补齐集纲后继续。')
    const request = { ...fx.request, start: 5, end: 7, prompt: '按已采用范围写第5到7集。' }
    const status = () => fx.goals.execute({ ...request, action: 'status' })
    let doc = planDoc(fx.request.project, [
      { episode: 5, fields: { action: '第5集烧掉欠条，向债主摊牌。', result: '欠条成灰。' } },
      { episode: 7, fields: { action: '第7集债主带人上门。', result: '门被堵住。' } },
    ])
    putMap(fx, doc, 1)
    fx.goals.execute(request)
    await fx.goals.wait()
    assert.equal(status().state, 'paused')
    assert.equal(fx.calls.length, 1)
    const firstPage = fx.pages.get(5)

    doc = setEpisodePlan(doc, {
      season: 1, episode: 6,
      fields: { action: '第6集向邻居借钱。', result: '借到一点钱。' },
    })
    putMap(fx, doc, 2)
    assert.equal(episodePlanGap(doc, 1, 6).gap, false)
    fx.goals.execute({ ...status(), action: 'resume' })
    await fx.goals.wait()
    const done = status()
    assert.equal(fx.calls.length, 3)
    assert.equal(done.state, 'done')
    assert.equal(done.usage.paid, 90)
    assert.equal(fx.pages.get(5), firstPage)
    const six = contextOf(fx.calls[1].messages)
    assert.equal(six.part, 6)
    assert.match(six.plan.episode.action, /第6集向邻居借钱/)
    assert.equal(JSON.stringify(fx.calls[1].messages).includes('第7集债主带人上门'), false)
    const seven = contextOf(fx.calls[2].messages)
    assert.equal(seven.part, 7)
    assert.equal(seven.material.find(row => row.name === 6).text, fx.pages.get(6).text)
  }
})

test('P10 跨阶段集只带本集边界，留白或未兑现不冒充已发生也不暗中返工', async t => {
  {
    const fx = fixture(t, async request => {
      const context = contextOf(request.messages)
      if (context.part === 199) return '第199集正文：她打零工，还差一半钱。'
      if (context.part === 200) return '第200集正文：房东临时变卦，没签成。'
      return '第201集正文：她去找父亲旧友问路。'
    })
    const request = { ...fx.request, start: 199, end: 201, prompt: '从第199集写到第201集。' }
    const status = () => fx.goals.execute({ ...request, action: 'status' })
    const stages = [
      { range: { start: { season: 1, episode: 1 }, end: { season: 1, episode: 200 } },
        name: '第一阶段·保住住处', fields: { goal: '第一阶段目标：拿到租约。', completion: '第一阶段完成标志：租约到手。' } },
      { range: { start: { season: 1, episode: 201 }, end: { season: 1, episode: 300 } },
        name: '第二阶段·寻找父亲', fields: { goal: '第二阶段目标：查清下落。', completion: '第二阶段完成标志：父女重逢。' } },
    ]
    const doc = planDoc(fx.request.project, [
      { episode: 199, fields: { action: '第199集任务：打零工。', result: '攒下一点钱。' } },
      { episode: 200, fields: { action: '第200集任务：拿新租约。', result: '计划拿到租约。' } },
      { episode: 201, fields: { action: '第201集任务：寻访父亲旧友。', result: '找到旧友住址。', constraint: '暂不揭开父亲下落。' } },
      { episode: 202, fields: { action: '第202集结局任务：找到父亲。', result: '父女相认。' } },
    ], { stages, endpoint: { text: '第300集终点：全剧收束。', position: { season: 1, episode: 300 } } })
    putMap(fx, doc, 1)
    fx.goals.execute(request)
    await fx.goals.wait()
    const done = status()
    assert.equal(done.state, 'done')
    assert.equal(done.saved, 3)
    assert.equal(done.skipped, 0)
    assert.equal(fx.calls.length, 3)
    assert.equal(done.usage.paid, 90)
    assert.equal(fx.pages.get('map').text, serializeMap(doc, fx.request.project))

    const at199 = contextOf(fx.calls[0].messages)
    assert.equal(at199.part, 199)
    assert.equal(at199.plan.status, 'planned')
    assert.match(at199.plan.episode.action, /第199集任务/)
    assert.equal(at199.plan.stages[0].completion, undefined)
    assert.equal(JSON.stringify(at199.plan).includes('第一阶段完成标志'), false)
    assert.equal(JSON.stringify(at199.plan).includes('第二阶段目标'), false)
    assert.equal(JSON.stringify(at199.plan).includes('第201集任务'), false)
    assert.equal(JSON.stringify(fx.calls[0].messages).includes('第202集结局任务'), false)

    const at200 = contextOf(fx.calls[1].messages)
    assert.equal(at200.part, 200)
    assert.equal(at200.plan.stages.length, 1)
    assert.equal(at200.plan.stages[0].completion, '第一阶段完成标志：租约到手。')
    assert.equal(JSON.stringify(at200.plan).includes('第二阶段·寻找父亲'), false)
    assert.equal(JSON.stringify(at200.plan).includes('第201集任务'), false)
    assert.match(fx.calls[1].messages[0].content, /不是已发生事实/)
    assert.match(fx.calls[1].messages[0].content, /只有本集正好是该阶段末集时才附完成标志/)

    const at201 = contextOf(fx.calls[2].messages)
    assert.equal(at201.part, 201)
    assert.equal(at201.plan.stages.length, 1)
    assert.equal(at201.plan.stages[0].name, '第二阶段·寻找父亲')
    assert.equal(at201.plan.stages[0].goal, '第二阶段目标：查清下落。')
    assert.equal(at201.plan.stages[0].completion, undefined)
    assert.equal(JSON.stringify(at201.plan).includes('第一阶段完成标志'), false)
    assert.equal(JSON.stringify(at201.plan).includes('租约到手'), false)
    assert.equal(JSON.stringify(at201.plan).includes('父女重逢'), false)
    assert.equal(JSON.stringify(at201.plan).includes('第202集结局任务'), false)
    assert.equal(at201.material.find(row => row.name === 200).text, '第200集正文：房东临时变卦，没签成。')
    assert.equal(at201.material.find(row => row.name === 199).text, '第199集正文：她打零工，还差一半钱。')
    assert.equal(fx.journal.page({ project: fx.request.project, season: 1 }, 200).filter(turn => turn.kind === 'compose').length, 1)
  }

  {
    const fx = fixture(t, async request => {
      const context = contextOf(request.messages)
      if (context.part === 200) return '第200集正文：这一集留白，她整夜没回家。'
      return '第201集正文：天亮了，她又出门。'
    })
    const request = { ...fx.request, start: 200, end: 201, prompt: '从第200集写到第201集。' }
    const status = () => fx.goals.execute({ ...request, action: 'status' })
    const doc = planDoc(fx.request.project, [
      { episode: 200, blank: true },
      { episode: 201, fields: { action: '第201集任务：继续找住处。', result: '找到临时落脚处。' } },
    ], { stages: [
      { range: { start: { season: 1, episode: 1 }, end: { season: 1, episode: 200 } },
        name: '第一阶段', fields: { goal: '拿到租约。', completion: '第一阶段完成标志：租约到手。' } },
      { range: { start: { season: 1, episode: 201 }, end: { season: 1, episode: 300 } },
        name: '第二阶段', fields: { goal: '查清下落。' } },
    ] })
    putMap(fx, doc, 1)
    fx.goals.execute(request)
    await fx.goals.wait()
    assert.equal(status().state, 'done')
    assert.equal(fx.calls.length, 2)
    assert.equal(status().saved, 2)
    const at200 = contextOf(fx.calls[0].messages)
    assert.equal(at200.part, 200)
    assert.equal(at200.plan.status, 'blank')
    assert.equal(at200.plan.episode, null)
    assert.equal(at200.plan.stages[0].completion, '第一阶段完成标志：租约到手。')
    assert.equal(at200.messages, undefined)
    assert.equal(fx.calls[0].messages.at(-1).content, request.prompt)
    const at201 = contextOf(fx.calls[1].messages)
    assert.equal(at201.part, 201)
    assert.equal(at201.plan.stages[0].name, '第二阶段')
    assert.equal(JSON.stringify(at201.plan).includes('租约到手'), false)
    assert.equal(JSON.stringify(at201.plan).includes('完成标志'), false)
    assert.equal(at201.material.find(row => row.name === 200).text, '第200集正文：这一集留白，她整夜没回家。')
    assert.equal(fx.journal.page({ project: fx.request.project, season: 1 }, 200).filter(turn => turn.kind === 'compose').length, 1)
  }
})

test('P10 手改首集后重开，单写和连写按同一版正式前文续写', async t => {
  const dir = createTempDirectory(root, 'continuous-')
  const file = join(dir, 'journal.sqlite')
  t.after(() => removeTempDirectory(root, dir))
  const fx = fixture(t, async (_, n) => n === 1 ? '旧稿：回执在邮局。' : '续写：岑禾去库房。', false, file)
  const { project, season } = fx.request
  putMap(fx, planDoc(project, [
    { episode: 1, fields: { action: '取回执。' } },
    { episode: 2, fields: { action: '追查回执。', result: '找到来源。' }, depends: [1] },
  ]))
  fx.goals.execute({ ...fx.request, end: 1 })
  await fx.goals.wait()
  const revised = await fx.shelf({
    action: 'revise',
    edits: [{
      target: { project, season, episode: 1 },
      operation: randomUUID(), base: fx.pages.get(1).revision,
      replacement: { text: '作者改稿：回执在库房。' },
    }],
  })
  assert.equal(revised.ok, true)
  await fx.goals.close()
  fx.journal.close()

  const fresh = openJournal(file)
  const reopened = fx.create(fresh)
  const single = studioAgent({
    journal: fresh, shelf: fx.shelf, write: fx.credits.write, memory: fx.memory,
  })
  const compose = {
    project, season, part: 2, operation: randomUUID(),
    kind: 'compose', revision: 0, after: null, prompt: '续写第2集。',
  }
  try {
    await single.run(compose, () => {})
    const singleTurn = fresh.find(compose.operation).turn
    const request = { project, season, start: 2, end: 2, prompt: compose.prompt, id: randomUUID() }
    reopened.execute({ ...request, action: 'start' })
    await reopened.wait()
    const end = reopened.execute({ ...request, action: 'status' })
    assert.deepEqual([end.state, end.saved, end.usage.paid], ['done', 1, 30])
    assert.equal(fx.calls.length, 3)
    const [one, continuous] = fx.calls.slice(1).map(call => contextOf(call.messages))
    assert.deepEqual(continuous.plan, one.plan)
    assert.match(continuous.plan.episode.action, /追查回执/)
    assert.deepEqual(continuous.material, one.material)
    assert.match(JSON.stringify(continuous.material), /作者改稿：回执在库房/)
    assert.doesNotMatch(JSON.stringify(continuous.material), /回执在邮局/)
    const written = fresh.find(fx.calls[2].operation).turn
    const firstEpisode = dep => dep.target.episode === 1 && dep.target.season === season
    assert.deepEqual(written.dependencies.filter(firstEpisode), singleTurn.dependencies.filter(firstEpisode))
    assert.deepEqual(written.dependencies.filter(firstEpisode).map(dep => dep.revision.number), [2])
    assert.equal(fx.pages.get(1).revision.number, 2)
    assert.equal(fx.pages.get(2).receipt.operation, written.operation)
  } finally {
    await reopened.close()
    fresh.close()
  }
})

test('P10 正式稿已保存但进度未更新，重开先补记原操作', async t => {
  const dir = createTempDirectory(root, 'continuous-')
  const file = join(dir, 'journal.sqlite')
  t.after(() => removeTempDirectory(root, dir))
  const fx = fixture(t, async () => '正式稿：岑禾拿到了回执。', false, file)
  const request = { ...fx.request, end: 1 }
  const attempts = []
  let loseReadback = true
  fx.options.shelfFailure = cmd => {
    attempts.push(cmd.action)
    if (loseReadback && cmd.action === 'read' && cmd.target.episode === 1 && fx.pages.has(1)) {
      loseReadback = false
      return { ok: false, value: { code: 'verify' } }
    }
  }
  const status = goals => goals.execute({ ...request, action: 'status' })
  fx.goals.execute(request)
  await fx.goals.wait()
  const paused = status(fx.goals)
  assert.deepEqual([paused.state, paused.cursor, paused.saved], ['paused', 1, 0])
  const saved = fx.pages.get(1)
  assert.equal(saved.receipt.operation, fx.calls[0].operation)
  assert.equal(attempts.filter(action => action === 'save').length, 1)
  await fx.goals.close()
  fx.journal.close()

  attempts.length = 0
  fx.options.shelfFailure = cmd => {
    attempts.push([cmd.action, cmd.target?.episode])
    if (cmd.action === 'read' && cmd.target.document === 'map') {
      return { ok: false, value: { code: 'unavailable' } }
    }
  }
  const journal = openJournal(file)
  const reopened = fx.create(journal)
  try {
    reopened.execute({ ...status(reopened), action: 'resume' })
    await reopened.wait()
    const end = status(reopened)
    assert.deepEqual([end.state, end.cursor, end.saved, end.skipped], ['done', 2, 1, 0])
    assert.deepEqual(attempts, [['read', 1]])
    assert.equal(fx.pages.get(1), saved)
    assert.equal(fx.calls.length, 1)
    assert.equal(end.usage.paid, paused.usage.paid)
  } finally {
    await reopened.close()
    journal.close()
  }
})

test('P10 改纲中途停住并保留旧稿和用量，重开恢复不覆盖旧稿、不重复计费，隔离其他季与作品', async t => {
  const dir = createTempDirectory(root, 'continuous-')
  const file = join(dir, 'journal.sqlite')
  t.after(() => removeTempDirectory(root, dir))
  const ready = Promise.withResolvers()
  const release = Promise.withResolvers()
  const fx = fixture(t, async (_, n) => {
    if (n === 1) return '第5集正文：旧纲烧欠条。'
    if (n === 2) {
      ready.resolve()
      await release.promise
      return '第6集旧纲候选：还没拿新证据。'
    }
    return '第6集正文：新纲拿回执。'
  }, false, file)
  const request = { ...fx.request, start: 5, end: 6, prompt: '写第5到6集。' }
  const status = goals => goals.execute({ ...request, action: 'status' })
  const oldDoc = planDoc(fx.request.project, [
    { episode: 5, fields: { from: '欠条在债主手里。', action: '烧掉欠条。', result: '欠条成灰。' } },
    { episode: 6, fields: { action: '拿新证据。', result: '证据到手。' }, depends: [5] },
  ])
  putMap(fx, oldDoc, 1)
  fx.goals.execute(request)
  await ready.promise
  const firstPage = fx.pages.get(5)
  const firstJournal = fx.journal.page({ project: fx.request.project, season: 1 }, 5).at(-1)

  let newDoc = setEpisodePlan(oldDoc, {
    season: 1, episode: 5,
    fields: { from: '欠条已经烧掉。', action: '改纲：拿账本逼债主认账。', result: '债主认账。' },
  })
  newDoc = setEpisodePlan(newDoc, {
    season: 1, episode: 6,
    fields: { action: '按新纲找回执。', result: '拿到回执。' },
  })
  putMap(fx, newDoc, 2)
  release.resolve()
  await fx.goals.wait()
  const paused = status(fx.goals)
  assert.equal(paused.state, 'paused')
  assert.equal(paused.cursor, 6)
  assert.equal(paused.last, 5)
  assert.equal(paused.saved, 1)
  assert.equal(paused.usage.paid, 60)
  assert.equal(fx.calls.length, 2)
  assert.match(paused.message, /已有修改/)
  assert.equal(fx.pages.get(5), firstPage)
  assert.equal(fx.pages.has(6), false)
  assert.equal(fx.pages.get('map').revision.number, 2)
  const reviews = paused.review
  assert.ok(reviews.some(item => item.kind === 'manuscript' && item.episode === 5), JSON.stringify(reviews))
  assert.ok(reviews.some(item => item.kind === 'plan' && item.episode === 6), JSON.stringify(reviews))
  const oldTurn = fx.journal.page({ project: fx.request.project, season: 1 }, 6).at(-1)
  assert.equal(oldTurn.body, '第6集旧纲候选：还没拿新证据。')
  assert.equal(fx.journal.page({ project: fx.request.project, season: 1 }, 5).at(-1).operation, firstJournal.operation)

  const extra = newDoc
  const isolated = reviewRequired(extra, 1, [
    { target: { project: fx.request.project, season: 2, episode: 5 }, references: planReferences(oldDoc, 1, 5) },
    { target: { project: randomUUID(), season: 1, episode: 5 }, references: planReferences(oldDoc, 1, 5) },
    { target: { project: fx.request.project, season: 1, episode: 4 }, references: planReferences(oldDoc, 1, 5) },
  ], { start: 5, end: 5 })
  assert.deepEqual(isolated, [])

  await fx.goals.close()
  const freshJournal = openJournal(file)
  const reopened = fx.create(freshJournal)
  try {
    const restored = status(reopened)
    assert.equal(restored.state, 'paused')
    assert.equal(restored.last, 5)
    assert.equal(restored.usage.paid, 60)
    assert.deepEqual(restored.review, reviews)
    reopened.execute({ ...restored, action: 'resume' })
    await reopened.wait()
    const done = status(reopened)
    assert.equal(done.state, 'done')
    assert.equal(done.saved, 2)
    assert.equal(done.usage.paid, 90)
    assert.equal(fx.calls.length, 3)
    assert.equal(fx.pages.get(5), firstPage)
    assert.match(fx.pages.get(6).text, /第6集正文：新纲拿回执/)
    const resumedContext = contextOf(fx.calls[2].messages)
    assert.equal(resumedContext.part, 6)
    assert.match(resumedContext.plan.episode.action, /按新纲找回执/)
    assert.equal(JSON.stringify(fx.calls[2].messages).includes('还没拿新证据'), false)
    const turns6 = freshJournal.page({ project: fx.request.project, season: 1 }, 6)
    assert.equal(turns6.some(turn => turn.body === '第6集旧纲候选：还没拿新证据。'), true)
    assert.equal(turns6.at(-1).body, '第6集正文：新纲拿回执。')
  } finally {
    await reopened.close()
    freshJournal.close()
    try { fx.journal.close() } catch {}
  }
})
