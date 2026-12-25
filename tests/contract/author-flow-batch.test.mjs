import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openAuthorFlow, applyBatch } from '../../apps/desktop/agent/author-flow.mjs'
import { batchReviseIntent, batchReceiptCheck } from '../../apps/desktop/planning/author-flow-core.mjs'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { linkDesk } from '../../apps/desktop/agent/goals/linked.mjs'
import { publish } from '../../apps/desktop/agent/goals/sets.mjs'
import { createMemoryShelf } from './memory-shelf.mjs'

const ep = (project, episode, season = 1) => ({ project, season, episode })
const doc = (project, document, season) => season === undefined
  ? { project, document } : { project, season, document }
const ok = result => {
  assert.equal(result.ok, true, JSON.stringify(result))
  return result.value
}
async function seed(shelf, target, text) {
  return ok(await shelf({ action: 'save', target, operation: randomUUID(), base: { number: 0 }, text }))
}
function reader(shelf) {
  return async request => {
    const result = await shelf(request)
    if (!result.ok) {
      if (result.value?.code === 'stale_inputs')
        throw new RangeError('创作依据已有修改。已暂停，保留原稿。')
      const error = new Error(result.value?.message ?? '作品无法读回')
      error.code = result.value?.code
      throw error
    }
    return result.value
  }
}
function polishPlan(project, rows) {
  const plan = { id: randomUUID(), project, season: 1, phase: 'publish', groups: 1, state: 'running' }
  const snapshot = { pages: rows.map(row => ({ target: row.target, revision: row.revision })),
    list: rows.map((row, index) => ({ episode: index + 1, operation: row.operation, selected: true })),
    count: rows.length }
  const inputs = rows.map(row => ({ target: row.target, revision: row.revision }))
  const section = { items: rows.map((_, index) => ({ episode: index + 1, work: '按当前设定打磨。' })),
    inputs,
    changes: rows.map((row, index) => ({ episode: index + 1, text: row.after,
      operation: row.proposal, back: row.back })),
    audit: { keep: true, reason: '改后成立。' } }
  const store = {
    get: (_, key) => key === 'snapshot' ? snapshot : key === 'section/0' ? section : undefined,
    save: (_, patch) => Object.assign(plan, patch),
  }
  return { plan, store }
}

test('批量改稿应用用例：联动 basis 与打磨 dependencies 各构造一次 revise，回执逐页核对并拒绝空组、错页与缺回执', async () => {
  const shelf = createMemoryShelf()
  const flow = openAuthorFlow({ shelf })
  const project = randomUUID()
  const ep1 = ep(project, 1), ep2 = ep(project, 2)
  const characters = doc(project, 'characters')
  const p1 = await seed(shelf, ep1, '父亲留了 17 号票。')
  const p2 = await seed(shelf, ep2, '她乘 17 路车。')
  await seed(shelf, doc(project, 'summary', 1), '第一季总结。')
  const pchar = await seed(shelf, characters, '人物：父亲、妹妹。')

  const linkedEdits = [
    { target: ep1, base: p1.revision, operation: randomUUID(), replacement: { text: '父亲留了 71 号票。' } },
    { target: ep2, base: p2.revision, operation: randomUUID(), replacement: { text: '她乘 71 路车。' } },
  ]
  const built = batchReviseIntent({ project, basis: pchar.receipt.operation, edits: linkedEdits })
  assert.deepEqual(Object.keys(built).sort(), ['action', 'basis', 'edits', 'project'])
  assert.equal(built.action, 'revise')
  assert.equal(built.basis, pchar.receipt.operation)
  assert.equal('dependencies' in built, false)

  const before = shelf.log.length
  const applied = await applyBatch({ project, basis: pchar.receipt.operation, edits: linkedEdits }, shelf)
  assert.equal(applied.ok, true, JSON.stringify(applied))
  assert.equal(applied.value.length, 2)
  assert.equal(shelf.log.length - before, 1, '一次批量应用只发一次 revise 请求')
  const sent = shelf.log.at(-1)
  assert.equal(sent.action, 'revise')
  assert.equal(sent.basis, pchar.receipt.operation)
  assert.equal('dependencies' in sent, false)
  assert.equal(ok(await shelf({ action: 'read', target: ep1 })).text, '父亲留了 71 号票。')
  assert.equal(ok(await shelf({ action: 'read', target: ep2 })).text, '她乘 71 路车。')

  const after1 = ok(await shelf({ action: 'read', target: ep1 }))
  const after2 = ok(await shelf({ action: 'read', target: ep2 }))
  const polishEdits = [{
    target: ep1, base: after1.revision, operation: randomUUID(),
    replacement: { text: '父亲留了 17 号票。（打磨）' },
  }]
  const dependencies = [{ target: ep2, revision: after2.revision }]
  const polished = await applyBatch({ project, edits: polishEdits, dependencies }, shelf)
  assert.equal(polished.ok, true, JSON.stringify(polished))
  const sentPolish = shelf.log.at(-1)
  assert.equal(sentPolish.action, 'revise')
  assert.equal('basis' in sentPolish, false)
  assert.deepEqual(sentPolish.dependencies, dependencies)
  assert.equal(shelf.log.filter(item => item.action === 'revise').length, 2)

  const count = shelf.log.length
  assert.throws(() => batchReviseIntent({ project, basis: pchar.receipt.operation, edits: [] }), RangeError)
  await assert.rejects(() => applyBatch({ project, basis: pchar.receipt.operation, edits: [] }, shelf), RangeError)
  assert.equal(shelf.log.length, count, '空组不得触达作品库')
  const base = after1.revision
  assert.throws(() => batchReviseIntent({ project, edits: [{
    target: doc(project, 'summary', 1), base, operation: randomUUID(), replacement: { text: '无依据的总结改稿。' },
  }] }), RangeError)
  for (const bad of [
    { project: randomUUID(), edits: [{ target: ep1, base, operation: randomUUID(), replacement: { text: 'x' } }] },
    { project, edits: [{ target: { project, season: 1, document: 'inspiration' }, base,
      operation: randomUUID(), replacement: { text: 'x' } }] },
    { project, edits: [{ target: ep1, base, operation: randomUUID(), replacement: {} }] },
    { project, edits: [{ target: ep1, base, operation: randomUUID(), replacement: { restore: 0 } }] },
    { project, edits: [{ target: ep1, base: { ...base, number: 0 },
      operation: randomUUID(), replacement: { text: 'x' } }] },
  ]) assert.throws(() => batchReviseIntent(bad), RangeError)
  assert.equal(batchReceiptCheck({ plan: { edits: [] }, receipts: [] }).code, 'empty')

  const goodEdits = [ep1, ep2].map((target, index) => ({
    target, base: index === 0 ? after1.revision : after2.revision,
    operation: randomUUID(), replacement: { text: '回执核对。' },
  }))
  for (const receipts of [
    [], undefined,
    [{ operation: goodEdits[0].operation, target: ep1 }],
    [{ operation: goodEdits[0].operation, target: ep2 }, { operation: goodEdits[1].operation, target: ep1 }],
    [{ operation: goodEdits[1].operation, target: ep1 }, { operation: goodEdits[0].operation, target: ep2 }],
    [{ operation: goodEdits[0].operation, target: ep1 }, { operation: goodEdits[1].operation, target: ep2 },
      { operation: randomUUID(), target: ep1 }],
  ]) {
    const refused = await applyBatch({ project, edits: goodEdits }, async () => ({ ok: true, value: receipts }))
    assert.equal(refused.ok, false)
    assert.equal(refused.value.code, 'readback_mismatch')
    assert.match(refused.value.message, /回执|待核实/)
  }
  const original = { ok: false, value: { code: 'stale_inputs', message: '其中一页已有改动，整组均未覆盖' } }
  const preserved = await applyBatch({ project, edits: goodEdits }, async () => original)
  assert.deepEqual({ code: preserved.value.code, message: preserved.value.message }, original.value,
    '作品库原错误原样返回')
  assert.deepEqual(preserved.value.disposition, { pending: false, keepPendingEntry: false, lockEditor: false,
    needsConflictCompare: false, keepDraft: true, notice: '其中一页已有改动，整组均未覆盖' })
  assert.deepEqual(preserved.value.outcome, { landed: 'not_written', reread: 'list' })
  await assert.rejects(() => applyBatch({ project, edits: goodEdits },
    async () => { throw new RangeError('作品库连接中断') }), /作品库连接中断/)
})

test('批量改稿应用用例：任一页冲突整组不落，丢回执后同操作重开收敛，整组恢复幂等，会话入口只转交', async () => {
  const shelf = createMemoryShelf()
  const flow = openAuthorFlow({ shelf })
  const project = randomUUID()
  const ep1 = ep(project, 1), ep2 = ep(project, 2)
  const p1 = await seed(shelf, ep1, '第一集原稿。')
  const p2 = await seed(shelf, ep2, '第二集原稿。')
  const manual = await flow.save({
    action: 'save', target: ep2, operation: randomUUID(), base: p2.revision, text: '第二集手改。',
  })
  assert.equal(manual.ok, true, JSON.stringify(manual))
  const staleOps = [randomUUID(), randomUUID()]
  const conflicted = await applyBatch({
    project, basis: manual.value.receipt.operation,
    edits: [
      { target: ep1, base: p1.revision, operation: staleOps[0], replacement: { text: '第一集改一。' } },
      { target: ep2, base: p2.revision, operation: staleOps[1], replacement: { text: '第二集改二。' } },
    ],
  }, shelf)
  assert.equal(conflicted.ok, false)
  assert.equal(conflicted.value.code, 'stale_inputs')
  assert.match(conflicted.value.message, /整组均未覆盖/)
  const kept1 = ok(await shelf({ action: 'read', target: ep1 }))
  const kept2 = ok(await shelf({ action: 'read', target: ep2 }))
  assert.deepEqual([kept1.text, kept1.revision.number], ['第一集原稿。', 1])
  assert.deepEqual([kept2.text, kept2.revision.number], ['第二集手改。', 2])
  assert.equal((await shelf({ action: 'lookup', target: ep1, operation: staleOps[0] })).value.code, 'unknown')

  const memory = createMemoryShelf()
  const work = randomUUID()
  const first = ep(work, 1), second = ep(work, 2)
  const v1 = await seed(memory, first, '第一集初稿。')
  const v2 = await seed(memory, second, '第二集初稿。')
  const ops = [randomUUID(), randomUUID()]
  const intent = {
    project: work, basis: v2.receipt.operation,
    edits: [
      { target: first, base: v1.revision, operation: ops[0], replacement: { text: '第一集改稿。' } },
      { target: second, base: v2.revision, operation: ops[1], replacement: { text: '第二集改稿。' } },
    ],
  }
  let lose = true
  const wire = async request => {
    const result = await memory(request)
    if (request.action === 'revise' && result.ok && lose) {
      lose = false
      return { ok: false, value: { code: 'verify', message: '响应丢失，保存结果待核对。' } }
    }
    return result
  }
  const lost = await applyBatch(intent, wire)
  assert.deepEqual(lost, { ok: false, value: { code: 'verify', message: '响应丢失，保存结果待核对。',
    disposition: { pending: true, keepPendingEntry: true, lockEditor: true, needsConflictCompare: false, keepDraft: true },
    outcome: { landed: 'unknown', reread: 'none',
      notice: '保存结果待核对，凭操作编号查现存结果，禁止再次写稿或再扣款。' } } })
  const committed1 = ok(await memory({ action: 'read', target: first }))
  const committed2 = ok(await memory({ action: 'read', target: second }))
  assert.deepEqual([committed1.text, committed1.revision.number], ['第一集改稿。', 2])
  assert.deepEqual([committed2.text, committed2.revision.number], ['第二集改稿。', 2])

  const reopened = openAuthorFlow({ shelf: wire })
  const replayed = await applyBatch(intent, wire)
  assert.equal(replayed.ok, true, JSON.stringify(replayed))
  assert.deepEqual(replayed.value.map(item => item.operation), ops)
  assert.equal(ok(await memory({ action: 'read', target: first })).revision.number, 2)
  assert.equal(ok(await memory({ action: 'read', target: second })).revision.number, 2)
  assert.equal((await applyBatch(intent, memory)).ok, true)
  assert.equal(ok(await memory({ action: 'read', target: first })).revision.number, 2)

  const back = [randomUUID(), randomUUID()]
  const undo = {
    project: work, basis: ops[1],
    edits: [
      { target: first, base: committed1.revision, operation: back[0], replacement: { restore: v1.revision.number } },
      { target: second, base: committed2.revision, operation: back[1], replacement: { restore: v2.revision.number } },
    ],
  }
  const restored = await applyBatch(undo, memory)
  assert.equal(restored.ok, true, JSON.stringify(restored))
  assert.equal(ok(await memory({ action: 'read', target: first })).text, '第一集初稿。')
  assert.equal(ok(await memory({ action: 'read', target: second })).text, '第二集初稿。')
  assert.equal(ok(await memory({ action: 'read', target: first })).revision.number, 3)
  assert.equal((await applyBatch(undo, memory)).ok, true)
  assert.equal(ok(await memory({ action: 'read', target: first })).revision.number, 3, '同操作重放不增版本')

  const journal = openJournal(':memory:')
  try {
    const agent = studioAgent({ journal, shelf: memory,
      write: async () => { throw new Error('批量改稿不应调用模型') } })
    assert.equal(agent.batch, undefined, '会话层不再暴露批量写入的第二入口')
  } finally { journal.close() }
})

test('联动改稿只提交一次批量意图：丢回执重开同操作收尾，撤回恢复原稿', async () => {
  const shelf = createMemoryShelf()
  const project = randomUUID()
  const characters = doc(project, 'characters')
  const ep2 = ep(project, 2), ep3 = ep(project, 3)
  await seed(shelf, characters, '父亲留了17号票。')
  await seed(shelf, ep2, '她乘17号票回家。')
  await seed(shelf, ep3, '她把票夹进书里。')
  const journal = openJournal(':memory:')
  const calls = []
  const credits = {
    balance: () => ({ activated: true, balance: 10000 }),
    taskUsage: () => ({ paid: calls.length * 75, pending: 0 }),
    write: async (request, emit) => {
      calls.push(request)
      const data = JSON.parse(request.messages[1].content)
      const reply = { edits: data.稿件.flatMap(page => page.原稿.includes('17号票')
        ? [{ page: page.page, before: '17号票', after: '71号票', reason: '只改票号' }] : []) }
      emit(JSON.stringify(reply))
      return { status: 'written' }
    },
  }
  let lose = false
  const reviseCalls = []
  const wire = async request => {
    const result = await shelf(request)
    if (request.action === 'revise') {
      reviseCalls.push(structuredClone(request))
      if (lose && result.ok) {
        lose = false
        return { ok: false, value: { code: 'verify', message: '响应丢失' } }
      }
    }
    return result
  }
  try {
    const latest = async () => ok(await shelf({ action: 'manuscripts', project }))[0].operation
    const request = { project, operation: randomUUID(), action: 'propose', basis: await latest(),
      prompt: '票号从17改为71，车次不变。' }
    const desk = linkDesk({ shelf: wire, journal, credits })
    const scope = await desk({ ...request, action: 'scope', query: '17号票' })
    assert.equal(scope.requests, 1)
    const proposal = await desk(request)
    assert.equal(proposal.state, 'proposed')
    assert.equal(proposal.changes.length, 2)
    assert.equal(reviseCalls.length, 0)
    lose = true
    await assert.rejects(() => desk({ ...request, action: 'apply' }), /保存待核对/)
    assert.equal(reviseCalls.length, 1)
    assert.equal(reviseCalls[0].action, 'revise')
    assert.equal(reviseCalls[0].basis, request.basis)
    assert.equal('dependencies' in reviseCalls[0], false)
    assert.equal(reviseCalls[0].edits.length, 2)
    const page1 = ok(await shelf({ action: 'read', target: characters }))
    const page2 = ok(await shelf({ action: 'read', target: ep2 }))
    assert.deepEqual([page1.text, page1.revision.number], ['父亲留了71号票。', 2])
    assert.deepEqual([page2.text, page2.revision.number], ['她乘71号票回家。', 2])

    const reopened = linkDesk({ shelf: wire, journal, credits })
    assert.equal((await reopened({ ...request, action: 'status' })).state, 'applied')
    const settled = await reopened({ ...request, action: 'apply' })
    assert.equal(settled.state, 'applied')
    assert.equal(reviseCalls.length, 2)
    assert.deepEqual(reviseCalls[1].edits.map(edit => edit.operation),
      reviseCalls[0].edits.map(edit => edit.operation))
    assert.equal(ok(await shelf({ action: 'read', target: characters })).revision.number, 2)
    assert.equal(ok(await shelf({ action: 'read', target: ep2 })).revision.number, 2)
    assert.equal(calls.length, 1)

    const undone = await reopened({ ...request, action: 'undo' })
    assert.equal(undone.state, 'restored')
    assert.equal(reviseCalls.length, 3)
    assert.equal(reviseCalls[2].basis, reviseCalls[0].edits.at(-1).operation)
    assert.equal(ok(await shelf({ action: 'read', target: characters })).text, '父亲留了17号票。')
    assert.equal(ok(await shelf({ action: 'read', target: ep2 })).text, '她乘17号票回家。')
    assert.equal(ok(await shelf({ action: 'read', target: characters })).revision.number, 3)
    const again = linkDesk({ shelf: wire, journal, credits })
    assert.equal((await again({ ...request, action: 'status' })).state, 'restored')
  } finally { journal.close() }
})

test('打磨发布与恢复只走作者流一次 revise：整组依赖、单集与整组恢复，缺回执不假成功且重开可收尾', async () => {
  const shelf = createMemoryShelf()
  const project = randomUUID()
  const ep1 = ep(project, 1), ep2 = ep(project, 2)
  const p1 = await seed(shelf, ep1, '第一集原稿。')
  const p2 = await seed(shelf, ep2, '第二集原稿。')
  const rows = [
    { target: ep1, revision: p1.revision, operation: p1.receipt.operation, after: '第一集打磨。',
      proposal: randomUUID(), back: randomUUID() },
    { target: ep2, revision: p2.revision, operation: p2.receipt.operation, after: '第二集打磨。',
      proposal: randomUUID(), back: randomUUID() },
  ]
  const signal = new AbortController().signal
  const read = reader(shelf)
  const { plan, store } = polishPlan(project, rows)
  const before = shelf.log.length
  await publish(plan, store, read, shelf, signal)
  assert.equal(plan.state, 'done')
  assert.equal(plan.phase, 'complete')
  assert.deepEqual(plan.modified, [1, 2])
  assert.equal(shelf.log.length - before, 1)
  const sent = shelf.log.at(-1)
  assert.equal(sent.action, 'revise')
  assert.equal('basis' in sent, false)
  assert.equal(sent.dependencies.length, 4)
  assert.equal(ok(await shelf({ action: 'read', target: ep1 })).text, '第一集打磨。')
  assert.equal(ok(await shelf({ action: 'read', target: ep2 })).text, '第二集打磨。')

  plan.phase = 'restoring'
  plan.restoringEpisode = 1
  plan.restored = []
  await publish(plan, store, read, shelf, signal)
  const single = shelf.log.at(-1)
  assert.deepEqual(plan.restored, [1])
  assert.equal(plan.phase, 'complete')
  assert.equal(single.action, 'revise')
  assert.deepEqual(single.dependencies, [])
  assert.equal(single.edits.length, 1)
  assert.equal(ok(await shelf({ action: 'read', target: ep1 })).text, '第一集原稿。')
  assert.equal(ok(await shelf({ action: 'read', target: ep1 })).revision.number, 3)
  assert.equal(ok(await shelf({ action: 'read', target: ep2 })).text, '第二集打磨。')

  plan.phase = 'restoring'
  plan.restoringEpisode = null
  await publish(plan, store, read, shelf, signal)
  const batchLog = shelf.log.slice(before)
  const reviseLog = batchLog.filter(item => item.action === 'revise')
  assert.deepEqual(plan.restored, [1, 2])
  assert.equal(plan.phase, 'restored')
  assert.equal(reviseLog.length, 3)
  assert.equal(batchLog.some(item => item.action === 'save' || item.action === 'restore'), false)
  assert.equal(reviseLog.every(item => !('basis' in item) && Array.isArray(item.dependencies)), true)
  assert.equal(ok(await shelf({ action: 'read', target: ep1 })).text, '第一集原稿。')
  assert.equal(ok(await shelf({ action: 'read', target: ep2 })).text, '第二集原稿。')
  assert.equal(ok(await shelf({ action: 'read', target: ep2 })).revision.number, 3)

  const memory = createMemoryShelf()
  const other = randomUUID()
  const a = ep(other, 1), b = ep(other, 2)
  const q1 = await seed(memory, a, '甲原稿。')
  const q2 = await seed(memory, b, '乙原稿。')
  const retryRows = [
    { target: a, revision: q1.revision, operation: q1.receipt.operation, after: '甲打磨。',
      proposal: randomUUID(), back: randomUUID() },
    { target: b, revision: q2.revision, operation: q2.receipt.operation, after: '乙打磨。',
      proposal: randomUUID(), back: randomUUID() },
  ]
  const { plan: retry, store: retryStore } = polishPlan(other, retryRows)
  const dropOne = async request => {
    const value = await reader(memory)(request)
    return request.action === 'revise' ? value.slice(0, 1) : value
  }
  await assert.rejects(() => publish(retry, retryStore, read, async request => {
    const value = await dropOne(request)
    return { ok:true, value }
  }, signal), /回执|待核实/)
  assert.equal(retry.state, 'running')
  assert.equal(ok(await memory({ action: 'read', target: a })).text, '甲打磨。')
  assert.equal(ok(await memory({ action: 'read', target: b })).text, '乙打磨。')
  await publish(retry, retryStore, reader(memory), memory, signal)
  assert.equal(retry.state, 'done')
  assert.equal(retry.phase, 'complete')
  assert.equal(ok(await memory({ action: 'read', target: a })).revision.number, 2)
  assert.equal(ok(await memory({ action: 'read', target: b })).revision.number, 2)
})

test('打磨入口保留作品库错误码，读回不确定仍提示待核', async () => {
  const memory = createMemoryShelf()
  const project = randomUUID()
  const firstTarget = ep(project, 1), secondTarget = ep(project, 2)
  const first = await seed(memory, firstTarget, '第一集原稿。')
  const second = await seed(memory, secondTarget, '第二集原稿。')
  const { plan, store } = polishPlan(project, [
    { target: firstTarget, revision: first.revision, operation: randomUUID(), after: '第一集改稿。',
      proposal: randomUUID(), back: randomUUID() },
    { target: secondTarget, revision: second.revision, operation: randomUUID(), after: '第二集改稿。',
      proposal: randomUUID(), back: randomUUID() },
  ])
  plan.phase = 'publish'
  const read = reader(memory)
  const failedShelf = async request => request.action === 'revise'
    ? { ok: false, value: { code: 'operation_conflict', message: '操作号与既有内容冲突。' } }
    : memory(request)
  await assert.rejects(
    () => publish(plan, store, read, failedShelf, new AbortController().signal),
    error => error.code === 'operation_conflict' && error.message === '操作号与既有内容冲突。'
  )
  const pendingShelf = async request => request.action === 'revise'
    ? { ok: false, value: { code: 'verify', message: '回执未核实。' } }
    : memory(request)
  await assert.rejects(
    () => publish(plan, store, read, pendingShelf, new AbortController().signal),
    error => error.message === '改稿保存结果待核实。'
  )
})

test('边界：联动、打磨与界面只提交意图，批量 revise 只在作者流构造一次', () => {
  const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8')
  const linked = read('apps/desktop/agent/goals/linked.mjs')
  const sets = read('apps/desktop/agent/goals/sets.mjs')
  const flow = read('apps/desktop/agent/author-flow.mjs')
  const core = read('apps/desktop/planning/author-flow-core.mjs')
  const session = read('apps/desktop/agent/session.mjs')
  for (const [name, source] of [['linked', linked], ['sets', sets], ['session', session]]) {
    assert.doesNotMatch(source, /action\s*:\s*['"](?:save|restore|revise)['"]/,
      name + ' 只提交意图，不直接拼正式写请求')
    assert.doesNotMatch(source, /\b(?:batchReceiptCheck|readbackCheck|batchReviseIntent)\b/,
      name + ' 不重复核对请求或回执')
  }
  assert.match(linked, /applyBatch\(/)
  assert.match(sets, /applyBatch\(/)
  assert.doesNotMatch(linked, /result\.value\.length\s*===/)
  assert.doesNotMatch(sets, /receipts\.length\s*!==/)
  assert.match(flow, /export async function applyBatch\(intent, shelf\)/)
  assert.match(flow, /batchReceiptCheck\(/)
  assert.doesNotMatch(session, /authorFlow\.batch\(/)
  assert.match(core, /basis === undefined[\s\S]*edit.target.episode !== undefined/)
  assert.equal((core.match(/action:\s*'revise'/g) ?? []).length, 1, '批量 revise 请求只在作者流规则构造一次')
  assert.match(core, /export function batchReviseIntent\(/)
  assert.match(core, /export function batchReceiptCheck\(/)

  const uiRoot = fileURLToPath(new URL('../../apps/desktop/ui', import.meta.url))
  const files = readdirSync(uiRoot, { recursive: true }).filter(name => name.endsWith('.mjs'))
  assert.ok(files.length > 0)
  for (const name of files) {
    const source = readFileSync(join(uiRoot, name), 'utf8')
    assert.doesNotMatch(source, /shelf\(\s*['"](?:save|restore|revise)['"]/,
      name + ' 不得经 /api/shelf 直写正式稿')
    assert.doesNotMatch(source, /action\s*:\s*['"]revise['"]/, name + ' 不得自行发起批量 revise')
  }
})
