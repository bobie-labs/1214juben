import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  adoptionTarget, adoptionPlan, manualSaveIntent, readbackCheck, targetLabel,
} from '../../apps/desktop/planning/author-flow-core.mjs'
import { candidateView } from '../../apps/desktop/ui/conversation/paper-state.mjs'

const project = randomUUID()
const key = { project, season:1 }
const episode = part => ({ project, season:1, episode:part })
const turnOf = (overrides = {}) => ({
  operation:randomUUID(), kind:'compose', state:'written', body:'候选正文。',
  target:episode(1), base:{ project, season:'s1', entry:'ep1', number:0 },
  dependencies:[], prompt:'写第一集。', ...overrides,
})

test('采用纯规则：普通候选、作者手改、评论/另写、简报与无效操作', () => {
  const turn = turnOf()
  const info = adoptionTarget(key, turn, { operation:turn.operation })
  assert.deepEqual(info, { asBrief:false, kind:'compose', operation:turn.operation,
    target:episode(1), base:turn.base })
  const plan = adoptionPlan({ key, turn, ...info, text:'作者改过的候选正文。' })
  assert.equal(plan.action, 'save')
  assert.deepEqual(plan.target, episode(1))
  assert.equal(plan.operation, turn.operation)
  assert.deepEqual(plan.base, turn.base)
  assert.equal(plan.text, '作者改过的候选正文。')
  assert.deepEqual(plan.dependencies, [])

  const review = turnOf({ kind:'review', meta:{ edits:[{ line:1 }] }, body:'建议稿' })
  const reviewInfo = adoptionTarget(key, review, { operation:review.operation })
  assert.throws(() => adoptionPlan({ key, turn:review, ...reviewInfo, text:'改过' }), RangeError)
  assert.equal(adoptionPlan({ key, turn:review, ...reviewInfo, text:'建议稿' }).text, '建议稿')
  const emptyReview = turnOf({ kind:'review', meta:{ edits:[] } })
  const emptyInfo = adoptionTarget(key, emptyReview, { operation:emptyReview.operation })
  assert.throws(() => adoptionPlan({ key, turn:emptyReview, ...emptyInfo, text:emptyReview.body }), RangeError)

  const retake = turnOf({ kind:'retake', body:'片段' })
  const retakeInfo = adoptionTarget(key, retake, { operation:retake.operation })
  assert.throws(() => adoptionPlan({ key, turn:retake, ...retakeInfo, text:'别的片段' }), RangeError)
  assert.equal(adoptionPlan({ key, turn:retake, ...retakeInfo, text:'片段' }).text, '片段')

  const talk = turnOf({ kind:'talk', target:{ project, season:1, document:'inspiration' },
    body:'创作简报正文', meta:{ briefBase:{ project, season:1, entry:'brief', number:0 } } })
  assert.throws(() => adoptionTarget(key, talk, { operation:talk.operation }), RangeError)
  const briefInfo = adoptionTarget(key, talk, { operation:talk.operation, asBrief:true })
  assert.equal(briefInfo.target.document, 'brief')
  assert.deepEqual(briefInfo.base, talk.meta.briefBase)
  assert.equal(targetLabel(briefInfo.target), '创作简报')

  assert.throws(() => adoptionTarget(key, turnOf({ state:'stopped' }), { operation:turn.operation }), RangeError)
  assert.throws(() => adoptionTarget(key, turn, { operation:randomUUID() }), RangeError)
  assert.throws(() => adoptionTarget(key, turnOf({ kind:'episode-plan',
    target:{ project, document:'map' } }), { operation:turn.operation }), RangeError)

  const compare = turnOf({ kind:'compare', state:'decided', body:'',
    meta:{ versions:[{ text:'甲稿' },{ text:'乙稿' }], decision:{ choice:1, note:'' }, references:[] } })
  const compareInfo = adoptionTarget(key, compare, { operation:compare.operation })
  assert.deepEqual(compareInfo, { asBrief:false, kind:'compare', operation:compare.operation,
    target:episode(1), base:compare.base })
  assert.equal(adoptionPlan({ key, turn:compare, ...compareInfo, text:'乙稿' }).text, '乙稿')
  assert.throws(() => adoptionPlan({ key, turn:compare, ...compareInfo, text:'甲稿' }), RangeError)
  assert.throws(() => adoptionTarget(key, { ...compare, state:'written' },
    { operation:compare.operation }), RangeError)
  assert.throws(() => adoptionTarget(key, { ...compare, meta:{ ...compare.meta, decision:{ choice:'tie' } } },
    { operation:compare.operation }), RangeError)
})

test('正式保存纯规则：保存/恢复意图结构校验，版本与内容规则仍归作品库', () => {
  const operation = randomUUID()
  const base = { project, season:'s1', entry:'ep1', number:0 }
  const save = manualSaveIntent({ action:'save', target:episode(1), operation, base,
    text:'手写正文', dependencies:[{ target:episode(0), revision:{ number:1 } }] })
  assert.equal(save.action, 'save')
  assert.equal(save.text, '手写正文')
  assert.equal(save.dependencies.length, 1)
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
