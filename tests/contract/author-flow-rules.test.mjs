import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  adoptionTarget, adoptionPlan, beforeSaveCheck, candidateReference, manualSaveIntent, readbackCheck, targetLabel,
} from '../../apps/desktop/planning/author-flow-core.mjs'
import {
  runRecordTransition, runRecordOutcome, recoveredRunState,
} from '../../apps/desktop/agent/journal-state.mjs'
import { candidateView } from '../../apps/desktop/ui/conversation/paper-state.mjs'

const project = randomUUID()
const key = { project, season:1 }
const episode = part => ({ project, season:1, episode:part })
const turnOf = (overrides = {}) => ({
  operation:randomUUID(), kind:'compose', state:'written', body:'候选正文。',
  target:episode(1), base:{ project, season:'s1', entry:'ep1', number:0 },
  dependencies:[], prompt:'写第一集。', ...overrides,
})
const candidateOf = (overrides = {}) => candidateReference(key, turnOf(overrides))

test('运行记录纯规则：状态迁移、结束状态和关闭恢复边界不借用正式保存状态', () => {
  assert.equal(runRecordTransition(null, 'running'), 'running')
  assert.equal(runRecordTransition('running', 'written'), 'written')
  assert.equal(runRecordTransition('running', 'interrupted'), 'interrupted')
  assert.equal(runRecordTransition('running', 'stopped'), 'stopped')
  assert.equal(runRecordTransition('running', 'inactive'), 'inactive')
  assert.equal(runRecordTransition('running', 'exhausted'), 'exhausted')
  assert.equal(runRecordTransition('written', 'decided'), 'decided')
  assert.throws(() => runRecordTransition('running', 'saved'), RangeError)
  assert.throws(() => runRecordTransition(null, 'saved'), RangeError)
  assert.throws(() => runRecordTransition('stopped', 'written'), RangeError)
  assert.throws(() => runRecordTransition('written', 'running'), RangeError)

  assert.equal(runRecordOutcome({ status:'written' }), 'written')
  assert.equal(runRecordOutcome({ status:'written', aborted:true }), 'stopped')
  assert.equal(runRecordOutcome({ status:'proposed', hasProposal:true }), 'proposed')
  assert.equal(runRecordOutcome({ status:'proposed', hasProposal:false }), 'incomplete')
  assert.equal(runRecordOutcome({ status:'written', assembled:false }), 'unverified')
  assert.equal(runRecordOutcome({ status:'truncated' }), 'truncated')
  assert.equal(runRecordOutcome({ status:'rejected' }), 'rejected')
  assert.equal(runRecordOutcome({ status:'stopped' }), 'stopped')
  assert.equal(runRecordOutcome({ status:'inactive' }), 'inactive')
  assert.equal(runRecordOutcome({ status:'exhausted' }), 'exhausted')
  assert.equal(runRecordOutcome({ status:'locked' }), 'locked')
  assert.throws(() => runRecordOutcome({ status:'saved' }), RangeError)

  assert.equal(recoveredRunState('running', { live:true }), 'running')
  assert.equal(recoveredRunState('running', { live:false }), 'interrupted')
  assert.equal(recoveredRunState('written', { live:false }), 'written')
  assert.equal(recoveredRunState('stopped', { live:false }), 'stopped')
  assert.equal(recoveredRunState('inactive', { live:false }), 'inactive')
  assert.equal(recoveredRunState('exhausted', { live:false }), 'exhausted')
  assert.equal(recoveredRunState('locked', { live:false }), 'locked')
  assert.equal(recoveredRunState('decided', { live:false }), 'decided')
  assert.throws(() => recoveredRunState('saved', { live:false }), RangeError)
})

test('候选引用纯规则：只接受已完成的普通作者候选和已选定对比稿', () => {
  const turn = turnOf()
  const candidate = candidateReference(key, turn)
  assert.equal(candidate.operation, turn.operation)
  assert.equal(candidate.kind, 'compose')
  assert.equal(candidate.state, 'written')
  assert.equal(candidate.text, '候选正文。')
  assert.deepEqual(candidate.target, episode(1))
  assert.deepEqual(candidate.base, turn.base)
  assert.deepEqual(candidate.dependencies, [])
  assert.deepEqual(candidate.edits, [])

  for (const kind of ['preview', 'review', 'retake']) {
    const result = candidateReference(key, turnOf({ kind }))
    assert.equal(result.kind, kind)
    assert.equal(result.text, '候选正文。')
  }
  assert.throws(() => candidateReference(key, turnOf({ state:'stopped' })), RangeError)
  assert.throws(() => candidateReference(key, turnOf({ state:'interrupted' })), RangeError)
  assert.throws(() => candidateReference(key, turnOf({ state:'running' })), RangeError)
  assert.throws(() => candidateReference(key, turnOf({ state:'unverified' })), RangeError)
  assert.throws(() => candidateReference(key, turnOf({ target:{ ...episode(1), project:randomUUID() } })), RangeError)
  assert.throws(() => candidateReference(key, turnOf({ kind:'episode-plan', target:{ project, document:'map' } })), RangeError)
  assert.throws(() => candidateReference(key, turnOf({ meta:{ delegation:{ handoffId:'x' } } })), RangeError)

  const compare = candidateOf({ kind:'compare', state:'decided', body:'',
    meta:{ versions:[{ text:'甲稿' },{ text:'乙稿' }], decision:{ choice:1, note:'' }, references:[] } })
  assert.equal(compare.kind, 'compare')
  assert.equal(compare.state, 'decided')
  assert.equal(compare.text, '乙稿')
  assert.throws(() => candidateReference(key, turnOf({ kind:'compare', state:'written',
    meta:{ versions:[{ text:'甲稿' },{ text:'乙稿' }], decision:{ choice:1, note:'' } } })), RangeError)
  assert.throws(() => candidateReference(key, turnOf({ kind:'compare', state:'decided',
    meta:{ versions:[{ text:'甲稿' },{ text:'乙稿' }], decision:{ choice:'tie', note:'' } } })), RangeError)
})

test('采用纯规则：普通候选、作者手改、评论/另写、简报与无效操作', () => {
  const turn = turnOf()
  const candidate = candidateReference(key, turn)
  const info = adoptionTarget(key, candidate, { operation:turn.operation })
  assert.deepEqual(info, { asBrief:false, kind:'compose', operation:turn.operation,
    target:episode(1), base:turn.base })
  const plan = adoptionPlan({ key, candidate, ...info, text:'作者改过的候选正文。' })
  assert.equal(plan.action, 'save')
  assert.deepEqual(plan.target, episode(1))
  assert.equal(plan.operation, turn.operation)
  assert.deepEqual(plan.base, turn.base)
  assert.equal(plan.text, '作者改过的候选正文。')
  assert.deepEqual(plan.dependencies, [])

  const review = candidateOf({ kind:'review', meta:{ edits:[{ line:1 }] }, body:'建议稿' })
  const reviewInfo = adoptionTarget(key, review, { operation:review.operation })
  assert.throws(() => adoptionPlan({ key, candidate:review, ...reviewInfo, text:'改过' }), RangeError)
  assert.equal(adoptionPlan({ key, candidate:review, ...reviewInfo, text:'建议稿' }).text, '建议稿')
  const emptyReview = candidateOf({ kind:'review', meta:{ edits:[] } })
  const emptyInfo = adoptionTarget(key, emptyReview, { operation:emptyReview.operation })
  assert.throws(() => adoptionPlan({ key, candidate:emptyReview, ...emptyInfo, text:emptyReview.body }), RangeError)

  const retake = candidateOf({ kind:'retake', body:'片段' })
  const retakeInfo = adoptionTarget(key, retake, { operation:retake.operation })
  assert.throws(() => adoptionPlan({ key, candidate:retake, ...retakeInfo, text:'别的片段' }), RangeError)
  assert.equal(adoptionPlan({ key, candidate:retake, ...retakeInfo, text:'片段' }).text, '片段')

  const talk = turnOf({ kind:'talk', target:{ project, season:1, document:'inspiration' },
    body:'创作简报正文', meta:{ briefBase:{ project, season:1, entry:'brief', number:0 } } })
  const talkCandidate = candidateReference(key, talk)
  assert.throws(() => adoptionTarget(key, talkCandidate, { operation:talk.operation }), RangeError)
  const briefInfo = adoptionTarget(key, talkCandidate, { operation:talk.operation, asBrief:true })
  assert.equal(briefInfo.target.document, 'brief')
  assert.deepEqual(briefInfo.base, talk.meta.briefBase)
  assert.equal(targetLabel(briefInfo.target), '创作简报')

  assert.throws(() => adoptionTarget(key, candidateReference(key, turnOf({ state:'stopped' })),
    { operation:turn.operation }), RangeError)
  assert.throws(() => adoptionTarget(key, candidate, { operation:randomUUID() }), RangeError)
  assert.throws(() => candidateReference(key, turnOf({ kind:'episode-plan',
    target:{ project, document:'map' } })), RangeError)

  const compare = candidateOf({ kind:'compare', state:'decided', body:'',
    meta:{ versions:[{ text:'甲稿' },{ text:'乙稿' }], decision:{ choice:1, note:'' }, references:[] } })
  const compareInfo = adoptionTarget(key, compare, { operation:compare.operation })
  assert.deepEqual(compareInfo, { asBrief:false, kind:'compare', operation:compare.operation,
    target:episode(1), base:compare.base })
  assert.equal(adoptionPlan({ key, candidate:compare, ...compareInfo, text:'乙稿' }).text, '乙稿')
  assert.throws(() => adoptionPlan({ key, candidate:compare, ...compareInfo, text:'甲稿' }), RangeError)
})

test('正式保存纯规则：保存/恢复意图结构校验，版本与内容规则仍归作品库', () => {
  const operation = randomUUID()
  const base = { project, season:'s1', entry:'ep1', number:0 }
  const save = manualSaveIntent({ action:'save', target:episode(1), operation, base,
    text:'手写正文', dependencies:[{ target:episode(0), revision:{ number:1 } }] })
  assert.equal(save.action, 'save')
  assert.equal(save.text, '手写正文')
  assert.equal(save.dependencies.length, 1)
  const references = [{ target:{ project, season:1, document:'map', entry:'e1' }, revision:{ number:1 } }]
  const withReferences = manualSaveIntent({ action:'save', target:episode(1), operation, base,
    text:'手写正文', references })
  assert.deepEqual(withReferences.references, references)
  assert.throws(() => manualSaveIntent({ action:'save', target:episode(1), operation, base,
    text:'手写正文', references:'bad' }), RangeError)
  const restore = manualSaveIntent({ action:'restore', target:episode(1), operation, base, from:2 })
  assert.deepEqual(restore, { action:'restore', target:episode(1), operation, base, from:2 })
  const emptyText = manualSaveIntent({ action:'save', target:episode(1), operation, base, text:'' })
  assert.equal(emptyText.text, '')
  assert.throws(() => manualSaveIntent({ action:'other', target:episode(1), operation, base, text:'x' }), RangeError)
  assert.throws(() => manualSaveIntent({ action:'save', target:{ project:'bad' }, operation, base, text:'x' }), RangeError)
  assert.throws(() => manualSaveIntent({ action:'save', target:episode(1), operation:'bad', base, text:'x' }), RangeError)
  assert.throws(() => manualSaveIntent({ action:'save', target:episode(1), operation, base:{ number:-1 }, text:'x' }), RangeError)
  assert.throws(() => manualSaveIntent({ action:'restore', target:episode(1), operation, base, from:0 }), RangeError)
})

test('保存前纯规则：可写入、同操作重放、同操作不同正文、基准版本冲突与同稿拒绝明确区分', () => {
  const operation = randomUUID()
  const target = episode(1)
  const base = { project, season:'s1', entry:'ep1', number:0 }
  const plan = { action:'save', target, operation, base, text:'新正文', rejectSame:false }
  const blank = { status:'empty', revision:base, text:'', receipt:null }
  assert.deepEqual(beforeSaveCheck({ plan, current:blank }), { ok:true, state:'write' })

  const saved = { status:'saved', revision:{ ...base, number:1 }, text:'新正文',
    receipt:{ operation, target, base:0 } }
  assert.deepEqual(beforeSaveCheck({ plan, current:saved }), { ok:true, state:'replayed' })

  const conflict = beforeSaveCheck({ plan, current:{ ...saved, text:'另一份正文' } })
  assert.equal(conflict.ok, false)
  assert.equal(conflict.code, 'operation_conflict')
  assert.equal(conflict.savedRevision, 1)
  assert.match(conflict.message, /不同正文/)

  const inconsistent = beforeSaveCheck({ plan, current:{ ...saved, status:'candidate' } })
  assert.equal(inconsistent.ok, false)
  assert.equal(inconsistent.code, 'readback_mismatch')
  assert.equal(inconsistent.savedRevision, 1)

  const edited = beforeSaveCheck({ plan, current:{ status:'saved', revision:{ ...base, number:1 },
    text:'作者新稿', receipt:{ operation:randomUUID(), target } } })
  assert.equal(edited.ok, false)
  assert.equal(edited.code, 'edited')

  const same = beforeSaveCheck({ plan:{ ...plan, rejectSame:true }, current:{ ...blank, text:'新正文' } })
  assert.equal(same.ok, false)
  assert.equal(same.code, 'same')
})

test('保存前纯规则：按历史落库记录区分被覆盖重放、未入库副本、正文冲突与旧基冲突', () => {
  const operation = randomUUID()
  const target = episode(1)
  const base = { project, season:'s1', entry:'ep1', number:0 }
  const plan = { action:'save', target, operation, base, text:'原操作正文', rejectSame:false }
  const stored = { status:'saved', revision:{ ...base, number:1 }, text:'原操作正文',
    receipt:{ operation, target, base:0 } }
  const newerHead = { status:'saved', revision:{ ...base, number:2 }, text:'后来的新版',
    receipt:{ operation:randomUUID(), target, base:1 } }

  const superseded = beforeSaveCheck({ plan, current:newerHead, stored })
  assert.deepEqual(superseded, { ok:true, state:'superseded', currentRevision:2 })

  const historicalConflict = beforeSaveCheck({ plan:{ ...plan, text:'篡改正文' }, current:newerHead, stored })
  assert.equal(historicalConflict.code, 'operation_conflict')

  const unpublished = beforeSaveCheck({ plan, current:newerHead,
    stored:{ ...stored, status:'candidate', revision:{ ...base, number:0 } } })
  assert.equal(unpublished.ok, false)
  assert.equal(unpublished.code, 'edited')
  assert.equal(unpublished.storedStatus, 'candidate')

  const edited = beforeSaveCheck({ plan, current:newerHead, stored:null })
  assert.equal(edited.ok, false)
  assert.equal(edited.code, 'edited')
  assert.doesNotMatch(edited.message, /已另存/)
})

test('写后读回纯规则：一致、后来新版与各类不一致明确区分', () => {
  const operation = randomUUID()
  const target = episode(1)
  const base = { project, season:'s1', entry:'ep1', number:0 }
  const plan = { action:'save', target, operation, base, text:'刚保存的内容' }
  const saved = { status:'saved', revision:{ project, season:'s1', entry:'ep1', number:1 }, text:'刚保存的内容',
    receipt:{ operation, target, base:0 } }
  const same = { ...saved }
  assert.deepEqual(readbackCheck({ plan, saved, current:same }), { ok:true, state:'confirmed' })
  const later = { ...saved, revision:{ ...saved.revision, number:2 }, text:'后来新版',
    receipt:{ operation:randomUUID(), target } }
  assert.deepEqual(readbackCheck({ plan, saved, current:later }),
    { ok:true, state:'superseded', currentRevision:2 })

  const mismatch = [
    { ...saved, receipt:{ operation:randomUUID(), target } },
    { ...saved, text:'别的正文' },
    { ...saved, revision:{ ...saved.revision, number:2 } },
    { ...saved, receipt:{ operation, target:episode(2) } },
  ]
  for (const badSaved of mismatch) {
    const result = readbackCheck({ plan, saved:badSaved, current:same })
    assert.equal(result.ok, false)
    assert.equal(result.code, 'readback_mismatch')
    assert.match(result.message, /不一致/)
  }
  const badCurrents = [
    { ...same, text:'读回被改' },
    { ...same, receipt:{ operation:randomUUID(), target } },
    { ...same, revision:{ ...same.revision, number:0 }, text:'' },
    { status:'empty', revision:{ project, season:'s1', entry:'ep1', number:0 }, text:'', receipt:null },
  ]
  for (const current of badCurrents) {
    const result = readbackCheck({ plan, saved, current })
    assert.equal(result.ok, false)
    assert.equal(result.code, 'readback_mismatch')
  }
  const restorePlan = { action:'restore', target, operation, base, from:1 }
  const restored = { ...saved, text:'恢复的旧文' }
  assert.deepEqual(readbackCheck({ plan:restorePlan, saved:restored, current:restored }),
    { ok:true, state:'confirmed' })
})

test('候选展示纯规则：候选稿、已保存、片段、讨论和审稿状态明确', () => {
  const base = { project, season:'s1', entry:'ep1', number:0 }
  const page = { status:'empty', revision:base, text:'', receipt:null }
  const turn = turnOf({ base })
  const candidate = candidateView(turn, page)
  assert.equal(candidate.state, 'candidate')
  assert.equal(candidate.tail, '候选稿')
  assert.equal(candidate.ready, true)
  assert.equal(candidate.adoptable, true)
  assert.equal(candidate.title, '草稿 · 未采用')

  const savedPage = { status:'saved', revision:{ ...base, number:1 }, text:turn.body,
    receipt:{ operation:turn.operation, target:episode(1) } }
  const applied = candidateView(turn, savedPage)
  assert.equal(applied.state, 'saved')
  assert.equal(applied.tail, '已保存')
  assert.equal(applied.ready, false)
  assert.equal(applied.adoptable, false)

  const stale = candidateView(turn, { ...savedPage, receipt:{ operation:randomUUID(), target:episode(1) } })
  assert.equal(stale.state, 'candidate')
  assert.equal(stale.tail, '候选稿')
  assert.equal(stale.ready, true)
  assert.equal(stale.adoptable, false)

  const partial = candidateView(turnOf({ state:'stopped', body:'半段' }), page)
  assert.equal(partial.state, 'partial')
  assert.equal(partial.tail, '已停止 · 保留片段')
  assert.equal(partial.ready, true)
  assert.equal(partial.adoptable, false)
  assert.equal(partial.title, '保留的片段 · 未保存')

  const recovered = candidateView(turnOf({ state:'interrupted', body:'半段' }), page)
  assert.equal(recovered.adoptable, false)
  assert.equal(recovered.title, '保留的片段 · 未保存')

  const discuss = candidateView(turnOf({ kind:'discuss', body:'回答' }), page)
  assert.equal(discuss.state, 'discussion')
  assert.equal(discuss.tail, '讨论')
  assert.equal(discuss.ready, false)
  assert.equal(discuss.adoptable, false)

  const reviewOnly = candidateView(turnOf({ kind:'review', body:'', meta:{ findings:[1, 2] } }), page)
  assert.equal(reviewOnly.tail, '已对照原文，有 2 处待你看')
  const unverified = candidateView(turnOf({ state:'unverified', body:'建议' }), page)
  assert.equal(unverified.tail, '建议没有对上原文，保留原稿')
})