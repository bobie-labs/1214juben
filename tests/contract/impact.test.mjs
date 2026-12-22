import test from 'node:test'
import assert from 'node:assert/strict'
import { parseMap, serializeMap, entryMeaning, setEntryDependencies } from '../../apps/desktop/planning/story-map-core.mjs'
import {
  addEntryReference, analyzeImpact, decideReference, entryRef, planReferences,
  referenceState, removeEntryReference,
} from '../../apps/desktop/planning/impact-core.mjs'

const project = '11111111-1111-4111-8111-111111111111'
const otherProject = '22222222-2222-4222-8222-222222222222'

function entry(id, layer, kind, overrides = {}) {
  return {
    id, project, layer, kind, body:JSON.stringify({ name:id }),
    parent:null, status:'planned', source:{ kind:'author' }, revision:1, dependencies:[],
    ...overrides,
  }
}

function sample() {
  const s1 = entry('stage-1', 'structure', 'stage', {
    body:JSON.stringify({ name:'失去住处', goal:'先找到住处' }), range:{ start:{season:1,episode:1}, end:{season:1,episode:12} },
  })
  const a1 = entry('arc-1', 'arc', 'arc', { parent:s1.id, body:JSON.stringify({ name:'债务上门' }) })
  const a2 = entry('arc-2', 'arc', 'arc', { parent:s1.id, body:JSON.stringify({ name:'旁支' }) })
  const e6 = entry('ep-6', 'episode', 'episode', {
    parent:a1.id, position:{ season:1, episode:6 },
    body:JSON.stringify({ name:'烧欠条', action:'烧掉欠条', result:'债主失去凭据' }),
  })
  const e7 = entry('ep-7', 'episode', 'episode', {
    parent:a1.id, position:{ season:1, episode:7 },
    body:JSON.stringify({ from:'接第 6 集烧欠条的结果', action:'债主上门要账', result:'债主拿不出欠条' }),
    dependencies:[entryRef(project, 1, e6)],
  })
  const b7 = entry('beat-7-1', 'beat', 'beat', {
    parent:e7.id, body:JSON.stringify({ content:'第 7 集场次：债主翻账本', choice:'决定先保住住处' }),
  })
  const e5 = entry('ep-5', 'episode', 'episode', {
    parent:a2.id, position:{ season:1, episode:5 }, body:JSON.stringify({ action:'旁支先铺人物' }),
  })
  const e9 = entry('ep-9', 'episode', 'episode', {
    parent:a2.id, position:{ season:1, episode:9 }, body:JSON.stringify({ action:'旁支也提到烧欠条但没引用' }),
  })
  const e20 = entry('ep-20', 'episode', 'episode', {
    position:{ season:2, episode:1 }, body:JSON.stringify({ action:'第二季独立开场' }),
  })
  const premise = entry('premise-core', 'premise', 'core', { body:'欠条决定住处。' })
  return { premise, s1, a1, a2, e6, e7, b7, e5, e9, e20 }
}

const toDoc = (entries) => parseMap(JSON.stringify({
  format:1, project, entries:entries.map(one => ({ ...one })),
}), project)

function changeEntry(doc, id, patch) {
  return parseMap(serializeMap({
    ...doc,
    entries:doc.entries.map(one => one.id === id ? { ...one, ...patch, revision:one.revision + 1 } : one),
  }, project), project)
}

function freshRef(doc, id) {
  return entryRef(project, 1, doc.entries.find(one => one.id === id))
}

test('改纲只报告明确引用和归属链上的第7集、场次与正式稿，不误报旁支、别季和同名书', () => {
  const { premise, s1, a1, a2, e6, e7, b7, e5, e9, e20 } = sample()
  const before = toDoc([premise, s1, a1, a2, e6, e7, b7, e5, e9, e20])
  const after = changeEntry(before, e6.id, {
    position:{ season:1, episode:8 }, body:JSON.stringify({ name:'烧欠条', action:'改到第 8 集烧欠条', result:'第 8 集才失去凭据' }),
  })
  const beforeText = serializeMap(before)
  const manuscripts = [
    {
      target:{ project, season:1, episode:7 }, operation:'op-ep7', revision:3,
      references:[freshRef(before, e7.id), freshRef(before, e6.id)],
    },
    {
      target:{ project, season:1, episode:5 }, operation:'op-ep5', revision:2,
      references:[freshRef(before, e5.id)],
    },
    {
      target:{ project, season:2, episode:1 }, operation:'op-s2', revision:1,
      references:[freshRef(before, e20.id)],
    },
    {
      target:{ project:otherProject, season:1, episode:6 }, operation:'op-other', revision:1,
      references:[{ ...freshRef(before, e6.id), target:{ project:otherProject, season:1, document:'map', entry:e6.id } }],
    },
  ]
  const candidates = [
    { operation:'cand-1', kind:'compose', references:[freshRef(before, e6.id)], label:'候选第7集' },
    { operation:'cand-2', kind:'compose', references:[freshRef(before, e5.id)], label:'候选第5集' },
  ]
  const report = analyzeImpact({ project, season:1, beforeText, afterDoc:after, manuscripts, candidates })
  assert.deepEqual(report.changes.map(one => one.id), [e6.id])
  assert.equal(report.changes[0].meaningful, true)
  const affectedIds = report.affected.map(one => one.id)
  assert.ok(affectedIds.includes(e7.id), '第 7 集依赖第 6 集结果')
  assert.ok(affectedIds.includes(b7.id), '第 7 集场次随集纲受影响')
  assert.ok(!affectedIds.includes(e5.id), '旁支第 5 集不误报')
  assert.ok(!affectedIds.includes(e9.id), '未登记的相似内容不靠字面相似推断')
  assert.ok(!affectedIds.includes(e20.id), '别季不误报')
  const ep7 = report.affected.find(one => one.id === e7.id)
  assert.equal(ep7.relation, '明确引用')
  assert.equal(ep7.depth, 1)
  assert.equal(report.scenes.some(one => one.id === b7.id), true)
  assert.equal(report.affectedManuscripts.length, 1)
  assert.equal(report.affectedManuscripts[0].target.episode, 7)
  assert.equal(report.affectedManuscripts[0].matches.some(one => one.entryId === e6.id && one.stale), true)
  assert.equal(report.affectedCandidates.length, 1)
  assert.equal(report.affectedCandidates[0].operation, 'cand-1')
  assert.ok(report.staleManuscripts.some(one => one.target.episode === 7 && one.stale.some(s => s.entryId === e6.id)))
  assert.equal(report.counts.scenes >= 1, true)
  // 取消改纲：草稿回到已保存版本时完全无变化
  const canceled = analyzeImpact({ project, season:1, beforeText, afterDoc:before, manuscripts, candidates })
  assert.equal(canceled.changes.length, 0)
  assert.equal(canceled.affected.length, 0)
  assert.equal(canceled.affectedManuscripts.length, 0)
  assert.equal(canceled.staleManuscripts.length, 0)
  assert.equal(canceled.staleEntries.length, 0)
})

test('只改说明性标题不触发计划或正式稿重算，条目引用仍按内容含义核对', () => {
  const { premise, s1, a1, a2, e6, e7, b7, e5, e9, e20 } = sample()
  const before = toDoc([premise, s1, a1, a2, e6, e7, b7, e5, e9, e20])
  const after = changeEntry(before, s1.id, { body:JSON.stringify({ name:'换个说明标题', goal:'先找到住处' }) })
  const report = analyzeImpact({
    project, season:1, beforeText:serializeMap(before), afterDoc:after,
    manuscripts:[{
      target:{ project, season:1, episode:7 }, operation:'op-ep7', revision:2,
      references:[freshRef(before, s1.id), freshRef(before, e7.id)],
    }],
  })
  assert.equal(report.changes.length, 1)
  assert.equal(report.changes[0].titleOnly, true)
  assert.equal(report.changes[0].meaningful, false)
  assert.equal(report.affected.length, 0)
  assert.equal(report.affectedManuscripts.length, 0)
  assert.equal(report.staleManuscripts.length, 0)
  assert.equal(report.counts.changed, 0)
  assert.equal(report.counts.titleOnly, 1)
  assert.equal(entryMeaning(before.entries.find(e => e.id === s1.id)),
    entryMeaning(after.entries.find(e => e.id === s1.id)))
})

test('改变阶段边界和移走篇章时列出间接依赖来源与相关场次', () => {
  const { premise, s1, a1, a2, e6, e7, b7, e5, e9, e20 } = sample()
  const before = toDoc([premise, s1, a1, a2, e6, e7, b7, e5, e9, e20])
  const boundary = changeEntry(before, s1.id, {
    range:{ start:{ season:1, episode:1 }, end:{ season:1, episode:15 } },
    body:JSON.stringify({ name:'失去住处', goal:'先找到住处，延长到第15集' }),
  })
  const report = analyzeImpact({ project, season:1, beforeText:serializeMap(before), afterDoc:boundary })
  const ep = report.affected.find(one => one.id === e7.id)
  assert.ok(ep, '阶段边界变化应沿归属链传到集纲')
  assert.equal(ep.depth >= 2, true, '是间接依赖')
  assert.equal(ep.trace.some(step => step.relation === '属于该阶段/篇章'), true)
  assert.ok(ep.trace.some(step => step.id === a1.id))
  assert.ok(report.scenes.some(one => one.id === b7.id))

  const moved = changeEntry(before, a1.id, { parent:a2.id })
  const movedReport = analyzeImpact({ project, season:1, beforeText:serializeMap(before), afterDoc:moved })
  assert.ok(movedReport.affected.some(one => one.id === e7.id))
  assert.ok(movedReport.affected.find(one => one.id === e7.id).trace.some(step => step.id === a1.id))
})

test('重开、并发和恢复后按版本差异提示；作者保留或改用新依据都留下历史且不改旧稿', () => {
  const { premise, s1, a1, a2, e6, e7, b7, e5, e9, e20 } = sample()
  const before = toDoc([premise, s1, a1, a2, e6, e7, b7, e5, e9, e20])
  const after = changeEntry(before, e6.id, {
    body:JSON.stringify({ name:'烧欠条', action:'债主当场撕欠条', result:'无人再有凭据' }),
  })
  const original = freshRef(before, e6.id)
  const manuscripts = [{
    target:{ project, season:1, episode:7 }, operation:'op-ep7', revision:2, references:[original],
  }]
  const report = analyzeImpact({ project, season:1, beforeText:serializeMap(before), afterDoc:after, manuscripts })
  const stale = report.staleManuscripts[0].stale[0]
  assert.equal(stale.entryId, e6.id)
  assert.equal(stale.refRevision, 1)
  assert.equal(stale.currentRevision, 2)
  const current = after.entries.find(one => one.id === e6.id)
  const kept = decideReference(stale.reference, 'kept', { entry:current, at:1700000000 })
  assert.equal(referenceState(kept, current).stale, false)
  assert.equal(kept.revision.history.at(-1).choice, 'kept')
  assert.equal(kept.revision.number, 1)
  const afterAgain = changeEntry(after, e6.id, {
    body:JSON.stringify({ name:'烧欠条', action:'又换成另一个新结果' }),
  })
  const currentAgain = afterAgain.entries.find(one => one.id === e6.id)
  assert.equal(referenceState(kept, currentAgain).stale, true, '再次变化后必须重新提示')
  const updated = decideReference(kept, 'updated', { entry:currentAgain, note:'改用新依据', at:1700000100 })
  assert.equal(updated.revision.number, 3)
  assert.equal(updated.revision.meaning, entryMeaning(currentAgain))
  assert.equal(updated.revision.history.length, 2)
  assert.equal(updated.revision.history[0].choice, 'kept')
  assert.equal(updated.revision.history[1].from, 1)
  assert.equal(updated.revision.history[1].to, 3)
  assert.equal(referenceState(updated, currentAgain).stale, false)
  assert.equal(original.revision.number, 1, '决定不修改原引用对象')
  assert.equal(original.revision.history, undefined)
  // 条目被移除后提示缺失，不当作同文覆盖
  const afterRemove = toDoc(before.entries.filter(one => one.id !== e6.id))
  const missing = analyzeImpact({ project, season:1, beforeText:serializeMap(before), afterDoc:afterRemove, manuscripts })
  const gone = missing.staleManuscripts[0]?.stale.find(one => one.entryId === e6.id)
  assert.ok(gone)
  assert.equal(gone.reason, 'missing')
  assert.ok(missing.affected.some(one => one.id === e7.id), '依赖其结果的计划仍被列出')
})

test('生成时记录明确的条目和版本，作者可以补删引用，手写引用也能登记', () => {
  const { premise, s1, a1, a2, e6, e7, b7, e5, e9, e20 } = sample()
  const doc = toDoc([premise, s1, a1, a2, e6, e7, b7, e5, e9, e20])
  const refs = planReferences(doc, 1, 7)
  const ids = refs.map(ref => ref.target.entry)
  assert.ok(ids.includes(e7.id))
  assert.ok(ids.includes(b7.id))
  assert.ok(ids.includes(e6.id), '明确承接的前序集纲要进写作依据')
  assert.ok(ids.includes(a1.id))
  assert.ok(ids.includes(s1.id))
  assert.ok(ids.includes(e6.id) && ids.includes(e7.id))
  assert.ok(!ids.includes(e5.id) && !ids.includes(e9.id))
  const ref6 = refs.find(ref => ref.target.entry === e6.id)
  assert.equal(ref6.revision.number, 1)
  assert.equal(ref6.revision.meaning, entryMeaning(e6))
  assert.equal(ref6.target.season, 1)
  assert.equal(ref6.target.document, 'map')

  const linked = addEntryReference(doc, e7.id, e5.id, 1)
  const linkedEntry = linked.entries.find(one => one.id === e7.id)
  assert.equal(linkedEntry.dependencies.length, 2)
  assert.equal(linkedEntry.dependencies.some(dep => dep.target.entry === e5.id), true)
  assert.equal(linkedEntry.revision, e7.revision + 1)
  assert.equal(doc.entries.find(one => one.id === e7.id).dependencies.length, 1, '原稿对象不被就地改写')
  const unlinked = removeEntryReference(linked, e7.id, e5.id)
  assert.equal(unlinked.entries.find(one => one.id === e7.id).dependencies.length, 1)
  const unchanged = setEntryDependencies(unlinked, e7.id, unlinked.entries.find(one => one.id === e7.id).dependencies)
  assert.equal(unchanged.entries.find(one => one.id === e7.id).revision,
    unlinked.entries.find(one => one.id === e7.id).revision, '同一依赖不无故增加修订')
})

test('同一份旧稿引用不同项目的同名条目不会被算入当前作品的影响', () => {
  const { premise, s1, a1, a2, e6, e7, b7, e5, e9, e20 } = sample()
  const before = toDoc([premise, s1, a1, a2, e6, e7, b7, e5, e9, e20])
  const after = changeEntry(before, e6.id, { body:JSON.stringify({ name:'烧欠条', action:'内容改了' }) })
  const foreign = freshRef(before, e6.id)
  foreign.target.project = otherProject
  foreign.revision.project = otherProject
  const report = analyzeImpact({
    project, season:1, beforeText:serializeMap(before), afterDoc:after,
    manuscripts:[{ target:{ project:otherProject, season:1, episode:6 }, revision:1, references:[foreign] }],
  })
  assert.equal(report.affectedManuscripts.length, 0)
  assert.equal(report.staleManuscripts.length, 0)
})

test('百万以上集号不会把第一季的阶段误记为第二季开场的依据', () => {
  const { s1 } = sample()
  const doc = toDoc([{ ...s1, range:{
    start:{ season:1, episode:999999 },
    end:{ season:1, episode:1000002 },
  } }])

  assert.deepEqual(planReferences(doc, 1, 1000001).map(ref => ref.target.entry), [s1.id])
  assert.deepEqual(planReferences(doc, 2, 1), [])
})
