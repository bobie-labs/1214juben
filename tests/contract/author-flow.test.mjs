import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { openAuthorFlow, openWritingFlow } from '../../apps/desktop/agent/author-flow.mjs'
import { candidateReference } from '../../apps/desktop/planning/author-flow-core.mjs'
import { candidateView } from '../../apps/desktop/ui/conversation/paper-state.mjs'
import { startPreview } from '../../ops/preview/host.mjs'
import { createTempDirectory, removeTempDirectory, workspaceRoot } from '../../ops/verify/temp.mjs'
import { createMemoryShelf } from './memory-shelf.mjs'

const emptyPage = { status: 'empty', revision: { number: 0 }, text: '', receipt: null }
const keyOf = project => ({ project, season: 1 })
const targetOf = project => ({ project, season: 1, episode: 1 })
const projectEntry = project => ({ id: project, title: '风铃', market: 'CN' })

function testShelf(project) {
  const inner = createMemoryShelf()
  const ops = []
  let saves = 0
  let failSave = null
  let failRead = null
  const shelf = async cmd => {
    ops.push(cmd)
    if (cmd.action === 'save') saves++
    if (cmd.action === 'list') return { ok: true, value: [projectEntry(project)] }
    const failure = cmd.action === 'save' ? failSave?.(cmd) : null
    if (failure) return failure
    if (cmd.action === 'read' && failRead?.(cmd)) {
      const result = await inner(cmd)
      return { ok: true, value: { ...result.value, text: result.value.text + '（读回失真）' } }
    }
    return inner(cmd)
  }
  return { shelf, ops, saveCount: () => saves,
    actions: () => ops.map(cmd => cmd.action),
    failSave(fn) { failSave = fn }, failRead(fn) { failRead = fn } }
}

function candidateOf(project, overrides = {}) {
  const { operation = randomUUID(), kind = 'compose', text = '第一集正文。', revision = 0,
    dependencies = [], planReferences = [], meta = {}, state = 'written', body = text } = overrides
  return candidateReference(keyOf(project), {
    operation, kind, state, body, target: targetOf(project), base: { number: revision },
    dependencies, ...(planReferences.length ? { planReferences } : {}), meta,
  })
}

const writeText = text => async (_, emit) => {
  emit(text)
  return { status: 'written', usage: { input: 10, output: 4 } }
}

test('应用用例：只按意图采用，并发和重复采用只正式保存一次', async () => {
  const project = randomUUID()
  const operation = randomUUID()
  const store = testShelf(project)
  const flow = openAuthorFlow({ shelf: store.shelf })
  const candidate = candidateOf(project, { operation })
  const intent = { project, season: 1, part: 1, operation }

  const [first, second] = await Promise.all([
    flow.accept(intent, { candidate }), flow.accept(intent, { candidate }),
  ])
  assert.equal(first.ok, true)
  assert.equal(second.ok, true)
  assert.equal(first.value.adoption.state, 'saved')
  assert.equal(first.value.text, '第一集正文。')
  assert.equal(store.saveCount(), 1)

  const replay = await flow.accept(intent, { candidate })
  assert.equal(replay.ok, true)
  assert.equal(replay.value.adoption.state, 'replayed')
  assert.equal(replay.value.text, '第一集正文。')
  assert.equal(store.saveCount(), 1)
})

test('应用用例：保存失败真实返回，同一操作重试成功且不产生第二版', async () => {
  const project = randomUUID()
  const operation = randomUUID()
  const store = testShelf(project)
  const flow = openAuthorFlow({ shelf: store.shelf })
  const candidate = candidateOf(project, { operation })
  const intent = { project, season: 1, part: 1, operation }

  store.failSave(() => ({ ok: false, value: { code: 'storage', message: '写入失败' } }))
  const failed = await flow.accept(intent, { candidate })
  assert.equal(failed.ok, false)
  assert.equal(failed.value.code, 'storage')
  assert.equal(store.saveCount(), 1)
  assert.equal((await store.shelf({ action: 'read', target: targetOf(project) })).value.status, 'empty')

  store.failSave(() => null)
  const retried = await flow.accept(intent, { candidate })
  assert.equal(retried.ok, true)
  assert.equal(retried.value.adoption.state, 'saved')
  assert.equal(retried.value.revision.number, 1)
  assert.equal(store.saveCount(), 2)
})

async function seedWritingSession(shelf, project) {
  const mapTarget = { project, document:'map' }
  const map = JSON.stringify({ format:1, project, entries:[{
    id:'arc-1', project, layer:'arc', kind:'arc', body:'第一篇', parent:null, position:null,
    range:{ start:{ season:1, episode:1 }, end:{ season:1, episode:10 } }, status:'adopted',
    source:{ kind:'author' }, revision:1, dependencies:[],
  }] })
  const blank = await shelf({ action:'read', target:mapTarget })
  await shelf({ action:'save', target:mapTarget, operation:randomUUID(), base:blank.value.revision, text:map, dependencies:[] })
  const writing = openWritingFlow({ shelf })
  const opened = await writing.openSession({ key:{ project, season:1 }, arcId:'arc-1' })
  return { writing, session:JSON.parse(opened.text) }
}

test('采用回合省略 Session 标识仍推进同一篇章进度', async t => {
  const project = randomUUID()
  const store = testShelf(project)
  const { session } = await seedWritingSession(store.shelf, project)
  const journal = openJournal(':memory:')
  t.after(() => journal.close())
  const agent = studioAgent({ journal, shelf:store.shelf, write:writeText('第一集正文。') })
  const operation = randomUUID()
  await agent.run({ project, season:1, part:1, operation, kind:'compose', revision:0,
    writingSessionId:session.sessionId, prompt:'写第一集。' }, () => {})

  const adopted = await agent.accept({ project, season:1, part:1, operation })
  assert.equal(adopted.ok, true)
  assert.equal(adopted.value.adoption.state, 'saved')
  const stored = JSON.parse((await store.shelf({ action:'read', target:{ project, season:1, document:'writing_session' } })).value.text)
  assert.equal(stored.progressRef.target.episode, 1)
  assert.equal(stored.progressPending, false)
})

test('Session 进度失败后，待核标记使用独立 operation，恢复复用最终进度 operation', async () => {
  const project = randomUUID()
  const inner = createMemoryShelf()
  let failProgress = false
  const shelf = async command => {
    if (failProgress && command.action === 'save' && command.target?.document === 'writing_session') {
      failProgress = false
      return { ok:false, value:{ code:'unavailable', message:'作品库暂时离线' } }
    }
    return inner(command)
  }
  const { writing, session } = await seedWritingSession(shelf, project)
  failProgress = true
  const author = openAuthorFlow({ shelf })
  const adoption = randomUUID()
  const result = await author.accept({ project, season:1, part:1, operation:adoption }, {
    key:{ project, season:1, writingSessionId:session.sessionId },
    candidate:candidateOf(project, { operation:adoption }),
  })
  assert.equal(result.ok, false)
  assert.equal(result.value.progressPending, true)
  const page = await shelf({ action:'read', target:{ project, season:1, document:'writing_session' } })
  const stored = JSON.parse(page.value.text)
  assert.equal(stored.progressPending, true)
  assert.notEqual(stored.pendingProgressOperation, page.value.receipt.operation)
  const recovered = await writing.recoverSessionProgress({
    key:{ project, season:1, writingSessionId:session.sessionId }, sessionId:session.sessionId,
  })
  const recoveredValue = JSON.parse(recovered.text)
  assert.equal(recoveredValue.progressPending, false)
  assert.equal(recoveredValue.progressRef.target.episode, 1)
})

test('Session 进度与待核标记都失败时，fresh discover 仍阻断写作', async () => {
  const project = randomUUID()
  const inner = createMemoryShelf()
  let failMetadata = false
  const shelf = async command => {
    if (failMetadata && command.action === 'save' && command.target?.document === 'writing_session')
      return { ok:false, value:{ code:'unavailable', message:'作品库暂时离线' } }
    return inner(command)
  }
  const seeded = await seedWritingSession(shelf, project)
  failMetadata = true
  const author = openAuthorFlow({ shelf })
  const adoption = randomUUID()
  const result = await author.accept({ project, season:1, part:1, operation:adoption }, {
    key:{ project, season:1, writingSessionId:seeded.session.sessionId },
    candidate:candidateOf(project, { operation:adoption }),
  })
  assert.equal(result.ok, false)
  assert.equal(result.value.progressPending, true)
  await assert.rejects(
    () => seeded.writing.discoverSession({ key:{ project, season:1 }, arcId:'arc-1' }),
    /篇章 Session 进度待核/,
  )
})

test('应用用例：同操作不同正文拒绝冒充采用，正式稿保持首次正文', async () => {
  const project = randomUUID()
  const operation = randomUUID()
  const store = testShelf(project)
  const flow = openAuthorFlow({ shelf: store.shelf })
  const intent = { project, season: 1, part: 1, operation }
  const saved = await flow.accept(intent, { candidate: candidateOf(project, { operation }) })
  assert.equal(saved.ok, true)
  assert.equal(saved.value.adoption.state, 'saved')

  const conflict = await flow.accept(intent, {
    candidate: candidateOf(project, { operation, text: '另一份正文。' }),
  })
  assert.equal(conflict.ok, false)
  assert.equal(conflict.value.code, 'operation_conflict')
  assert.equal(store.saveCount(), 1)
  assert.equal((await store.shelf({ action: 'read', target: targetOf(project) })).value.text, '第一集正文。')
})

test('应用用例：版本冲突暴露 edited 并保留可回查的冲突副本，不覆盖作者已有的新稿', async () => {
  const project = randomUUID()
  const operation = randomUUID()
  const store = testShelf(project)
  const flow = openAuthorFlow({ shelf: store.shelf })
  const target = targetOf(project)
  const manual = await store.shelf({ action: 'save', target, operation: randomUUID(),
    base: { number: 0 }, text: '作者另一版。' })
  assert.equal(manual.ok, true)

  const result = await flow.accept({ project, season: 1, part: 1, operation },
    { candidate: candidateOf(project, { operation }) })
  assert.equal(result.ok, false)
  assert.equal(result.value.code, 'edited')
  assert.equal(store.saveCount(), 2)
  assert.equal((await store.shelf({ action: 'read', target })).value.text, '作者另一版。')
  const candidateCopy = await store.shelf({ action: 'lookup', target, operation })
  assert.equal(candidateCopy.value.status, 'candidate')
  assert.equal(candidateCopy.value.text, '第一集正文。')
})

test('应用用例：写后读回不一致暴露 readback_mismatch，核对一致后重放不重复保存', async () => {
  const project = randomUUID()
  const operation = randomUUID()
  const store = testShelf(project)
  const flow = openAuthorFlow({ shelf: store.shelf })
  const candidate = candidateOf(project, { operation })
  const intent = { project, season: 1, part: 1, operation }
  let reads = 0
  store.failRead(cmd => cmd.action === 'read' && ++reads === 2)

  const mismatch = await flow.accept(intent, { candidate })
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.value.code, 'readback_mismatch')
  assert.match(mismatch.value.message, /读回/)
  assert.equal(store.saveCount(), 1)

  store.failRead(() => false)
  const replay = await flow.accept(intent, { candidate })
  assert.equal(replay.ok, true)
  assert.equal(replay.value.adoption.state, 'replayed')
  assert.equal(replay.value.text, '第一集正文。')
  assert.equal(store.saveCount(), 1)
})

test('真实会话入口：关闭重开只恢复运行记录，不把候选当正式稿；采用后重开仍读回同一份稿', async t => {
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
  let agent = studioAgent({ journal, shelf: store.shelf, write })
  await agent.run({ project, season: 1, part: 1, operation, kind: 'compose',
    revision: 0, after: null, prompt: '写第一集。' }, () => {})
  assert.equal(writes, 1)
  assert.equal(store.saveCount(), 0)
  assert.equal((await store.shelf({ action: 'read', target: targetOf(project) })).value.status, 'empty')

  journal.close()
  journal = openJournal(file)
  agent = studioAgent({ journal, shelf: store.shelf,
    write: async () => { throw new Error('重开读回不应再调用模型') } })
  const restored = agent.room({ project, season: 1, part: 1 }).turns.at(-1)
  assert.equal(restored.operation, operation)
  assert.equal(restored.state, 'written')
  assert.equal(restored.body, '林夏把票放进窗缝。')
  assert.equal(candidateView(restored, emptyPage).state, 'candidate')
  assert.equal(store.saveCount(), 0)
  assert.equal(store.actions().includes('save'), false)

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
  const page = (await store.shelf({ action: 'read', target: targetOf(project) })).value
  assert.equal(page.text, '林夏把票放进窗缝。')
  assert.equal(page.receipt.operation, operation)
  const replay = await reopened.accept({ project, season: 1, part: 1, operation })
  assert.equal(replay.ok, true)
  assert.equal(replay.value.adoption.state, 'replayed')
  assert.equal(store.saveCount(), 1)
  assert.equal(writes, 1)
})

test('会话编排：首次与重复采用只走作者流保存一次，session 不重复读回判断', async t => {
  const project = randomUUID()
  const operation = randomUUID()
  const journal = openJournal(':memory:')
  t.after(() => journal.close())
  const store = testShelf(project)
  const agent = studioAgent({ journal, shelf: store.shelf, write: writeText('林夏把票放进窗缝。') })
  await agent.run({ project, season: 1, part: 1, operation, kind: 'compose',
    revision: 0, after: null, prompt: '写第一集。' }, () => {})
  store.ops.length = 0

  const adopted = await agent.accept({ project, season: 1, part: 1, operation })
  assert.equal(adopted.ok, true)
  assert.equal(adopted.value.adoption.state, 'saved')
  assert.deepEqual(store.actions(), ['read', 'read', 'read', 'save', 'read'])
  assert.equal(store.saveCount(), 1)

  store.ops.length = 0
  const replay = await agent.accept({ project, season: 1, part: 1, operation })
  assert.equal(replay.ok, true)
  assert.equal(replay.value.adoption.state, 'replayed')
  assert.deepEqual(store.actions(), ['read', 'read', 'read'])
  assert.equal(store.saveCount(), 1)
})

test('会话编排：同操作不同正文拒绝且旧基冲突交作品库留候选副本，正式头页不被覆盖', async t => {
  const project = randomUUID()
  const operation = randomUUID()
  const journal = openJournal(':memory:')
  t.after(() => journal.close())
  const store = testShelf(project)
  const agent = studioAgent({ journal, shelf: store.shelf, write: writeText('林夏把票放进窗缝。') })
  await agent.run({ project, season: 1, part: 1, operation, kind: 'compose',
    revision: 0, after: null, prompt: '写第一集。' }, () => {})
  assert.equal((await agent.accept({ project, season: 1, part: 1, operation })).value.adoption.state, 'saved')

  store.ops.length = 0
  const conflict = await agent.accept({ project, season: 1, part: 1, operation, text: '另一份正文。' })
  assert.equal(conflict.ok, false)
  assert.equal(conflict.value.code, 'operation_conflict')
  assert.deepEqual(store.actions(), ['read', 'read', 'read'])
  assert.equal(store.saveCount(), 1)

  const secondProject = randomUUID()
  const secondStore = testShelf(secondProject)
  const secondOperation = randomUUID()
  const secondAgent = studioAgent({ journal, shelf: secondStore.shelf, write: writeText('第二部候选。') })
  await secondAgent.run({ project: secondProject, season: 1, part: 1, operation: secondOperation,
    kind: 'compose', revision: 0, after: null, prompt: '写第一集。' }, () => {})
  const manual = await secondStore.shelf({ action: 'save', target: targetOf(secondProject),
    operation: randomUUID(), base: { number: 0 }, text: '作者先保存的新稿。' })
  assert.equal(manual.ok, true)
  secondStore.ops.length = 0
  const edited = await secondAgent.accept({ project: secondProject, season: 1, part: 1,
    operation: secondOperation })
  assert.equal(edited.ok, false)
  assert.equal(edited.value.code, 'edited')
  assert.deepEqual(secondStore.actions(), ['read', 'read', 'read', 'save'])
  assert.equal(secondStore.saveCount(), 2)
  assert.equal((await secondStore.shelf({ action: 'read', target: targetOf(secondProject) })).value.text,
    '作者先保存的新稿。')
  const conflictCopy = await secondStore.shelf({ action:'lookup', target:targetOf(secondProject), operation:secondOperation })
  assert.equal(conflictCopy.value.status, 'candidate')
  assert.equal(conflictCopy.value.text, '第二部候选。')
})

test('会话编排：写后读回不一致如实返回，重放同操作只核对不重复保存', async t => {
  const project = randomUUID()
  const operation = randomUUID()
  const journal = openJournal(':memory:')
  t.after(() => journal.close())
  const store = testShelf(project)
  const agent = studioAgent({ journal, shelf: store.shelf, write: writeText('林夏把票放进窗缝。') })
  await agent.run({ project, season: 1, part: 1, operation, kind: 'compose',
    revision: 0, after: null, prompt: '写第一集。' }, () => {})
  let reads = 0
  store.failRead(cmd => cmd.action === 'read' && ++reads === 4)
  store.ops.length = 0

  const mismatch = await agent.accept({ project, season: 1, part: 1, operation })
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.value.code, 'readback_mismatch')
  assert.deepEqual(store.actions(), ['read', 'read', 'read', 'save', 'read'])
  assert.equal(store.saveCount(), 1)

  store.failRead(() => false)
  store.ops.length = 0
  const replay = await agent.accept({ project, season: 1, part: 1, operation })
  assert.equal(replay.ok, true)
  assert.equal(replay.value.adoption.state, 'replayed')
  assert.deepEqual(store.actions(), ['read', 'read', 'read'])
  assert.equal(store.saveCount(), 1)
})

test('会话恢复：未结束的运行记录只恢复为已中断，不能采用也不写正式稿', async t => {
  const dir = createTempDirectory(workspaceRoot, 'author-flow-recover-')
  const file = join(dir, 'journal.sqlite')
  const project = randomUUID()
  const operation = randomUUID()
  let journal = openJournal(file)
  t.after(() => {
    try { journal.close() } catch {}
    removeTempDirectory(workspaceRoot, dir)
  })
  const request = { project, season: 1, part: 1, operation, kind: 'compose', prompt: '写第一集。',
    target: targetOf(project), base: { number: 0 }, dependencies: [],
    input: JSON.stringify({ project, season: 1, part: 1, operation, kind: 'compose' }) }
  journal.begin(request)
  journal.close()
  journal = openJournal(file)
  const store = testShelf(project)
  const agent = studioAgent({ journal, shelf: store.shelf,
    write: async () => { throw new Error('恢复不应调用模型') } })

  const turn = agent.room({ project, season: 1, part: 1 }).turns.at(-1)
  assert.equal(turn.state, 'interrupted')
  assert.equal(candidateView(turn, emptyPage).adoptable, false)
  assert.equal(store.saveCount(), 0)
  await assert.rejects(agent.accept({ project, season: 1, part: 1, operation }), RangeError)
  assert.equal(store.saveCount(), 0)
})

test('真实 HTTP 入口 /api/accept 接收采用意图并按同一操作回放', async t => {
  const project = randomUUID()
  const operation = randomUUID()
  const journal = openJournal(':memory:')
  t.after(() => journal.close())
  const store = testShelf(project)
  const agent = studioAgent({ journal, shelf: store.shelf, write: writeText('从稿纸入口写下的正文。') })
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

test('会话记录：未连接模型的 inactive 正常保存，保留 notSent 供现有提示投影', async t => {
  const project = randomUUID()
  const operation = randomUUID()
  const key = keyOf(project)
  const journal = openJournal(':memory:')
  t.after(() => journal.close())
  const store = testShelf(project)
  const agent = studioAgent({ journal, shelf: store.shelf,
    write: async () => ({ status: 'inactive', notSent: true }) })
  await agent.run({ project, season: 1, part: 1, operation, kind: 'compose',
    revision: 0, after: null, prompt: '写第一集。' }, () => {})

  const saved = journal.last(key, 1)
  assert.equal(saved.state, 'inactive')
  assert.equal(saved.meta.notSent, true)
  assert.equal(saved.body, '')
  assert.equal(store.saveCount(), 0)

  const turn = agent.room({ ...key, part: 1 }).turns.at(-1)
  assert.equal(turn.operation, operation)
  assert.equal(turn.state, 'inactive')
  assert.equal(turn.meta.notSent, true)

  const hadDocument = Object.hasOwn(globalThis, 'document')
  const previous = globalThis.document
  globalThis.document = { querySelector: () => ({}) }
  try {
    const { usageNotice, notSent } = await import('../../apps/desktop/ui/settings/usage.mjs')
    assert.equal(notSent(turn), true)
    assert.match(usageNotice(turn), /上一次模型请求未发出/)
  } finally {
    if (hadDocument) globalThis.document = previous
    else delete globalThis.document
  }
})

test('会话记录：未发送、取消、锁定等记录不能冒充候选，也不能被采用', async t => {
  const states = ['stopped', 'interrupted', 'inactive', 'exhausted', 'locked',
    'truncated', 'empty', 'unfinished', 'unverified', 'proposed']
  for (const state of states) {
    const turn = { operation: randomUUID(), kind: 'compose', state, body: '不完整片段。',
      target: targetOf(randomUUID()), base: { number: 0 }, dependencies: [], meta: {} }
    assert.throws(() => candidateReference(keyOf(turn.target.project), turn), RangeError, state)
    assert.equal(candidateView(turn, emptyPage).adoptable, false, state)
  }

  const project = randomUUID()
  const journal = openJournal(':memory:')
  t.after(() => journal.close())
  const store = testShelf(project)
  const agent = studioAgent({ journal, shelf: store.shelf,
    write: async () => ({ status: 'inactive', notSent: true }) })
  const operation = randomUUID()
  await agent.run({ project, season: 1, part: 1, operation, kind: 'compose',
    revision: 0, after: null, prompt: '写第一集。' }, () => {})
  const turn = agent.room({ project, season: 1, part: 1 }).turns.at(-1)
  assert.equal(turn.state, 'inactive')
  assert.equal(turn.meta.notSent, true)
  assert.equal(candidateView(turn, emptyPage).adoptable, false)
  store.ops.length = 0
  await assert.rejects(agent.accept({ project, season: 1, part: 1, operation }), RangeError)
  assert.equal(store.saveCount(), 0)
  assert.deepEqual(store.actions(), ['read', 'read'])
})

test('边界：session 只编排运行记录，正式保存和写后读回只由作者流承担', () => {
  const sessionSource = readFileSync(new URL('../../apps/desktop/agent/session.mjs', import.meta.url), 'utf8')
  const flowSource = readFileSync(new URL('../../apps/desktop/agent/author-flow.mjs', import.meta.url), 'utf8')
  const coreSource = readFileSync(new URL('../../apps/desktop/planning/author-flow-core.mjs', import.meta.url), 'utf8')
  const journalStateSource = readFileSync(new URL('../../apps/desktop/agent/journal-state.mjs', import.meta.url), 'utf8')
  const comparisonSource = readFileSync(new URL('../../apps/desktop/agent/comparison.mjs', import.meta.url), 'utf8')
  const editorSource = readFileSync(new URL('../../apps/desktop/ui/board/editor.mjs', import.meta.url), 'utf8')
  const impactSource = readFileSync(new URL('../../apps/desktop/ui/board/impact.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(sessionSource, /action\s*:\s*['"](?:save|restore|lookup)['"]/)
  assert.doesNotMatch(sessionSource, /\b(?:adoptionTarget|adoptionPlan|readbackCheck|manualSaveIntent|mapAdoption|verifyStored|pendingVerify)\b/)
  assert.doesNotMatch(sessionSource, /readback_mismatch|operation_conflict/)
  assert.match(sessionSource, /from '\.\/journal-state\.mjs'/)
  assert.match(sessionSource, /authorFlow\.accept\(/)
  assert.match(flowSource, /export async function applySave\(plan, shelf/)
  assert.equal((flowSource.match(/\breadbackCheck\s*\(/g) ?? []).length, 1,
    '正式保存只在唯一应用动作里做写后读回判断')
  assert.equal((flowSource.match(/await applySave\(/g) ?? []).length, 4,
    '候选采用、commit、手写保存和正式元数据都走同一个正式保存应用动作')
  assert.match(flowSource, /action:\s*'save'/)
  assert.doesNotMatch(flowSource, /\bcheckCurrent\b/, '作者流不保留候选采用与手写保存的双轨开关')
  assert.doesNotMatch(flowSource, /\bjournal\b/)
  assert.doesNotMatch(coreSource, /^import\s/m)
  assert.doesNotMatch(coreSource, /\b(?:fs|path|shelf|journal|session|fetch|randomUUID)\b/)
  assert.doesNotMatch(coreSource, /\b(?:runRecordTransition|runRecordOutcome|recoveredRunState)\b/,
    '会话运行记录生命周期不混入采用规则')
  assert.doesNotMatch(journalStateSource, /^import\s/m)
  assert.doesNotMatch(journalStateSource, /\b(?:fs|path|shelf|journal|session|fetch|randomUUID)\b/)
  assert.match(comparisonSource, /authorFlow\.accept\(/)
  assert.doesNotMatch(comparisonSource, /\bshelf\b|action\s*:\s*['"](?:save|restore|revise)['"]/,
    '对比页采用复用作者流应用入口，不直接写作品库')
  for (const [name, source] of [['editor', editorSource], ['impact', impactSource]]) {
    assert.doesNotMatch(source, /shelf\(\s*['"](?:save|restore|revise)['"]/,
      name + ' 只发保存意图，不绕过 applySave 直接写正式稿')
    assert.match(source, /saveDraft\(/)
  }
})
