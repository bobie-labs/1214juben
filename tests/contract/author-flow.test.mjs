import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { openAuthorFlow } from '../../apps/desktop/agent/author-flow.mjs'
import { candidateView } from '../../apps/desktop/ui/conversation/paper-state.mjs'
import { startPreview } from '../../ops/preview/host.mjs'
import { createTempDirectory, removeTempDirectory, workspaceRoot } from '../../ops/verify/temp.mjs'
import { createMemoryShelf } from './memory-shelf.mjs'

const emptyPage = { status: 'empty', revision: { number: 0 }, text: '', receipt: null }
const projectEntry = project => ({ id: project, title: '风铃', market: 'CN' })

function testShelf(project) {
  const inner = createMemoryShelf()
  const ops = []
  let failSave = null
  let failRead = null
  const shelf = async cmd => {
    ops.push(cmd)
    if (cmd.action === 'list') return { ok: true, value: [projectEntry(project)] }
    const failure = cmd.action === 'save' ? failSave?.(cmd) : null
    if (failure) return failure
    if (cmd.action === 'read' && failRead?.(cmd)) {
      const result = await inner(cmd)
      return { ok: true, value: { ...result.value, text: result.value.text + '（读回失真）' } }
    }
    return inner(cmd)
  }
  return { shelf, ops, saveCount: () => ops.filter(cmd => cmd.action === 'save').length,
    failSave(fn) { failSave = fn }, failRead(fn) { failRead = fn } }
}

function seedCandidate(journal, { project, operation = randomUUID(), part = 1, kind = 'compose',
  text = '第一集正文。', revision = 0, dependencies = [], planReferences = [] }) {
  const target = { project, season: 1, episode: part }
  const request = { project, season: 1, part, operation, kind, prompt: '写第一集。', target,
    base: { number: revision }, dependencies, ...(planReferences.length ? { planReferences } : {}),
    input: JSON.stringify({ project, season: 1, part, operation, kind }) }
  journal.begin(request)
  journal.record(operation, 'written', text, {})
  return target
}

test('应用用例：只按意图采用，并发和重复采用只正式保存一次', async t => {
  const project = randomUUID()
  const operation = randomUUID()
  const journal = openJournal(':memory:')
  t.after(() => journal.close())
  seedCandidate(journal, { project, operation })
  const store = testShelf(project)
  const flow = openAuthorFlow({ shelf: store.shelf, journal })
  const intent = { project, season: 1, part: 1, operation }

  const [first, second] = await Promise.all([flow.accept(intent), flow.accept(intent)])
  assert.equal(first.ok, true)
  assert.equal(second.ok, true)
  assert.equal(first.value.adoption.state, 'saved')
  assert.equal(first.value.text, '第一集正文。')
  assert.equal(store.saveCount(), 1)

  const replay = await flow.accept(intent)
  assert.equal(replay.ok, true)
  assert.equal(replay.value.adoption.state, 'replayed')
  assert.equal(replay.value.text, '第一集正文。')
  assert.equal(store.saveCount(), 1)
})

test('应用用例：保存失败真实返回，同一操作重试成功且不产生第二版', async t => {
  const project = randomUUID()
  const operation = randomUUID()
  const journal = openJournal(':memory:')
  t.after(() => journal.close())
  seedCandidate(journal, { project, operation })
  const store = testShelf(project)
  const flow = openAuthorFlow({ shelf: store.shelf, journal })
  const intent = { project, season: 1, part: 1, operation }

  store.failSave(() => ({ ok: false, value: { code: 'storage', message: '写入失败' } }))
  const failed = await flow.accept(intent)
  assert.equal(failed.ok, false)
  assert.equal(failed.value.code, 'storage')
  assert.equal(store.saveCount(), 1)
  assert.equal((await store.shelf({ action: 'read', target: { project, season: 1, episode: 1 } })).value.status, 'empty')

  store.failSave(() => null)
  const retried = await flow.accept(intent)
  assert.equal(retried.ok, true)
  assert.equal(retried.value.adoption.state, 'saved')
  assert.equal(retried.value.revision.number, 1)
  assert.equal(store.saveCount(), 2)
})

test('应用用例：版本冲突暴露 edited，不覆盖作者已有的新稿', async t => {
  const project = randomUUID()
  const operation = randomUUID()
  const journal = openJournal(':memory:')
  t.after(() => journal.close())
  seedCandidate(journal, { project, operation })
  const store = testShelf(project)
  const flow = openAuthorFlow({ shelf: store.shelf, journal })
  const target = { project, season: 1, episode: 1 }
  const manual = await store.shelf({ action: 'save', target, operation: randomUUID(),
    base: { number: 0 }, text: '作者另一版。' })
  assert.equal(manual.ok, true)

  const result = await flow.accept({ project, season: 1, part: 1, operation })
  assert.equal(result.ok, false)
  assert.equal(result.value.code, 'edited')
  assert.equal(store.saveCount(), 1)
  assert.equal((await store.shelf({ action: 'read', target })).value.text, '作者另一版。')
})

test('应用用例：写后读回不一致暴露 readback_mismatch，核对一致后重放不重复保存', async t => {
  const project = randomUUID()
  const operation = randomUUID()
  const journal = openJournal(':memory:')
  t.after(() => journal.close())
  seedCandidate(journal, { project, operation })
  const store = testShelf(project)
  const flow = openAuthorFlow({ shelf: store.shelf, journal })
  const intent = { project, season: 1, part: 1, operation }
  let reads = 0
  store.failRead(cmd => cmd.action === 'read' && ++reads === 2)

  const mismatch = await flow.accept(intent)
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.value.code, 'readback_mismatch')
  assert.match(mismatch.value.message, /读回/)
  assert.equal(store.saveCount(), 1)

  store.failRead(() => false)
  const replay = await flow.accept(intent)
  assert.equal(replay.ok, true)
  assert.equal(replay.value.adoption.state, 'replayed')
  assert.equal(replay.value.text, '第一集正文。')
  assert.equal(store.saveCount(), 1)
})

test('真实会话入口：生成候选不保存，采用后关闭重开仍读回同一份稿', async t => {
  const dir = createTempDirectory(workspaceRoot, 'author-flow-')
  const file = join(dir, 'journal.sqlite')
  const project = randomUUID()
  const operation = randomUUID()
  let journal = openJournal(file)
  t.after(() => {
    try { journal.close() } catch {}
    removeTempDirectory(workspaceRoot, dir)
  })
  const store = testShelf(project)
  let writes = 0
  const write = async (_, emit) => {
    writes++
    emit('林夏把票放进窗缝。')
    return { status: 'written', usage: { input: 10, output: 4 } }
  }
  const agent = studioAgent({ journal, shelf: store.shelf, write })
  await agent.run({ project, season: 1, part: 1, operation, kind: 'compose',
    revision: 0, after: null, prompt: '写第一集。' }, () => {})
  assert.equal(writes, 1)
  assert.equal(store.saveCount(), 0)

  const turn = agent.room({ project, season: 1, part: 1 }).turns.at(-1)
  assert.equal(turn.state, 'written')
  assert.equal(turn.body, '林夏把票放进窗缝。')
  assert.equal(candidateView(turn, emptyPage).state, 'candidate')

  const adopted = await agent.accept({ project, season: 1, part: 1, operation })
  assert.equal(adopted.ok, true)
  assert.equal(adopted.value.adoption.state, 'saved')
  assert.equal(adopted.value.text, '林夏把票放进窗缝。')
  assert.equal(store.saveCount(), 1)

  journal.close()
  journal = openJournal(file)
  const reopened = studioAgent({ journal, shelf: store.shelf,
    write: async () => { throw new Error('重开读回不应再调用模型') } })
  assert.equal(reopened.room({ project, season: 1, part: 1 }).turns.at(-1).operation, operation)
  assert.equal(reopened.room({ project, season: 1, part: 1 }).turns.at(-1).body, '林夏把票放进窗缝。')
  const page = (await store.shelf({ action: 'read', target: { project, season: 1, episode: 1 } })).value
  assert.equal(page.text, '林夏把票放进窗缝。')
  assert.equal(page.receipt.operation, operation)
  const replay = await reopened.accept({ project, season: 1, part: 1, operation })
  assert.equal(replay.ok, true)
  assert.equal(replay.value.adoption.state, 'replayed')
  assert.equal(store.saveCount(), 1)
  assert.equal(writes, 1)
})

test('真实 HTTP 入口 /api/accept 接收采用意图并按同一操作回放', async t => {
  const project = randomUUID()
  const operation = randomUUID()
  const journal = openJournal(':memory:')
  t.after(() => journal.close())
  const store = testShelf(project)
  const agent = studioAgent({ journal, shelf: store.shelf,
    write: async (_, emit) => { emit('从稿纸入口写下的正文。'); return { status: 'written', usage: { input: 10, output: 4 } } } })
  await agent.run({ project, season: 1, part: 1, operation, kind: 'compose',
    revision: 0, after: null, prompt: '写第一集。' }, () => {})
  const ui = await startPreview({ shelf: store.shelf, agent })
  t.after(() => ui.close())
  const headers = { 'Content-Type': 'application/json', 'X-Studio-Request': 'desktop', Origin: ui.origin }
  const post = async body => {
    const response = await fetch(ui.origin + '/api/accept', { method: 'POST', headers, body: JSON.stringify(body) })
    return { status: response.status, body: await response.json() }
  }
  const first = await post({ project, season: 1, part: 1, operation })
  assert.equal(first.status, 200, JSON.stringify(first.body))
  assert.equal(first.body.adoption.state, 'saved')
  assert.equal(first.body.text, '从稿纸入口写下的正文。')
  const replay = await post({ project, season: 1, part: 1, operation })
  assert.equal(replay.status, 200, JSON.stringify(replay.body))
  assert.equal(replay.body.adoption.state, 'replayed')
  assert.equal(store.saveCount(), 1)
})