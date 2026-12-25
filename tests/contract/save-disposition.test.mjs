import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { applySave, openAuthorFlow } from '../../apps/desktop/agent/author-flow.mjs'
import {
  candidateReference, manualSaveIntent, saveDisposition, saveOutcome,
} from '../../apps/desktop/planning/author-flow-core.mjs'
import { createMemoryShelf } from './memory-shelf.mjs'

const targetOf = project => ({ project, season: 1, episode: 1 })

const PENDING_DISPOSITION = {
  pending: true, keepPendingEntry: true, lockEditor: true, needsConflictCompare: false, keepDraft: true,
}
const PLAIN_DISPOSITION = {
  pending: false, keepPendingEntry: false, lockEditor: false, needsConflictCompare: false, keepDraft: true,
}
const PENDING_NOTICE = '保存结果待核对，凭操作编号查现存结果，禁止再次写稿或再扣款。'
const LEGACY_TRANSFER_NOTICE = '可在旧作转入页重新预览同一段并显式确认当前版本，' +
  '或删掉、替换对应旧稿文字后保存，保留草稿，磁盘地图、历史与正文不被改写'

async function freshTarget(shelf) {
  const project = randomUUID()
  const target = targetOf(project)
  const blank = (await shelf({ action: 'read', target })).value.revision
  return { project, target, blank }
}

test('保存处置结论：主链逐码给出两段结论，界面不用再按错误码猜', () => {
  for (const code of ['verify', 'readback_mismatch']) {
    assert.deepEqual(saveDisposition({ code }), PENDING_DISPOSITION)
    assert.deepEqual(saveOutcome({ code }),
      { landed: 'unknown', reread: 'none', notice: PENDING_NOTICE })
  }
  assert.deepEqual(saveDisposition({ code: 'edited' }),
    { ...PLAIN_DISPOSITION, needsConflictCompare: true })
  assert.deepEqual(saveOutcome({ code: 'edited' }), { landed: 'not_written', reread: 'current_page' })
  assert.deepEqual(saveDisposition({ code: 'stale_inputs', context: { message: '写作时用到的前文已有修改' } }),
    { ...PLAIN_DISPOSITION, notice: '写作时用到的前文已有修改' })
  assert.deepEqual(saveOutcome({ code: 'stale_inputs' }), { landed: 'not_written', reread: 'list' })
  assert.deepEqual(saveDisposition({ code: 'selection_conflict' }), PLAIN_DISPOSITION)
  assert.deepEqual(saveOutcome({ code: 'selection_conflict' }), { landed: 'not_written', reread: 'none' })
  assert.deepEqual(saveDisposition({ code: 'storage' }), PLAIN_DISPOSITION)
  assert.deepEqual(saveOutcome({ code: 'storage', context: { message: '磁盘已满' } }),
    { landed: 'not_written', reread: 'none', notice: '磁盘已满' })
  assert.deepEqual(saveDisposition({ code: 'stale_inputs', context: { legacyCount: 2 } }),
    { ...PLAIN_DISPOSITION, notice: LEGACY_TRANSFER_NOTICE, legacyCount: 2 })
})

test('保存失败响应：拒绝出口与作品库直传出口都带出两段结论', async () => {
  const memory = createMemoryShelf()

  const broken = await freshTarget(memory)
  const brokenFlow = openAuthorFlow({
    shelf: async request => {
      if (request.action === 'save') throw new Error('子进程失联')
      return memory(request)
    },
  })
  const brokenSave = await brokenFlow.save({
    action: 'save', target: broken.target, operation: randomUUID(), base: broken.blank,
    text: '必须核对的正文。',
  })
  assert.equal(brokenSave.ok, false)
  assert.equal(brokenSave.value.code, 'verify')
  assert.deepEqual(brokenSave.value.disposition, PENDING_DISPOSITION)
  assert.deepEqual(brokenSave.value.outcome,
    { landed: 'unknown', reread: 'none', notice: PENDING_NOTICE })

  const tampered = await freshTarget(memory)
  let swapReadback = false
  const tamperFlow = openAuthorFlow({
    shelf: async request => {
      const result = await memory(request)
      if (request.action === 'save' && result.ok) swapReadback = true
      if (request.action === 'read' && swapReadback) {
        swapReadback = false
        return { ok: true, value: { ...result.value, text: '被换掉的读回。' } }
      }
      return result
    },
  })
  const mismatch = await tamperFlow.save({
    action: 'save', target: tampered.target, operation: randomUUID(), base: tampered.blank,
    text: '读回要一致的正文。',
  })
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.value.code, 'readback_mismatch')
  assert.deepEqual(mismatch.value.disposition, PENDING_DISPOSITION)
  assert.deepEqual(mismatch.value.outcome,
    { landed: 'unknown', reread: 'none', notice: PENDING_NOTICE })

  const adopted = await freshTarget(memory)
  const adoptFlow = openAuthorFlow({ shelf: memory })
  const first = await adoptFlow.save({
    action: 'save', target: adopted.target, operation: randomUUID(), base: adopted.blank,
    text: '正式第一版。',
  })
  assert.equal(first.ok, true, JSON.stringify(first))
  const candidateOperation = randomUUID()
  const turn = {
    operation: candidateOperation, kind: 'compose', state: 'written', body: '候选旧稿。',
    target: adopted.target, base: adopted.blank, dependencies: [],
  }
  const adoption = await adoptFlow.accept(
    { project: adopted.project, season: 1, part: 1, operation: candidateOperation, text: '候选旧稿。' },
    { key: { project: adopted.project, season: 1 },
      candidate: candidateReference({ project: adopted.project, season: 1 }, turn) },
  )
  assert.equal(adoption.ok, false)
  assert.equal(adoption.value.code, 'edited')
  assert.deepEqual(adoption.value.disposition, { ...PLAIN_DISPOSITION, needsConflictCompare: true })
  assert.deepEqual(adoption.value.outcome, { landed: 'not_written', reread: 'current_page' })

  const delegated = await freshTarget(memory)
  const delegatedFlow = openAuthorFlow({
    shelf: memory,
    handoff: {
      verifyHandoffAdoption: async () => ({
        ok: false, code: 'selection_conflict',
        message: '受委派正文默认采用模型原文；作者手改须显式标记 author_edit，不能冒充模型交付',
      }),
    },
  })
  const delegatedOperation = randomUUID()
  const delegatedTurn = {
    operation: delegatedOperation, kind: 'compose', state: 'written', body: '模型原文。',
    target: delegated.target, base: delegated.blank, dependencies: [],
    meta: { delegation: { handoffId: 'handoff-1', handoffRevision: 1 } },
  }
  const conflict = await delegatedFlow.accept(
    { project: delegated.project, season: 1, part: 1, operation: delegatedOperation, text: '作者改的字。' },
    { key: { project: delegated.project, season: 1 }, turn: delegatedTurn },
  )
  assert.equal(conflict.ok, false)
  assert.equal(conflict.value.code, 'selection_conflict')
  assert.deepEqual(conflict.value.disposition, PLAIN_DISPOSITION)
  assert.deepEqual(conflict.value.outcome, { landed: 'not_written', reread: 'none' })

  const brokenShelf = await freshTarget(memory)
  const failingFlow = openAuthorFlow({
    shelf: async request => request.action === 'save'
      ? { ok: false, value: { code: 'storage', message: '磁盘已满' } }
      : memory(request),
  })
  const failedSave = await failingFlow.save({
    action: 'save', target: brokenShelf.target, operation: randomUUID(), base: brokenShelf.blank,
    text: '写不下的正文。',
  })
  assert.equal(failedSave.ok, false)
  assert.equal(failedSave.value.code, 'storage')
  assert.equal(failedSave.value.message, '磁盘已满')
  assert.deepEqual(failedSave.value.disposition, PLAIN_DISPOSITION)
  assert.deepEqual(failedSave.value.outcome,
    { landed: 'not_written', reread: 'none', notice: '磁盘已满' })
})

test('旧错能被抓：作品库直传的 stale_inputs 没过拒绝出口，也必须带出两段结论', async () => {
  const memory = createMemoryShelf()
  const { project, target, blank } = await freshTarget(memory)
  const flow = openAuthorFlow({ shelf: memory })
  const summaryTarget = { project, season: 1, document: 'summary' }
  const summaryBlank = (await memory({ action: 'read', target: summaryTarget })).value.revision
  const summary = await flow.save({
    action: 'save', target: summaryTarget, operation: randomUUID(), base: summaryBlank, text: '总结一。',
  })
  assert.equal(summary.ok, true, JSON.stringify(summary))
  const stale = await flow.save({
    action: 'save', target, operation: randomUUID(), base: blank, text: '依据旧总结的正文。',
    dependencies: [{ target: summaryTarget, revision: summaryBlank }],
  })
  assert.equal(stale.ok, false)
  assert.equal(stale.value.code, 'stale_inputs')
  assert.equal(stale.value.message, '写作时用到的前文已有修改')
  assert.deepEqual(stale.value.disposition,
    { ...PLAIN_DISPOSITION, notice: '写作时用到的前文已有修改' })
  assert.deepEqual(stale.value.outcome, { landed: 'not_written', reread: 'list' })
})

test('边界：两段结论只由作者主链给出，planning 纯规则不依赖 agent', () => {
  const core = readFileSync(new URL('../../apps/desktop/planning/author-flow-core.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(core, /from '\.\.\/agent/, 'planning 只做纯规则，不依赖 agent')
  assert.doesNotMatch(core, /from '\.\.\/ui/, 'planning 只做纯规则，不依赖界面')
  assert.match(core, /export function saveDisposition\(/)
  assert.match(core, /export function saveOutcome\(/)
})

test('保存意图：旧作转入只带一个整数笔数，缺省不带、非法就报错', () => {
  const project = randomUUID()
  const target = targetOf(project)
  const operation = randomUUID()
  const base = { project, season: 's1', entry: 'ep1', number: 0 }
  const plain = manualSaveIntent({ action: 'save', target, operation, base, text: '手写正文' })
  assert.deepEqual(Object.keys(plain).sort(), ['action', 'base', 'operation', 'target', 'text'])
  const counted = manualSaveIntent({ action: 'save', target, operation, base, text: '手写正文', legacyCount: 2 })
  assert.equal(counted.legacyCount, 2)
  const zero = manualSaveIntent({ action: 'save', target, operation, base, text: '手写正文', legacyCount: 0 })
  assert.equal(zero.legacyCount, 0)
  for (const bad of [1.5, -1, NaN, '2', null, true, Number.MAX_SAFE_INTEGER + 1])
    assert.throws(
      () => manualSaveIntent({ action: 'save', target, operation, base, text: '手写正文', legacyCount: bad }),
      RangeError, `非法笔数 ${String(bad)} 必须报错`)
})

test('保存失败响应：每个失败出口都带得出旧作转入笔数', async () => {
  const memory = createMemoryShelf()

  const unreadable = await freshTarget(memory)
  const unreadableFlow = openAuthorFlow({
    shelf: async request => {
      if (request.action === 'read') throw new Error('作品库读不到')
      return memory(request)
    },
  })
  const unreadableSave = await unreadableFlow.save({
    action: 'save', target: unreadable.target, operation: randomUUID(), base: unreadable.blank,
    text: '读不到就要停住的正文。', legacyCount: 2,
  })
  assert.equal(unreadableSave.value.code, 'unavailable')
  assert.equal(unreadableSave.value.disposition.legacyCount, 2)

  const refused = await freshTarget(memory)
  const refusedFlow = openAuthorFlow({
    shelf: async request => request.action === 'read'
      ? { ok: false, value: { code: 'unavailable', message: '作品库还没准备好' } }
      : memory(request),
  })
  const refusedSave = await refusedFlow.save({
    action: 'save', target: refused.target, operation: randomUUID(), base: refused.blank,
    text: '作品库自己说读不到。', legacyCount: 2,
  })
  assert.equal(refusedSave.value.code, 'unavailable')
  assert.equal(refusedSave.value.disposition.legacyCount, 2)

  const conflicted = await freshTarget(memory)
  const conflictFlow = openAuthorFlow({ shelf: memory })
  const conflictOperation = randomUUID()
  const first = await conflictFlow.save({
    action: 'save', target: conflicted.target, operation: conflictOperation, base: conflicted.blank,
    text: '第一版正文。',
  })
  assert.equal(first.ok, true, JSON.stringify(first))
  const conflict = await conflictFlow.save({
    action: 'save', target: conflicted.target, operation: conflictOperation, base: conflicted.blank,
    text: '同一操作号的另一版正文。', legacyCount: 2,
  })
  assert.equal(conflict.value.code, 'operation_conflict')
  assert.equal(conflict.value.disposition.legacyCount, 2)

  const mismatched = await freshTarget(memory)
  const mismatchOperation = randomUUID()
  const mismatchFlow = openAuthorFlow({
    shelf: async request => request.action === 'read'
      ? { ok: true, value: { status: 'candidate', revision: mismatched.blank, text: '同样一份正文。',
          receipt: { operation: mismatchOperation, base: mismatched.blank.number } } }
      : memory(request),
  })
  const mismatchSave = await mismatchFlow.save({
    action: 'save', target: mismatched.target, operation: mismatchOperation, base: mismatched.blank,
    text: '同样一份正文。', legacyCount: 2,
  })
  assert.equal(mismatchSave.value.code, 'readback_mismatch')
  assert.equal(mismatchSave.value.disposition.legacyCount, 2)

  const sameCase = await freshTarget(memory)
  const sameFlow = openAuthorFlow({ shelf: memory })
  await sameFlow.save({
    action: 'save', target: sameCase.target, operation: randomUUID(), base: sameCase.blank,
    text: '一模一样的正文。',
  })
  const same = await applySave({
    action: 'save', target: sameCase.target, operation: randomUUID(), base: sameCase.blank,
    text: '一模一样的正文。', rejectSame: true, legacyCount: 2,
  }, memory)
  assert.equal(same.value.code, 'same')
  assert.equal(same.value.disposition.legacyCount, 2)

  const broken = await freshTarget(memory)
  const brokenFlow = openAuthorFlow({
    shelf: async request => {
      if (request.action === 'save') throw new Error('子进程失联')
      return memory(request)
    },
  })
  const brokenSave = await brokenFlow.save({
    action: 'save', target: broken.target, operation: randomUUID(), base: broken.blank,
    text: '写不进去的正文。', legacyCount: 2,
  })
  assert.equal(brokenSave.value.code, 'verify')
  assert.equal(brokenSave.value.disposition.legacyCount, 2)

  const readback = await freshTarget(memory)
  let reads = 0
  const readbackFlow = openAuthorFlow({
    shelf: async request => {
      if (request.action === 'read') { reads += 1; if (reads === 2) throw new Error('读回断了') }
      return memory(request)
    },
  })
  const readbackSave = await readbackFlow.save({
    action: 'save', target: readback.target, operation: randomUUID(), base: readback.blank,
    text: '写完读不回来的正文。', legacyCount: 2,
  })
  assert.equal(readbackSave.value.code, 'verify')
  assert.equal(readbackSave.value.savedRevision, 1)
  assert.equal(readbackSave.value.disposition.legacyCount, 2)

  const tampered = await freshTarget(memory)
  let swapReadback = false
  const tamperFlow = openAuthorFlow({
    shelf: async request => {
      const result = await memory(request)
      if (request.action === 'save' && result.ok) swapReadback = true
      if (request.action === 'read' && swapReadback) {
        swapReadback = false
        return { ok: true, value: { ...result.value, text: '被换掉的读回。' } }
      }
      return result
    },
  })
  const tamperSave = await tamperFlow.save({
    action: 'save', target: tampered.target, operation: randomUUID(), base: tampered.blank,
    text: '读回要一致的正文。', legacyCount: 2,
  })
  assert.equal(tamperSave.value.code, 'readback_mismatch')
  assert.equal(tamperSave.value.disposition.legacyCount, 2)

  const stale = await freshTarget(memory)
  const staleFlow = openAuthorFlow({ shelf: memory })
  const summaryTarget = { project: stale.project, season: 1, document: 'summary' }
  const summaryBlank = (await memory({ action: 'read', target: summaryTarget })).value.revision
  await staleFlow.save({
    action: 'save', target: summaryTarget, operation: randomUUID(), base: summaryBlank, text: '总结一。',
  })
  const staleSave = await staleFlow.save({
    action: 'save', target: stale.target, operation: randomUUID(), base: stale.blank, text: '依据旧总结的正文。',
    dependencies: [{ target: summaryTarget, revision: summaryBlank }], legacyCount: 2,
  })
  assert.equal(staleSave.value.code, 'stale_inputs')
  assert.equal(staleSave.value.disposition.legacyCount, 2)
  assert.equal(staleSave.value.disposition.notice, LEGACY_TRANSFER_NOTICE)
})

test('失败响应：零笔与不带都不发笔数，界面不会显示空的旧作转入', async () => {
  const memory = createMemoryShelf()
  const brokenShelf = request => {
    if (request.action === 'save') throw new Error('子进程失联')
    return memory(request)
  }

  const zero = await freshTarget(memory)
  const zeroSave = await openAuthorFlow({ shelf: brokenShelf }).save({
    action: 'save', target: zero.target, operation: randomUUID(), base: zero.blank,
    text: '零笔也要停住的正文。', legacyCount: 0,
  })
  assert.equal(zeroSave.value.code, 'verify')
  assert.equal('legacyCount' in zeroSave.value.disposition, false, '零笔不发布笔数')

  const plain = await freshTarget(memory)
  const plainSave = await openAuthorFlow({ shelf: brokenShelf }).save({
    action: 'save', target: plain.target, operation: randomUUID(), base: plain.blank,
    text: '不带笔数也要停住的正文。',
  })
  assert.equal(plainSave.value.code, 'verify')
  assert.equal('legacyCount' in plainSave.value.disposition, false, '没带就不发布笔数')
})

test('失败响应：笔数只有一个权威出口，顶层不再泄出 legacyCount', async () => {
  const memory = createMemoryShelf()
  const brokenShelf = request => {
    if (request.action === 'save') throw new Error('子进程失联')
    return memory(request)
  }

  for (const [label, extra, expected] of [
    ['带两笔', { legacyCount: 2 }, 2],
    ['带零笔', { legacyCount: 0 }, undefined],
    ['不带', {}, undefined],
  ]) {
    const target = await freshTarget(memory)
    const saved = await openAuthorFlow({ shelf: brokenShelf }).save({
      action: 'save', target: target.target, operation: randomUUID(), base: target.blank,
      text: '顶层不能出现笔数。', ...extra,
    })
    assert.equal(saved.value.code, 'verify')
    assert.equal('legacyCount' in saved.value, false, `${label}时顶层不得出现 legacyCount`)
    assert.equal(saved.value.disposition.legacyCount, expected, `${label}时笔数只由 disposition 给出`)
    assert.equal('legacyCount' in saved.value.disposition, expected !== undefined,
      `${label}时 disposition 里没有多余笔数键`)
  }

  const target = await freshTarget(memory)
  const flow = openAuthorFlow({ shelf: memory })
  const summaryTarget = { project: target.project, season: 1, document: 'summary' }
  const summaryBlank = (await memory({ action: 'read', target: summaryTarget })).value.revision
  await flow.save({
    action: 'save', target: summaryTarget, operation: randomUUID(), base: summaryBlank, text: '总结一。',
  })
  const stale = await flow.save({
    action: 'save', target: target.target, operation: randomUUID(), base: target.blank, text: '依据旧总结的正文。',
    dependencies: [{ target: summaryTarget, revision: summaryBlank }], legacyCount: 2,
  })
  assert.equal(stale.value.code, 'stale_inputs')
  assert.equal('legacyCount' in stale.value, false, '作品库直传的失败顶层也不得出现 legacyCount')
  assert.equal(stale.value.disposition.legacyCount, 2)
})

test('旧作转入提示：主链只给一次文案，笔数与文案都出自同一处判定', () => {
  const spec = readFileSync(new URL('../../spec/产品行为.md', import.meta.url), 'utf8')
    .split('\n').find(line => line.includes('旧作转入是可选的作者手写入口'))
  assert.ok(spec, 'spec/产品行为.md 里找不到旧作转入那一行')
  assert.ok(spec.includes(LEGACY_TRANSFER_NOTICE), '旧作转入提示逐字取自 spec/产品行为.md')

  const counted = saveDisposition({
    code: 'stale_inputs', context: { message: '写作时用到的前文已有修改', legacyCount: 2 },
  })
  assert.equal(counted.notice, LEGACY_TRANSFER_NOTICE)
  assert.equal(counted.legacyCount, 2)

  const zero = saveDisposition({
    code: 'stale_inputs', context: { message: '写作时用到的前文已有修改', legacyCount: 0 },
  })
  assert.equal(zero.notice, '写作时用到的前文已有修改')
  assert.equal(zero.notice.includes('旧作转入页'), false)
  assert.equal('legacyCount' in zero, false, '零笔不发布笔数')

  const plain = saveDisposition({
    code: 'stale_inputs', context: { message: '写作时用到的前文已有修改' },
  })
  assert.equal(plain.notice, '写作时用到的前文已有修改')
  assert.equal('legacyCount' in plain, false)
  assert.deepEqual(saveDisposition({ code: 'stale_inputs', context: { legacyCount: 0 } }), PLAIN_DISPOSITION)
  assert.deepEqual(saveDisposition({ code: 'verify', context: { message: '还没确认', legacyCount: 2 } }),
    { ...PENDING_DISPOSITION, legacyCount: 2 })
})

test('采用路径不带旧作转入笔数，作品库请求也不带', async () => {
  const memory = createMemoryShelf()
  const { project, target, blank } = await freshTarget(memory)
  const flow = openAuthorFlow({ shelf: memory })
  const first = await flow.save({
    action: 'save', target, operation: randomUUID(), base: blank, text: '正式第一版。',
  })
  assert.equal(first.ok, true, JSON.stringify(first))
  const candidateOperation = randomUUID()
  const turn = {
    operation: candidateOperation, kind: 'compose', state: 'written', body: '候选旧稿。',
    target, base: blank, dependencies: [],
  }
  const adoption = await flow.accept(
    { project, season: 1, part: 1, operation: candidateOperation, text: '候选旧稿。', legacyCount: 2 },
    { key: { project, season: 1 }, candidate: candidateReference({ project, season: 1 }, turn) },
  )
  assert.equal(adoption.value.code, 'edited')
  assert.equal('legacyCount' in adoption.value.disposition, false, '采用路径不注入旧作转入笔数')

  const delegated = await freshTarget(memory)
  const delegatedFlow = openAuthorFlow({
    shelf: memory,
    handoff: {
      verifyHandoffAdoption: async () => ({
        ok: false, code: 'selection_conflict', message: '受委派正文默认采用模型原文，不能冒充模型交付',
      }),
    },
  })
  const delegatedOperation = randomUUID()
  const delegatedTurn = {
    operation: delegatedOperation, kind: 'compose', state: 'written', body: '模型原文。',
    target: delegated.target, base: delegated.blank, dependencies: [],
    meta: { delegation: { handoffId: 'handoff-1', handoffRevision: 1 } },
  }
  const conflict = await delegatedFlow.accept(
    { project: delegated.project, season: 1, part: 1, operation: delegatedOperation,
      text: '作者改的字。', legacyCount: 2 },
    { key: { project: delegated.project, season: 1 }, turn: delegatedTurn },
  )
  assert.equal(conflict.value.code, 'selection_conflict')
  assert.equal('legacyCount' in conflict.value.disposition, false, '采用路径不注入旧作转入笔数')
})

test('作品库请求形状不变：旧作转入笔数不进请求，依赖数组逐字不动', async () => {
  const memory = createMemoryShelf()
  const { project, target, blank } = await freshTarget(memory)
  const flow = openAuthorFlow({ shelf: memory })
  const summaryTarget = { project, season: 1, document: 'summary' }
  const summaryBlank = (await memory({ action: 'read', target: summaryTarget })).value.revision
  await flow.save({
    action: 'save', target: summaryTarget, operation: randomUUID(), base: summaryBlank, text: '总结一。',
  })
  const summaryNow = (await memory({ action: 'read', target: summaryTarget })).value.revision
  const dependencies = [{ target: summaryTarget, revision: summaryNow }]
  const saved = await flow.save({
    action: 'save', target, operation: randomUUID(), base: blank, text: '带上旧作转入笔数的正文。',
    dependencies, legacyCount: 2,
  })
  assert.equal(saved.ok, true, JSON.stringify(saved))
  const request = memory.log.find(entry => entry.action === 'save' && entry.text === '带上旧作转入笔数的正文。')
  assert.ok(request, '作品库请求应被记录')
  assert.equal('legacyCount' in request, false, '旧作转入笔数不进作品库请求')
  assert.deepEqual(request.dependencies, dependencies, '依赖数组逐字不变')
  assert.deepEqual(Object.keys(request).sort(),
    ['action', 'base', 'dependencies', 'operation', 'target', 'text'])
})
