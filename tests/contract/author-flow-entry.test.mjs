import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { startPreview } from '../../ops/preview/host.mjs'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { createTempDirectory, removeTempDirectory, workspaceRoot } from '../../ops/verify/temp.mjs'
import { createMemoryShelf } from './memory-shelf.mjs'

function client(origin) {
  const headers = { 'Content-Type':'application/json', 'X-Studio-Request':'desktop', Origin:origin }
  return async (path, body) => {
    const response = await fetch(origin + path, { method:'POST', headers, body:JSON.stringify(body) })
    return { status:response.status, body:await response.json() }
  }
}

test('真实 HTTP 入口 /api/save：正式保存、重放、冲突、恢复与关闭重开读回', async t => {
  const directory = createTempDirectory(workspaceRoot, 'author-entry-')
  const file = join(directory, 'journal.sqlite')
  const project = randomUUID()
  const target = { project, season:1, episode:1 }
  const shelf = createMemoryShelf()
  let journal = openJournal(file)
  let agent = studioAgent({ journal, shelf, write:async () => { throw new Error('保存不应调用模型') } })
  let ui = await startPreview({ shelf, agent })
  t.after(async () => {
    try { await ui?.close() } catch {}
    try { journal?.close() } catch {}
    removeTempDirectory(workspaceRoot, directory)
  })
  const post = client(ui.origin)

  const blank = await post('/api/shelf', { action:'read', target })
  assert.equal(blank.status, 200)
  assert.equal(blank.body.status, 'empty')
  const operation = randomUUID()
  const request = {
    action:'save', target, operation, base:blank.body.revision, text:'手写第一版。', dependencies:[],
  }
  const directWrite = await post('/api/shelf', request)
  assert.equal(directWrite.status, 403, '/api/shelf 不得绕过作者流直接写正式稿')
  assert.equal((await post('/api/shelf', { action:'read', target })).body.status, 'empty')

  const saved = await post('/api/save', request)
  assert.equal(saved.status, 200, JSON.stringify(saved.body))
  assert.equal(saved.body.status, 'saved')
  assert.equal(saved.body.revision.number, 1)
  assert.equal(saved.body.text, '手写第一版。')
  assert.equal(saved.body.receipt.operation, operation)
  assert.deepEqual(saved.body.readback, { state:'confirmed' })

  const replay = await post('/api/save', request)
  assert.equal(replay.status, 200, JSON.stringify(replay.body))
  assert.equal(replay.body.revision.number, 1)
  assert.equal(replay.body.readback.state, 'confirmed')

  const conflict = await post('/api/save', { ...request, text:'同一操作的另一段。' })
  assert.equal(conflict.status, 409)
  assert.equal(conflict.body.code, 'operation_conflict')
  assert.equal((await post('/api/shelf', { action:'read', target })).body.text, '手写第一版。')

  const stale = await post('/api/save', { ...request, operation:randomUUID(), text:'旧基稿。' })
  assert.equal(stale.status, 409)
  assert.equal(stale.body.code, 'edited')
  assert.equal((await post('/api/shelf', { action:'read', target })).body.text, '手写第一版。')

  const secondRequest = {
    action:'save', target, operation:randomUUID(), base:saved.body.revision,
    text:'手写第二版。', dependencies:[],
  }
  const second = await post('/api/save', secondRequest)
  assert.equal(second.status, 200, JSON.stringify(second.body))
  assert.equal(second.body.revision.number, 2)

  const superseded = await post('/api/save', request)
  assert.equal(superseded.status, 200, JSON.stringify(superseded.body))
  assert.equal(superseded.body.revision.number, 1)
  assert.equal(superseded.body.readback.state, 'superseded')
  assert.equal(superseded.body.readback.current.revision.number, 2)
  assert.equal(superseded.body.readback.current.text, '手写第二版。')

  const restored = await post('/api/save', {
    action:'restore', target, operation:randomUUID(), base:second.body.revision, from:1,
  })
  assert.equal(restored.status, 200, JSON.stringify(restored.body))
  assert.equal(restored.body.revision.number, 3)
  assert.equal(restored.body.text, '手写第一版。')
  assert.equal(restored.body.readback.state, 'confirmed')

  await ui.close()
  journal.close()
  journal = openJournal(file)
  agent = studioAgent({ journal, shelf, write:async () => { throw new Error('重开读回不应调用模型') } })
  ui = await startPreview({ shelf, agent })
  const reopenedPost = client(ui.origin)
  const read = await reopenedPost('/api/shelf', { action:'read', target })
  assert.equal(read.status, 200)
  assert.equal(read.body.revision.number, 3)
  assert.equal(read.body.text, '手写第一版。')
  assert.equal(read.body.receipt.operation, restored.body.receipt.operation)
})

test('真实 HTTP 入口：篇章 Session 与作者交接走正式作品库', async t => {
  const shelf = createMemoryShelf()
  const journal = openJournal(':memory:')
  const agent = studioAgent({ journal, shelf, write:async () => { throw new Error('不应调用模型') } })
  const ui = await startPreview({ shelf, agent })
  t.after(async () => { await ui.close(); journal.close() })
  const post = client(ui.origin)
  const project = randomUUID()
  const key = { project, season:1 }
  const mapTarget = { project, document:'map' }
  const mapBlank = await post('/api/shelf', { action:'read', target:mapTarget })
  await post('/api/save', { action:'save', target:mapTarget, operation:randomUUID(), base:mapBlank.body.revision,
    text:JSON.stringify({ format:1, project, entries:[{ id:'arc-1', project, layer:'arc', kind:'arc', body:'第一篇',
      parent:null, position:null, range:{ start:{season:1,episode:1}, end:{season:1,episode:50} }, status:'adopted',
      source:{kind:'author'}, revision:1, dependencies:[] }] }), dependencies:[] })
  const episodeTarget = { project, season:1, episode:50 }
  const episodeBlank = await post('/api/shelf', { action:'read', target:episodeTarget })
  const episodeSaved = await post('/api/save', { action:'save', target:episodeTarget, operation:randomUUID(),
    base:episodeBlank.body.revision, text:'篇末正式稿。', dependencies:[] })
  assert.equal(episodeSaved.status, 200, JSON.stringify(episodeSaved.body))
  const missingStructure = await post('/api/writing-session', {
    action:'open', ...key, arcId:'missing-arc', seasonStart:1, seasonEnd:50,
    structureRefs:[{ target:{ project, document:'map', entry:'missing-arc' }, revision:{ number:999 } }],
  })
  assert.equal(missingStructure.status, 409)
  assert.match(missingStructure.body.message, /正式引用的故事地图不存在/)
  const opened = await post('/api/writing-session', {
    action:'open', ...key, arcId:'arc-1', seasonStart:1, seasonEnd:50,
    structureRefs:[{ target:{ project, document:'map', entry:'arc-1' }, revision:{ number:1 } }],
  })
  assert.equal(opened.status, 200, JSON.stringify(opened.body))
  assert.equal(opened.body.status, 'saved')
  assert.equal(opened.body.text.includes('writing_session'), true)
  assert.equal(JSON.parse(opened.body.text).creationOperation, opened.body.receipt.operation)

  const duplicate = await post('/api/writing-session', { action:'open', ...key, arcId:'arc-1' })
  assert.equal(duplicate.status, 409)

  const missingProgress = await post('/api/writing-session', {
    action:'close', ...key, sessionId:JSON.parse(opened.body.text).sessionId,
    progressRef:{ target:{ project, season:1, episode:99 }, revision:{ number:1 } },
  })
  assert.equal(missingProgress.status, 409)
  assert.match(missingProgress.body.message, /正式引用的稿件不存在/)

  const closed = await post('/api/writing-session', {
    action:'close', ...key, sessionId:JSON.parse(opened.body.text).sessionId,
    progressRef:{ target:{ project, season:1, episode:50 }, revision:{ number:1 } },
  })
  assert.equal(closed.status, 200, JSON.stringify(closed.body))
  assert.equal(JSON.parse(closed.body.text).status, 'closed')

  const missingSource = await post('/api/author-handoff', {
    ...key, handoff:{ handoffId:randomUUID(), fromArcId:'arc-1', toArcId:'arc-2',
      confirmedFacts:[], unresolvedItems:[], downstreamConstraints:[], commitments:[], exclusions:[] },
    confirmedFormalRevision:{ number:1 },
    sourceRefs:[{ target:{ project, season:1, episode:99 }, revision:{ number:1 } }],
  })
  assert.equal(missingSource.status, 409)
  assert.match(missingSource.body.message, /正式引用的稿件不存在/)

  const handoff = await post('/api/author-handoff', {
    ...key, handoff:{ handoffId:randomUUID(), fromArcId:'arc-1', toArcId:'arc-2',
    confirmedFacts:['门已锁'], unresolvedItems:['谁拿走钥匙'], downstreamConstraints:['下一篇先查钥匙'],
      commitments:['守住门'], exclusions:[] },
    confirmedFormalRevision:{ number:1 },
    sourceRefs:[{ target:{ project, season:1, episode:50 }, revision:{ number:1 } }],
  })
  assert.equal(handoff.status, 200, JSON.stringify(handoff.body))
  const handoffText = JSON.parse(handoff.body.text)
  assert.equal(handoffText.kind, 'author_handoff')
  assert.equal(handoffText.authorConfirmation.sourceOperation, null)
  assert.equal(typeof handoffText.authorConfirmation.contentSha256, 'string')
})

test('篇章 Session 让连续各集共用同一条对话历史选择键', () => {
  const journal = openJournal(':memory:')
  const project = randomUUID()
  const writingSessionId = randomUUID()
  const first = { project, season:1, part:1, writingSessionId, operation:randomUUID(), kind:'compose',
    prompt:'第1集', base:{ number:0 }, target:{ project, season:1, episode:1 } }
  const second = { project, season:1, part:2, writingSessionId, operation:randomUUID(), kind:'compose',
    prompt:'第2集', base:{ number:0 }, target:{ project, season:1, episode:2 } }
  journal.begin(first)
  journal.record(first.operation, 'written', '第一集回合', {})
  journal.begin(second)
  journal.record(second.operation, 'written', '第二集回合', {})
  assert.deepEqual(journal.page({ project, season:1, writingSessionId }, null).map(turn => turn.body),
    ['第一集回合', '第二集回合'])
  journal.close()
})

test('真实 HTTP 入口 /api/save：依据确认的引用历史经同一作者保存入口留版并读回', async t => {
  const shelf = createMemoryShelf()
  const ui = await startPreview({ shelf })
  t.after(async () => { await ui.close() })
  const post = client(ui.origin)
  const project = randomUUID()
  const target = { project, season:1, episode:1 }
  const refs = [{ target:{ project, season:1, document:'map', entry:'ep1' }, revision:{ number:1 } }]
  const blank = await post('/api/shelf', { action:'read', target })
  const firstOperation = randomUUID()
  const first = await post('/api/save', {
    action:'save', target, operation:firstOperation, base:blank.body.revision,
    text:'带依据的正文。', references:refs,
  })
  assert.equal(first.status, 200, JSON.stringify(first.body))
  assert.equal(first.body.revision.number, 1)
  assert.deepEqual(first.body.receipt.references, refs)
  assert.equal(first.body.readback.state, 'confirmed')

  const kept = [...refs, { target:{ project, season:1, document:'map', entry:'ep2' }, revision:{ number:2 } }]
  const secondOperation = randomUUID()
  const second = await post('/api/save', {
    action:'save', target, operation:secondOperation, base:first.body.revision,
    text:'带依据的正文。', references:kept,
  })
  assert.equal(second.status, 200, JSON.stringify(second.body))
  assert.equal(second.body.revision.number, 2)
  assert.deepEqual(second.body.receipt.references, kept)
  assert.equal(second.body.readback.state, 'confirmed')
  const read = await post('/api/shelf', { action:'read', target })
  assert.equal(read.body.revision.number, 2)
  assert.deepEqual(read.body.receipt.references, kept)
})

test('真实 HTTP 入口 /api/save：无编剧的离线页面也能保存并读回一致', async t => {
  const shelf = createMemoryShelf()
  const ui = await startPreview({ shelf })
  t.after(async () => { await ui.close() })
  const post = client(ui.origin)
  const project = randomUUID()
  const target = { project, season:1, episode:1 }
  const blank = await post('/api/shelf', { action:'read', target })
  const operation = randomUUID()
  const saved = await post('/api/save', {
    action:'save', target, operation, base:blank.body.revision, text:'离线手写稿。', dependencies:[],
  })
  assert.equal(saved.status, 200, JSON.stringify(saved.body))
  assert.equal(saved.body.text, '离线手写稿。')
  assert.equal(saved.body.readback.state, 'confirmed')
  const read = await post('/api/shelf', { action:'read', target })
  assert.equal(read.body.text, '离线手写稿。')
  assert.equal(read.body.revision.number, 1)
  const invalid = await post('/api/save', { action:'save', target })
  assert.equal(invalid.status, 409)
  assert.match(invalid.body.message, /操作与当前作品不一致/)
})

test('真实 HTTP 入口 /api/save：读回不一致和读回失败返回真实错误，重放同操作可核对', async t => {
  const memory = createMemoryShelf()
  let tamperRead = false
  let failRead = false
  let readsAfterSave = 0
  let wroteSinceRead = false
  const shelf = async request => {
    const result = await memory(request)
    if ((request.action === 'save' || request.action === 'restore') && result.ok) wroteSinceRead = true
    if (request.action === 'read' && wroteSinceRead && readsAfterSave === 0) {
      wroteSinceRead = false
      readsAfterSave++
      if (failRead) return { ok:false, value:{ code:'offline', message:'作品库离线' } }
      if (tamperRead) return { ok:true, value:{ ...result.value, text:'读回被改的正文。' } }
    }
    return result
  }
  const journal = openJournal(':memory:')
  const agent = studioAgent({ journal, shelf, write:async () => { throw new Error('保存不应调用模型') } })
  const ui = await startPreview({ shelf, agent })
  t.after(async () => {
    try { await ui.close() } catch {}
    try { journal.close() } catch {}
  })
  const post = client(ui.origin)
  const project = randomUUID()
  const target = { project, season:1, episode:1 }
  const blank = await post('/api/shelf', { action:'read', target })
  const request = {
    action:'save', target, operation:randomUUID(), base:blank.body.revision, text:'必须核对回执的正文。', dependencies:[],
  }

  readsAfterSave = 0
  tamperRead = true
  const mismatch = await post('/api/save', request)
  assert.equal(mismatch.status, 409, JSON.stringify(mismatch.body))
  assert.equal(mismatch.body.code, 'readback_mismatch')
  assert.match(mismatch.body.message, /不一致/)
  assert.equal((await memory({ action:'read', target })).value.text, '必须核对回执的正文。')

  readsAfterSave = 0
  tamperRead = false
  failRead = true
  const retryTarget = { project, season:1, episode:2 }
  const retryBlank = (await memory({ action:'read', target:retryTarget })).value.revision
  const retryRequest = {
    action:'save', target:retryTarget, operation:randomUUID(), base:retryBlank,
    text:'读回失败后仍可核对的正文。', dependencies:[],
  }
  const unconfirmed = await post('/api/save', retryRequest)
  assert.equal(unconfirmed.status, 409, JSON.stringify(unconfirmed.body))
  assert.equal(unconfirmed.body.code, 'verify')
  assert.match(unconfirmed.body.message, /写后读回失败/)
  assert.match(unconfirmed.body.message, /作品库离线/)
  assert.equal((await memory({ action:'read', target:retryTarget })).value.revision.number, 1)

  readsAfterSave = 1
  failRead = false
  const retried = await post('/api/save', retryRequest)
  assert.equal(retried.status, 200, JSON.stringify(retried.body))
  assert.equal(retried.body.revision.number, 1)
  assert.equal(retried.body.readback.state, 'confirmed')
  assert.equal((await memory({ action:'read', target:retryTarget })).value.revision.number, 1)
})
