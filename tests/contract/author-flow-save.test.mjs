import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openAuthorFlow } from '../../apps/desktop/agent/author-flow.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { candidateReference } from '../../apps/desktop/planning/author-flow-core.mjs'
import { createMemoryShelf } from './memory-shelf.mjs'

const targetOf = project => ({ project, season:1, episode:1 })
const saveRequest = (target, base, text, operation = randomUUID()) => ({
  action:'save', target, operation, base, text, dependencies:[],
})

test('正式保存应用用例：保存/恢复写后读回一致，重放同操作不增版本，旧基稿与空稿不覆盖', async () => {
  const shelf = createMemoryShelf()
  const flow = openAuthorFlow({ shelf })
  const project = randomUUID()
  const target = targetOf(project)
  const blank = (await shelf({ action:'read', target })).value.revision
  const firstRequest = saveRequest(target, blank, '手写第一版。')
  shelf.log.length = 0

  const first = await flow.save(firstRequest)
  assert.equal(first.ok, true)
  assert.deepEqual(first.value.readback, { state:'confirmed' })
  assert.equal(first.value.revision.number, 1)
  assert.equal(first.value.text, '手写第一版。')
  assert.equal(first.value.receipt.operation, firstRequest.operation)
  assert.deepEqual(shelf.log.map(item => item.action), ['read', 'save', 'read'])

  const replay = await flow.save(firstRequest)
  assert.equal(replay.ok, true)
  assert.equal(replay.value.revision.number, 1)
  assert.deepEqual(replay.value.readback, { state:'confirmed' })
  assert.equal((await shelf({ action:'read', target })).value.revision.number, 1)

  const conflict = await flow.save({ ...firstRequest, text:'同一操作的另一段。' })
  assert.equal(conflict.ok, false)
  assert.equal(conflict.value.code, 'operation_conflict')
  assert.equal((await shelf({ action:'read', target })).value.text, '手写第一版。')

  const stale = await flow.save(saveRequest(target, blank, '旧基版本。'))
  assert.equal(stale.ok, false)
  assert.equal(stale.value.code, 'edited')
  assert.equal((await shelf({ action:'read', target })).value.text, '手写第一版。')

  const secondRequest = saveRequest(target, first.value.revision, '手写第二版。')
  const second = await flow.save(secondRequest)
  assert.equal(second.ok, true)
  assert.equal(second.value.revision.number, 2)

  const superseded = await flow.save(firstRequest)
  assert.equal(superseded.ok, true)
  assert.equal(superseded.value.revision.number, 1)
  assert.equal(superseded.value.readback.state, 'superseded')
  assert.equal(superseded.value.readback.current.revision.number, 2)
  assert.equal(superseded.value.readback.current.text, '手写第二版。')
  assert.equal((await shelf({ action:'read', target })).value.revision.number, 2)

  const restoreRequest = { action:'restore', target, operation:randomUUID(), base:second.value.revision, from:1 }
  const restored = await flow.save(restoreRequest)
  assert.equal(restored.ok, true)
  assert.deepEqual(restored.value.readback, { state:'confirmed' })
  assert.equal(restored.value.revision.number, 3)
  assert.equal(restored.value.text, '手写第一版。')
  assert.equal(restored.value.receipt.restored_from, 1)
  const restoreReplay = await flow.save(restoreRequest)
  assert.equal(restoreReplay.ok, true)
  assert.equal(restoreReplay.value.revision.number, 3)
  assert.equal((await shelf({ action:'read', target })).value.revision.number, 3)

  const empty = await flow.save(saveRequest(target, restored.value.revision, '   '))
  assert.equal(empty.ok, false)
  assert.equal(empty.value.code, 'empty')
  assert.equal((await shelf({ action:'read', target })).value.revision.number, 3)

  const summaryTarget = { project, season:1, document:'summary' }
  const summaryBlank = (await shelf({ action:'read', target:summaryTarget })).value.revision
  const summarySaved = await flow.save(saveRequest(summaryTarget, summaryBlank, '总结一。'))
  assert.equal(summarySaved.ok, true)
  const staleDependency = await flow.save({
    ...saveRequest(target, restored.value.revision, '依赖已过期的稿。'),
    dependencies:[{ target:summaryTarget, revision:summaryBlank }],
  })
  assert.equal(staleDependency.ok, false)
  assert.equal(staleDependency.value.code, 'stale_inputs')
  assert.equal((await shelf({ action:'read', target })).value.revision.number, 3)

  await assert.rejects(() => flow.save({ action:'save', target, operation:'bad', base:blank, text:'x' }), RangeError)
  await assert.rejects(() => flow.save({ action:'restore', target, operation:randomUUID(), base:blank, from:0 }), RangeError)
})

test('正式保存应用用例：并发重复提交只落一版，不产生第二个修订', async () => {
  const shelf = createMemoryShelf()
  const flow = openAuthorFlow({ shelf })
  const project = randomUUID()
  const target = targetOf(project)
  const blank = (await shelf({ action:'read', target })).value.revision
  const request = saveRequest(target, blank, '并发提交正文。')
  const [left, right] = await Promise.all([flow.save(request), flow.save(request)])
  assert.equal(left.ok, true)
  assert.equal(right.ok, true)
  assert.equal(left.value.revision.number, 1)
  assert.equal(right.value.revision.number, 1)
  assert.equal(left.value.receipt.operation, request.operation)
  assert.equal(right.value.receipt.operation, request.operation)
  const page = (await shelf({ action:'read', target })).value
  assert.equal(page.revision.number, 1)
  assert.equal(page.text, '并发提交正文。')
})

test('正式保存应用用例：保存失败原样返回，读回失败与读回不一致不假成功', async () => {
  const memory = createMemoryShelf()
  const project = randomUUID()
  const target = targetOf(project)
  const blank = (await memory({ action:'read', target })).value.revision

  let failSave = true
  let failRead = false
  let tamperRead = false
  let throwSave = false
  let readsAfterSave = 0
  let wroteSinceRead = false
  const shelf = async request => {
    if (request.action === 'save' && throwSave) {
      throwSave = false
      throw new Error('子进程失联')
    }
    if (request.action === 'save' && failSave) {
      failSave = false
      return { ok:false, value:{ code:'storage', message:'磁盘已满' } }
    }
    const result = await memory(request)
    if ((request.action === 'save' || request.action === 'restore') && result.ok) wroteSinceRead = true
    if (request.action === 'read' && wroteSinceRead && readsAfterSave === 0) {
      wroteSinceRead = false
      readsAfterSave++
      if (failRead) return { ok:false, value:{ code:'offline', message:'作品库离线' } }
      if (tamperRead) return { ok:true, value:{ ...result.value, text:'被换掉的读回。' } }
    }
    return result
  }
  const flow = openAuthorFlow({ shelf })
  const request = saveRequest(target, blank, '必须确认保存的正文。')

  const failed = await flow.save(request)
  assert.equal(failed.ok, false)
  assert.equal(failed.value.code, 'storage')
  assert.equal(failed.value.message, '磁盘已满')
  assert.equal((await memory({ action:'read', target })).value.status, 'empty')

  throwSave = true
  const thrown = await flow.save(request)
  assert.equal(thrown.ok, false)
  assert.equal(thrown.value.code, 'verify')
  assert.match(thrown.value.message, /保存请求未完成/)
  assert.match(thrown.value.message, /子进程失联/)
  assert.equal((await memory({ action:'read', target })).value.status, 'empty')

  readsAfterSave = 0
  failRead = true
  const unconfirmed = await flow.save(request)
  assert.equal(unconfirmed.ok, false)
  assert.equal(unconfirmed.value.code, 'verify')
  assert.match(unconfirmed.value.message, /写后读回失败/)
  assert.match(unconfirmed.value.message, /作品库离线/)
  const savedDespiteReadFailure = (await memory({ action:'read', target })).value
  assert.equal(savedDespiteReadFailure.text, '必须确认保存的正文。')
  assert.equal(savedDespiteReadFailure.revision.number, 1)

  readsAfterSave = 1
  const retried = await flow.save(request)
  assert.equal(retried.ok, true)
  assert.deepEqual(retried.value.readback, { state:'confirmed' })
  assert.equal(retried.value.revision.number, 1)

  const tamperedTarget = targetOf(randomUUID())
  const tamperedBlank = (await memory({ action:'read', target:tamperedTarget })).value.revision
  failRead = false
  readsAfterSave = 0
  tamperRead = true
  const mismatch = await flow.save(saveRequest(tamperedTarget, tamperedBlank, '刚保存的内容。'))
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.value.code, 'readback_mismatch')
  assert.match(mismatch.value.message, /不一致/)
  assert.equal((await memory({ action:'read', target:tamperedTarget })).value.text, '刚保存的内容。')
})

test('统一正式保存应用动作：普通候选采用、commit 与 manual save 对首次保存、重放、冲突、版本、读回不一致和失败判断一致', async () => {
  const targetAt = (project, episode) => ({ project, season:1, episode })
  const sameTarget = (a, b) => a?.project === b?.project && a?.season === b?.season &&
    a?.episode === b?.episode && a?.document === b?.document
  async function exercise(mode) {
    const memory = createMemoryShelf()
    let tamperTarget = null
    let failReadTarget = null
    let throwSave = false
    let wroteTarget = null
    const shelf = async request => {
      if (request.action === 'save' && throwSave) {
        throwSave = false
        throw new Error('子进程失联')
      }
      const result = await memory(request)
      if ((request.action === 'save' || request.action === 'restore') && result.ok) {
        wroteTarget = request.target
        return result
      }
      if (request.action === 'read' && wroteTarget && sameTarget(request.target, wroteTarget)) {
        wroteTarget = null
        if (tamperTarget && sameTarget(request.target, tamperTarget)) {
          tamperTarget = null
          return { ok:true, value:{ ...result.value, text:result.value.text + '（读回失真）' } }
        }
        if (failReadTarget && sameTarget(request.target, failReadTarget)) {
          failReadTarget = null
          return { ok:false, value:{ code:'offline', message:'作品库离线' } }
        }
      }
      return result
    }
    const flow = openAuthorFlow({ shelf })
    const project = randomUUID()
    const target = targetAt(project, 1)
    const submit = (at, base, operation, text) => {
      if (mode === 'manual') return flow.save({ action:'save', target:at, operation, base, text, dependencies:[] })
      if (mode === 'candidate') {
        const turn = { operation, kind:'compose', state:'written', body:text, target:at, base, dependencies:[] }
        return flow.accept({ project, season:1, part:at.episode, operation, text },
          { key:{ project, season:1 }, candidate:candidateReference({ project, season:1 }, turn) })
      }
      return flow.accept({ project, season:1, part:at.episode, operation, text }, {
        key:{ project, season:1 },
        turn:{ operation, kind:'brief', state:'written', body:text, target:at, base, dependencies:[] },
      })
    }
    const blank = (await memory({ action:'read', target })).value.revision
    const firstOperation = randomUUID()

    const first = await submit(target, blank, firstOperation, '首次正式稿。')
    assert.equal(first.ok, true, JSON.stringify(first))
    assert.equal(first.value.revision.number, 1)
    assert.equal(first.value.text, '首次正式稿。')
    if (mode !== 'manual') assert.equal(first.value.adoption?.state, 'saved')

    const replay = await submit(target, blank, firstOperation, '首次正式稿。')
    assert.equal(replay.ok, true, JSON.stringify(replay))
    assert.equal(replay.value.revision.number, 1)
    if (mode !== 'manual') assert.equal(replay.value.adoption?.state, 'replayed')
    else assert.deepEqual(replay.value.readback, { state:'confirmed' })
    assert.equal((await memory({ action:'read', target })).value.revision.number, 1)

    const conflict = await submit(target, blank, firstOperation, '同操作另一稿。')
    assert.equal(conflict.ok, false)
    assert.equal(conflict.value.code, 'operation_conflict')
    assert.equal((await memory({ action:'read', target })).value.text, '首次正式稿。')

    const stale = await submit(target, blank, randomUUID(), '旧基准稿。')
    assert.equal(stale.ok, false)
    assert.equal(stale.value.code, 'edited')
    assert.doesNotMatch(stale.value.message, /已另存/)
    assert.equal((await memory({ action:'read', target })).value.text, '首次正式稿。')

    const newer = await flow.save({
      action:'save', target, operation:randomUUID(), base:first.value.revision, text:'覆盖第一版的稿。', dependencies:[],
    })
    assert.equal(newer.ok, true)
    const supersededReplay = await submit(target, blank, firstOperation, '首次正式稿。')
    assert.equal(supersededReplay.ok, true, JSON.stringify(supersededReplay))
    if (mode !== 'manual') assert.equal(supersededReplay.value.adoption?.state, 'superseded')
    else assert.equal(supersededReplay.value.readback.state, 'superseded')
    const afterSuperseded = (await memory({ action:'read', target })).value
    assert.equal(afterSuperseded.revision.number, 2)
    assert.equal(afterSuperseded.text, '覆盖第一版的稿。')

    const mismatchTarget = targetAt(project, 2)
    const mismatchBlank = (await memory({ action:'read', target:mismatchTarget })).value.revision
    tamperTarget = mismatchTarget
    const mismatch = await submit(mismatchTarget, mismatchBlank, randomUUID(), '读回不一致稿。')
    assert.equal(mismatch.ok, false)
    assert.equal(mismatch.value.code, 'readback_mismatch')
    assert.match(mismatch.value.message, /不一致/)
    assert.equal((await memory({ action:'read', target:mismatchTarget })).value.text, '读回不一致稿。')

    const offlineTarget = targetAt(project, 3)
    const offlineBlank = (await memory({ action:'read', target:offlineTarget })).value.revision
    failReadTarget = offlineTarget
    const unconfirmed = await submit(offlineTarget, offlineBlank, randomUUID(), '读回失败稿。')
    assert.equal(unconfirmed.ok, false)
    assert.equal(unconfirmed.value.code, 'verify')
    assert.match(unconfirmed.value.message, /写后读回失败/)
    assert.equal((await memory({ action:'read', target:offlineTarget })).value.text, '读回失败稿。')

    const interruptedTarget = targetAt(project, 4)
    const interruptedBlank = (await memory({ action:'read', target:interruptedTarget })).value.revision
    throwSave = true
    const interrupted = await submit(interruptedTarget, interruptedBlank, randomUUID(), '保存中断稿。')
    assert.equal(interrupted.ok, false)
    assert.equal(interrupted.value.code, 'verify')
    assert.match(interrupted.value.message, /保存请求未完成/)
    assert.equal((await memory({ action:'read', target:interruptedTarget })).value.status, 'empty')
  }
  await exercise('candidate')
  await exercise('commit')
  await exercise('manual')
})

test('正式保存应用用例：桌面会话只转交保存意图，不自己保存或校验', async () => {
  const journal = openJournal(':memory:')
  const shelf = createMemoryShelf()
  const agent = studioAgent({ journal, shelf, write:async () => { throw new Error('保存不应调用模型') } })
  try {
    const project = randomUUID()
    const target = targetOf(project)
    const blank = (await shelf({ action:'read', target })).value.revision
    const request = saveRequest(target, blank, '会话转交的手写稿。')
    const saved = await agent.save(request)
    assert.equal(saved.ok, true)
    assert.equal(saved.value.readback.state, 'confirmed')
    assert.equal(saved.value.text, '会话转交的手写稿。')
    assert.equal((await shelf({ action:'read', target })).value.text, '会话转交的手写稿。')
  } finally {
    journal.close()
  }
})