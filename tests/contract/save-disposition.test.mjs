import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { openAuthorFlow } from '../../apps/desktop/agent/author-flow.mjs'
import { candidateReference, saveDisposition, saveOutcome } from '../../apps/desktop/planning/author-flow-core.mjs'
import { createMemoryShelf } from './memory-shelf.mjs'

const targetOf = project => ({ project, season: 1, episode: 1 })

const PENDING_DISPOSITION = {
  pending: true, keepPendingEntry: true, lockEditor: true, needsConflictCompare: false, keepDraft: true,
}
const PLAIN_DISPOSITION = {
  pending: false, keepPendingEntry: false, lockEditor: false, needsConflictCompare: false, keepDraft: true,
}
const PENDING_NOTICE = '保存结果待核对，凭操作编号查现存结果，禁止再次写稿或再扣款。'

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
    { ...PLAIN_DISPOSITION, legacyCount: 2 })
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
  assert.match(core, /export function saveDisposition\(/)
  assert.match(core, /export function saveOutcome\(/)
})
