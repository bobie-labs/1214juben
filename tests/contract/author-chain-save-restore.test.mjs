import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { openAuthorFlow } from '../../apps/desktop/agent/author-flow.mjs'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { candidateReference } from '../../apps/desktop/planning/author-flow-core.mjs'
import { candidateView } from '../../apps/desktop/ui/conversation/paper-state.mjs'
import { startPreview } from '../../ops/preview/host.mjs'
import { createTempDirectory, removeTempDirectory, workspaceRoot } from '../../ops/verify/temp.mjs'
import { createMemoryShelf } from './memory-shelf.mjs'

const keyOf = project => ({ project, season:1 })
const episodeTarget = (project, episode) => ({ project, season:1, episode })
const sameTarget = (a, b) => Boolean(a && b) && a.project === b.project && a.season === b.season &&
  a.episode === b.episode && a.document === b.document

function recordingShelf(project = randomUUID(), inner = createMemoryShelf()) {
  const commands = []
  const shelf = async cmd => {
    commands.push(cmd)
    if (cmd.action === 'list') return { ok:true, value:[{ id:project, title:'渡口', market:'CN' }] }
    return inner(cmd)
  }
  return {
    shelf,
    inner,
    commands,
    count: action => commands.filter(cmd => cmd.action === action).length,
    reset() { commands.length = 0 },
  }
}

// Fault injection for post-write readback only: flips on after a write command, never on pre-save checks.
function readbackFaultShelf(inner) {
  let wrote = false
  let mode = null
  const shelf = async cmd => {
    if (cmd.action === 'save' || cmd.action === 'restore') wrote = true
    const result = await inner(cmd)
    if (cmd.action === 'read' && wrote) {
      wrote = false
      if (mode === 'offline') return { ok:false, value:{ code:'offline', message:'作品库离线' } }
      if (mode === 'tamper')
        return { ok:true, value:{ ...result.value, text:result.value.text + '（读回失真）' } }
    }
    return result
  }
  return { shelf, setMode(next) { mode = next; wrote = false } }
}

function turnFor(project, operation, base, text, kind = 'compose') {
  const target = kind === 'brief' ? { project, season:1, document:'brief' } : episodeTarget(project, 1)
  return {
    operation, kind, state:'written', body:text, target, base, dependencies:[],
    ...(kind === 'brief' ? {} : { planReferences:[] }),
  }
}

function modesFor(flow, project, part) {
  return {
    candidate: (target, base, operation, text) => {
      const turn = { ...turnFor(project, operation, base, text), target }
      return flow.accept({ project, season:1, part, operation, text },
        { key:keyOf(project), candidate:candidateReference(keyOf(project), turn) })
    },
    commit: (target, base, operation, text) => flow.accept(
      { project, season:1, part:'brief', operation, text },
      { key:keyOf(project), turn:{ ...turnFor(project, operation, base, text, 'brief'), target } }),
    manual: (target, base, operation, text) =>
      flow.save({ action:'save', target, operation, base, text, dependencies:[] }),
  }
}

function assertModeOutcome(mode, result, state) {
  assert.equal(result.ok, true, mode + ' expected ok: ' + JSON.stringify(result))
  if (mode === 'manual') {
    if (state === 'superseded') assert.equal(result.value.readback.state, 'superseded')
    else assert.deepEqual(result.value.readback, { state:'confirmed' })
  } else {
    assert.equal(result.value.adoption?.state, state, mode + ' adoption state')
  }
}

test('只有一套保存和版本规则：普通候选采用、commit 与手写保存对七类判定结果一致', async t => {
  const modes = ['candidate', 'commit', 'manual']

  await t.test('首次保存与同一操作重复提交', async () => {
    const project = randomUUID()
    const store = recordingShelf(project)
    const shelf = store.shelf
    const flow = openAuthorFlow({ shelf })
    const blank = (await shelf({ action:'read', target:episodeTarget(project, 1) })).value.revision

    for (const [index, mode] of modes.entries()) {
      const target = episodeTarget(project, index + 1)
      const base = { ...blank, entry:'ep' + (index + 1) }
      const m = modesFor(flow, project, index + 1)[mode]
      const operation = randomUUID()
      const first = await m(target, base, operation, '首次保存的正文。')
      assertModeOutcome(mode, first, 'saved')
      const readAfterFirst = (await shelf({ action:'read', target })).value
      assert.equal(readAfterFirst.revision.number, 1)
      assert.equal(readAfterFirst.text, '首次保存的正文。')

      store.reset()
      const replay = await m(target, base, operation, '首次保存的正文。')
      assertModeOutcome(mode, replay, 'replayed')
      assert.equal(replay.value.revision.number, 1)
      assert.equal(store.count('save'), 0, mode + ' 重放不应再向作品库发写命令')
      assert.equal((await shelf({ action:'read', target })).value.revision.number, 1)
    }
  })

  await t.test('旧版本冲突：同一拒绝码与提示，冲突文字由作品库另存为可取回的待对照副本且不覆盖新稿', async () => {
    const project = randomUUID()
    const store = recordingShelf(project)
    const flow = openAuthorFlow({ shelf:store.shelf })
    const results = []
    for (const [index, mode] of modes.entries()) {
      const target = episodeTarget(project, index + 1)
      const zero = (await store.inner({ action:'read', target })).value.revision
      const m = modesFor(flow, project, index + 1)[mode]
      const saved = await m(target, zero, randomUUID(), '已经正式保存的一版。')
      assertModeOutcome(mode, saved, 'saved')
      const staleOperation = randomUUID()
      const stale = await m(target, zero, staleOperation, '基于旧版本写的稿。')
      assert.equal(stale.ok, false)
      assert.equal(stale.value.code, 'edited')
      assert.match(stale.value.message, /副本/)
      results.push(stale.value.message)
      const lookup = await store.inner({ action:'lookup', target, operation:staleOperation })
      assert.equal(lookup.ok, true, mode + ' 冲突文字必须已由作品库另存，供编辑器 lookup 对照')
      assert.equal(lookup.value.status, 'candidate')
      assert.equal(lookup.value.text, '基于旧版本写的稿。')
      assert.equal((await store.inner({ action:'read', target })).value.revision.number, 1)
      assert.equal((await store.inner({ action:'read', target })).value.text, '已经正式保存的一版。')
    }
    assert.equal(new Set(results).size, 1, '三种入口的旧基冲突提示必须一致: ' + JSON.stringify(results))
  })

  await t.test('旧基冲突重放：同一冲突操作再次提交仍如实返回 edited，候选与正式稿保持可读', async () => {
    const project = randomUUID()
    const store = recordingShelf(project)
    const flow = openAuthorFlow({ shelf:store.shelf })
    for (const [index, mode] of modes.entries()) {
      const target = episodeTarget(project, index + 1)
      const m = modesFor(flow, project, index + 1)[mode]
      const base = (await store.inner({ action:'read', target })).value.revision
      const saved = await m(target, base, randomUUID(), '第一版正式稿。')
      assertModeOutcome(mode, saved, 'saved')
      const staleOperation = randomUUID()
      const firstConflict = await m(target, base, staleOperation, '离线冲突稿。')
      const retryConflict = await m(target, base, staleOperation, '离线冲突稿。')
      assert.equal(firstConflict.ok, false)
      assert.equal(retryConflict.ok, false)
      assert.equal(retryConflict.value.code, 'edited')
      const storedCandidate = await store.inner({ action:'lookup', target, operation:staleOperation })
      assert.equal(storedCandidate.ok, true)
      assert.equal(storedCandidate.value.text, '离线冲突稿。')
      assert.equal((await store.inner({ action:'read', target })).value.text, '第一版正式稿。')
    }
  })

  await t.test('作品库写入异常：如实报未确认，不冒充已保存也不谎报版本冲突', async () => {
    const project = randomUUID()
    const inner = createMemoryShelf()
    const target = episodeTarget(project, 1)
    const zero = (await inner({ action:'read', target })).value.revision
    const baseOne = await inner({ action:'save', target, operation:randomUUID(), base:zero, text:'已存底稿。', dependencies:[] })
    let writes = 0
    const shelf = async cmd => {
      if (cmd.action === 'save' || cmd.action === 'restore') writes++
      if (cmd.action === 'save' || cmd.action === 'restore')
        return { ok:false, value:{ code:'offline', message:'作品库写入不可用' } }
      return inner(cmd)
    }
    const flow = openAuthorFlow({ shelf })
    for (const mode of Object.values(modesFor(flow, project, 1))) {
      const result = await mode(target, baseOne.value.revision, randomUUID(), '待保存稿。')
      assert.equal(result.ok, false)
      assert.equal(result.value.code, 'offline')
      assert.doesNotMatch(result.value.message, /已另存|已有更新/)
    }
    assert.equal(writes, 3, '三种入口都实际提交了作品库写请求，由作品库返回写入不可用')
    assert.equal((await inner({ action:'read', target })).value.text, '已存底稿。')
  })

  await t.test('已被新版覆盖的历史操作重放：识别为已存后被覆盖，不误报 edited', async () => {
    const project = randomUUID()
    const store = recordingShelf(project)
    const flow = openAuthorFlow({ shelf:store.shelf })
    for (const [index, mode] of modes.entries()) {
      const target = episodeTarget(project, index + 1)
      const base = (await store.inner({ action:'read', target })).value.revision
      const m = modesFor(flow, project, index + 1)[mode]
      const originalOperation = randomUUID()
      const first = await m(target, base, originalOperation, mode + ' 的原始稿。')
      assertModeOutcome(mode, first, 'saved')
      const newer = await flow.save({ action:'save', target, operation:randomUUID(), base:first.value.revision,
        text:'后来写入的更新稿。', dependencies:[] })
      assert.equal(newer.ok, true)
      store.reset()

      const replay = await m(target, base, originalOperation, mode + ' 的原始稿。')
      assert.equal(replay.ok, true, mode + ' 已被覆盖的原已存操作重放不应报失败: ' + JSON.stringify(replay))
      if (mode === 'manual') {
        assert.equal(replay.value.readback.state, 'superseded')
        assert.equal(replay.value.revision.number, 1)
        assert.equal(replay.value.readback.current.revision.number, 2)
        assert.equal(replay.value.readback.current.text, '后来写入的更新稿。')
      } else {
        assert.equal(replay.value.adoption?.state, 'superseded')
        assert.equal(replay.value.adoption.currentRevision, 2)
      }
      assert.equal(store.count('save'), 1, mode + ' 历史重放交由作品库幂等核对原回执且不产生新版本')
      const current = (await store.inner({ action:'read', target })).value
      assert.equal(current.revision.number, 2)
      assert.equal(current.text, '后来写入的更新稿。')
    }
  })

  await t.test('正文冲突：同操作号不同正文一律拒绝且各入口提示一致，含历史已存操作被篡改', async () => {
    const project = randomUUID()
    const store = recordingShelf(project)
    const flow = openAuthorFlow({ shelf:store.shelf })
    const headMessages = []
    for (const [index, mode] of modes.entries()) {
      const target = episodeTarget(project, index + 1)
      const base = (await store.inner({ action:'read', target })).value.revision
      const m = modesFor(flow, project, index + 1)[mode]
      const operation = randomUUID()
      assertModeOutcome(mode, await m(target, base, operation, '第一次存下的正文。'), 'saved')
      store.reset()
      const conflict = await m(target, base, operation, '同操作号换一段正文。')
      assert.equal(conflict.ok, false)
      assert.equal(conflict.value.code, 'operation_conflict')
      headMessages.push(conflict.value.message)
      assert.equal(store.count('save'), 0, mode + ' 正文冲突不应向作品库发写命令')
      assert.equal((await store.inner({ action:'read', target })).value.text, '第一次存下的正文。')

      const newer = await flow.save({ action:'save', target, operation:randomUUID(), base:{ ...base, number:1 },
        text:'后写入的新版。', dependencies:[] })
      assert.equal(newer.ok, true)
      const staleConflict = await m(target, base, operation, '覆盖后的篡改正文。')
      assert.equal(staleConflict.ok, false, mode + ' 已存历史操作换字不能当成普通版本过期')
      assert.equal(staleConflict.value.code, 'operation_conflict')
      assert.equal((await store.inner({ action:'read', target })).value.text, '后写入的新版。')
      const storedOriginal = await store.inner({ action:'lookup', target, operation })
      assert.equal(storedOriginal.value.text, '第一次存下的正文。')
    }
    assert.equal(new Set(headMessages).size, 1, '三种入口的正文冲突提示必须一致: ' + JSON.stringify(headMessages))
  })
})

test('HTTP 正式写入唯一入口：/api/shelf 不能绕过作者流直接 save 或 restore', async t => {
  for (const withAgent of [false, true]) {
    const project = randomUUID()
    const store = recordingShelf(project)
    const journal = withAgent ? openJournal(':memory:') : null
    const agent = withAgent
      ? studioAgent({ journal, shelf:store.shelf, write:async () => { throw new Error('不应调用模型') } })
      : null
    const ui = await startPreview({ shelf:store.shelf, agent })
    t.after(async () => {
      await ui.close()
      journal?.close()
    })
    const headers = { 'Content-Type':'application/json', 'X-Studio-Request':'desktop', Origin:ui.origin }
    const post = async (path, body) => {
      const response = await fetch(ui.origin + path, { method:'POST', headers, body:JSON.stringify(body) })
      return { status:response.status, body:await response.json() }
    }
    const target = episodeTarget(project, 1)
    const blank = (await post('/api/shelf', { action:'read', target })).body
    const directSave = { action:'save', target, operation:randomUUID(), base:blank.revision,
      text:'绕过作者流的直写。', dependencies:[] }

    store.reset()
    const bypass = await post('/api/shelf', directSave)
    assert.equal(bypass.status, 403, 'withAgent=' + withAgent + ' /api/shelf 不得直接执行 save')
    assert.equal(store.count('save'), 0, '/api/shelf save 请求不得到达作品库')
    assert.equal((await store.inner({ action:'read', target })).value.status, 'empty')

    const saved = await post('/api/save', directSave)
    assert.equal(saved.status, 200, JSON.stringify(saved.body))
    assert.equal(saved.body.readback.state, 'confirmed')
    assert.equal(saved.body.revision.number, 1)

    store.reset()
    const directRestore = await post('/api/shelf', {
      action:'restore', target, operation:randomUUID(), base:saved.body.revision, from:1,
    })
    assert.equal(directRestore.status, 403, '/api/shelf 不得直接执行 restore')
    assert.equal(store.count('restore'), 0)
    const revise = await post('/api/shelf', { action:'revise', project, document:'outline', text:'直写大纲' })
    assert.equal(revise.status, 403)

    const restored = await post('/api/save', {
      action:'restore', target, operation:randomUUID(), base:saved.body.revision, from:1,
    })
    assert.equal(restored.status, 200, JSON.stringify(restored.body))
    assert.equal(restored.body.readback.state, 'confirmed')
    assert.equal(restored.body.receipt.restored_from, 1)
    assert.equal((await post('/api/shelf', { action:'read', target })).body.text, directSave.text)
  }
})

test('取消运行与关闭重开：取消只留运行片段，不进正式作品库，重开后仍不可采用', async t => {
  const directory = createTempDirectory(workspaceRoot, 'author-chain-cancel-')
  const file = join(directory, 'journal.sqlite')
  const project = randomUUID()
  const target = episodeTarget(project, 2)
  const store = recordingShelf(project)
  let journal = openJournal(file)
  let emitted = null
  const write = async (settings, emit) => {
    if (settings.operation !== cancelOperation) throw new Error('意外模型调用')
    emit('雨声敲在窗沿上，写到一半先停下来保留片段。'.repeat(4))
    emitted?.()
    await new Promise(resolve => {
      if (settings.signal?.aborted) return resolve()
      settings.signal?.addEventListener('abort', () => resolve(), { once:true })
    })
    return { status:'stopped', usage:{ input:9, output:5 } }
  }
  const cancelOperation = randomUUID()
  let ui = null
  t.after(async () => {
    try { await ui?.close() } catch {}
    try { journal.close() } catch {}
    removeTempDirectory(workspaceRoot, directory)
  })

  let agent = studioAgent({ journal, shelf:store.shelf, write })
  ui = await startPreview({ shelf:store.shelf, agent })
  const headers = { 'Content-Type':'application/json', 'X-Studio-Request':'desktop', Origin:ui.origin }
  const post = async (path, body) => {
    const response = await fetch(ui.origin + path, { method:'POST', headers, body:JSON.stringify(body) })
    return { status:response.status, body:await response.json() }
  }

  const partialReady = new Promise(resolve => { emitted = resolve })
  const controller = new AbortController()
  const requestBody = { project, season:1, part:2, kind:'compose', operation:cancelOperation,
    revision:0, after:null, prompt:'写第二集雨夜。' }
  const inflight = fetch(ui.origin + '/api/write', {
    method:'POST', headers, body:JSON.stringify(requestBody), signal:controller.signal,
  }).then(response => response.text().catch(() => '')).catch(() => null)

  await partialReady
  controller.abort()
  await inflight
  await new Promise(resolve => setTimeout(resolve, 30))

  const beforeCloseRoom = await post('/api/room', { project, season:1, part:2 })
  const cancelledTurn = beforeCloseRoom.body.turns.find(item => item.operation === cancelOperation)
  assert.ok(cancelledTurn, '运行记录里应保留取消回合')
  assert.equal(cancelledTurn.state, 'stopped')
  assert.match(cancelledTurn.body, /雨声敲在窗沿上/)
  assert.equal(candidateView(cancelledTurn, { status:'empty', revision:{ number:0 }, text:'', receipt:null }).adoptable, false)
  assert.equal(store.count('save'), 0, '取消运行不得触发任何正式保存')

  const adoptCancelled = await post('/api/accept', { project, season:1, part:2, operation:cancelOperation })
  assert.equal(adoptCancelled.status, 409, '取消候选不可采用')
  assert.equal((await store.inner({ action:'read', target })).value.status, 'empty')
  assert.equal(store.count('save'), 0)

  await ui.close()
  ui = null
  journal.close()
  journal = openJournal(file)
  agent = studioAgent({ journal, shelf:store.shelf,
    write:async () => { throw new Error('重开读回与重试取消候选不得调用模型') } })
  ui = await startPreview({ shelf:store.shelf, agent })
  const reopenedPost = async (path, body) => {
    const response = await fetch(ui.origin + path, {
      method:'POST', headers:{ ...headers, Origin:ui.origin }, body:JSON.stringify(body),
    })
    return { status:response.status, body:await response.json() }
  }

  const formalAfterReopen = await reopenedPost('/api/shelf', { action:'read', target })
  assert.equal(formalAfterReopen.status, 200)
  assert.equal(formalAfterReopen.body.status, 'empty')
  assert.equal(formalAfterReopen.body.text, '')
  assert.equal(formalAfterReopen.body.revision.number, 0)
  assert.equal(store.count('save'), 0)

  const roomAfterReopen = await reopenedPost('/api/room', { project, season:1, part:2 })
  const recoveredTurn = roomAfterReopen.body.turns.find(item => item.operation === cancelOperation)
  assert.equal(recoveredTurn.state, 'stopped')
  assert.match(recoveredTurn.body, /雨声敲在窗沿上/)
  assert.equal(candidateView(recoveredTurn, formalAfterReopen.body).adoptable, false)
  const retryAdopt = await reopenedPost('/api/accept', { project, season:1, part:2, operation:cancelOperation })
  assert.equal(retryAdopt.status, 409)
  assert.equal(store.count('save'), 0)
})

test('完整作者主链：生成候选 → 展示 → 采用 → 正式保存 → 关闭 → 重开读回，贯穿重复、旧基、冲突与读回核对', async t => {
  const directory = createTempDirectory(workspaceRoot, 'author-chain-e2e-')
  const file = join(directory, 'journal.sqlite')
  const project = randomUUID()
  const store = recordingShelf(project)
  const fault = readbackFaultShelf(store.shelf)
  let journal = openJournal(file)
  let modelCalls = 0
  const textsByOperation = new Map()
  const write = async (settings, emit) => {
    modelCalls++
    const text = textsByOperation.get(settings.operation) ?? '默认候选正文。'
    emit(text)
    return { status:'written', usage:{ input:12, output:6 } }
  }
  let ui = null
  t.after(async () => {
    try { await ui?.close() } catch {}
    try { journal?.close() } catch {}
    removeTempDirectory(workspaceRoot, directory)
  })
  const makePost = origin => async (path, body) => {
    const response = await fetch(origin + path, {
      method:'POST',
      headers:{ 'Content-Type':'application/json', 'X-Studio-Request':'desktop', Origin:origin },
      body:JSON.stringify(body),
    })
    return { status:response.status, body:await response.json() }
  }
  const runCandidate = async (origin, { part, operation, revision, text }) => {
    textsByOperation.set(operation, text)
    const headers = { 'Content-Type':'application/json', 'X-Studio-Request':'desktop', Origin:origin }
    const room = await (await fetch(origin + '/api/room', {
      method:'POST', headers, body:JSON.stringify({ project, season:1, part }),
    })).json()
    const after = room.turns?.at(-1)?.operation ?? null
    const response = await fetch(origin + '/api/write', {
      method:'POST', headers,
      body:JSON.stringify({ project, season:1, part, kind:'compose', operation, revision, after, prompt:'按当前稿写。' }),
    })
    const sse = await response.text()
    assert.equal(response.status, 200, sse)
    assert.ok(sse.includes('data:'), '应走 SSE 流式返回候选')
  }

  let agent = studioAgent({ journal, shelf:fault.shelf, write })
  ui = await startPreview({ shelf:fault.shelf, agent })
  let post = makePost(ui.origin)
  const target1 = episodeTarget(project, 1)
  const target3 = episodeTarget(project, 3)

  // 1) 底稿与首次候选生成、展示（候选尚未进正式作品库）
  const baseSave = await post('/api/save', {
    action:'save', target:target1, operation:randomUUID(), base:{ number:0 }, text:'开场原稿。', dependencies:[],
  })
  assert.equal(baseSave.status, 200)
  const opA = randomUUID()
  await runCandidate(ui.origin, { part:1, operation:opA, revision:1, text:'林夏把车票放进窗缝。' })
  assert.equal(modelCalls, 1)
  const roomBefore = await post('/api/room', { project, season:1, part:1 })
  const turnA = roomBefore.body.turns.find(item => item.operation === opA)
  const pageBefore = (await post('/api/shelf', { action:'read', target:target1 })).body
  assert.equal(turnA.state, 'written')
  assert.equal(turnA.body, '林夏把车票放进窗缝。')
  assert.equal(pageBefore.text, '开场原稿。', '展示候选阶段不得把候选写进正式作品库')
  assert.equal(candidateView(turnA, pageBefore).state, 'candidate')
  assert.equal(candidateView(turnA, pageBefore).adoptable, true)

  // 2) 首次采用 → 正式保存 → 读回一致
  store.reset()
  const adopted = await post('/api/accept', { project, season:1, part:1, operation:opA })
  assert.equal(adopted.status, 200, JSON.stringify(adopted.body))
  assert.equal(adopted.body.adoption.state, 'saved')
  assert.equal(adopted.body.text, '林夏把车票放进窗缝。')
  assert.equal(adopted.body.revision.number, 2)
  assert.equal(store.count('save'), 1)
  const savedPage1 = (await post('/api/shelf', { action:'read', target:target1 })).body
  assert.equal(savedPage1.text, '林夏把车票放进窗缝。')
  assert.equal(savedPage1.receipt.operation, opA)
  assert.equal(candidateView(turnA, savedPage1).state, 'saved')
  assert.equal(candidateView(turnA, savedPage1).adoptable, false)
  assert.equal(modelCalls, 1, '采用不得重新调用模型')

  // 3) 同一操作重复提交（并发双击、顺序重放）：复用原保存、不增版本
  store.reset()
  const [double1, double2] = await Promise.all([
    post('/api/accept', { project, season:1, part:1, operation:opA }),
    post('/api/accept', { project, season:1, part:1, operation:opA }),
  ])
  assert.equal(double1.status, 200)
  assert.equal(double2.status, 200)
  assert.equal(double1.body.adoption.state, 'replayed')
  assert.equal(double2.body.adoption.state, 'replayed')
  assert.equal(store.count('save'), 0)
  const sequentialReplay = await post('/api/accept', { project, season:1, part:1, operation:opA })
  assert.equal(sequentialReplay.status, 200)
  assert.equal(sequentialReplay.body.adoption.state, 'replayed')
  assert.equal((await post('/api/shelf', { action:'read', target:target1 })).body.revision.number, 2)
  assert.equal(modelCalls, 1)

  // 4) 被后版覆盖后的重放与同操作正文冲突（作者手写推进正式稿，日志最新回合仍是 opA）
  const manualNewer = await post('/api/save', {
    action:'save', target:target1, operation:randomUUID(), base:savedPage1.revision,
    text:'作者后来手改的版本。', dependencies:[],
  })
  assert.equal(manualNewer.status, 200)
  assert.equal(manualNewer.body.revision.number, 3)

  const supersededReplay = await post('/api/accept', { project, season:1, part:1, operation:opA })
  assert.equal(supersededReplay.status, 200, '已保存过的旧采用重放应返回已存且未覆盖提示: ' + JSON.stringify(supersededReplay.body))
  assert.equal(supersededReplay.body.adoption.state, 'superseded')
  assert.equal(supersededReplay.body.revision.number, 3)
  assert.equal((await post('/api/shelf', { action:'read', target:target1 })).body.text, '作者后来手改的版本。')

  const conflictOnOldOp = await post('/api/accept', {
    project, season:1, part:1, operation:opA, text:'借原操作号塞入不同正文。',
  })
  assert.equal(conflictOnOldOp.status, 409)
  assert.equal(conflictOnOldOp.body.code, 'operation_conflict')
  assert.equal((await post('/api/shelf', { action:'read', target:target1 })).body.text, '作者后来手改的版本。')

  // 5) 旧版本冲突：新候选在生成后遇到作者手改，采用被拒且正式稿不变；手写旧基与采用旧基同规则
  const opB = randomUUID()
  await runCandidate(ui.origin, { part:1, operation:opB, revision:3, text:'第二版候选正文。' })
  assert.equal(modelCalls, 2)
  const manualAgain = await post('/api/save', {
    action:'save', target:target1, operation:randomUUID(), base:manualNewer.body.revision,
    text:'作者再次改稿。', dependencies:[],
  })
  assert.equal(manualAgain.status, 200)
  const staleAccept = await post('/api/accept', { project, season:1, part:1, operation:opB })
  assert.equal(staleAccept.status, 409)
  assert.equal(staleAccept.body.code, 'edited')
  assert.match(staleAccept.body.message, /副本/)
  assert.equal((await post('/api/shelf', { action:'read', target:target1 })).body.text, '作者再次改稿。')
  const staleLookup = await post('/api/shelf', { action:'lookup', target:target1, operation:opB })
  assert.equal(staleLookup.status, 200)
  assert.equal(staleLookup.body.status, 'candidate')
  assert.equal(staleLookup.body.text, '第二版候选正文。')

  const staleManualOperation = randomUUID()
  const staleManual = await post('/api/save', {
    action:'save', target:target1, operation:staleManualOperation, base:manualNewer.body.revision,
    text:'手写旧基冲突稿。', dependencies:[],
  })
  assert.equal(staleManual.status, 409)
  assert.equal(staleManual.body.code, 'edited')
  assert.equal(staleManual.body.message, staleAccept.body.message, '手写与采用遇到旧基版本必须走同一规则与同一提示')
  const [manualProposal, manualCurrent] = await Promise.all([
    post('/api/shelf', { action:'lookup', target:target1, operation:staleManualOperation }),
    post('/api/shelf', { action:'read', target:target1 }),
  ])
  assert.equal(manualProposal.status, 200, '编辑器收到 edited 后 lookup 必须能拿到本次修改正文')
  assert.equal(manualProposal.body.text, '手写旧基冲突稿。')
  assert.equal(manualCurrent.status, 200)
  assert.equal(manualCurrent.body.text, '作者再次改稿。')

  // 6) 读回失真与重试：写后读回不一致如实报错，同操作重试只核对不另存也不重新生成
  const target4 = episodeTarget(project, 4)
  const saveOn4 = { action:'save', target:target4, operation:randomUUID(), base:{ number:0 },
    text:'读回必须核对的稿。', dependencies:[] }
  fault.setMode('tamper')
  const tampered = await post('/api/save', saveOn4)
  assert.equal(tampered.status, 409, JSON.stringify(tampered.body))
  assert.equal(tampered.body.code, 'readback_mismatch')
  assert.equal((await store.inner({ action:'read', target:target4 })).value.text, '读回必须核对的稿。')
  store.reset()
  const retriedSave = await post('/api/save', saveOn4)
  assert.equal(retriedSave.status, 200)
  assert.equal(retriedSave.body.readback.state, 'confirmed')
  assert.equal(retriedSave.body.revision.number, 1)
  assert.equal(store.count('save'), 0, '读回失真后的同操作重试不应重复写新版本')
  fault.setMode(null)

  // 另在第 3 集正常生成并采用一版，用于重开后核对「候选已采用」展示态
  const opC = randomUUID()
  await runCandidate(ui.origin, { part:3, operation:opC, revision:0, text:'第三集正式采用稿。' })
  const adoptedC = await post('/api/accept', { project, season:1, part:3, operation:opC })
  assert.equal(adoptedC.status, 200, JSON.stringify(adoptedC.body))
  assert.equal(adoptedC.body.adoption.state, 'saved')
  assert.equal(modelCalls, 3)

  // 7) 关闭 → 重开 → 从正式作品库读回结果
  await ui.close()
  ui = null
  journal.close()
  journal = openJournal(file)
  agent = studioAgent({ journal, shelf:fault.shelf,
    write:async () => { throw new Error('重开读回与重放不得重新调用模型') } })
  ui = await startPreview({ shelf:fault.shelf, agent })
  post = makePost(ui.origin)

  const reopenedPage3 = (await post('/api/shelf', { action:'read', target:target3 })).body
  assert.equal(reopenedPage3.text, '第三集正式采用稿。')
  assert.equal(reopenedPage3.revision.number, 1)
  assert.equal(reopenedPage3.receipt.operation, opC)
  const room3 = await post('/api/room', { project, season:1, part:3 })
  const turnC = room3.body.turns.find(item => item.operation === opC)
  assert.equal(turnC.state, 'written')
  assert.equal(candidateView(turnC, reopenedPage3).state, 'saved')
  assert.equal(candidateView(turnC, reopenedPage3).adoptable, false)

  store.reset()
  const replayAfterReopen = await post('/api/accept', { project, season:1, part:3, operation:opC })
  assert.equal(replayAfterReopen.status, 200)
  assert.equal(replayAfterReopen.body.adoption.state, 'replayed')
  assert.equal(store.count('save'), 0)
  assert.equal((await post('/api/shelf', { action:'read', target:target3 })).body.revision.number, 1)

  // 第 1 集日志里最新回合是未采用的候选 opB，但重开后正式稿必须读正式作品库的手改版而不是日志候选正文
  const reopenedPage1 = (await post('/api/shelf', { action:'read', target:target1 })).body
  assert.equal(reopenedPage1.text, '作者再次改稿。')
  assert.equal(reopenedPage1.revision.number, manualAgain.body.revision.number)
  const room1 = await post('/api/room', { project, season:1, part:1 })
  const lastTurn1 = room1.body.turns.at(-1)
  assert.equal(lastTurn1.operation, opB)
  assert.equal(lastTurn1.body, '第二版候选正文。')
  assert.equal(candidateView(lastTurn1, reopenedPage1).adoptable, false)
  assert.notEqual(reopenedPage1.text, lastTurn1.body, '重开后正式正文不得取自会话日志候选')
})

test('G4 离线隔离切片：手改第1集正式保存后关闭重开，第2集写作读取新事实并正式保存', async t => {
  const directory = createTempDirectory(workspaceRoot, 'author-g4-reopen-')
  const file = join(directory, 'journal.sqlite')
  const project = randomUUID()
  const store = recordingShelf(project)
  const fact = '档案员把票号 71 写进更正单。'
  let journal = openJournal(file)
  let ui = null
  let modelCalls = 0
  let assembledMessages = ''
  const write = async (settings, emit) => {
    modelCalls++
    assembledMessages = JSON.stringify(settings.messages)
    emit('第2集承接票号 71，档案员继续追查更正回执。')
    return { status:'written', usage:{ input:12, output:8 } }
  }
  t.after(async () => {
    try { await ui?.close() } catch {}
    try { journal?.close() } catch {}
    removeTempDirectory(workspaceRoot, directory)
  })
  const makePost = origin => async (path, body) => {
    const response = await fetch(origin + path, {
      method:'POST',
      headers:{ 'Content-Type':'application/json', 'X-Studio-Request':'desktop', Origin:origin },
      body:JSON.stringify(body),
    })
    return { status:response.status, body:await response.json() }
  }

  let agent = studioAgent({ journal, shelf:store.shelf, write })
  ui = await startPreview({ shelf:store.shelf, agent })
  let post = makePost(ui.origin)
  const target1 = episodeTarget(project, 1)
  const target2 = episodeTarget(project, 2)
  const manual = await post('/api/save', {
    action:'save', target:target1, operation:randomUUID(), base:{ number:0 }, text:fact, dependencies:[],
  })
  assert.equal(manual.status, 200, JSON.stringify(manual.body))
  assert.equal(manual.body.text, fact)
  assert.equal(manual.body.revision.number, 1)

  await ui.close()
  ui = null
  journal.close()
  journal = openJournal(file)
  agent = studioAgent({ journal, shelf:store.shelf, write })
  ui = await startPreview({ shelf:store.shelf, agent })
  post = makePost(ui.origin)

  const operation = randomUUID()
  await agent.run({ project, season:1, part:2, operation, kind:'compose', revision:0,
    after:null, prompt:'按第1集已保存事实写第2集。' }, () => {})
  assert.equal(modelCalls, 1)
  assert.equal(assembledMessages.includes(fact), true, '重开后的第2集装配必须带入第1集手改事实')
  const candidate = agent.room({ project, season:1, part:2 }).turns.at(-1)
  assert.equal(candidate.state, 'written')
  assert.equal(candidate.body, '第2集承接票号 71，档案员继续追查更正回执。')

  const accepted = await agent.accept({ project, season:1, part:2, operation })
  assert.equal(accepted.ok, true, JSON.stringify(accepted))
  assert.equal(accepted.value.adoption.state, 'saved')
  const page2 = (await post('/api/shelf', { action:'read', target:target2 })).body
  assert.equal(page2.text, candidate.body)
  assert.equal(page2.revision.number, 1)
  assert.equal((await post('/api/shelf', { action:'read', target:target1 })).body.text, fact)

  await ui.close()
  ui = null
  journal.close()
  journal = openJournal(file)
  agent = studioAgent({ journal, shelf:store.shelf,
    write:async () => { throw new Error('重开读回不得重新调用模型') } })
  ui = await startPreview({ shelf:store.shelf, agent })
  post = makePost(ui.origin)
  const reopened1 = (await post('/api/shelf', { action:'read', target:target1 })).body
  const reopened2 = (await post('/api/shelf', { action:'read', target:target2 })).body
  assert.equal(reopened1.text, fact)
  assert.equal(reopened1.revision.number, 1)
  assert.equal(reopened2.text, candidate.body)
  assert.equal(reopened2.revision.number, 1)
  assert.equal(reopened2.receipt.operation, operation)
})
