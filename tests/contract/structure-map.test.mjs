import { candidateStatus } from '../../apps/desktop/planning/candidate-core.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { emptyMap, fieldEntry, parseMap, serializeMap, setField } from '../../apps/desktop/planning/story-map-core.mjs'
import { setEpisodePlan, episodeWritingPlan } from '../../apps/desktop/planning/episode-plan-core.mjs'
import {
  applyStageSelection, parseStageBody, parseStageCandidate, removeStage, setStage,
  stageCoverage, stageEntries, stageLookup, stageName,
} from '../../apps/desktop/planning/structure-core.mjs'
import { prepareConversation } from '../../apps/desktop/agent/conversation.mjs'

const at = (season, episode) => ({ season, episode })
const range = (s1, e1, s2 = s1, e2 = e1) => ({ start:at(s1, e1), end:at(s2, e2) })
const depOf = (project, season, number, document = 'summary') => ({
  target:{ project, season, document }, revision:{ project, season:'s' + season, entry:document, number },
})

test('同一前提可先定终点再排阶段，不等长与跨季区间保存重开并能按集定位', t => {
  const p = randomUUID()
  let doc = setField(emptyMap(p), 'core', '一张欠条决定姐妹住处。')
  doc = setField(doc, 'endpoint', '第 200 集拿回住处并烧掉欠条。', { position:at(1, 200) })
  doc = setStage(doc, { range:range(1, 1, 1, 200), name:'失去住处', fields:{
    goal:'姐妹先保住住处，再查清欠条来自谁。', turns:'第 5 集交出欠条，第 6 集当面烧毁。',
    completion:'姐姐拿到新租约，欠条不再被房东拿捏。', promise:'父亲留下的票号会在更远处揭开。',
  }, milestones:[{
    event:'交欠条', character:'妹妹从躲事转为主动交底', emotion:'紧张里带一点解脱', actual:'pending', actualNote:'', at:at(1, 5),
  }] })
  doc = setStage(doc, { range:range(1, 201, 2, 10), name:'站台追票', fields:{
    goal:'追上带走车票的人，确认父亲是否还在。', turns:'第 2 季第 3 集听到报站声。',
    completion:'拿到车票并知道父亲的名字。', promise:'长线承诺继续延后到下一阶段。',
  } })
  doc = setStage(doc, { range:range(1, 1, 1, 25), name:'独立小屋', fields:{ goal:'先解决今晚住哪。' } })
  assert.equal(stageEntries(doc).length, 3)
  const first = stageEntries(doc).find(entry => entry.body.includes('失去住处'))
  const saved = serializeMap(doc, p)
  const loaded = parseMap(saved, p)
  assert.equal(fieldEntry(loaded, 'endpoint').id, fieldEntry(doc, 'endpoint').id)
  const reloadedFirst = stageEntries(loaded).find(entry => entry.id === first.id)
  assert.deepEqual(reloadedFirst.range, range(1, 1, 1, 200))
  assert.equal(reloadedFirst.revision, first.revision)
  assert.equal(parseStageBody(reloadedFirst.body).completion, '姐姐拿到新租约，欠条不再被房东拿捏。')

  const ep199 = stageLookup(loaded, 1, 199)
  assert.equal(ep199.state, 'covered')
  assert.equal(ep199.matches.length, 1)
  assert.equal(ep199.matches[0].atEnd, false)
  assert.equal(parseStageBody(ep199.matches[0].entry.body).completion, '姐姐拿到新租约，欠条不再被房东拿捏。')
  const ep200 = stageLookup(loaded, 1, 200)
  assert.equal(ep200.matches.length, 1)
  assert.equal(ep200.matches[0].atEnd, true)
  assert.equal(ep200.matches[0].atStart, false)
  const ep201 = stageLookup(loaded, 1, 201)
  assert.equal(ep201.matches.length, 1)
  assert.equal(ep201.matches[0].entry.id !== first.id, true)
  assert.equal(ep201.matches[0].fields.goal, '追上带走车票的人，确认父亲是否还在。')
  assert.equal(ep201.matches[0].atStart, true)
  const crossSeasonEnd = stageLookup(loaded, 2, 10)
  assert.equal(crossSeasonEnd.state, 'covered')
  assert.equal(crossSeasonEnd.matches[0].atEnd, true)
  const overlap = stageLookup(loaded, 1, 10)
  assert.equal(overlap.state, 'overlap')
  assert.equal(overlap.matches.length, 2)

  let single = setStage(loaded, { range:range(2, 11, 2, 11), name:'单集转折', fields:{ goal:'这一集只办一件事。' } })
  const one = stageLookup(single, 2, 11)
  assert.equal(one.state, 'covered')
  assert.equal(one.matches[0].atStart, true)
  assert.equal(one.matches[0].atEnd, true)
  assert.equal(parseMap(serializeMap(single, p), p).entries.length, loaded.entries.length + 1)

  const changed = setStage(loaded, { id:first.id, range:first.range, name:'失去住处', fields:{
    goal:'改过的阶段目标。',
  }, progress:'partial', milestones:[] })
  assert.equal(stageEntries(changed).find(entry => entry.id === first.id).revision, first.revision + 1)
  assert.equal(parseStageBody(stageEntries(loaded).find(entry => entry.id === first.id).body).goal, '姐妹先保住住处，再查清欠条来自谁。')
})

test('空档、重叠、未定终点与超出终点如实提示，改终点不自动移动阶段边界', t => {
  const p = randomUUID()
  let doc = setField(emptyMap(p), 'core', '一张欠条。')
  assert.match(stageCoverage(doc).notices.map(item => item.text).join('\n'), /未定终点/)
  doc = setField(doc, 'endpoint', '拿到住处', { position:at(1, 200) })
  doc = setStage(doc, { range:range(1, 1, 1, 25), name:'第一篇', fields:{ goal:'今晚住下。' } })
  doc = setStage(doc, { range:range(1, 30, 1, 40), name:'第二篇', fields:{ goal:'查清欠条。' } })
  doc = setStage(doc, { range:range(1, 35, 1, 50), name:'第三篇', fields:{ goal:'拿到票号。' } })
  const notices = stageCoverage(doc).notices.map(item => `${item.kind}:${item.text}`).join('\n')
  assert.match(notices, /gap:空档：第 1 季第 26–29 集没有阶段/)
  assert.match(notices, /overlap:重叠：第 1 季第 35–40 集同时在「第二篇」和「第三篇」中/)
  assert.match(notices, /空档：第 1 季第 51–200 集直到指定终点没有阶段/)
  assert.equal(stageLookup(doc, 1, 27).state, 'gap')
  assert.equal(parseMap(serializeMap(doc, p), p).entries.length, 5)

  const bounded = stageEntries(doc)
  const second = bounded.find(entry => entry.body.includes('第二篇'))
  const third = bounded.find(entry => entry.body.includes('第三篇'))
  assert.equal(second.range.end.episode, 40)
  assert.equal(third.range.end.episode, 50)
  doc = setField(doc, 'endpoint', '拿到住处', { position:at(1, 300) })
  assert.equal(stageEntries(doc).find(entry => entry.id === third.id).range.end.episode, 50)
  assert.match(stageCoverage(doc).notices.map(item => item.text).join('\n'), /第 1 季第 51–300 集/)
  doc = setStage(doc, { id:third.id, range:range(1, 35, 1, 300), name:'第三篇', fields:{ goal:'拿到票号。' } })
  assert.equal(stageLookup(doc, 1, 300).matches[0].atEnd, true)
  doc = setField(doc, 'endpoint', '拿到住处', { position:at(1, 100) })
  assert.equal(stageEntries(doc).find(entry => entry.id === third.id).range.end.episode, 300)
  assert.match(stageCoverage(doc).notices.map(item => item.text).join('\n'), /阶段超出指定终点/)

  const noPosition = setField(doc, 'endpoint', '只写结局方向。')
  assert.match(stageCoverage(noPosition).notices.map(item => item.text).join('\n'), /未定终点：指定终点只写了方向/)
})

test('里程碑区分计划与实绩，部分达成列明未竟与承接，撤销阶段不动其他条目与正文', t => {
  const p = randomUUID()
  let doc = setField(emptyMap(p), 'core', '一张欠条。')
  doc = setField(doc, 'endpoint', '拿回住处', { position:at(1, 200) })
  doc = setStage(doc, { range:range(1, 1, 1, 200), name:'失去住处', fields:{
    goal:'保住住处。', turns:'交出欠条。', completion:'拿到新租约。', promise:'父亲还活着。',
    unfinished:'还差房东签字。', next:'下一阶段查父亲下落。',
  }, progress:'partial', milestones:[{
    event:'妹妹交出欠条', character:'从躲事转为交底', emotion:'紧张转为解脱',
    actual:'done', actualNote:'第 5 集正式稿已手改保存。', at:at(1, 5),
  }, {
    event:'房东烧掉欠条', character:'姐姐不再替妹妹挡在前面', emotion:'短暂的轻松',
    actual:'unmet', actualNote:'第 6 集仍只写举起火柴。', at:null,
  }] })
  const stage = stageEntries(doc)[0]
  const body = parseStageBody(stage.body)
  assert.equal(body.progress, 'partial')
  assert.equal(body.milestones[0].event, '妹妹交出欠条')
  assert.equal(body.milestones[0].character, '从躲事转为交底')
  assert.equal(body.milestones[0].actual, 'done')
  assert.equal(body.milestones[0].actualNote, '第 5 集正式稿已手改保存。')
  assert.deepEqual(body.milestones[1].at, null)
  assert.equal(body.milestones[1].actual, 'unmet')
  assert.equal(body.unfinished, '还差房东签字。')
  assert.equal(body.next, '下一阶段查父亲下落。')
  assert.equal(parseMap(serializeMap(doc, p), p).entries.length, 3)

  const unmet = setStage(doc, { id:stage.id, range:stage.range, name:'失去住处', fields:{
    goal:'保住住处。', completion:'拿到新租约。', unfinished:'', next:'',
  }, progress:'unmet', milestones:[] })
  const unmetStage = stageEntries(unmet)[0]
  assert.equal(parseStageBody(unmetStage.body).progress, 'unmet')
  assert.deepEqual(unmetStage.range, range(1, 1, 1, 200))
  assert.equal(unmetStage.revision, stage.revision + 1)
  assert.equal(parseStageBody(unmetStage.body).unfinished, '')
  assert.equal(parseStageBody(unmetStage.body).next, '')

  const episodeId = randomUUID()
  doc = { ...doc, entries:[...doc.entries, {
    id:episodeId, project:p, layer:'episode', kind:'episode', body:'{"action":"交出欠条"}',
    parent:stage.id, position:at(1, 5), status:'adopted', source:{ kind:'author' }, revision:1, dependencies:[],
  }] }
  const before = { core:fieldEntry(doc, 'core'), endpoint:fieldEntry(doc, 'endpoint') }
  const removed = removeStage(doc, stage.id)
  assert.equal(stageEntries(removed).length, 0)
  assert.equal(fieldEntry(removed, 'core').body, before.core.body)
  assert.equal(fieldEntry(removed, 'endpoint').id, before.endpoint.id)
  const orphan = removed.entries.find(entry => entry.id === episodeId)
  assert.equal(orphan.parent, null)
  assert.equal(orphan.revision, 2)
  assert.equal(orphan.body, '{"action":"交出欠条"}')
  assert.doesNotThrow(() => parseMap(serializeMap(removed, p), p))
})

test('单集写作只取当前阶段的必要边界，末集才带完成标志，不带后续阶段或未来答案', t => {
  const p = randomUUID()
  let doc = setField(emptyMap(p), 'core', '一张欠条。')
  doc = setField(doc, 'endpoint', '第 300 集拿回住处', { position:at(1, 300) })
  doc = setStage(doc, { range:range(1, 1, 1, 200), name:'失去住处', fields:{
    goal:'第一阶段保住住处。', turns:'第 5 集未来转折不应外泄。', completion:'第一阶段完成标志：拿到新租约。',
    promise:'长线承诺：父亲还活着。', unfinished:'未竟事项。', next:'后续承接。',
  } })
  doc = setStage(doc, { range:range(1, 201, 1, 300), name:'寻找父亲', fields:{
    goal:'第二阶段查清父亲下落。', completion:'第二阶段完成标志：与父亲重逢。',
    promise:'第二阶段长线承诺。',
  } })
  doc = setEpisodePlan(doc, { season:1, episode:199, fields:{ from:'交欠条', action:'第 199 集交欠条', result:'欠条到手', defer:'', constraint:'' } })
  doc = setEpisodePlan(doc, { season:1, episode:200, fields:{ from:'接 199', action:'第 200 集拿新租约', result:'租约到手', defer:'', constraint:'' } })
  doc = setEpisodePlan(doc, { season:1, episode:201, fields:{ from:'接 200', action:'第 201 集找父亲', result:'线索出现', defer:'', constraint:'' } })

  const ep199 = episodeWritingPlan(doc, 1, 199)
  assert.equal(ep199.stages.length, 1)
  assert.deepEqual(ep199.stages[0], {
    name:'失去住处', goal:'第一阶段保住住处。', boundary:range(1, 1, 1, 200),
  })
  assert.equal(JSON.stringify(ep199).includes('第一阶段完成标志'), false)
  assert.equal(JSON.stringify(ep199).includes('第二阶段'), false)
  assert.equal(JSON.stringify(ep199).includes('未来转折'), false)
  assert.equal(JSON.stringify(ep199).includes('长线承诺'), false)

  const ep200 = episodeWritingPlan(doc, 1, 200)
  assert.deepEqual(ep200.stages[0], {
    name:'失去住处', goal:'第一阶段保住住处。', boundary:range(1, 1, 1, 200),
    completion:'第一阶段完成标志：拿到新租约。',
  })
  assert.equal(JSON.stringify(ep200).includes('第二阶段'), false)
  assert.equal(JSON.stringify(ep200).includes('未来转折'), false)

  const ep201 = episodeWritingPlan(doc, 1, 201)
  assert.equal(ep201.stages.length, 1)
  assert.equal(ep201.stages[0].name, '寻找父亲')
  assert.equal(ep201.stages[0].goal, '第二阶段查清父亲下落。')
  assert.equal('completion' in ep201.stages[0], false)
  assert.equal(JSON.stringify(ep201).includes('第一阶段'), false)
  assert.equal(JSON.stringify(ep201).includes('第一阶段完成标志'), false)

  const old = setEpisodePlan(setField(emptyMap(p), 'core', '旧稿一句前提。'), {
    season:1, episode:5, fields:{ action:'旧稿第 5 集照常写。' },
  })
  const oldPlan = episodeWritingPlan(old, 1, 5)
  assert.equal('stages' in oldPlan, false)
  assert.equal(oldPlan.episode.action, '旧稿第 5 集照常写。')

  let damaged = setField(emptyMap(p), 'core', '坏阶段原文。')
  damaged = { ...damaged, entries:[...damaged.entries, {
    id:randomUUID(), project:p, layer:'structure', kind:'stage', body:'{坏掉的阶段原文',
    parent:null, range:range(1, 1, 1, 10), position:null, status:'adopted',
    source:{ kind:'author' }, revision:1, dependencies:[],
  }] }
  assert.equal(parseStageBody(damaged.entries.at(-1).body), null)
  const damagedPlan = episodeWritingPlan(setEpisodePlan(damaged, {
    season:1, episode:1, fields:{ action:'仍可按本集写。' },
  }), 1, 1)
  assert.equal('stages' in damagedPlan, false)
  assert.equal(damagedPlan.episode.action, '仍可按本集写。')
})

test('阶段候选格式可核对，异常保留原文，采用只加勾选阶段且不改手写阶段和终点', t => {
  const p = randomUUID()
  let doc = setField(emptyMap(p), 'core', '一张欠条。')
  doc = setField(doc, 'endpoint', '第 200 集拿回住处', { position:at(1, 200) })
  doc = setStage(doc, { range:range(1, 1, 1, 10), name:'手写第一篇', fields:{ goal:'先住下。' } })
  const handwritten = stageEntries(doc)[0]
  const candidateBody = JSON.stringify({ stages:[
    { name:'第一篇', start:at(1, 1), end:at(1, 50), goal:'保住住处。', turns:'交欠条。',
      completion:'拿到新租约。', promise:'查清父亲。', milestones:[{ event:'交欠条', character:'妹妹交底', emotion:'解脱', at:at(1, 5) }] },
    { name:'第二篇', start:at(1, 51), end:at(1, 200), goal:'查清父亲。', completion:'知道父亲名字。' },
    { name:'第三篇', start:at(1, 201), end:at(2, 20), goal:'站台追票。' },
    { name:'第四篇', start:at(2, 21), end:at(2, 80), goal:'回到住处。' },
    { name:'第五篇', start:at(2, 81), end:at(2, 120), goal:'烧掉欠条。' },
  ] })
  const parsed = parseStageCandidate('```json\n' + candidateBody + '\n```')
  assert.equal(parsed.ok, true)
  assert.equal(parsed.stages.length, 5)
  assert.equal(stageName(parsed.stages[0], '未命名阶段'), '第一篇')
  assert.equal(parsed.stages[0].milestones[0].event, '交欠条')
  assert.equal(parsed.stages[0].milestones[0].actual, 'pending')
  for (const bad of ['{不是 JSON', JSON.stringify({ stages:[] }),
    JSON.stringify({ stages:[{ name:'倒序', start:at(1, 20), end:at(1, 10), goal:'x' }] }),
    JSON.stringify({ stages:[{ name:'坏里程碑', start:at(1, 1), end:at(1, 2), goal:'x',
      milestones:[{ event:123 }] }] }),
    JSON.stringify({ stages:[{ name:'空阶段', start:at(1, 1), end:at(1, 2) }] })]) {
    const badParsed = parseStageCandidate(bad)
    assert.equal(badParsed.ok, false)
    assert.equal(badParsed.raw, bad)
  }

  const deps = [depOf(p, 1, 2)]
  const applied = applyStageSelection(doc, parsed.stages, [1, 3], { operation:'candidate-op', dependencies:deps })
  assert.equal(stageEntries(applied).length, 3)
  const kept = stageEntries(applied).find(entry => entry.id === handwritten.id)
  assert.equal(kept.body, handwritten.body)
  assert.equal(kept.revision, handwritten.revision)
  assert.equal(fieldEntry(applied, 'endpoint').id, fieldEntry(doc, 'endpoint').id)
  const adopted = stageEntries(applied).filter(entry => entry.id !== handwritten.id)
  assert.deepEqual(adopted.map(entry => parseStageBody(entry.body).name), ['第二篇', '第四篇'])
  assert.equal(adopted[0].source.kind, 'ai')
  assert.equal(adopted[0].source.operation, 'candidate-op')
  assert.deepEqual(adopted[0].dependencies, deps)
  assert.equal(parseMap(serializeMap(applied, p), p).entries.length, 5)

  const base = { kind:'structure', state:'written', operation:'candidate-op', base:{ number:0 },
    dependencies:[depOf(p, 1, 2)] }
  assert.equal(candidateStatus(base, { project:p, season:1, summaryRevision:2, mapRevision:0 }).adoptable, true)
  assert.match(candidateStatus(base, { project:p, season:1, summaryRevision:2, mapRevision:1 }).reason, /故事地图已有更新/)
  assert.match(candidateStatus(base, { project:p, season:1, summaryRevision:3, mapRevision:0 }).reason, /灵感总结已有更新/)
  assert.equal(candidateStatus({ ...base, state:'stopped' }, { project:p, season:1, summaryRevision:2, mapRevision:0 }).adoptable, false)
  assert.equal(candidateStatus({ ...base, kind:'talk' }, { project:p, season:1, summaryRevision:2, mapRevision:0 }), null)
})

test('构思阶段请求只读总结与地图前提/结构，地图损坏如实注明且不抛错', async () => {
  const p = randomUUID()
  let doc = setField(emptyMap(p), 'core', '一句前提。')
  doc = setField(doc, 'endpoint', '第 200 集拿回住处', { position:at(1, 200) })
  doc = setStage(doc, { range:range(1, 1, 1, 200), name:'已有阶段', fields:{ goal:'已有阶段目标。' } })
  doc = setEpisodePlan(doc, { season:1, episode:5, fields:{ action:'第 5 集正文任务不该进阶段构思。' } })
  const pages = {
    summary:{ status:'saved', text:'本季总结：欠条决定住处。',
      revision:{ project:p, season:'s1', entry:'summary', number:1 } },
    map:{ status:'saved', text:serializeMap(doc, p),
      revision:{ project:p, season:'series', entry:'map', number:2 } },
  }
  const read = async ({ action, target }) => {
    assert.equal(action, 'read')
    if (target.document === 'summary') return pages.summary
    if (target.document === 'map') return pages.map
    throw new Error('unexpected target')
  }
  const key = { project:p, season:1 }
  const prepared = await prepareConversation({
    request:{ kind:'structure', prompt:'先排四段，不等长。' }, key, history:[], project:{ title:'车票上的海' },
    read, research:null, memory:null, entries:[],
  })
  assert.equal(prepared.target.document, 'map')
  assert.equal(prepared.base.number, 2)
  assert.deepEqual(prepared.dependencies[0].revision, pages.summary.revision)
  const user = JSON.parse(prepared.messages[1].content.split('\n').slice(1).join('\n'))
  assert.equal(user['本季灵感总结'], '本季总结：欠条决定住处。')
  assert.equal(user['作者补充'], '先排四段，不等长。')
  const entries = user['故事地图'].entries
  assert.ok(entries.some(entry => entry.kind === 'core'))
  assert.ok(entries.some(entry => entry.kind === 'endpoint'))
  assert.ok(entries.some(entry => entry.kind === 'stage'))
  assert.equal(JSON.stringify(entries).includes('第 5 集正文任务不该进阶段构思'), false)
  assert.match(prepared.messages[0].content, /只输出一个 JSON 对象/)
  assert.match(prepared.messages[0].content, /不要机械等分/)

  pages.map = { status:'saved', text:'{损坏的地图', revision:{ project:p, season:'series', entry:'map', number:3 } }
  const damaged = await prepareConversation({
    request:{ kind:'structure', prompt:'按已有思路排。' }, key, history:[], project:{ title:'车票上的海' },
    read, research:null, memory:null, entries:[],
  })
  const damagedUser = JSON.parse(damaged.messages[1].content.split('\n').slice(1).join('\n'))
  assert.match(damagedUser['故事地图'].error, /格式无法核对/)
  assert.deepEqual(damagedUser['故事地图'].entries, [])
})