import { candidateStatus } from '../../apps/desktop/planning/candidate-core.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { emptyMap, fieldEntry, parseMap, serializeMap, setField } from '../../apps/desktop/planning/story-map-core.mjs'
import { episodeEntryAt, setEpisodePlan as saveEpisode, episodeWritingPlan } from '../../apps/desktop/planning/episode-plan-core.mjs'
import { parseStageBody, setStage, stageEntries } from '../../apps/desktop/planning/structure-core.mjs'
import {
  ARC_FIELDS, applyArcSelection, arcConflicts, arcLensView, arcLookup, arcName,
  arcRangeText, mergeArcs, parseArcBody, parseArcCandidate, removeArc, setArc, setEpisodeArc, splitArc,
} from '../../apps/desktop/planning/arc-core.mjs'
import { prepareConversation } from '../../apps/desktop/agent/conversation.mjs'

const at = (season, episode) => ({ season, episode })
const range = (s1, e1, s2 = s1, e2 = e1) => ({ start:at(s1, e1), end:at(s2, e2) })
const depOf = (project, season, number, document = 'summary') => ({
  target:{ project, season, document }, revision:{ project, season:'s' + season, entry:document, number },
})

function stageDoc(p) {
  let doc = setField(emptyMap(p), 'core', '一张欠条决定姐妹住处。')
  doc = setField(doc, 'endpoint', '拿回住处并烧掉欠条。', { position:at(1, 25) })
  doc = setStage(doc, { range:range(1, 1, 1, 25), name:'失去住处', fields:{
    goal:'先保住住处，再查清欠条。', completion:'拿到新租约。', promise:'父亲留下的票号会揭开。',
  }, milestones:[{
    event:'交出欠条', character:'妹妹从躲事转为交底', emotion:'紧张里带一点解脱', at:at(1, 5),
  }] })
  return doc
}

test('阶段内可排不等长篇章，保存重开任一集能看见所在阶段与篇章，拆分合并保留旧影', t => {
  const p = randomUUID()
  const doc = stageDoc(p)
  const stage = stageEntries(doc)[0]
  let next = setArc(doc, { stageId:stage.id, range:range(1, 1, 1, 10), name:'今晚有住处', fields:{
    goal:'先解决今晚住哪。', turn:'房东拿出欠条。', result:'拿到一把能过夜的钥匙。', cost:'欠条转到姐妹名下。',
    promise:'欠条来源留到后面。', reveal:'房东只是拿欠条的人。', later:'欠条原本属于谁。',
    impact:'房租变成下一段的压力。', character:'姐姐开始向妹妹交代实情。', emotion:'暂松一口气。',
  } })
  next = setArc(next, { stageId:stage.id, range:range(1, 11, 1, 15), name:'债务上门', fields:{
    goal:'撑过月底的催债。', result:'暂时保住钥匙。', cost:'妹妹答应替人跑腿。',
  } })
  next = setArc(next, { stageId:stage.id, range:range(1, 16, 1, 25), name:'不等长收束', fields:{
    goal:'把欠条的事收束到阶段终点。', completion:'拿到新租约。',
  } })
  assert.equal(doc.entries.length, 3)
  const saved = parseMap(serializeMap(next, p), p)
  assert.equal(saved.entries.length, 6)
  assert.equal(parseMap(serializeMap(doc, p), p).entries.length, 3)
  assert.deepEqual(saved.entries.filter(entry => entry.layer === 'arc').map(entry => parseArcBody(entry.body).name),
    ['今晚有住处', '债务上门', '不等长收束'])

  for (const [ep, arcNameText, stageNameText] of [[5, '今晚有住处', '失去住处'], [12, '债务上门', '失去住处'], [20, '不等长收束', '失去住处']]) {
    const lookup = arcLookup(saved, 1, ep)
    assert.equal(lookup.state, 'covered')
    assert.equal(lookup.stage.state, 'covered')
    assert.equal(lookup.matches.length, 1)
    assert.equal(arcName(lookup.matches[0].fields), arcNameText)
    assert.equal(parseStageBody(lookup.stage.matches[0].entry.body).name, stageNameText)
    assert.equal(lookup.matches[0].atEnd, ep === 25)
    assert.match(arcRangeText(lookup.matches[0].entry.range), /第 1 季/)
  }
  const goal = saved.entries.find(entry => entry.layer === 'arc' && entry.range?.start.episode === 1)
  const split = splitArc(saved, goal.id, at(1, 4))
  const children = split.entries.filter(entry => entry.layer === 'arc')
  assert.equal(children.length, 4)
  assert.deepEqual(children.find(entry => entry.id === goal.id).range, range(1, 1, 1, 4))
  const second = children.find(entry => entry.id !== goal.id && entry.range?.start.episode === 5)
  assert.deepEqual(second.range, range(1, 5, 1, 10))
  assert.equal(parseArcBody(second.body).goal, '先解决今晚住哪。')
  assert.equal(parseArcBody(children.find(entry => entry.id === goal.id).body).goal, '先解决今晚住哪。')
  assert.equal(saved.entries.filter(entry => entry.layer === 'arc').length, 3)
  assert.equal(arcLookup(split, 1, 10).state, 'covered')
  const merged = mergeArcs(split, goal.id, second.id)
  assert.equal(merged.entries.filter(entry => entry.layer === 'arc').length, 3)
  assert.deepEqual(merged.entries.find(entry => entry.id === goal.id).range, range(1, 1, 1, 10))
  assert.equal(parseArcBody(merged.entries.find(entry => entry.id === goal.id).body).goal, '先解决今晚住哪。')
  assert.equal(arcLookup(merged, 1, 10).state, 'covered')
  assert.equal(parseMap(serializeMap(merged, p), p).entries.filter(entry => entry.layer === 'arc').length, 3)
  assert.throws(() => splitArc(saved, goal.id, at(1, 10)), /拆分位置/)
  assert.throws(() => mergeArcs(saved, goal.id, 'missing'), /没有找到/)
})

test('独立告别篇只写情感价值也能成立，承诺与悬念分列当前揭露和后续答案，线索查看不拆调用', t => {
  const p = randomUUID()
  const doc = stageDoc(p)
  const stage = stageEntries(doc)[0]
  let next = setArc(doc, { stageId:stage.id, range:range(1, 1, 1, 10), name:'今晚有住处', fields:{
    goal:'解决今晚住处。', result:'拿到钥匙。', cost:'欠条落名。', impact:'妹妹背着债务进入下一篇。',
    promise:'欠条会兑现成后面的选择。', reveal:'房东只是经手人。', later:'父亲把欠条交给谁。',
  } })
  next = setArc(next, { stageId:stage.id, range:range(1, 11, 1, 15), name:'债务篇', fields:{
    goal:'承接住处换来的债务。', character:'姐姐不再替妹妹挡在前面。',
  } })
  next = setArc(next, { stageId:stage.id, range:range(1, 16, 1, 20), name:'告别篇', fields:{
    emotion:'只是平静吃完一顿饭，把离别的情绪留在碗筷之间。',
  } })
  const farewell = next.entries.find(entry => entry.layer === 'arc' && entry.range?.end.episode === 20)
  const parsed = parseArcBody(farewell.body)
  assert.equal(parsed.goal, '')
  assert.match(parsed.emotion, /平静吃完一顿饭/)
  assert.equal(parseArcBody(next.entries.find(entry => entry.layer === 'arc' && entry.range?.start.episode === 1).body).reveal,
    '房东只是经手人。')
  assert.equal(parseArcBody(next.entries.find(entry => entry.layer === 'arc' && entry.range?.start.episode === 1).body).later,
    '父亲把欠条交给谁。')
  const all = arcLensView(next, stage.id, 'all')
  assert.equal(all.arcs.length, 3)
  const character = arcLensView(next, stage.id, 'character')
  assert.ok(character.arcs.find(arc => arc.name === '债务篇').fields.some(field => field.label === '人物或关系变化'))
  assert.equal(character.arcs.find(arc => arc.name === '今晚有住处').fields.some(field => field.label === '局部目标或难题'), false)
  assert.equal(character.milestones[0].fields[0].label, '人物计划变化')
  const emotion = arcLensView(next, stage.id, 'emotion')
  assert.ok(emotion.arcs.find(arc => arc.name === '告别篇').fields.some(field => field.text.includes('平静吃完一顿饭')))
  assert.equal(emotion.arcs.find(arc => arc.name === '今晚有住处').fields.some(field => field.label === '独立情感价值'), false)
  assert.equal(emotion.milestones[0].fields[0].label, '预期情感')
  const plot = arcLensView(next, stage.id, 'plot')
  assert.ok(plot.arcs.find(arc => arc.name === '今晚有住处').fields.some(field => field.label === '当前揭露的部分'))
  assert.equal(plot.arcs.find(arc => arc.name === '今晚有住处').fields.some(field => field.label === '留待后续的答案' &&
    field.text.includes('父亲把欠条交给谁')), true)
  assert.equal(plot.arcs.find(arc => arc.name === '债务篇').fields.some(field => field.label === '人物或关系变化'), false)
  assert.throws(() => arcLensView(next, stage.id, 'bad'), /没有这个查看线索/)
})

test('空档、重叠、跨阶段、留空、归属未定和换序都指出具体位置与原稿，不自动修改', t => {
  const p = randomUUID()
  const doc = stageDoc(p)
  const stage = stageEntries(doc)[0]
  let next = setArc(doc, { stageId:stage.id, range:range(1, 1, 1, 10), name:'第一篇', fields:{ goal:'目标一。' } })
  const first = next.entries.find(entry => entry.layer === 'arc')
  next = setArc(next, { stageId:stage.id, range:range(1, 13, 1, 20), name:'第二篇', fields:{ goal:'目标二。' } })
  const second = next.entries.find(entry => entry.layer === 'arc' && entry.id !== first.id)

  const gap = arcConflicts(next, stage.id)
  assert.match(gap.notices.map(item => item.text).join('\n'), /留空：所属阶段「失去住处」第 1 季第 11–12 集没有篇章安排/)
  assert.match(gap.notices.map(item => item.text).join('\n'), /留空：所属阶段「失去住处」第 1 季第 21–25 集没有篇章安排/)

  const broken = setArc(next, { stageId:stage.id, range:range(1, 8, 1, 15), name:'第三篇', fields:{ goal:'目标三。' } })
  const third = broken.entries.find(entry => entry.layer === 'arc' && entry.id !== first.id && entry.id !== second.id)
  const overlap = arcConflicts(broken, stage.id)
  assert.match(overlap.notices.map(item => item.text).join('\n'), /一集落入两篇：第 1 季第 8–10 集同时在「第一篇」和「第三篇」中，请由作者指定主要归属/)
  assert.equal(arcLookup(broken, 1, 8).state, 'overlap')
  assert.equal(arcLookup(broken, 1, 8).matches.length, 2)

  const beyond = setArc(next, { id:first.id, stageId:stage.id, range:range(1, 1, 1, 30),
    name:'第一篇', fields:{ goal:'目标一。' } })
  assert.match(arcConflicts(beyond, stage.id).notices.map(item => item.text).join('\n'), /跨越阶段边界：篇章「第一篇」.*超出所属阶段「失去住处」/)
  const blankStageDoc = stageDoc(p)
  const blank = setArc(blankStageDoc, { stageId:null, range:null, name:'还没定', fields:{ goal:'' } })
  const blankText = arcConflicts(blank, null).notices.map(item => item.text).join('\n')
  assert.match(blankText, /留空：篇章「还没定」还没有起止季集/)
  assert.match(blankText, /未归属阶段：篇章「还没定」还没有所属阶段；仍可保存草稿/)
  assert.equal(parseMap(serializeMap(blank, p), p).entries.length, blank.entries.length)

  const swapped = setArc(next, { id:first.id, stageId:stage.id, range:range(1, 21, 1, 25),
    name:'第一篇', fields:{ goal:'目标一。' } })
  const orderText = arcConflicts(swapped, stage.id).notices.map(item => item.text).join('\n')
  assert.match(orderText, /承接变化：「第一篇」第 1 季第 21 集至第 1 季第 25 集排在「第二篇」第 1 季第 13 集至第 1 季第 20 集之前，但季集区间在后/)
  assert.equal(parseArcBody(swapped.entries.find(entry => entry.id === first.id).body).goal, '目标一。')
  assert.ok(parseArcBody(next.entries.find(entry => entry.id === first.id).body).goal === '目标一。')
  assert.deepEqual(next.entries.find(entry => entry.id === first.id).range, range(1, 1, 1, 10))
  assert.equal(next.entries.find(entry => entry.id === second.id).range.start.episode, 13)
  assert.equal(broken.entries.find(entry => entry.id === third.id).parent, stage.id)
})

test('已存独立集纲可挂到篇章再解除，主要归属由作者选，副线不抢本集且写作路径分有篇无篇', t => {
  const p = randomUUID()
  let doc = stageDoc(p)
  const stage = stageEntries(doc)[0]
  doc = setArc(doc, { stageId:stage.id, range:range(1, 1, 1, 10), name:'住处篇', fields:{
    goal:'先解决今晚住处。', turn:'房东掏出欠条。', result:'拿到钥匙。', cost:'欠条落名。',
    promise:'欠条会兑现。', reveal:'房东只是经手人。', later:'父亲把欠条交给谁。',
    impact:'妹妹背着债务。', character:'妹妹从躲事转为交底。', emotion:'紧张里带一点解脱。',
  } })
  doc = setArc(doc, { stageId:stage.id, range:range(1, 6, 1, 15), name:'债务副线篇', fields:{
    goal:'债务副线目标。', later:'副线隐藏答案。',
  } })
  const [homeArc, debtArc] = doc.entries.filter(entry => entry.layer === 'arc')
  assert.deepEqual(doc.entries.find(entry => entry.id === homeArc.id).range, range(1, 1, 1, 10))
  doc = saveEpisode(doc, { season:1, episode:9, fields:{ action:'第 9 集去借钥匙。', result:'钥匙到手。' } })
  const episodeBefore = episodeEntryAt(doc, 1, 9)
  const beforeLookup = arcLookup(doc, 1, 9)
  assert.equal(beforeLookup.state, 'overlap')
  assert.equal(beforeLookup.primary, null)
  assert.match(beforeLookup.warnings.join('\n'), /主要归属由作者指定/)
  assert.equal('arc' in episodeWritingPlan(doc, 1, 9), false)
  assert.equal(episodeWritingPlan(doc, 1, 9).episode.action, '第 9 集去借钥匙。')
  assert.equal(episodeBefore.parent, null)

  const attachedHome = setEpisodeArc(doc, 1, 9, homeArc.id)
  const attachedEpisode = episodeEntryAt(attachedHome, 1, 9)
  assert.equal(attachedEpisode.id, episodeBefore.id)
  assert.equal(attachedEpisode.body, episodeBefore.body)
  assert.deepEqual(attachedEpisode.position, episodeBefore.position)
  assert.equal(attachedEpisode.parent, homeArc.id)
  assert.equal(attachedEpisode.revision, episodeBefore.revision + 1)
  assert.deepEqual(attachedEpisode.dependencies, episodeBefore.dependencies)
  assert.equal(arcLookup(attachedHome, 1, 9).primary.entry.id, homeArc.id)
  assert.equal(arcLookup(attachedHome, 1, 9).primary.covers, true)
  const plan = episodeWritingPlan(attachedHome, 1, 9)
  assert.equal(plan.arc.name, '住处篇')
  assert.equal(plan.arc.goal, '先解决今晚住处。')
  assert.equal(plan.arc.emotion, '紧张里带一点解脱。')
  assert.equal(plan.arc.boundary.end.episode, 10)
  assert.equal(JSON.stringify(plan).includes('债务副线目标'), false)
  assert.equal(JSON.stringify(plan).includes('副线隐藏答案'), false)
  assert.equal(JSON.stringify(plan).includes('父亲把欠条交给谁'), false)
  assert.equal(JSON.stringify(plan).includes('拿到钥匙'), false)
  assert.equal(JSON.stringify(plan).includes('第 9 集去借钥匙'), true)

  const attachedDebt = setEpisodeArc(doc, 1, 9, debtArc.id)
  assert.equal(episodeEntryAt(attachedDebt, 1, 9).parent, debtArc.id)
  assert.equal(episodeEntryAt(attachedDebt, 1, 9).body, episodeBefore.body)
  assert.equal(episodeWritingPlan(attachedDebt, 1, 9).arc.name, '债务副线篇')

  const detached = setEpisodeArc(attachedHome, 1, 9, null)
  const detachedEpisode = episodeEntryAt(detached, 1, 9)
  assert.equal(detachedEpisode.parent, null)
  assert.equal(detachedEpisode.id, episodeBefore.id)
  assert.equal(detachedEpisode.body, episodeBefore.body)
  assert.deepEqual(detachedEpisode.position, episodeBefore.position)
  assert.equal(detachedEpisode.revision, episodeBefore.revision + 2)
  assert.equal('arc' in episodeWritingPlan(detached, 1, 9), false)
  assert.equal(episodeWritingPlan(detached, 1, 9).episode.action, '第 9 集去借钥匙。')

  doc = saveEpisode(doc, { season:1, episode:20, fields:{ action:'第 20 集搬离。' } })
  const ep20 = episodeEntryAt(doc, 1, 20)
  const outside = setEpisodeArc(doc, 1, 20, homeArc.id)
  assert.equal(episodeEntryAt(outside, 1, 20).parent, homeArc.id)
  assert.equal(arcLookup(outside, 1, 20).primary.covers, false)
  assert.match(arcLookup(outside, 1, 20).warnings.join('\n'), /主要归属不符/)
  assert.match(arcConflicts(outside, stage.id).notices.map(item => item.text).join('\n'), /第 1 季第 20 集集纲挂在「住处篇」/)
  assert.equal('arc' in episodeWritingPlan(outside, 1, 20), false)
  assert.equal(episodeWritingPlan(outside, 1, 20).episode.action, '第 20 集搬离。')
  assert.throws(() => setEpisodeArc(doc, 1, 21, homeArc.id), /还没有已保存的集纲/)
  assert.throws(() => setEpisodeArc(doc, 1, 20, 'missing'), /没有找到这个篇章/)

  const removed = removeArc(attachedHome, homeArc.id)
  const orphanEpisode = episodeEntryAt(removed, 1, 9)
  assert.equal(orphanEpisode.parent, null)
  assert.equal(orphanEpisode.id, episodeBefore.id)
  assert.equal(orphanEpisode.body, episodeBefore.body)
  assert.equal(orphanEpisode.revision, episodeBefore.revision + 2)
  assert.equal(removed.entries.some(entry => entry.id === homeArc.id), false)
  assert.equal(arcLookup(removed, 1, 9).matches.length, 1)
  assert.equal(arcLookup(removed, 1, 9).primary, null)
  assert.equal(episodeEntryAt(doc, 1, 20).id, ep20.id)
})

test('有篇无篇两条写作路径：非末集不泄未来，末集带结果代价与当前揭露，仍不带后续答案', t => {
  const p = randomUUID()
  let doc = stageDoc(p)
  const stage = stageEntries(doc)[0]
  doc = setArc(doc, { stageId:stage.id, range:range(1, 1, 1, 10), name:'住处篇', fields:{
    goal:'先解决今晚住处。', turn:'房东掏出欠条。', result:'拿到钥匙。', cost:'欠条落名。',
    promise:'欠条会兑现。', reveal:'房东只是经手人。', later:'父亲把欠条交给谁。',
    impact:'妹妹背着债务。', character:'妹妹从躲事转为交底。', emotion:'紧张里带一点解脱。',
  } })
  doc = setArc(doc, { stageId:stage.id, range:range(1, 11, 1, 15), name:'债务篇', fields:{
    goal:'债务篇目标。', result:'债务篇结果。', later:'债务篇后续答案。',
  } })
  const [homeArc, debtArc] = doc.entries.filter(entry => entry.layer === 'arc')
  doc = saveEpisode(doc, { season:1, episode:1, fields:{ action:'第一集找住处。' } })
  doc = saveEpisode(doc, { season:1, episode:10, fields:{ action:'第十集拿钥匙。' } })
  doc = saveEpisode(doc, { season:1, episode:12, fields:{ action:'第十二集被催债。' } })
  doc = saveEpisode(doc, { season:1, episode:6, fields:{ action:'第六集独立手写。' } })
  doc = setEpisodeArc(doc, 1, 1, homeArc.id)
  doc = setEpisodeArc(doc, 1, 10, homeArc.id)
  doc = setEpisodeArc(doc, 1, 12, debtArc.id)

  const first = episodeWritingPlan(doc, 1, 1)
  assert.deepEqual(first.arc, {
    name:'住处篇', goal:'先解决今晚住处。', emotion:'紧张里带一点解脱。',
    boundary:range(1, 1, 1, 10),
  })
  const firstJson = JSON.stringify(first)
  for (const hidden of ['房东掏出欠条', '拿到钥匙', '欠条落名', '欠条会兑现', '房东只是经手人', '父亲把欠条交给谁', '妹妹背着债务', '妹妹从躲事转为交底', '债务篇'])
    assert.equal(firstJson.includes(hidden), false, hidden)

  const last = episodeWritingPlan(doc, 1, 10)
  assert.equal(last.arc.result, '拿到钥匙。')
  assert.equal(last.arc.cost, '欠条落名。')
  assert.equal(last.arc.promise, '欠条会兑现。')
  assert.equal(last.arc.reveal, '房东只是经手人。')
  assert.equal(last.arc.impact, '妹妹背着债务。')
  assert.equal(last.arc.character, '妹妹从躲事转为交底。')
  assert.equal(last.arc.turn, '房东掏出欠条。')
  assert.equal(JSON.stringify(last).includes('父亲把欠条交给谁'), false)
  assert.equal(JSON.stringify(last).includes('债务篇'), false)

  const unattached = episodeWritingPlan(doc, 1, 6)
  assert.equal('arc' in unattached, false)
  assert.equal(unattached.episode.action, '第六集独立手写。')
  assert.equal(unattached.stages.length, 1)

  const debt = episodeWritingPlan(doc, 1, 12)
  assert.equal(debt.arc.name, '债务篇')
  assert.equal(debt.arc.goal, '债务篇目标。')
  assert.equal(JSON.stringify(debt).includes('住处篇'), false)
  assert.equal(JSON.stringify(debt).includes('父亲把欠条交给谁'), false)

  const damaged = { ...doc, entries:doc.entries.map(entry => entry.id === homeArc.id ? { ...entry, body:'{坏篇章' } : entry) }
  const damagedPlan = episodeWritingPlan(damaged, 1, 10)
  assert.equal('arc' in damagedPlan, false)
  assert.equal(damagedPlan.episode.action, '第十集拿钥匙。')

  const blank = saveEpisode(doc, { season:1, episode:7, blank:true })
  const blankWithArc = setEpisodeArc(blank, 1, 7, homeArc.id)
  assert.equal('arc' in episodeWritingPlan(blankWithArc, 1, 7), false)
})

test('候选只展开选中阶段：请求范围只含选中阶段、其他阶段全文不送出，异常保留原文且重开采用不改手写内容', async t => {
  const p = randomUUID()
  let doc = stageDoc(p)
  const stage1 = stageEntries(doc)[0]
  doc = setStage(doc, { range:range(1, 26, 1, 60), name:'寻找父亲', fields:{
    goal:'其他阶段绝不能被展开的目标。', completion:'其他阶段完成标志。',
  } })
  const [stageA, stageB] = stageEntries(doc)
  doc = setArc(doc, { stageId:stageA.id, range:range(1, 1, 1, 10), name:'手写住处篇', fields:{ goal:'手写的目标。' } })
  doc = setArc(doc, { stageId:stageB.id, range:range(1, 26, 1, 35), name:'其他阶段已有篇章', fields:{ goal:'其他阶段篇章目标。' } })
  doc = saveEpisode(doc, { season:1, episode:5, fields:{ action:'第 5 集不该进篇章构思。' } })
  const handwrittenArc = doc.entries.find(entry => entry.layer === 'arc' && entry.parent === stageA.id)
  const handwrittenStage = { ...stageA }

  const pages = {
    summary:{ status:'saved', text:'本季总结：欠条决定住处。',
      revision:{ project:p, season:'s1', entry:'summary', number:2 } },
    map:{ status:'saved', text:serializeMap(doc, p),
      revision:{ project:p, season:'series', entry:'map', number:4 } },
  }
  const read = async ({ action, target }) => {
    assert.equal(action, 'read')
    if (target.document === 'summary') return pages.summary
    if (target.document === 'map') return pages.map
    throw new Error('unexpected target')
  }
  const key = { project:p, season:1 }
  const prepared = await prepareConversation({
    request:{ kind:'arc', stageId:stageA.id, prompt:'先拆三篇，第二篇承接债务，留一篇独立告别。' },
    key, history:[], project:{ title:'车票上的海' }, read, research:null, memory:null, entries:[],
  })
  assert.equal(prepared.target.document, 'map')
  assert.equal(prepared.base.number, 4)
  assert.deepEqual(prepared.dependencies[0].revision, pages.summary.revision)
  const user = JSON.parse(prepared.messages[1].content.split('\n').slice(1).join('\n'))
  assert.equal(user['本季灵感总结'], '本季总结：欠条决定住处。')
  assert.equal(user['作者补充'], '先拆三篇，第二篇承接债务，留一篇独立告别。')
  assert.equal(user['选中阶段'].id, stageA.id)
  assert.equal(user['选中阶段'].name, '失去住处')
  assert.match(user['选中阶段'].goal, /先保住住处/)
  assert.ok(user['阶段内已有篇章'].some(arc => arc.name === '手写住处篇'))
  assert.equal(JSON.stringify(user).includes('寻找父亲'), false)
  assert.equal(JSON.stringify(user).includes('其他阶段绝不能被展开的目标'), false)
  assert.equal(JSON.stringify(user).includes('其他阶段已有篇章'), false)
  assert.equal(JSON.stringify(user).includes('第 5 集不该进篇章构思'), false)
  const guide = prepared.messages[0].content
  assert.match(guide, /只使用提供的作品前提、指定终点、选中阶段/)
  assert.match(guide, /不要为其他阶段生成篇章全文/)
  assert.match(guide, /独立回报或关系变化/)
  assert.match(guide, /不强迫每篇以胜果变麻烦收尾/)
  assert.match(guide, /当前揭露的部分/)
  assert.match(guide, /留待后续的答案/)
  assert.match(guide, /只输出一个 JSON 对象/)

  const candidateBody = JSON.stringify({ arcs:[
    { name:'第一篇：住处', start:at(1, 1), end:at(1, 10), goal:'解决今晚住处。', result:'拿到钥匙。', cost:'欠条落名。',
      promise:'欠条会兑现。', reveal:'房东只是经手人。', later:'父亲把欠条交给谁。', impact:'妹妹背着债务。',
      character:'妹妹从躲事转为交底。', emotion:'松一口气。' },
    { name:'第二篇：债务', start:at(1, 11), end:at(1, 15), goal:'承接住处带来的债务。', cost:'替人跑腿。' },
    { name:'告别篇', start:at(1, 16), end:at(1, 20), emotion:'平静吃完一顿饭，深化离别。' },
    { name:'空白篇', start:at(1, 21), end:at(1, 25), goal:'回到住处。' },
  ] })
  const parsed = parseArcCandidate('```json\n' + candidateBody + '\n```')
  assert.equal(parsed.ok, true)
  assert.equal(parsed.arcs.length, 4)
  assert.equal(parsed.arcs[2].fields.goal, '')
  assert.match(parsed.arcs[2].fields.emotion, /平静吃完一顿饭/)
  for (const bad of ['{不是 JSON', JSON.stringify({ arcs:[] }),
    JSON.stringify({ arcs:[{ name:'倒序', start:at(1, 20), end:at(1, 10), goal:'x' }] }),
    JSON.stringify({ arcs:[{ name:'空篇', start:at(1, 1), end:at(1, 10) }] }),
    JSON.stringify({ arcs:[{ name:'坏字段', start:at(1, 1), end:at(1, 10), goal:123 }] }),
    JSON.stringify({ arcs:Array.from({ length:13 }, (_, index) => ({
      name:'超额' + index, start:at(1, 1), end:at(1, 2), goal:'x',
    })) })]) {
    const badParsed = parseArcCandidate(bad)
    assert.equal(badParsed.ok, false)
    assert.equal(badParsed.raw, bad)
  }
  const deps = [depOf(p, 1, 2)]
  const applied = applyArcSelection(doc, stageA.id, parsed.arcs, [0, 1, 2], {
    operation:'arc-candidate-op', dependencies:deps,
  })
  const appliedArcs = applied.entries.filter(entry => entry.layer === 'arc')
  assert.equal(appliedArcs.length, 5)
  const kept = applied.entries.find(entry => entry.id === handwrittenArc.id)
  assert.equal(kept.body, handwrittenArc.body)
  assert.equal(kept.revision, handwrittenArc.revision)
  assert.deepEqual(kept.range, handwrittenArc.range)
  const keptStage = applied.entries.find(entry => entry.id === stageA.id)
  assert.equal(keptStage.body, handwrittenStage.body)
  const added = appliedArcs.filter(entry => entry.source.kind === 'ai')
  assert.equal(added.length, 3)
  assert.deepEqual(added.map(entry => parseArcBody(entry.body).name), ['第一篇：住处', '第二篇：债务', '告别篇'])
  for (const entry of added) {
    assert.equal(entry.parent, stageA.id)
    assert.equal(entry.source.operation, 'arc-candidate-op')
    assert.deepEqual(entry.dependencies, deps)
  }
  assert.equal(applied.entries.some(entry => entry.layer === 'arc' && parseArcBody(entry.body)?.name === '空白篇'), false)
  assert.equal(applied.entries.find(entry => entry.id === handwrittenArc.id).parent, stageA.id)
  assert.equal(applied.entries.find(entry => entry.layer === 'arc' && parseArcBody(entry.body)?.name === '其他阶段已有篇章')?.parent, stageB.id)
  const reopened = parseMap(serializeMap(applied, p), p)
  assert.equal(reopened.entries.filter(entry => entry.layer === 'arc').length, 5)
  assert.equal(arcLookup(reopened, 1, 12).matches[0].fields.name ?? parseArcBody(arcLookup(reopened, 1, 12).matches[0].entry.body).name, '第二篇：债务')
  assert.equal(fieldEntry(reopened, 'endpoint').body, '拿回住处并烧掉欠条。')
  const beforeEdit = applied.entries.find(entry => entry.id === added[0].id)
  const edited = setArc(applied, { id:beforeEdit.id, stageId:stageA.id, range:range(1, 1, 1, 8),
    name:'第一篇：住处', fields:parseArcBody(beforeEdit.body) })
  assert.equal(applied.entries.find(entry => entry.id === added[0].id).range.end.episode, 10)
  assert.equal(applied.entries.find(entry => entry.id === added[0].id).revision, beforeEdit.revision)
  assert.equal(edited.entries.find(entry => entry.id === added[0].id).range.end.episode, 8)
  assert.equal(edited.entries.find(entry => entry.id === added[0].id).revision, beforeEdit.revision + 1)

  const baseTurn = { kind:'arc', state:'written', operation:'arc-candidate-op', base:{ number:0 },
    dependencies:[depOf(p, 1, 2)] }
  assert.equal(candidateStatus(baseTurn, { project:p, season:1, summaryRevision:2, mapRevision:0 }).adoptable, true)
  assert.match(candidateStatus(baseTurn, { project:p, season:1, summaryRevision:2, mapRevision:1 }).reason, /故事地图已有更新/)
  assert.match(candidateStatus(baseTurn, { project:p, season:1, summaryRevision:3, mapRevision:0 }).reason, /灵感总结已有更新/)
  assert.equal(candidateStatus({ ...baseTurn, state:'stopped' }, { project:p, season:1, summaryRevision:2, mapRevision:0 }).adoptable, false)
  assert.equal(candidateStatus({ ...baseTurn, kind:'talk' }, { project:p, season:1, summaryRevision:2, mapRevision:0 }), null)

  pages.map = { status:'saved', text:'{损坏的地图', revision:{ project:p, season:'series', entry:'map', number:5 } }
  const damaged = await prepareConversation({
    request:{ kind:'arc', stageId:stageA.id, prompt:'按已有思路排。' }, key, history:[], project:{ title:'车票上的海' },
    read, research:null, memory:null, entries:[],
  })
  const damagedUser = JSON.parse(damaged.messages[1].content.split('\n').slice(1).join('\n'))
  assert.match(damagedUser['故事地图错误'], /格式无法核对/)
  assert.equal(damagedUser['选中阶段'], null)

  pages.map = { status:'saved', text:serializeMap(doc, p), revision:{ project:p, season:'series', entry:'map', number:4 } }
  await assert.rejects(() => prepareConversation({
    request:{ kind:'arc', stageId:'missing-stage', prompt:'选错阶段。' }, key, history:[], project:{ title:'车票上的海' },
    read, research:null, memory:null, entries:[],
  }), /选中的阶段已经改动/)
})
