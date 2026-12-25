import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { fixture } from './goal-book.mjs'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { openGoals } from '../../apps/desktop/agent/goals/engine.mjs'
import { createTempDirectory, removeTempDirectory } from '../../ops/verify/temp.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))

function putTurn(journal, { project, season, part, operation = randomUUID(), state = 'running', body = '', meta = null }) {
  const prompt = '写第 ' + part + ' 集。'
  journal.begin({
    operation, project, season, part, kind: 'compose', revision: 0, after: null, prompt,
    input: JSON.stringify({ operation, project, season, part, kind: 'compose', revision: 0, after: null, prompt }),
  })
  if (state !== 'running' || meta) journal.record(operation, state, body, meta)
  return operation
}

function seedPlan(file, { id, project, season = 1, start = 1, end = 2, cursor = 1, saved = 0, pending }) {
  const plan = {
    id, project, season, start, end, prompt: '继续写。', cursor, saved, skipped: 0,
    version: 0, state: 'paused', pid: process.pid, began: 1, phase: 'write', pending, message: null,
  }
  const db = new DatabaseSync(file)
  try { db.prepare('INSERT INTO plans VALUES(?,?,?,?,?,?)').run(id, project, season, 0, JSON.stringify(plan), 1) }
  finally { db.close() }
}

function rawPlan(file, id) {
  const db = new DatabaseSync(file)
  try { return JSON.parse(db.prepare('SELECT body FROM plans WHERE id=?').get(id).body) }
  finally { db.close() }
}

function seedFile(t, run) {
  const dir = createTempDirectory(root, 'goal-recovery-')
  const file = join(dir, 'recovery.sqlite')
  t.after(() => removeTempDirectory(root, dir))
  const fx = fixture(t, run, false, file)
  return { fx, file }
}

test('#274 遗留 running 恢复保留 pending 暂停，不换号不调模型，原稿不变', async t => {
  const { fx, file } = seedFile(t, async () => '不应重新生成的正文。')
  await fx.goals.close()
  fx.journal.close()
  const { project, season } = fx.request
  const id = randomUUID()
  const operation = randomUUID()
  const journal = openJournal(file)
  putTurn(journal, { project, season, part: 1, operation, state: 'running', body: '崩溃前收到的半段' })
  const before = journal.find(operation).turn
  seedPlan(file, { id, project, season, start: 1, end: 2, cursor: 1, pending: { operation, episode: 1, after: null } })
  const reopened = fx.create(journal)
  try {
    const first = reopened.execute({ ...fx.request, id, action: 'status' })
    reopened.execute({ ...first, action: 'resume' })
    await reopened.wait()
    const paused = reopened.execute({ ...fx.request, id, action: 'status' })
    assert.equal(paused.state, 'paused')
    assert.equal(paused.cursor, 1)
    assert.equal(paused.saved, 0)
    assert.match(paused.message, /待核对/)
    assert.equal(fx.calls.length, 0)
    assert.equal(fx.pages.size, 0)
    assert.deepEqual(rawPlan(file, id).pending, { operation, episode: 1, after: null })
    assert.deepEqual(journal.find(operation).turn, before)
    assert.equal(journal.page({ project, season }, 1).length, 1)

    reopened.execute({ ...paused, action: 'resume' })
    await reopened.wait()
    const again = reopened.execute({ ...fx.request, id, action: 'status' })
    assert.equal(again.state, 'paused')
    assert.match(again.message, /待核对/)
    assert.equal(fx.calls.length, 0)
    assert.deepEqual(rawPlan(file, id).pending, { operation, episode: 1, after: null })
  } finally {
    await reopened.close()
    journal.close()
  }
})

test('#274 同季另一集正在写时，遗留 running 仍按原操作暂停不重发', async t => {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const { fx, file } = seedFile(t, async (_, n) => {
    if (n === 1) { started.resolve(); await release.promise; return '同季另一集正在写。' }
    return '不应重新生成的正文。'
  })
  await fx.goals.close()
  fx.journal.close()
  const { project, season } = fx.request
  const id = randomUUID()
  const operation = randomUUID()
  const journal = openJournal(file)
  putTurn(journal, { project, season, part: 1, operation, state: 'running', body: '遗留半段' })
  seedPlan(file, { id, project, season, start: 1, end: 2, cursor: 1, pending: { operation, episode: 1, after: null } })
  const agent = studioAgent({ journal, shelf: fx.shelf, write: fx.credits.write, memory: fx.memory })
  const goals = openGoals({ file, journal, agent, shelf: fx.shelf, credits: fx.credits, memory: fx.memory })
  let writing
  try {
    writing = agent.run({ project, season, part: 2, operation: randomUUID(), kind: 'compose', revision: 0, after: null, prompt: '先写另一集。' }, () => {})
    await started.promise
    const view = goals.execute({ ...fx.request, id, action: 'status' })
    goals.execute({ ...view, action: 'resume' })
    await goals.wait()
    const paused = goals.execute({ ...fx.request, id, action: 'status' })
    assert.equal(paused.state, 'paused')
    assert.equal(paused.cursor, 1)
    assert.match(paused.message, /待核对/)
    assert.equal(fx.calls.length, 1)
    assert.equal(fx.pages.has(1), false)
    assert.deepEqual(rawPlan(file, id).pending, { operation, episode: 1, after: null })
    assert.equal(journal.find(operation).turn.state, 'running')
    assert.equal(agent.room({ project, season, part: 1 }).turns.find(t => t.operation === operation).state, 'interrupted')
    assert.equal(agent.room({ project, season, part: 2 }).turns.at(-1).state, 'running')
  } finally {
    release.resolve()
    await writing
    await goals.close()
    journal.close()
  }
  assert.equal(fx.calls.length, 1)
})

test('#274 lookup 返回已保存时按原结果收尾，不再新调模型', async t => {
  const { fx, file } = seedFile(t, async () => '不应重新生成的正文。')
  await fx.goals.close()
  fx.journal.close()
  const { project, season } = fx.request
  const id = randomUUID()
  const operation = randomUUID()
  const target = { project, season, episode: 1 }
  const journal = openJournal(file)
  seedPlan(file, { id, project, season, start: 1, end: 1, cursor: 1, pending: { operation, episode: 1, after: null } })
  fx.options.shelfFailure = cmd => cmd.action === 'lookup' && cmd.operation === operation
    ? { ok: true, value: { status: 'saved', revision: { number: 1 }, text: '已存的第1集正文。', receipt: { operation, target } } }
    : undefined
  const reopened = fx.create(journal)
  try {
    const first = reopened.execute({ ...fx.request, id, action: 'status' })
    reopened.execute({ ...first, action: 'resume' })
    await reopened.wait()
    const done = reopened.execute({ ...fx.request, id, action: 'status' })
    assert.equal(done.state, 'done')
    assert.equal(done.saved, 1)
    assert.equal(done.skipped, 0)
    assert.equal(done.cursor, 2)
    assert.equal(fx.calls.length, 0)
    assert.equal(fx.pages.size, 0)
    assert.equal(rawPlan(file, id).pending, null)
    assert.equal(journal.page({ project, season }, 1).length, 0)
  } finally {
    await reopened.close()
    journal.close()
  }
})

test('#274 lookup 未返回前不继续重发，未知且运行中回合保留 pending 暂停', async t => {
  const { fx, file } = seedFile(t, async () => '不应重新生成的正文。')
  await fx.goals.close()
  fx.journal.close()
  const { project, season } = fx.request
  const id = randomUUID()
  const operation = randomUUID()
  const journal = openJournal(file)
  putTurn(journal, { project, season, part: 1, operation, state: 'running', body: '运行中的旧半段' })
  seedPlan(file, { id, project, season, start: 1, end: 2, cursor: 1, pending: { operation, episode: 1, after: null } })
  const seen = Promise.withResolvers()
  const gate = Promise.withResolvers()
  fx.options.shelfFailure = cmd => {
    if (cmd.action !== 'lookup' || cmd.operation !== operation) return undefined
    seen.resolve()
    return gate.promise
  }
  const reopened = fx.create(journal)
  try {
    const first = reopened.execute({ ...fx.request, id, action: 'status' })
    reopened.execute({ ...first, action: 'resume' })
    const finished = reopened.wait()
    await seen.promise
    assert.equal(fx.calls.length, 0)
    assert.equal(fx.pages.size, 0)
    assert.equal(rawPlan(file, id).state, 'running')
    assert.deepEqual(rawPlan(file, id).pending, { operation, episode: 1, after: null })
    gate.resolve({ ok: false, value: { code: 'unknown', message: '没有找到本集的操作记录' } })
    await finished
    const paused = reopened.execute({ ...fx.request, id, action: 'status' })
    assert.equal(paused.state, 'paused')
    assert.match(paused.message, /待核对/)
    assert.equal(fx.calls.length, 0)
    assert.deepEqual(rawPlan(file, id).pending, { operation, episode: 1, after: null })
    assert.equal(journal.find(operation).turn.state, 'running')
  } finally {
    gate.resolve({ ok: false, value: { code: 'unknown', message: '没有找到本集的操作记录' } })
    await reopened.close()
    journal.close()
  }
})

test('#274 lookup 其他失败或异常保留 pending 暂停，不当成未保存重发', async t => {
  const { fx, file } = seedFile(t, async () => '不应重新生成的正文。')
  await fx.goals.close()
  fx.journal.close()
  const { project, season } = fx.request
  const id = randomUUID()
  const operation = randomUUID()
  const journal = openJournal(file)
  seedPlan(file, { id, project, season, start: 1, end: 2, cursor: 1, pending: { operation, episode: 1, after: null } })
  fx.options.shelfFailure = cmd => cmd.action === 'lookup' && cmd.operation === operation
    ? { ok: false, value: { code: 'unavailable', message: '作品库暂时不可用' } } : undefined
  const reopened = fx.create(journal)
  try {
    const first = reopened.execute({ ...fx.request, id, action: 'status' })
    reopened.execute({ ...first, action: 'resume' })
    await reopened.wait()
    const failed = reopened.execute({ ...fx.request, id, action: 'status' })
    assert.equal(failed.state, 'paused')
    assert.match(failed.message, /待核对/)
    assert.equal(fx.calls.length, 0)
    assert.deepEqual(rawPlan(file, id).pending, { operation, episode: 1, after: null })

    fx.options.shelfFailure = cmd => {
      if (cmd.action === 'lookup' && cmd.operation === operation) throw new Error('作品库连接中断')
    }
    reopened.execute({ ...failed, action: 'resume' })
    await reopened.wait()
    const broken = reopened.execute({ ...fx.request, id, action: 'status' })
    assert.equal(broken.state, 'paused')
    assert.match(broken.message, /待核对/)
    assert.equal(fx.calls.length, 0)
    assert.equal(fx.pages.size, 0)
    assert.deepEqual(rawPlan(file, id).pending, { operation, episode: 1, after: null })
  } finally {
    await reopened.close()
    journal.close()
  }
})

test('#274 lookup 只查到未入库候选时保留 pending 暂停，不覆盖原稿', async t => {
  const { fx, file } = seedFile(t, async () => '不应重新生成的正文。')
  await fx.goals.close()
  fx.journal.close()
  const { project, season } = fx.request
  const id = randomUUID()
  const operation = randomUUID()
  const target = { project, season, episode: 1 }
  const journal = openJournal(file)
  seedPlan(file, { id, project, season, start: 1, end: 2, cursor: 1, pending: { operation, episode: 1, after: null } })
  const candidate = {
    text: '冲突副本：还没进正式稿。', status: 'candidate', revision: { number: 0 },
    receipt: { operation, target },
  }
  fx.pages.set(1, candidate)
  const reopened = fx.create(journal)
  try {
    const first = reopened.execute({ ...fx.request, id, action: 'status' })
    reopened.execute({ ...first, action: 'resume' })
    await reopened.wait()
    const paused = reopened.execute({ ...fx.request, id, action: 'status' })
    assert.equal(paused.state, 'paused')
    assert.match(paused.message, /候选/)
    assert.match(paused.message, /待核对/)
    assert.equal(fx.calls.length, 0)
    assert.equal(fx.pages.get(1), candidate)
    assert.deepEqual(rawPlan(file, id).pending, { operation, episode: 1, after: null })
    assert.equal(journal.page({ project, season }, 1).length, 0)
  } finally {
    await reopened.close()
    journal.close()
  }
})

test('#274 原回合缺失或已中断时保留 pending 暂停，不换号重发', async t => {
  const { fx, file } = seedFile(t, async () => '不应重新生成的正文。')
  await fx.goals.close()
  fx.journal.close()
  const { project, season } = fx.request
  const id = randomUUID()
  const operation = randomUUID()
  const journal = openJournal(file)
  seedPlan(file, { id, project, season, start: 1, end: 2, cursor: 1, pending: { operation, episode: 1, after: null } })
  const reopened = fx.create(journal)
  try {
    const first = reopened.execute({ ...fx.request, id, action: 'status' })
    reopened.execute({ ...first, action: 'resume' })
    await reopened.wait()
    const missing = reopened.execute({ ...fx.request, id, action: 'status' })
    assert.equal(missing.state, 'paused')
    assert.match(missing.message, /待核对/)
    assert.equal(fx.calls.length, 0)
    assert.deepEqual(rawPlan(file, id).pending, { operation, episode: 1, after: null })

    const interrupted = randomUUID()
    putTurn(journal, { project, season: 2, part: 1, operation: interrupted, state: 'running', body: '断流前的片段' })
    journal.record(interrupted, 'interrupted', '断流前的片段', null)
    seedPlan(file, {
      id: randomUUID(), project, season: 2, start: 1, end: 2, cursor: 1,
      pending: { operation: interrupted, episode: 1, after: null },
    })
    const second = reopened.execute({ ...fx.request, season: 2, action: 'status' })
    reopened.execute({ ...second, action: 'resume' })
    await reopened.wait()
    const cut = reopened.execute({ ...fx.request, season: 2, action: 'status' })
    assert.equal(cut.state, 'paused')
    assert.match(cut.message, /待核对/)
    assert.equal(fx.calls.length, 0)
    assert.deepEqual(rawPlan(file, second.id).pending, { operation: interrupted, episode: 1, after: null })
    assert.equal(journal.find(interrupted).turn.state, 'interrupted')
  } finally {
    await reopened.close()
    journal.close()
  }
})

test('#274 本集出现更新对话时保留 pending 暂停不覆盖', async t => {
  const { fx, file } = seedFile(t, async () => '不应重新生成的正文。')
  await fx.goals.close()
  fx.journal.close()
  const { project, season } = fx.request
  const id = randomUUID()
  const operation = randomUUID()
  const journal = openJournal(file)
  putTurn(journal, { project, season, part: 1, operation, state: 'written', body: '旧回合正文。' })
  putTurn(journal, { project, season, part: 1, operation: randomUUID(), state: 'written', body: '作者新聊的内容。' })
  seedPlan(file, { id, project, season, start: 1, end: 2, cursor: 1, pending: { operation, episode: 1, after: null } })
  const reopened = fx.create(journal)
  try {
    const first = reopened.execute({ ...fx.request, id, action: 'status' })
    reopened.execute({ ...first, action: 'resume' })
    await reopened.wait()
    const paused = reopened.execute({ ...fx.request, id, action: 'status' })
    assert.equal(paused.state, 'paused')
    assert.match(paused.message, /新的对话/)
    assert.equal(fx.calls.length, 0)
    assert.equal(fx.pages.size, 0)
    assert.deepEqual(rawPlan(file, id).pending, { operation, episode: 1, after: null })
  } finally {
    await reopened.close()
    journal.close()
  }
})

test('#274 回合 written 但保存未确认时用原操作保存读回，不新调模型', async t => {
  const dir = createTempDirectory(root, 'goal-recovery-')
  const file = join(dir, 'recovery.sqlite')
  t.after(() => removeTempDirectory(root, dir))
  const fx = fixture(t, async () => '正式稿：岑禾把回执收进铁盒。', true, file)
  fx.goals.execute({ ...fx.request, end: 1 })
  await fx.goals.wait()
  const first = fx.goals.execute({ ...fx.request, end: 1, action: 'status' })
  assert.equal(first.state, 'paused')
  assert.equal(first.cursor, 1)
  assert.equal(first.saved, 0)
  assert.equal(fx.calls.length, 1)
  assert.equal(fx.pages.has(1), false)
  const original = fx.calls[0].operation
  assert.equal(rawPlan(file, fx.request.id).pending.operation, original)
  await fx.goals.close()
  fx.journal.close()

  const journal = openJournal(file)
  const reopened = fx.create(journal)
  try {
    const paused = reopened.execute({ ...fx.request, end: 1, action: 'status' })
    assert.equal(paused.state, 'paused')
    reopened.execute({ ...paused, action: 'resume' })
    await reopened.wait()
    const done = reopened.execute({ ...fx.request, end: 1, action: 'status' })
    assert.equal(done.state, 'done')
    assert.equal(done.saved, 1)
    assert.equal(fx.calls.length, 1)
    assert.equal(fx.pages.get(1).receipt.operation, original)
    assert.equal(fx.pages.get(1).text, '正式稿：岑禾把回执收进铁盒。')
    assert.equal(journal.page({ project: fx.request.project, season: 1 }, 1).length, 1)
    assert.equal(journal.find(original).turn.state, 'written')
    assert.equal(rawPlan(file, fx.request.id).pending, null)
  } finally {
    await reopened.close()
    journal.close()
  }
})

test('#274 明确 stopped 的回合续写仍生成新操作并完成本集', async t => {
  const { fx, file } = seedFile(t, async () => '续写正文：新操作写成的第1集。')
  await fx.goals.close()
  fx.journal.close()
  const { project, season } = fx.request
  const id = randomUUID()
  const stopped = randomUUID()
  const journal = openJournal(file)
  putTurn(journal, { project, season, part: 1, operation: stopped, state: 'stopped', body: '停止前收到的半段' })
  seedPlan(file, { id, project, season, start: 1, end: 1, cursor: 1, pending: { operation: stopped, episode: 1, after: null } })
  const reopened = fx.create(journal)
  try {
    const first = reopened.execute({ ...fx.request, id, action: 'status' })
    reopened.execute({ ...first, action: 'resume' })
    await reopened.wait()
    const done = reopened.execute({ ...fx.request, id, action: 'status' })
    assert.equal(done.state, 'done')
    assert.equal(done.saved, 1)
    assert.equal(fx.calls.length, 1)
    assert.notEqual(fx.calls[0].operation, stopped)
    assert.equal(fx.pages.get(1).receipt.operation, fx.calls[0].operation)
    assert.equal(fx.pages.get(1).text, '续写正文：新操作写成的第1集。')
    assert.deepEqual(journal.page({ project, season }, 1).map(turn => [turn.operation, turn.state]),
      [[stopped, 'stopped'], [fx.calls[0].operation, 'written']])
    assert.equal(journal.find(stopped).turn.body, '停止前收到的半段')
    assert.equal(rawPlan(file, id).pending, null)
  } finally {
    await reopened.close()
    journal.close()
  }
})

test('#274 日常首次写作 plan.pending 为空时仍正常执行', async t => {
  const fx = fixture(t, async (_, n) => '第' + n + '集正常正文。')
  fx.goals.execute({ ...fx.request, end: 2 })
  await fx.goals.wait()
  const done = fx.goals.execute({ ...fx.request, end: 2, action: 'status' })
  assert.equal(done.state, 'done')
  assert.equal(done.saved, 2)
  assert.equal(fx.calls.length, 2)
  assert.equal(fx.pages.get(1).receipt.operation, fx.calls[0].operation)
  assert.equal(fx.pages.get(2).receipt.operation, fx.calls[1].operation)
  assert.equal(fx.journal.page({ project: fx.request.project, season: 1 }, 1).length, 1)
})

test('#274 地图读取失败或格式错误时不先清掉未明的 pending', async t => {
  const { fx, file } = seedFile(t, async () => '不应重新生成的正文。')
  await fx.goals.close()
  fx.journal.close()
  const { project, season } = fx.request
  const id = randomUUID()
  const operation = randomUUID()
  const journal = openJournal(file)
  putTurn(journal, { project, season, part: 1, operation, state: 'running', body: '旧半段' })
  seedPlan(file, { id, project, season, start: 1, end: 2, cursor: 1, pending: { operation, episode: 1, after: null } })
  const mapPage = {
    text: '坏掉的故事地图', status: 'saved', revision: { number: 1 },
    receipt: { operation: randomUUID(), target: { project, document: 'map' } },
  }
  fx.pages.set('map', mapPage)
  const reopened = fx.create(journal)
  try {
    const first = reopened.execute({ ...fx.request, id, action: 'status' })
    reopened.execute({ ...first, action: 'resume' })
    await reopened.wait()
    const paused = reopened.execute({ ...fx.request, id, action: 'status' })
    assert.equal(paused.state, 'paused')
    assert.match(paused.message, /待核对/)
    assert.equal(fx.calls.length, 0)
    assert.equal(fx.pages.get('map'), mapPage)
    assert.deepEqual(rawPlan(file, id).pending, { operation, episode: 1, after: null })
    assert.equal(journal.find(operation).turn.state, 'running')
  } finally {
    await reopened.close()
    journal.close()
  }
})

test('#274 room 按 active 操作精确判活，不把同季遗留 running 投影成活也不写 journal', async t => {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const fx = fixture(t, async (_, n) => {
    if (n === 1) { started.resolve(); await release.promise; return '第5集正在写。' }
    return '不应调用的正文。'
  })
  const { project, season } = fx.request
  const legacy = randomUUID()
  putTurn(fx.journal, { project, season, part: 6, operation: legacy, state: 'running', body: '上一窗口遗留半段' })
  const before = fx.journal.find(legacy).turn
  const agent = studioAgent({ journal: fx.journal, shelf: fx.shelf, write: fx.credits.write, memory: fx.memory })
  const activeOperation = randomUUID()
  const writing = agent.run({
    project, season, part: 5, operation: activeOperation, kind: 'compose', revision: 0, after: null, prompt: '先写第5集。',
  }, () => {})
  await started.promise
  try {
    const stale = agent.room({ project, season, part: 6 })
    assert.equal(stale.turns.find(turn => turn.operation === legacy).state, 'interrupted')
    const live = agent.room({ project, season, part: 5 })
    assert.equal(live.turns.at(-1).operation, activeOperation)
    assert.equal(live.turns.at(-1).state, 'running')
    const waited = agent.room({ project, season, part: 6, operation: legacy })
    assert.equal(typeof waited.then, 'undefined')
    assert.equal(waited.turns.find(turn => turn.operation === legacy).state, 'interrupted')
    assert.deepEqual(fx.journal.find(legacy).turn, before)
  } finally {
    release.resolve()
    await writing
  }
  assert.equal(agent.room({ project, season, part: 6 }).turns.find(turn => turn.operation === legacy).state, 'interrupted')
  const settled = await agent.room({ project, season, part: 5, operation: activeOperation })
  assert.equal(settled.turns.at(-1).operation, activeOperation)
  assert.equal(settled.turns.at(-1).state, 'written')
  assert.deepEqual(fx.journal.find(legacy).turn, before)
  assert.equal(fx.calls.length, 1)
})

test('#274 已证实未发出的 exhausted 回合在余额恢复前保持 pending，余额恢复后换新操作只写一版', async t => {
  const { fx, file } = seedFile(t, async () => 'fixture 模型不应被调用。')
  await fx.goals.close()
  fx.journal.close()
  const { project, season } = fx.request
  const id = fx.request.id
  let account = { activated: true, balance: 100 }
  let mode = 'exhausted'
  let writeCalls = 0
  const modelCalls = []
  const write = async (request, emit) => {
    writeCalls++
    if (mode === 'exhausted') return { status: 'exhausted', notSent: true }
    modelCalls.push(request)
    emit('正式稿：岑禾把回执收进铁盒。')
    return { status: 'written', usage: { input: 20, output: 10 } }
  }
  const credits = { balance: () => account, write }
  const saves = []
  const shelf = async cmd => {
    if (cmd.action === 'save') saves.push(cmd)
    return fx.shelf(cmd)
  }
  const journal = openJournal(file)
  const goals = openGoals({
    file, journal, shelf, credits, memory: fx.memory,
    agent: studioAgent({ journal, shelf, write, memory: fx.memory }),
  })
  let old
  let oldTurn
  try {
    goals.execute({ ...fx.request, end: 1 })
    await goals.wait()
    const blocked = goals.execute({ ...fx.request, end: 1, action: 'status' })
    assert.equal(blocked.state, 'paused')
    assert.equal(blocked.cursor, 1)
    assert.equal(blocked.saved, 0)
    assert.equal(blocked.message, '积分已用完。兑换后可以继续。')
    old = rawPlan(file, id).pending
    assert.ok(old?.operation)
    assert.equal(old.episode, 1)
    assert.equal(old.after ?? null, null)
    oldTurn = journal.find(old.operation).turn
    assert.equal(oldTurn.state, 'exhausted')
    assert.equal(oldTurn.meta.notSent, true)
    assert.equal(journal.page({ project, season }, 1).length, 1)
    assert.equal(writeCalls, 1)
    assert.equal(modelCalls.length, 0)
    assert.equal(fx.calls.length, 0)
    assert.equal(fx.pages.size, 0)
    assert.equal(saves.length, 0)
  } finally {
    await goals.close()
    journal.close()
  }

  const fresh = openJournal(file)
  const reopened = openGoals({
    file, journal: fresh, shelf, credits, memory: fx.memory,
    agent: studioAgent({ journal: fresh, shelf, write, memory: fx.memory }),
  })
  try {
    const blockedCases = [
      [{ activated: true, pending: 'unknown', balance: 0 }, '上次调用仍待核对，请先看「积分与兑换」。'],
      [{ activated: false, balance: 0 }, '请先在作品首页兑换积分。'],
      [{ activated: true, balance: 0 }, '积分已用完。兑换后可以继续。'],
    ]
    for (const [state, message] of blockedCases) {
      account = state
      const view = reopened.execute({ ...fx.request, id, action: 'status' })
      reopened.execute({ ...view, action: 'resume' })
      await reopened.wait()
      const paused = reopened.execute({ ...fx.request, id, action: 'status' })
      assert.equal(paused.state, 'paused')
      assert.equal(paused.message, message)
      assert.equal(paused.cursor, 1)
      assert.equal(paused.saved, 0)
      assert.deepEqual(rawPlan(file, id).pending, old)
      assert.deepEqual(fresh.find(old.operation).turn, oldTurn)
      assert.equal(fresh.page({ project, season }, 1).length, 1)
      assert.equal(writeCalls, 1)
      assert.equal(modelCalls.length, 0)
      assert.equal(fx.pages.size, 0)
      assert.equal(saves.length, 0)
    }

    account = { activated: true, balance: 100 }
    mode = 'written'
    const view = reopened.execute({ ...fx.request, id, action: 'status' })
    reopened.execute({ ...view, action: 'resume' })
    await reopened.wait()
    const done = reopened.execute({ ...fx.request, id, action: 'status' })
    assert.equal(done.state, 'done')
    assert.equal(done.saved, 1)
    assert.equal(done.cursor, 2)
    assert.equal(rawPlan(file, id).pending, null)
    assert.equal(writeCalls, 2)
    assert.equal(modelCalls.length, 1)
    assert.equal(fx.pages.size, 1)
    assert.equal(saves.length, 1)
    const turns = fresh.page({ project, season }, 1)
    assert.deepEqual(turns.map(turn => turn.state), ['exhausted', 'written'])
    const nextOperation = turns[1].operation
    assert.notEqual(nextOperation, old.operation)
    assert.equal(JSON.parse(fresh.find(nextOperation).input).after, old.operation)
    assert.deepEqual(fresh.find(old.operation).turn, oldTurn)
    const saved = fx.pages.get(1)
    assert.equal(saved.revision.number, 1)
    assert.equal(saved.receipt.operation, nextOperation)
    assert.equal(saved.text, '正式稿：岑禾把回执收进铁盒。')
    assert.equal(saves[0].operation, nextOperation)
    assert.deepEqual(saves[0].target, { project, season, episode: 1 })
    assert.equal(fx.calls.length, 0)
  } finally {
    await reopened.close()
    fresh.close()
  }
})

test('#274 只有严格 notSent 的未发出状态才允许换新操作，其他未完成状态保留 pending 暂停', async t => {
  const { fx, file } = seedFile(t, async () => '不应重新生成的正文。')
  await fx.goals.close()
  fx.journal.close()
  const { project } = fx.request
  const journal = openJournal(file)
  const cases = [
    { name: 'exhausted 无 meta.notSent', state: 'exhausted', meta: null },
    { name: 'exhausted notSent=false', state: 'exhausted', meta: { notSent: false } },
    { name: 'exhausted notSent 不是布尔 true', state: 'exhausted', meta: { notSent: 'true' } },
    { name: 'inactive 无 meta.notSent', state: 'inactive', meta: null },
    { name: 'locked notSent=1', state: 'locked', meta: { notSent: 1 } },
    { name: 'interrupted 即使带 notSent', state: 'interrupted', meta: { notSent: true } },
  ].map((row, index) => {
    const season = index + 1
    const id = randomUUID()
    const operation = randomUUID()
    putTurn(journal, { project, season, part: 1, operation, state: row.state, meta: row.meta })
    const before = journal.find(operation).turn
    seedPlan(file, { id, project, season, start: 1, end: 2, cursor: 1, pending: { operation, episode: 1, after: null } })
    return { ...row, season, id, operation, before }
  })
  const reopened = fx.create(journal)
  try {
    for (const item of cases) {
      const first = reopened.execute({ ...fx.request, season: item.season, action: 'status' })
      reopened.execute({ ...first, action: 'resume' })
      await reopened.wait()
      const paused = reopened.execute({ ...fx.request, season: item.season, action: 'status' })
      assert.equal(paused.state, 'paused', item.name)
      assert.match(paused.message, /待核对/, item.name)
      assert.equal(paused.cursor, 1, item.name)
      assert.equal(paused.saved, 0, item.name)
      assert.equal(fx.calls.length, 0, item.name)
      assert.equal(fx.pages.size, 0, item.name)
      assert.deepEqual(rawPlan(file, item.id).pending, { operation: item.operation, episode: 1, after: null }, item.name)
      assert.deepEqual(journal.find(item.operation).turn, item.before, item.name)
      assert.equal(journal.page({ project, season: item.season }, 1).length, 1, item.name)
    }
  } finally {
    await reopened.close()
    journal.close()
  }
})

test('#274 inactive/exhausted/locked 且 notSent 的旧回合各自生成不同新操作续写一次', async t => {
  const { fx, file } = seedFile(t, async () => '新操作续写正文：岑禾把回执收进铁盒。')
  await fx.goals.close()
  fx.journal.close()
  const { project } = fx.request
  const journal = openJournal(file)
  const cases = ['inactive', 'exhausted', 'locked'].map((state, index) => {
    const season = index + 1
    const id = randomUUID()
    const operation = randomUUID()
    putTurn(journal, { project, season, part: 1, operation, state, body: '', meta: { notSent: true } })
    const before = journal.find(operation).turn
    seedPlan(file, { id, project, season, start: 1, end: 1, cursor: 1, pending: { operation, episode: 1, after: null } })
    return { state, season, id, operation, before }
  })
  const reopened = fx.create(journal)
  try {
    for (const [index, item] of cases.entries()) {
      const first = reopened.execute({ ...fx.request, season: item.season, action: 'status' })
      reopened.execute({ ...first, action: 'resume' })
      await reopened.wait()
      const done = reopened.execute({ ...fx.request, season: item.season, action: 'status' })
      assert.equal(done.state, 'done', item.state)
      assert.equal(done.saved, 1, item.state)
      assert.equal(done.cursor, 2, item.state)
      assert.equal(rawPlan(file, item.id).pending, null, item.state)
      assert.equal(fx.calls.length, index + 1, item.state)
      const call = fx.calls[index]
      assert.notEqual(call.operation, item.operation, item.state)
      assert.equal(JSON.parse(journal.find(call.operation).input).after, item.operation, item.state)
      assert.deepEqual(journal.find(item.operation).turn, item.before, item.state)
      const turns = journal.page({ project, season: item.season }, 1)
      assert.deepEqual(turns.map(turn => [turn.operation, turn.state]),
        [[item.operation, item.state], [call.operation, 'written']], item.state)
      const key = item.season === 1 ? 1 : item.season + ':1'
      assert.equal(fx.pages.get(key).receipt.operation, call.operation, item.state)
    }
  } finally {
    await reopened.close()
    journal.close()
  }
})

test('#274 已证实未发出的回合仍先做房间和地图检查，检查不过保留 pending 不调模型', async t => {
  const { fx, file } = seedFile(t, async () => '不应重新生成的正文。')
  await fx.goals.close()
  fx.journal.close()
  const { project } = fx.request
  const journal = openJournal(file)
  try {
    const roomId = randomUUID(), roomOp = randomUUID()
    putTurn(journal, { project, season: 1, part: 1, operation: roomOp, state: 'exhausted', body: '', meta: { notSent: true } })
    seedPlan(file, { id: roomId, project, season: 1, start: 1, end: 2, cursor: 1, pending: { operation: roomOp, episode: 1, after: null } })
    const mapId = randomUUID(), mapOp = randomUUID()
    putTurn(journal, { project, season: 2, part: 1, operation: mapOp, state: 'inactive', body: '', meta: { notSent: true } })
    seedPlan(file, { id: mapId, project, season: 2, start: 1, end: 2, cursor: 1, pending: { operation: mapOp, episode: 1, after: null } })
    const roomBefore = journal.find(roomOp).turn
    const mapBefore = journal.find(mapOp).turn

    const noWriter = studioAgent({ journal, shelf: fx.shelf, memory: fx.memory })
    const roomGoals = openGoals({ file, journal, agent: noWriter, shelf: fx.shelf, credits: fx.credits, memory: fx.memory })
    try {
      const first = roomGoals.execute({ ...fx.request, season: 1, action: 'status' })
      roomGoals.execute({ ...first, action: 'resume' })
      await roomGoals.wait()
      const paused = roomGoals.execute({ ...fx.request, season: 1, action: 'status' })
      assert.equal(paused.state, 'paused')
      assert.equal(paused.message, '还没连接编剧，接通后可以继续。')
      assert.equal(fx.calls.length, 0)
      assert.deepEqual(rawPlan(file, roomId).pending, { operation: roomOp, episode: 1, after: null })
      assert.deepEqual(journal.find(roomOp).turn, roomBefore)
      assert.equal(journal.page({ project, season: 1 }, 1).length, 1)
    } finally {
      await roomGoals.close()
    }

    fx.pages.set('map', {
      text: '坏掉的故事地图', status: 'saved', revision: { number: 1 },
      receipt: { operation: randomUUID(), target: { project, document: 'map' } },
    })
    const mapGoals = openGoals({
      file, journal, shelf: fx.shelf, credits: fx.credits, memory: fx.memory,
      agent: studioAgent({ journal, shelf: fx.shelf, write: fx.credits.write, memory: fx.memory }),
    })
    try {
      const first = mapGoals.execute({ ...fx.request, season: 2, action: 'status' })
      mapGoals.execute({ ...first, action: 'resume' })
      await mapGoals.wait()
      const paused = mapGoals.execute({ ...fx.request, season: 2, action: 'status' })
      assert.equal(paused.state, 'paused')
      assert.equal(paused.message, '故事地图暂时无法读取，已保留已写内容。请先核对故事地图，再继续。')
      assert.equal(fx.calls.length, 0)
      assert.deepEqual(rawPlan(file, mapId).pending, { operation: mapOp, episode: 1, after: null })
      assert.deepEqual(journal.find(mapOp).turn, mapBefore)
      assert.equal(journal.page({ project, season: 2 }, 1).length, 1)
      assert.equal(fx.pages.has('2:1'), false)
    } finally {
      await mapGoals.close()
    }
  } finally {
    journal.close()
  }
})
