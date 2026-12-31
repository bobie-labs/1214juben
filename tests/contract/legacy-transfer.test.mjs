import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { emptyMap, serializeMap, parseMap, setField } from '../../apps/desktop/planning/story-map-core.mjs'
import {
  legacySource, pickLegacyQuote, sourceUnchanged, checkLegacyTransfer,
  applyLegacyTransfer, createLegacyTransferFlow, legacyRecords, LEGACY_DOCUMENTS,
  prepareDraftDependencies, rememberLegacyConfirmation, findLegacyConfirmation,
} from '../../apps/desktop/planning/legacy-core.mjs'
import { stageEntries, parseStageBody } from '../../apps/desktop/planning/structure-core.mjs'
import { arcEntries, parseArcBody } from '../../apps/desktop/planning/arc-core.mjs'
import { episodeEntryAt, parseEpisodeBody } from '../../apps/desktop/planning/episode-plan-core.mjs'

const page = (text, number = 1, operation = randomUUID()) => ({
  status:'saved', text, revision:{ number }, receipt:{ operation },
})
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const docTarget = (project, season, document) => ({ project, season, document })
const episodeTarget = (project, season, episode) => ({ project, season, episode })
const revisionFor = (target, number) => ({
  project: target.project,
  season: target.episode !== undefined ? 's'+target.season : target.season === undefined ? 'series' : 's'+target.season,
  entry: target.episode !== undefined ? 'ep'+target.episode : target.document,
  number,
})
const savedPage = (project, target, text, number = 1, operation = randomUUID()) => ({
  status:'saved', text, revision:revisionFor(target, number), receipt:{ operation },
})
const emptyEpisodeBasis = (project, season, episode) => ({
  occupied:false, revision:revisionFor(episodeTarget(project, season, episode), 0), operation:null,
})
const occupiedEpisodeBasis = (project, season, episode, operation = 'formal-ep') => ({
  occupied:true, revision:revisionFor(episodeTarget(project, season, episode), 1), operation,
})
const sourcePageOf = source => savedPage(
  source.project, docTarget(source.project, source.season, source.document),
  source.text, source.revision, source.operation ?? randomUUID(),
)
const snapshotOf = (source, episode) => ({ source:sourcePageOf(source), episode })
const targetKey = target => JSON.stringify([
  target.project, target.season ?? null, target.episode ?? null, target.document ?? null,
])
const dependencyStatus = (pages, dependencies) => {
  for (const dep of dependencies) {
    const page = pages.get(targetKey(dep.target))
    const revision = page?.revision ?? revisionFor(dep.target, 0)
    if (JSON.stringify(revision) !== JSON.stringify(dep.revision)) return 'stale_inputs'
  }
  return null
}
function trackedFlow(project) {
  let doc = emptyMap(project)
  const pending = []
  const flow = createLegacyTransferFlow({
    getDoc:() => doc,
    setDoc:(next, dependencies, action) => {
      doc = next
      if (action?.confirmation)
        rememberLegacyConfirmation(pending, action.confirmation, action.replaceEntry)
    },
  })
  return {
    flow, pending,
    get doc(){ return doc },
    set doc(next){ doc = next },
  }
}
const preparedFor = (state, base = []) => prepareDraftDependencies({
  base, doc:state.doc, confirmations:state.pending,
})

test('D3/D4 旧大纲只作来源，选段预览采用后保留出处，取消、重复、改原文和已有目标不静默覆盖', () => {
  assert.deepEqual(LEGACY_DOCUMENTS.map(item => item.key), ['outline', 'summary', 'brief', 'inspiration'])
  const project = randomUUID()
  const oldOutline = '第一段：第 1 集交出欠条。\n第二段：第 3 集债主上门。\n第三段：附录。'
  const outline = legacySource(page(oldOutline, 2, 'outline-v2'), project, 1, 'outline')
  assert.equal(outline.revision, 2)
  assert.equal(outline.operation, 'outline-v2')
  assert.equal(legacySource({ status:'empty', text:'', revision:{ number:0 } }, project, 1, 'outline'), null)
  assert.equal(legacySource(page('   '), project, 1, 'summary'), null)

  const first = pickLegacyQuote(outline, 0, oldOutline.indexOf('\n'))
  assert.equal(first, '第一段：第 1 集交出欠条。')
  assert.throws(() => pickLegacyQuote(outline, 2, 2), /选中一段/)
  assert.throws(() => pickLegacyQuote(outline, 0, oldOutline.length + 1), /选中一段/)

  let doc = emptyMap(project)
  const before = serializeMap(doc)
  const preview = checkLegacyTransfer({ doc, source:outline, quote:first, target:{ type:'premise', kind:'core' } })
  assert.equal(preview.status, 'ready')
  assert.equal(preview.target.current, '')
  assert.equal(preview.nextBody, first)
  assert.equal(serializeMap(doc), before, 'preview must not mutate map')

  doc = applyLegacyTransfer(doc, preview)
  const entry = parseMap(serializeMap(doc), project).entries.find(item => item.kind === 'core')
  assert.equal(entry.body, first)
  assert.deepEqual(entry.source, {
    kind:'legacy', document:'outline', documentLabel:'故事大纲',
    season:1, revision:2, operation:'outline-v2', quote:first,
  })

  const duplicate = checkLegacyTransfer({ doc, source:outline, quote:first, target:{ type:'premise', kind:'core' } })
  assert.equal(duplicate.status, 'duplicate')
  assert.equal(applyLegacyTransfer.length >= 2, true)
  assert.throws(() => applyLegacyTransfer(doc, duplicate), /核对/)
  const firstOnly = doc

  const second = '第二段：第 3 集债主上门。'
  const needChoice = checkLegacyTransfer({ doc, source:outline, quote:second, target:{ type:'premise', kind:'core' } })
  assert.equal(needChoice.status, 'needs_choice')
  assert.deepEqual(needChoice.modes, ['append', 'replace'])
  assert.equal(serializeMap(doc).includes(second), false, 'occupied target waits for explicit choice')

  const appended = checkLegacyTransfer({
    doc, source:outline, quote:second, target:{ type:'premise', kind:'core' }, mode:'append',
  })
  doc = applyLegacyTransfer(doc, appended)
  const core = parseMap(serializeMap(doc), project).entries.find(item => item.kind === 'core')
  assert.equal(core.body, first + '\n' + second)

  const replaced = checkLegacyTransfer({
    doc:firstOnly, source:outline, quote:second, target:{ type:'premise', kind:'core' }, mode:'replace',
  })
  const replacedDoc = applyLegacyTransfer(firstOnly, replaced)
  assert.equal(parseMap(serializeMap(replacedDoc), project).entries.find(item => item.kind === 'core').body, second)
  assert.equal(serializeMap(doc).includes(first), true, 'previous map draft can still be restored')

  const appendedThird = checkLegacyTransfer({
    doc:replacedDoc, source:outline, quote:'第三段：附录。',
    target:{ type:'premise', kind:'core' }, mode:'append',
  })
  const appendedDoc = applyLegacyTransfer(replacedDoc, appendedThird)
  assert.equal(parseMap(serializeMap(appendedDoc), project).entries.find(item => item.kind === 'core').body, second + '\n第三段：附录。')

  assert.equal(sourceUnchanged(preview.source, page(oldOutline, 2, 'outline-v2')), true)
  assert.equal(sourceUnchanged(preview.source, page(oldOutline + '又改了', 3, 'outline-v3')), false, 'revised old source is stale')
  assert.equal(sourceUnchanged(preview.source, page('原文改成另一句。', 2, 'outline-v2')), false, 'different text is stale')
  assert.equal(sourceUnchanged(preview.source, { status:'empty', text:oldOutline, revision:{ number:2 } }), false)
})

test('D3/D4 前提、阶段、篇章与集纲分别归属；已有正式稿拒绝覆盖，跨季同名作品互不影响', () => {
  const project = randomUUID()
  const other = randomUUID()
  const outlineA = legacySource(page([
    '第一季旧纲：欠条与旧账。', '另一段放在同一区间的文字。', '补到阶段里的另一句。',
    '第一段篇章难题。', '篇章替换内容。', '第 2 集新行动。', '不能覆盖正式稿。', '同号另一书不拦。',
  ].join('\n'), 1), project, 1, 'outline')
  const outlineB = legacySource(page('第二季旧纲：新账房。', 1), project, 2, 'outline')
  const shortIdea = legacySource(page('一个关于欠条的短构思。', 1), project, 1, 'inspiration')
  const outlineOther = legacySource(page('另一部同名作品的大纲。', 1), other, 1, 'outline')
  let doc = emptyMap(project)

  const stageChecked = checkLegacyTransfer({
    doc, source:outlineA, quote:'第一季旧纲：欠条与旧账。',
    target:{ type:'stage', name:'第一阶段', range:{ start:{ season:1, episode:1 }, end:{ season:1, episode:10 } } },
  })
  assert.equal(stageChecked.status, 'ready')
  doc = applyLegacyTransfer(doc, stageChecked)
  const stage = stageEntries(doc)[0]
  assert.equal(stage.layer, 'structure')
  assert.equal(stage.range.end.episode, 10)
  assert.equal(parseStageBody(stage.body).goal, '第一季旧纲：欠条与旧账。')
  assert.equal(stage.source.document, 'outline')
  assert.equal(stage.source.season, 1)

  const overlap = checkLegacyTransfer({
    doc, source:outlineA, quote:'另一段放在同一区间的文字。',
    target:{ type:'stage', name:'撞车阶段', range:{ start:{ season:1, episode:5 }, end:{ season:1, episode:20 } } },
  })
  assert.equal(overlap.status, 'occupied')
  assert.match(overlap.message, /已有阶段/)

  const stageExisting = checkLegacyTransfer({
    doc, source:outlineA, quote:'补到阶段里的另一句。',
    target:{ type:'stage', id:stage.id },
  })
  assert.equal(stageExisting.status, 'needs_choice')
  const stageAppend = checkLegacyTransfer({
    doc, source:outlineA, quote:'补到阶段里的另一句。',
    target:{ type:'stage', id:stage.id }, mode:'append',
  })
  doc = applyLegacyTransfer(doc, stageAppend)
  assert.equal(parseStageBody(stageEntries(doc)[0].body).goal, '第一季旧纲：欠条与旧账。\n补到阶段里的另一句。')
  assert.equal(stageEntries(doc)[0].revision, 2)

  const arcChecked = checkLegacyTransfer({
    doc, source:outlineA, quote:'第一段篇章难题。',
    target:{ type:'arc', name:'欠条篇', stageId:stage.id, range:{ start:{ season:1, episode:1 }, end:{ season:1, episode:5 } } },
  })
  doc = applyLegacyTransfer(doc, arcChecked)
  const arc = arcEntries(doc)[0]
  assert.equal(arc.parent, stage.id)
  assert.equal(parseArcBody(arc.body).goal, '第一段篇章难题。')
  assert.equal(arc.source.quote, '第一段篇章难题。')

  const arcExisting = checkLegacyTransfer({
    doc, source:outlineA, quote:'篇章替换内容。', target:{ type:'arc', id:arc.id }, mode:'replace',
  })
  doc = applyLegacyTransfer(doc, arcExisting)
  assert.equal(parseArcBody(arcEntries(doc)[0].body).goal, '篇章替换内容。')
  assert.equal(arcEntries(doc)[0].revision, 2)

  const epTwo = checkLegacyTransfer({
    doc, source:outlineA, quote:'第 2 集新行动。', target:{ type:'episode', season:1, episode:2 },
    heads:[],
  })
  doc = applyLegacyTransfer(doc, epTwo)
  assert.equal(parseEpisodeBody(episodeEntryAt(doc, 1, 2).body).action, '第 2 集新行动。')
  assert.equal(episodeEntryAt(doc, 1, 2).source.kind, 'legacy')

  const epOneDraft = checkLegacyTransfer({
    doc, source:outlineA, quote:'不能覆盖正式稿。', target:{ type:'episode', season:1, episode:1 },
    heads:[{ target:{ project, season:1, episode:1 }, operation:'draft-1' }],
  })
  assert.equal(epOneDraft.status, 'occupied')
  assert.match(epOneDraft.message, /已有正式稿/)
  assert.equal(episodeEntryAt(doc, 1, 1), null)
  const otherWorkHead = checkLegacyTransfer({
    doc, source:outlineA, quote:'同号另一书不拦。', target:{ type:'episode', season:1, episode:1 },
    heads:[{ target:{ project:other, season:1, episode:1 }, operation:'draft-other' }],
  })
  assert.equal(otherWorkHead.status, 'ready')

  const epSeasonTwo = checkLegacyTransfer({
    doc, source:outlineB, quote:'第二季旧纲：新账房。', target:{ type:'episode', season:2, episode:1 },
    heads:[],
  })
  doc = applyLegacyTransfer(doc, epSeasonTwo)
  const ep2 = episodeEntryAt(doc, 2, 1)
  assert.equal(ep2.source.season, 2)
  assert.equal(ep2.position.season, 2)
  assert.equal(episodeEntryAt(doc, 1, 1), null)
  assert.equal(parseEpisodeBody(episodeEntryAt(doc, 1, 2).body).action, '第 2 集新行动。')

  const ideaChecked = checkLegacyTransfer({
    doc, source:shortIdea, quote:'一个关于欠条的短构思。', target:{ type:'premise', kind:'world' },
  })
  const withIdea = applyLegacyTransfer(doc, ideaChecked)
  assert.equal(legacyRecords(withIdea).some(row => row.source.document === 'inspiration'), true)
  assert.equal(legacyRecords(emptyMap(project)).length, 0, 'short idea is not turned into a series plan')
  assert.equal(serializeMap(withIdea).includes('第二季旧纲'), true)

  const otherChecked = checkLegacyTransfer({
    doc:emptyMap(other), source:outlineOther, quote:'另一部同名作品的大纲。',
    target:{ type:'premise', kind:'core' },
  })
  const otherDoc = applyLegacyTransfer(emptyMap(other), otherChecked)
  assert.equal(parseMap(serializeMap(otherDoc), other).entries[0].body, '另一部同名作品的大纲。')
  assert.equal(parseMap(serializeMap(withIdea), project).entries.length, 5)

  const records = legacyRecords(withIdea)
  assert.equal(records.some(row => row.label === '阶段「第一阶段」' && row.source.quote), true)
  assert.equal(records.some(row => row.label === '篇章「欠条篇」' && row.source.quote), true)
  assert.equal(records.some(row => /第 2 季第 1 集集纲/.test(row.label)), true)
  assert.equal(records.some(row => row.source.season === 1 && row.source.documentLabel === '故事大纲'), true)
})

test('D2 分集目录读取失败、缺失、非法或不完整不能当作空目录；有效空目录可采用，非分集不依赖目录', () => {
  const project = randomUUID()
  const other = randomUUID()
  const outline = legacySource(page('第一季旧纲：第 1 集已有正式稿。\n第 5 集空位。'), project, 1, 'outline')
  const doc = emptyMap(project)
  const before = serializeMap(doc)
  const target = { type:'episode', season:1, episode:1 }
  const episode = (heads, value = '第一季旧纲：第 1 集已有正式稿。') => checkLegacyTransfer({
    doc, source:outline, quote:value, target, heads,
  })

  // 旧实现把目录读取失败后的空值默认成 []，于是已有正式稿仍被当作可转入。
  // 指定旧断言：缺少目录证据时必须拒绝，不能返回 ready。
  assert.throws(() => episode(undefined), /分集目录/)
  assert.throws(() => episode(null), /分集目录/)
  assert.throws(() => episode({}), /分集目录/)
  assert.throws(() => episode('[]'), /分集目录/)
  assert.throws(() => episode([null]), /分集目录/)
  assert.throws(() => episode([{ target:{ project, season:1 }, operation:'partial-head' }]), /分集目录/)
  assert.throws(() => episode([{ target:{ project, season:1, episode:1 } }]), /分集目录/)
  assert.throws(() => episode([
    { target:{ project, season:1, episode:2 }, operation:'ok-head' },
    { target:{ project, season:1, episode:1 } },
  ]), /分集目录/, '部分结果不能丢掉不完整条目')

  // 有效空目录才是合法新作；另一部作品同号集不拦；当前作品已有正式稿仍拒绝。
  assert.equal(episode([]).status, 'ready')
  assert.equal(episode([{ target:{ project:other, season:1, episode:1 }, operation:'other-head' }]).status, 'ready')
  const occupied = episode([{ target:{ project, season:1, episode:1 }, operation:'real-head' }])
  assert.equal(occupied.status, 'occupied')
  assert.match(occupied.message, /已有正式稿/)
  assert.equal(serializeMap(doc), before, '核对与拒绝不改地图')

  // 前提、阶段、篇章不依赖分集目录，目录不可用或缺失也不会阻断。
  for (const nonEpisode of [
    { type:'premise', kind:'core' },
    { type:'stage', name:'第一阶段', range:{ start:{ season:1, episode:1 }, end:{ season:1, episode:10 } } },
    { type:'arc', name:'欠条篇', range:{ start:{ season:1, episode:1 }, end:{ season:1, episode:5 } } },
  ]) {
    const checked = checkLegacyTransfer({
      doc, source:outline, quote:'第一季旧纲：第 1 集已有正式稿。', target:nonEpisode, heads:null,
    })
    assert.equal(checked.status, 'ready')
  }
})

test('D2 分集目录故障、目标新增正文、来源换版、旧请求迟到都使预览失效，采用失败不改地图', async () => {
  const project = randomUUID()
  const outlineTarget = docTarget(project, 1, 'outline')
  const outlineText = '第一季旧纲：第 1 集已有正式稿。\n第 5 集空位。'
  const outline = legacySource(savedPage(project, outlineTarget, outlineText, 1, 'outline-v1'), project, 1, 'outline')
  let doc = emptyMap(project)
  let writes = 0
  let savedDependencies = null
  const flow = createLegacyTransferFlow({
    getDoc:() => doc,
    setDoc:(next, dependencies) => { doc = next; writes++; savedDependencies = dependencies },
  })
  const episode = (episodeNumber, quote = '第一季旧纲：第 1 集已有正式稿。') => ({
    source:outline, quote, target:{ type:'episode', season:1, episode:episodeNumber },
  })
  const freshSnapshot = (episodeNumber = 1, basis) => ({
    source:savedPage(project, outlineTarget, outlineText, 1, 'outline-v1'),
    episode:basis ?? emptyEpisodeBasis(project, 1, episodeNumber),
  })

  // 预览阶段快照读取失败，不能当成空目录，更不能产生可采用预览。
  let outcome = await flow.start({ ...episode(1), readSnapshot:async () => { throw new Error('模拟目录权限被拒绝') } })
  assert.equal(outcome.kind, 'error')
  assert.match(outcome.message, /分集目录/)
  assert.match(outcome.message, /模拟目录权限被拒绝/)
  assert.match(outcome.message, /地图没有改动/)
  assert.equal(flow.current, null)
  assert.equal(writes, 0)
  assert.equal(serializeMap(doc), serializeMap(emptyMap(project)))

  // 合法空目录可预览；预览成功后快照读取失败必须使可采用状态失效且不改地图。
  outcome = await flow.start({ ...episode(1), readSnapshot:async () => freshSnapshot(1) })
  assert.equal(outcome.kind, 'preview')
  assert.equal(flow.current.result.status, 'ready')
  const beforeAdopt = serializeMap(doc)
  outcome = await flow.adopt({ readSnapshot:async () => { throw new Error('模拟目录权限被拒绝') } })
  assert.equal(outcome.kind, 'error')
  assert.match(outcome.message, /分集目录/)
  assert.equal(flow.current, null)
  assert.equal(writes, 0)
  assert.equal(serializeMap(doc), beforeAdopt)

  // 恢复后重新核实；快照报告目标已有正式稿，旧预览失效并保留原稿。
  outcome = await flow.start({ ...episode(1), readSnapshot:async () => freshSnapshot(1) })
  assert.equal(outcome.kind, 'preview')
  outcome = await flow.adopt({
    readSnapshot:async () => freshSnapshot(1, occupiedEpisodeBasis(project, 1, 1, 'formal-ep1')),
  })
  assert.equal(outcome.kind, 'blocked')
  assert.match(outcome.message, /已有正式稿/)
  assert.equal(flow.current.result.status, 'occupied')
  assert.equal(flow.current.result.ok, false)
  assert.equal(writes, 0)
  assert.equal(serializeMap(doc), beforeAdopt)

  // 部分或标识不符的快照在预览时拒绝，不能当作空目录。
  const mismatched = {
    source:savedPage(project, docTarget(project, 1, 'summary'), outlineText, 1, 'outline-v1'),
    episode:emptyEpisodeBasis(project, 1, 2),
  }
  for (const bad of [
    null,
    { source:freshSnapshot(2).source },
    { episode:emptyEpisodeBasis(project, 1, 2) },
    mismatched,
    { source:freshSnapshot(2).source, episode:{ ...emptyEpisodeBasis(project, 1, 2), occupied:true } },
    { source:freshSnapshot(2).source, episode:{ ...emptyEpisodeBasis(project, 1, 2), revision:revisionFor(episodeTarget(project, 1, 3), 0) } },
    { source:freshSnapshot(2).source, episode:{ occupied:false, revision:revisionFor(episodeTarget(project, 1, 2), 0) } },
    { source:{ ...freshSnapshot(2).source, receipt:null }, episode:emptyEpisodeBasis(project, 1, 2) },
  ]) {
    outcome = await flow.start({ ...episode(2), readSnapshot:async () => bad })
    assert.equal(outcome.kind, 'error')
    assert.match(outcome.message, /快照|标识|不完整/)
    assert.equal(flow.current, null)
    assert.equal(writes, 0)
  }

  // 来源季与目标集季不一致时拒绝，不调用快照读取。
  outcome = await flow.start({
    source:outline, quote:'第一季旧纲：第 1 集已有正式稿。',
    target:{ type:'episode', season:2, episode:1 },
    readSnapshot:async () => { throw new Error('不应调用') },
  })
  assert.equal(outcome.kind, 'error')
  assert.match(outcome.message, /同一季/)
  assert.equal(flow.current, null)
  assert.equal(writes, 0)

  // 来源换版与来源读取失败都不采用、不改地图。
  outcome = await flow.start({ ...episode(5, '第 5 集空位。'), readSnapshot:async () => freshSnapshot(5) })
  assert.equal(outcome.kind, 'preview')
  outcome = await flow.adopt({
    readSnapshot:async () => ({
      source:savedPage(project, outlineTarget, outlineText + '\n补记：来源改版。', 2, 'outline-v2'),
      episode:emptyEpisodeBasis(project, 1, 5),
    }),
  })
  assert.equal(outcome.kind, 'source_changed')
  assert.equal(outcome.refreshed.revision, 2)
  assert.equal(flow.current, null)
  assert.equal(writes, 0)
  assert.equal(serializeMap(doc), beforeAdopt)

  outcome = await flow.start({ ...episode(5, '第 5 集空位。'), readSnapshot:async () => freshSnapshot(5) })
  assert.equal(outcome.kind, 'preview')
  outcome = await flow.adopt({ readSnapshot:async () => { throw new Error('模拟读旧稿失败') } })
  assert.equal(outcome.kind, 'error')
  assert.match(outcome.message, /地图没有改动/)
  assert.equal(flow.current, null)
  assert.equal(writes, 0)
  assert.equal(serializeMap(doc), beforeAdopt)

  // 改选/预览请求迟到：已失效的旧响应不得复活预览。
  const late = deferred()
  const latePreview = flow.start({ ...episode(6), readSnapshot:() => late.promise })
  flow.invalidate()
  late.resolve(freshSnapshot(6))
  outcome = await latePreview
  assert.equal(outcome.kind, 'stale')
  assert.equal(flow.current, null)
  assert.equal(writes, 0)

  const older = deferred()
  const oldRequest = flow.start({ ...episode(6), readSnapshot:() => older.promise })
  const newerRequest = flow.start({ ...episode(7), readSnapshot:async () => freshSnapshot(7) })
  outcome = await newerRequest
  assert.equal(outcome.kind, 'preview')
  const current = flow.current
  assert.equal(current.target.episode, 7)
  older.resolve({
    source:freshSnapshot(6).source,
    episode:occupiedEpisodeBasis(project, 1, 6, 'occupied-6'),
  })
  outcome = await oldRequest
  assert.equal(outcome.kind, 'stale')
  assert.equal(flow.current, current)
  assert.equal(flow.current.target.episode, 7)

  // 采用请求迟到：改选后旧采用不得写入地图。
  const sourceGate = deferred()
  const adopting = flow.adopt({ readSnapshot:() => sourceGate.promise })
  flow.invalidate()
  sourceGate.resolve(freshSnapshot(7))
  outcome = await adopting
  assert.equal(outcome.kind, 'stale')
  assert.equal(flow.current, null)
  assert.equal(writes, 0)
  assert.equal(serializeMap(doc), beforeAdopt)
  assert.equal(savedDependencies, null)
})

test('D2 有效空目录可采用到草稿，非分集不依赖目录；改选失败使可采用状态失效', async () => {
  const project = randomUUID()
  const outlineTarget = docTarget(project, 1, 'outline')
  const outlineText = '第一季旧纲：第 1 集已有正式稿。\n第 5 集空位。'
  const outline = legacySource(savedPage(project, outlineTarget, outlineText, 1, 'outline-v1'), project, 1, 'outline')
  let doc = emptyMap(project)
  let writes = 0
  let lastDependencies = null
  const flow = createLegacyTransferFlow({
    getDoc:() => doc,
    setDoc:(next, dependencies) => { doc = next; writes++; lastDependencies = dependencies },
  })
  const freshSource = () => savedPage(project, outlineTarget, outlineText, 1, 'outline-v1')
  const freshSnapshot = (episode = 5, basis) => ({
    source:freshSource(),
    episode:basis ?? emptyEpisodeBasis(project, 1, episode),
  })
  const readSnapshot = async request => {
    assert.deepEqual(request, {
      source:{ project, season:1, document:'outline' },
      target:{ project, season:1, episode:5 },
    }, '旧作快照读取须同时带来源与目标身份')
    return freshSnapshot(request.target.episode)
  }
  let snapshotCalls = 0
  const forbiddenSnapshot = async () => { snapshotCalls++; throw new Error('非分集不应读分集快照') }

  // 有效空目录：采用只进地图草稿并带出来源修订与目标集空版依据，不落新正文版本。
  let outcome = await flow.start({
    source:outline, quote:'第 5 集空位。', target:{ type:'episode', season:1, episode:5 },
    readSnapshot,
  })
  assert.equal(outcome.kind, 'preview')
  outcome = await flow.adopt({ readSnapshot })
  assert.equal(outcome.kind, 'adopted')
  assert.equal(writes, 1)
  assert.equal(flow.current, null)
  assert.deepEqual(lastDependencies, [
    { target:outlineTarget, revision:revisionFor(outlineTarget, 1) },
    { target:episodeTarget(project, 1, 5), revision:revisionFor(episodeTarget(project, 1, 5), 0) },
  ])
  assert.deepEqual(outcome.dependencies, lastDependencies)
  assert.equal(parseEpisodeBody(episodeEntryAt(doc, 1, 5).body).action, '第 5 集空位。')
  assert.equal(episodeEntryAt(doc, 1, 5).source.kind, 'legacy')
  assert.deepEqual(episodeEntryAt(doc, 1, 5).dependencies, [])

  // 非分集转入不读分集快照，目录不可用也不阻断；仍核对来源并带出来源修订依据。
  snapshotCalls = 0
  outcome = await flow.start({
    source:outline, quote:'第一季旧纲：第 1 集已有正式稿。',
    target:{ type:'premise', kind:'core' }, readSnapshot:forbiddenSnapshot,
  })
  assert.equal(outcome.kind, 'preview')
  assert.equal(snapshotCalls, 0)
  outcome = await flow.adopt({ readSource:async () => freshSource(), readSnapshot:forbiddenSnapshot })
  assert.equal(outcome.kind, 'adopted')
  assert.equal(snapshotCalls, 0)
  assert.equal(writes, 2)
  assert.deepEqual(lastDependencies, [{ target:outlineTarget, revision:revisionFor(outlineTarget, 1) }])
  assert.equal(parseMap(serializeMap(doc), project).entries.find(entry => entry.kind === 'core').body,
    '第一季旧纲：第 1 集已有正式稿。')

  // 集纲已有草稿时选择追加：快照读取失败清掉可采用预览，地图保持原样。
  outcome = await flow.start({
    source:outline, quote:'第一季旧纲：第 1 集已有正式稿。',
    target:{ type:'episode', season:1, episode:5 },
    readSnapshot:async () => freshSnapshot(5),
  })
  assert.equal(outcome.kind, 'preview')
  assert.equal(flow.current.result.status, 'needs_choice')
  const beforeChoice = serializeMap(doc)
  outcome = await flow.chooseMode({
    mode:'append', readSnapshot:async () => { throw new Error('模拟目录突然不可读') },
  })
  assert.equal(outcome.kind, 'error')
  assert.match(outcome.message, /分集目录/)
  assert.equal(flow.current, null)
  assert.equal(writes, 2)
  assert.equal(serializeMap(doc), beforeChoice)

  // 改选模式时旧请求迟到，不得覆盖后一次明确选择。
  outcome = await flow.start({
    source:outline, quote:'第一季旧纲：第 1 集已有正式稿。',
    target:{ type:'episode', season:1, episode:5 },
    readSnapshot:async () => freshSnapshot(5),
  })
  assert.equal(outcome.kind, 'preview')
  const modeGate = deferred()
  const firstMode = flow.chooseMode({ mode:'append', readSnapshot:() => modeGate.promise })
  const secondMode = flow.chooseMode({ mode:'replace', readSnapshot:async () => freshSnapshot(5) })
  outcome = await secondMode
  assert.equal(outcome.kind, 'preview')
  assert.equal(flow.current.mode, 'replace')
  modeGate.resolve(freshSnapshot(5))
  outcome = await firstMode
  assert.equal(outcome.kind, 'stale')
  assert.equal(flow.current.mode, 'replace')
  assert.equal(writes, 2)
})

// 以下界面用例通过真实 legacyView 注册的事件处理函数与模拟作品库接口驱动，
// 覆核预览生命周期中的选区、视图所有权、目标内容和最终读取边界。
let fakeDocument = null
let legacyViewLoader = null
let timersQuiet = false

class FakeEvent {
  constructor(type, bubbles = false) { this.type = type; this.bubbles = bubbles }
}

class FakeNode {
  constructor(tag, attrs = {}) {
    this.tagName = tag.toUpperCase()
    this.attrs = new Map(Object.entries(attrs).map(([key, value]) => [key.toLowerCase(), value]))
    this.children = []
    this.parent = null
    this.listeners = new Map()
    this._text = ''
    this._html = ''
    this._value = this.attrs.has('value') ? this.attrs.get('value') : undefined
    this.hidden = this.attrs.has('hidden')
    this.disabled = this.attrs.has('disabled')
    this.isConnected = true
  }
  get className() { return this.attrs.get('class') ?? '' }
  set className(value) { this.attrs.set('class', String(value)) }
  get dataset() {
    return new Proxy({}, {
      get: (_, prop) => this.attrs.get('data-' + String(prop).replace(/[A-Z]/g, c => '-' + c.toLowerCase())),
    })
  }
  get value() {
    if (this.tagName === 'SELECT' && this._value === undefined) return this.querySelector('option')?.value ?? ''
    return this._value ?? ''
  }
  set value(next) { this._value = String(next) }
  get textContent() { return this._text + this.children.map(child => child.textContent).join('') }
  set textContent(next) { this._text = String(next); this.children = []; this._html = String(next) }
  get innerHTML() { return this._html }
  set innerHTML(html) {
    this._html = String(html)
    this._text = ''
    this.children = []
    parseFakeHtml(this, this._html)
  }
  setAttribute(name, value) { this.attrs.set(name.toLowerCase(), String(value)) }
  getAttribute(name) { return this.attrs.has(name.toLowerCase()) ? this.attrs.get(name.toLowerCase()) : null }
  hasAttribute(name) { return this.attrs.has(name.toLowerCase()) }
  append(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node) } }
  replaceChildren(...nodes) { this.children = []; this._text = ''; this._html = ''; this.append(...nodes) }
  matches(selector) {
    return String(selector).split(',').some(part => matchFakeSelector(this, part.trim()))
  }
  closest(selector) {
    for (let node = this; node; node = node.parent) if (node.matches?.(selector)) return node
    return null
  }
  querySelectorAll(selector) {
    const found = []
    const visit = node => {
      for (const child of node.children) {
        if (child.matches(selector)) found.push(child)
        visit(child)
      }
    }
    visit(this)
    return found
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }
  addEventListener(type, handler) {
    const list = this.listeners.get(type) ?? []
    list.push(handler)
    this.listeners.set(type, list)
  }
  dispatchEvent(event) {
    if (!event.target) event.target = this
    for (let node = this; node; node = event.bubbles ? node.parent : null) {
      for (const handler of node.listeners.get(event.type) ?? []) handler(event)
    }
    return true
  }
}

function matchFakeSelector(node, selector) {
  if (!selector) return false
  const match = selector.match(/^([a-z0-9-]+)?(?:\.([a-z0-9_-]+))?(?:\[([a-z0-9_:-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]+)))?\])?$/i)
  if (!match) throw new Error('unsupported fake selector: ' + selector)
  const [, tag, cls, attr, quoted, single, bare] = match
  if (tag && node.tagName !== tag.toUpperCase()) return false
  if (cls && !node.className.split(/\s+/).includes(cls)) return false
  if (attr) {
    if (!node.hasAttribute(attr)) return false
    const expected = quoted ?? single ?? bare
    if (expected !== undefined && node.getAttribute(attr) !== expected) return false
  }
  return true
}

function parseFakeHtml(parent, html) {
  const voidTags = new Set(['input','br','img','meta','link','hr','source','area','base','col','embed','param','track','wbr'])
  const token = /<!--[\s\S]*?-->|<\/?([a-zA-Z][\w:-]*)([^>]*)>|([^<]+)/g
  const stack = [parent]
  let match
  while ((match = token.exec(html))) {
    if (match[3] !== undefined) { stack[stack.length - 1]._text += match[3]; continue }
    const full = match[0]
    const tag = match[1]?.toLowerCase()
    if (!tag) continue
    if (full.startsWith('</')) {
      for (let index = stack.length - 1; index > 0; index--) {
        if (stack[index].tagName.toLowerCase() === tag) { stack.length = index; break }
      }
      continue
    }
    const attrs = {}
    const attrPattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
    let attr
    while ((attr = attrPattern.exec(match[2] ?? ''))) {
      if (attr[1] === '/') continue
      attrs[attr[1].toLowerCase()] = attr[2] ?? attr[3] ?? attr[4] ?? ''
    }
    const element = new FakeNode(tag, attrs)
    element.parent = stack[stack.length - 1]
    stack[stack.length - 1].children.push(element)
    if (!voidTags.has(tag) && !full.endsWith('/>')) stack.push(element)
  }
}

function createFakeDocument() {
  const special = {
    app:new FakeNode('div'), dialog:new FakeNode('dialog'), notice:new FakeNode('p'),
  }
  special.dialog.open = false
  special.dialog.showModal = () => { special.dialog.open = true }
  special.dialog.close = () => { special.dialog.open = false }
  return {
    createElement: tag => new FakeNode(tag),
    querySelector: selector => ({
      '#app':special.app, dialog:special.dialog, '#notice':special.notice,
    })[selector] ?? null,
  }
}

async function loadLegacyView() {
  if (!fakeDocument) {
    fakeDocument = createFakeDocument()
    globalThis.document = fakeDocument
  }
  if (!timersQuiet) {
    timersQuiet = true
    const original = globalThis.setTimeout
    globalThis.setTimeout = (handler, delay, ...args) => {
      const timer = original(handler, delay, ...args)
      timer.unref?.()
      return timer
    }
  }
  legacyViewLoader ??= import('../../apps/desktop/ui/board/legacy.mjs')
  return (await legacyViewLoader).legacyView
}

const flushTurns = async () => {
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setImmediate(resolve))
}
const clickFake = element => element.dispatchEvent(new FakeEvent('click', true))

function createLegacyHarness({ project, outlineText, outlineRevision = 1, shared, isActive, snapshot }) {
  const state = shared ?? { doc:emptyMap(project), writes:0, dependencies:null }
  const host = new FakeNode('div')
  host.isConnected = true
  const calls = []
  const outline = { document:'outline', text:outlineText, revision:outlineRevision, operation:'outline-v' + outlineRevision }
  const savedPage = () => ({
    status:'saved', text:outline.text, revision:{
      project, season:'s1', entry:'outline', number:outline.revision,
    }, receipt:{ operation:outline.operation },
  })
  state.snapshot ??= snapshot ?? (async body => ({
    source:savedPage(),
    episode:emptyEpisodeBasis(project, 1, body.target?.episode ?? 1),
  }))
  const previousFetch = globalThis.fetch
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body)
    calls.push(body)
    if (body.action === 'read') {
      return { ok:true, json:async() => body.target?.document === 'outline'
        ? savedPage()
        : { status:'empty', text:'', revision:revisionFor(body.target, 0), receipt:null } }
    }
    if (body.action === 'legacy_snapshot') {
      try {
        const value = await state.snapshot(body)
        return { ok:true, json:async() => value }
      } catch (error) {
        return { ok:false, status:409, json:async() => ({ code:'storage', message:error.message }) }
      }
    }
    if (body.action === 'lookup') return { ok:true, json:async() => savedPage() }
    if (body.action === 'history') return { ok:true, json:async() => [] }
    throw new Error('unexpected shelf action: ' + body.action)
  }
  return {
    host, state, calls,
    open: async () => {
      const legacyView = await loadLegacyView()
      await legacyView({
        host, book:{ project:{ id:project } }, season:1,
        getDoc: () => state.doc,
        setDoc: (next, dependencies) => {
          state.doc = next
          state.writes++
          state.dependencies = dependencies
        },
        isActive: isActive ?? (() => true),
      })
      return host
    },
    restore: () => { globalThis.fetch = previousFetch },
  }
}

function selectFakeText(host, text, needle, fire = true) {
  const textArea = host.querySelector('[data-legacy-text]')
  const start = text.indexOf(needle)
  assert.ok(start >= 0, '原文中找不到片段：' + needle)
  textArea.selectionStart = start
  textArea.selectionEnd = start + needle.length
  if (fire) textArea.dispatchEvent(new FakeEvent('select'))
  return textArea
}

function chooseEpisodeTarget(host, episode = 5) {
  const type = host.querySelector('[data-legacy-type]')
  type.value = 'episode'
  type.dispatchEvent(new FakeEvent('change', true))
  host.querySelector('[data-legacy-episode]').value = String(episode)
}

const adoptButton = host => host.querySelector('[data-legacy-preview-area]')
  .querySelectorAll('button').find(button => button.hasAttribute('data-legacy-adopt'))

const cancelButton = host => host.querySelector('[data-legacy-preview-area]')
  .querySelectorAll('button').find(button => button.hasAttribute('data-legacy-cancel'))

const snapshotFor = (project, outlineText, episode, occupied = false) => ({
  source:savedPage(project, docTarget(project, 1, 'outline'), outlineText, 1, 'outline-v1'),
  episode:occupied
    ? occupiedEpisodeBasis(project, 1, episode, 'formal-ep' + episode)
    : emptyEpisodeBasis(project, 1, episode),
})

test('D2 旧作界面事件：改选或清空选区使在途预览失效，同一选区不误取消有效预览', async () => {
  const project = randomUUID()
  const first = '甲段：第 1 集交出欠条。'
  const second = '乙段：第 3 集债主上门。'
  const outlineText = [first, second].join('\n')
  let gate = deferred()
  const harness = createLegacyHarness({ project, outlineText, snapshot: () => gate.promise })
  try {
    const host = await harness.open()
    chooseEpisodeTarget(host, 1)
    const previewArea = host.querySelector('[data-legacy-preview-area]')

    selectFakeText(host, outlineText, first)
    clickFake(host.querySelector('[data-legacy-preview]'))
    await flushTurns()
    selectFakeText(host, outlineText, second)
    gate.resolve(snapshotFor(project, outlineText, 1))
    await flushTurns()
    assert.equal(previewArea.innerHTML, '', '改选到乙段后，甲的迟到结果不能生成预览卡')

    gate = deferred()
    harness.state.snapshot = () => gate.promise
    selectFakeText(host, outlineText, first)
    clickFake(host.querySelector('[data-legacy-preview]'))
    await flushTurns()
    const textArea = host.querySelector('[data-legacy-text]')
    textArea.selectionStart = 0
    textArea.selectionEnd = 0
    textArea.dispatchEvent(new FakeEvent('select'))
    gate.resolve(snapshotFor(project, outlineText, 1))
    await flushTurns()
    assert.equal(previewArea.innerHTML, '', '清空选区后，旧请求不能生成预览卡')

    harness.state.snapshot = async body => snapshotFor(project, outlineText, body.target.episode)
    selectFakeText(host, outlineText, first)
    clickFake(host.querySelector('[data-legacy-preview]'))
    await flushTurns()
    assert.ok(previewArea.querySelector('.legacy-preview-card'), '有效输入应出现预览卡')
    const shown = previewArea.innerHTML
    host.querySelector('[data-legacy-text]').dispatchEvent(new FakeEvent('select'))
    await flushTurns()
    assert.equal(previewArea.innerHTML, shown, '同一选区的重复 select 事件不能清掉有效预览')
    assert.equal(adoptButton(host)?.disabled, false, '有效预览仍可采用')

    const staleGate = deferred()
    harness.state.snapshot = () => staleGate.promise
    clickFake(host.querySelector('[data-legacy-preview]'))
    await flushTurns()
    harness.state.snapshot = async body => snapshotFor(project, outlineText, body.target.episode)
    clickFake(host.querySelector('[data-legacy-preview]'))
    await flushTurns()
    staleGate.resolve(snapshotFor(project, outlineText, 1))
    await flushTurns()
    assert.ok(previewArea.querySelector('.legacy-preview-card'), '重复预览的新结果应保留')
    const duplicateShown = previewArea.innerHTML
    host.querySelector('[data-legacy-text]').dispatchEvent(new FakeEvent('select'))
    await flushTurns()
    assert.equal(previewArea.innerHTML, duplicateShown, '旧预览迟到不能清掉新预览的选区绑定')
  } finally { harness.restore() }
})

test('D2 旧作界面来源区：有可用来源时来源区为空且来源条目照常渲染', async () => {
  const project = randomUUID()
  const outlineText = '甲段：第 1 集交出欠条。'
  const harness = createLegacyHarness({ project, outlineText })
  try {
    const host = await harness.open()
    const sourceBox = host.querySelector('.legacy-sources')
    assert.ok(sourceBox, '应有来源区')
    assert.equal(sourceBox.innerHTML, '', '有可用来源时来源区清空，不留旧提示')
    assert.equal(sourceBox.textContent.trim(), '')
    assert.equal(host.querySelector('.legacy-editor').hidden, false, '有来源时编辑区可见')
    assert.match(host.querySelector('[data-legacy-doc]').innerHTML, /故事大纲/, '来源下拉应渲染可用来源条目')
    assert.equal(host.querySelector('[data-legacy-text]').value, outlineText, '原文应渲染为已保存来源文本')
    assert.match(host.querySelector('[data-legacy-meta]').textContent, /来源：故事大纲 · 第 1 季 · 第 1 版/, '来源说明应渲染')
  } finally { harness.restore() }
})

test('D2 旧作界面采用：卸载、切出或取消不写地图，重新进入正常采用只写一次', async () => {
  const project = randomUUID()
  const quote = '第五集空位：旧稿里的行动。'
  const outlineText = '前言。\n' + quote
  const shared = { doc:emptyMap(project), writes:0, dependencies:null }

  const openPreview = async (harness, gate) => {
    const host = await harness.open()
    chooseEpisodeTarget(host, 5)
    selectFakeText(host, outlineText, quote)
    clickFake(host.querySelector('[data-legacy-preview]'))
    await flushTurns()
    assert.ok(host.querySelector('.legacy-preview-card'), '应先生成有效预览')
    harness.state.snapshot = () => gate.promise
    const before = harness.calls.filter(call => call.action === 'legacy_snapshot').length
    clickFake(adoptButton(host))
    for (let index = 0; index < 20 && harness.calls.filter(call => call.action === 'legacy_snapshot').length <= before; index++)
      await flushTurns()
    assert.equal(harness.calls.filter(call => call.action === 'legacy_snapshot').length, before + 1, '采用已开始读取同一快照')
    return host
  }

  // 切出再进入：旧视图失去所有权，即使旧请求在新视图挂载后才返回也不能写草稿；
  // 重新进入的新视图与旧视图共享同一份文档，正常采用一次。
  let mount = 1
  let gate = deferred()
  const switched = createLegacyHarness({ project, outlineText, shared, isActive: () => mount === 1 })
  let entered = null
  try {
    await openPreview(switched, gate)
    mount = 2
    shared.snapshot = async body => snapshotFor(project, outlineText, body.target.episode)
    const enteredGate = deferred()
    entered = createLegacyHarness({ project, outlineText, shared, isActive: () => mount === 2 })
    const host = await openPreview(entered, enteredGate)
    gate.resolve(snapshotFor(project, outlineText, 5))
    await flushTurns()
    assert.equal(shared.writes, 0, '旧视图迟到不能写入新视图共享的草稿')
    assert.equal(serializeMap(shared.doc), serializeMap(emptyMap(project)))
    enteredGate.resolve(snapshotFor(project, outlineText, 5))
    await flushTurns()
    assert.equal(shared.writes, 1, '重新进入后正常采用只写一次')
    assert.match(host.querySelector('[data-legacy-status]').textContent, /已采用到地图草稿/)
    assert.equal(parseEpisodeBody(episodeEntryAt(shared.doc, 1, 5).body).action, quote)
    assert.deepEqual(shared.dependencies, [
      { target:docTarget(project, 1, 'outline'), revision:revisionFor(docTarget(project, 1, 'outline'), 1) },
      { target:episodeTarget(project, 1, 5), revision:revisionFor(episodeTarget(project, 1, 5), 0) },
    ])
  } finally {
    entered?.restore()
    switched.restore()
  }

  // 旧面板卸载。
  const unmounted = createLegacyHarness({ project, outlineText })
  try {
    gate = deferred()
    const host = await openPreview(unmounted, gate)
    host.isConnected = false
    gate.resolve(snapshotFor(project, outlineText, 5))
    await flushTurns()
    assert.equal(unmounted.state.writes, 0)
    assert.equal(serializeMap(unmounted.state.doc), serializeMap(emptyMap(project)))
  } finally { unmounted.restore() }

  // 主动取消。
  const cancelled = createLegacyHarness({ project, outlineText })
  try {
    gate = deferred()
    const host = await openPreview(cancelled, gate)
    clickFake(cancelButton(host))
    assert.match(host.querySelector('[data-legacy-status]').textContent, /已取消预览/)
    gate.resolve(snapshotFor(project, outlineText, 5))
    await flushTurns()
    assert.equal(cancelled.state.writes, 0)
    assert.equal(serializeMap(cancelled.state.doc), serializeMap(emptyMap(project)))
  } finally { cancelled.restore() }
})

test('D2 采用授权绑定已展示的目标内容：目标手改要求重新预览，无关条目变动不误伤', async () => {
  const project = randomUUID()
  const outlineTarget = docTarget(project, 1, 'outline')
  const outline = legacySource(savedPage(
    project, outlineTarget, '原地图\n替换内容\n后来手改\n无关条目内容', 1, 'outline-v1',
  ), project, 1, 'outline')
  const target = { type:'episode', season:1, episode:5 }
  const fresh = () => savedPage(project, outlineTarget, outline.text, 1, outline.operation)
  const readSnapshot = async body => snapshotOf(outline, emptyEpisodeBasis(project, 1, body.target.episode))
  let doc = emptyMap(project)
  doc = applyLegacyTransfer(doc, checkLegacyTransfer({
    doc, source:outline, quote:'原地图', target, heads:[],
  }))
  let writes = 0
  const flow = createLegacyTransferFlow({ getDoc:() => doc, setDoc:next => { doc = next; writes++ } })

  let outcome = await flow.start({ source:outline, quote:'替换内容', target, readSnapshot })
  assert.equal(outcome.kind, 'preview')
  assert.equal(flow.current.result.status, 'needs_choice')
  outcome = await flow.chooseMode({ mode:'replace', readSnapshot })
  assert.equal(outcome.kind, 'preview')
  assert.equal(flow.current.result.ok, true)
  assert.equal(flow.current.result.nextBody, '替换内容')

  doc = applyLegacyTransfer(doc, checkLegacyTransfer({
    doc, source:outline, quote:'后来手改', target, heads:[], mode:'replace',
  }))
  assert.equal(parseEpisodeBody(episodeEntryAt(doc, 1, 5).body).action, '后来手改')
  const handEdited = serializeMap(doc)
  outcome = await flow.adopt({ readSource:async () => fresh(), readSnapshot })
  assert.equal(outcome.kind, 'blocked')
  assert.match(outcome.message, /目标.*变化|重新预览/)
  assert.equal(flow.current, null)
  assert.equal(writes, 0)
  assert.equal(serializeMap(doc), handEdited)
  assert.equal(parseEpisodeBody(episodeEntryAt(doc, 1, 5).body).action, '后来手改')

  // 另一个条目变化不影响已展示目标的采用授权。
  let otherDoc = emptyMap(project)
  let otherWrites = 0
  const otherFlow = createLegacyTransferFlow({ getDoc:() => otherDoc, setDoc:next => { otherDoc = next; otherWrites++ } })
  outcome = await otherFlow.start({
    source:outline, quote:'替换内容', target:{ type:'premise', kind:'core' },
    readSnapshot:async () => { throw new Error('非分集不应读分集快照') },
  })
  assert.equal(outcome.kind, 'preview')
  otherDoc = applyLegacyTransfer(otherDoc, checkLegacyTransfer({
    doc:otherDoc, source:outline, quote:'无关条目内容', target:{ type:'premise', kind:'world' },
  }))
  outcome = await otherFlow.adopt({
    readSource:async () => fresh(),
    readSnapshot:async () => { throw new Error('非分集不应读分集快照') },
  })
  assert.equal(outcome.kind, 'adopted')
  assert.equal(otherWrites, 1)
  assert.equal(parseMap(serializeMap(otherDoc), project).entries.find(entry => entry.kind === 'core').body, '替换内容')
})

test('D2 采用以同一快照为界：旧两路独立读取的相反次序都不能写入草稿', async () => {
  const project = randomUUID()
  const quote = '第五集空位。'
  const outlineTarget = docTarget(project, 1, 'outline')
  const outlineText = quote + '\n补记：来源改版。'
  const outline = legacySource(savedPage(project, outlineTarget, outlineText, 1, 'outline-v1'), project, 1, 'outline')
  const target = { type:'episode', season:1, episode:5 }
  const setup = () => {
    let doc = emptyMap(project)
    let writes = 0
    const flow = createLegacyTransferFlow({ getDoc:() => doc, setDoc:next => { doc = next; writes++ } })
    return { flow, get doc(){ return doc }, get writes(){ return writes } }
  }

  // 预览时快照报告来源已换版，不生成可采用预览并返回刷新后的来源。
  {
    const state = setup()
    const outcome = await state.flow.start({
      source:outline, quote, target,
      readSnapshot:async () => ({
        source:savedPage(project, outlineTarget, outlineText + '\n又一版。', 2, 'outline-v2'),
        episode:emptyEpisodeBasis(project, 1, 5),
      }),
    })
    assert.equal(outcome.kind, 'source_changed')
    assert.equal(outcome.refreshed.revision, 2)
    assert.equal(state.flow.current, null)
    assert.equal(state.writes, 0)
  }

  // 旧链“来源先读到第 1 版、等待目录期间来源变第 2 版”：即使另一次来源读取仍报第 1 版，
  // 采用只认同一快照；快照已报第 2 版就刷新来源、拒绝写草稿。
  {
    const state = setup()
    let outcome = await state.flow.start({
      source:outline, quote, target,
      readSnapshot:async () => snapshotOf(outline, emptyEpisodeBasis(project, 1, 5)),
    })
    assert.equal(outcome.kind, 'preview')
    const gate = deferred()
    const adopting = state.flow.adopt({
      readSource:async () => savedPage(project, outlineTarget, outlineText, 1, 'outline-v1'),
      readSnapshot:() => gate.promise,
    })
    await flushTurns()
    gate.resolve({
      source:savedPage(project, outlineTarget, outlineText + '\n第二次改版。', 2, 'outline-v2'),
      episode:emptyEpisodeBasis(project, 1, 5),
    })
    outcome = await adopting
    assert.equal(outcome.kind, 'source_changed')
    assert.equal(outcome.refreshed.revision, 2)
    assert.equal(state.flow.current, null)
    assert.equal(state.writes, 0)
    assert.equal(serializeMap(state.doc), serializeMap(emptyMap(project)))
  }

  // 旧链“目录先返回空、等待来源期间新增第 5 集正式稿”：即使另一次来源读取仍报旧版、
  // 采用也只认同一快照；快照已报目标占用就阻断并保留原稿。
  {
    const state = setup()
    let outcome = await state.flow.start({
      source:outline, quote, target,
      readSnapshot:async () => snapshotOf(outline, emptyEpisodeBasis(project, 1, 5)),
    })
    assert.equal(outcome.kind, 'preview')
    outcome = await state.flow.adopt({
      readSource:async () => savedPage(project, outlineTarget, outlineText, 1, 'outline-v1'),
      readSnapshot:async () => snapshotOf(outline, occupiedEpisodeBasis(project, 1, 5, 'formal-ep5')),
    })
    assert.equal(outcome.kind, 'blocked')
    assert.match(outcome.message, /已有正式稿/)
    assert.equal(state.flow.current.result.status, 'occupied')
    assert.equal(state.writes, 0)
    assert.equal(serializeMap(state.doc), serializeMap(emptyMap(project)))
  }

  // 采用时快照缺失、标识不符或读取失败均拒绝，不改地图。
  {
    const state = setup()
    let outcome = await state.flow.start({
      source:outline, quote, target,
      readSnapshot:async () => snapshotOf(outline, emptyEpisodeBasis(project, 1, 5)),
    })
    assert.equal(outcome.kind, 'preview')
    for (const reply of [
      async () => ({ source:snapshotOf(outline, emptyEpisodeBasis(project, 1, 5)).source }),
      async () => ({
        source:savedPage(project, outlineTarget, outlineText, 1, 'outline-v1'),
        episode:{ ...emptyEpisodeBasis(project, 1, 5), revision:revisionFor(episodeTarget(project, 1, 6), 0) },
      }),
      async () => { throw new Error('模拟快照读取失败') },
    ]) {
      outcome = await state.flow.adopt({ readSnapshot:reply })
      assert.equal(outcome.kind, 'error')
      assert.match(outcome.message, /快照|标识|不完整|地图没有改动/)
      assert.equal(state.writes, 0)
      outcome = await state.flow.start({
        source:outline, quote, target,
        readSnapshot:async () => snapshotOf(outline, emptyEpisodeBasis(project, 1, 5)),
      })
      assert.equal(outcome.kind, 'preview')
    }
    assert.equal(serializeMap(state.doc), serializeMap(emptyMap(project)))
  }
})

test('D2 未保存转入携带保存依据：多次叠加、同来源变版、取消替换手改、保存清理重开与无关变动', async () => {
  const project = randomUUID()
  const otherProject = randomUUID()
  const outlineTarget = docTarget(project, 1, 'outline')
  const summaryTarget = docTarget(project, 1, 'summary')
  const mapTarget = { project, document:'map' }
  const ep5 = episodeTarget(project, 1, 5)
  const ep6 = episodeTarget(project, 1, 6)
  const ep7 = episodeTarget(project, 1, 7)
  const outlineText = '第一段：欠条。\n第二段：债主上门。\n第三段：账本。'
  const summaryText = '总结：票号 17。'
  const pages = new Map()
  const histories = new Map()
  const keyOf = target => JSON.stringify([
    target.project, target.season ?? null, target.episode ?? null, target.document ?? null,
  ])
  const pageOf = target => pages.get(keyOf(target)) ?? {
    status:'empty', text:'', revision:revisionFor(target, 0), receipt:null,
  }
  const publish = (target, text) => {
    const current = pageOf(target)
    const next = {
      status:'saved', text,
      revision:revisionFor(target, current.revision.number + 1),
      receipt:{ operation:randomUUID(), target },
    }
    pages.set(keyOf(target), next)
    histories.set(keyOf(target), [...(histories.get(keyOf(target)) ?? []), next.receipt.operation])
    return next
  }
  const saveMap = (draft, dependencies) => {
    for (const dep of dependencies ?? []) {
      if (dep.target.project !== project) return { ok:false, value:{ code:'different_entry' } }
      const page = pageOf(dep.target)
      if (page.revision.number !== dep.revision.number ||
          page.revision.project !== dep.revision.project ||
          page.revision.season !== dep.revision.season ||
          page.revision.entry !== dep.revision.entry)
        return { ok:false, value:{ code:'stale_inputs', message:'创作依据已有更新，保留候选。' } }
    }
    return { ok:true, value:publish(mapTarget, serializeMap(draft)) }
  }
  publish(outlineTarget, outlineText)
  publish(summaryTarget, summaryText)
  publish(episodeTarget(project, 1, 1), '已有第一集。')
  publish(episodeTarget(project, 1, 2), '已有第二集。')
  const outline = legacySource(pageOf(outlineTarget), project, 1, 'outline')
  const summary = legacySource(pageOf(summaryTarget), project, 1, 'summary')

  let doc = emptyMap(project)
  const confirmations = []
  let writes = 0
  const prepare = (draft = doc, base = []) => prepareDraftDependencies({
    base, doc:draft, confirmations,
  })
  const flow = createLegacyTransferFlow({
    getDoc:() => doc,
    setDoc:(next, dependencies, action) => {
      doc = next
      writes++
      if (action?.confirmation)
        rememberLegacyConfirmation(confirmations, action.confirmation, action.replaceEntry)
    },
  })
  const readSnapshot = async body => {
    const source = pageOf(docTarget(project, body.source.season, body.source.document))
    const episode = pageOf(episodeTarget(project, body.target.season, body.target.episode))
    return {
      source,
      episode:episode.status === 'saved'
        ? { occupied:true, revision:episode.revision, operation:episode.receipt.operation }
        : { occupied:false, revision:episode.revision, operation:null },
    }
  }
  const readSource = async ({ target }) => pageOf(target)

  // 第一次转入（大纲→前提）带来源修订与目标集空版依据；取消预览不改地图也不丢已有依据。
  let outcome = await flow.start({
    source:outline, quote:'第一段：欠条。', target:{ type:'premise', kind:'core' }, readSnapshot,
  })
  assert.equal(outcome.kind, 'preview')
  outcome = await flow.adopt({ readSource, readSnapshot })
  assert.equal(outcome.kind, 'adopted')
  const afterFirst = prepare().dependencies
  assert.deepEqual(afterFirst, [
    { target:outlineTarget, revision:revisionFor(outlineTarget, 1) },
  ])
  outcome = await flow.start({
    source:outline, quote:'第二段：债主上门。', target:{ type:'premise', kind:'world' }, readSnapshot,
  })
  assert.equal(outcome.kind, 'preview')
  flow.invalidate()
  assert.equal(serializeMap(doc).includes('第二段'), false)
  assert.deepEqual(prepare().dependencies, afterFirst)

  // 第二次转入（总结→另一前提）各自保留确认；相同依据不重复。
  outcome = await flow.start({
    source:summary, quote:'总结：票号 17。', target:{ type:'premise', kind:'world' }, readSnapshot,
  })
  assert.equal(outcome.kind, 'preview')
  outcome = await flow.adopt({ readSource, readSnapshot })
  assert.equal(outcome.kind, 'adopted')
  assert.deepEqual(prepare().dependencies, [
    { target:outlineTarget, revision:revisionFor(outlineTarget, 1) },
    { target:summaryTarget, revision:revisionFor(summaryTarget, 1) },
  ])

  // 已有其他依赖（如 AI 候选的总结依据）合并时不丢；相同来源同一版本只留一条。
  const aiDependency = { target:summaryTarget, revision:revisionFor(summaryTarget, 1), season_end:true }
  const mergedWithAi = prepare(doc, [aiDependency]).dependencies
  assert.equal(mergedWithAi.length, 2)
  assert.equal(mergedWithAi.find(dep => dep.target.document === 'summary').season_end, true)
  assert.ok(mergedWithAi.find(dep => dep.target.document === 'outline'))

  // 来源换版后显式保存被作品库锁内依据核对拒绝：保留草稿、磁盘地图与历史不变。
  const draftText = serializeMap(doc)
  const savedBefore = pageOf(mapTarget)
  const historyBefore = histories.get(keyOf(mapTarget)) ?? []
  publish(outlineTarget, outlineText + '\n补记：旧稿改版。')
  const rejected = saveMap(doc, prepare().dependencies)
  assert.equal(rejected.ok, false)
  assert.equal(rejected.value.code, 'stale_inputs')
  assert.deepEqual(pageOf(mapTarget), savedBefore)
  assert.deepEqual(histories.get(keyOf(mapTarget)) ?? [], historyBefore)
  assert.equal(serializeMap(doc), draftText)

  // 重新预览后采用时读到新版来源，拒绝写草稿并刷新；新转入保留新版本依据，
  // 旧的未保存转入仍守着第 1 版，保存再次被拒绝，直到显式确认沿用新版。
  outcome = await flow.start({
    source:outline, quote:'第一段：欠条。', target:{ type:'premise', kind:'characters' }, readSnapshot,
  })
  assert.equal(outcome.kind, 'preview')
  outcome = await flow.adopt({ readSource, readSnapshot })
  assert.equal(outcome.kind, 'source_changed')
  assert.equal(outcome.refreshed.revision, 2)
  const outlineV2 = outcome.refreshed
  outcome = await flow.start({
    source:outlineV2, quote:'补记：旧稿改版。', target:{ type:'premise', kind:'conflict' }, readSnapshot,
  })
  assert.equal(outcome.kind, 'preview')
  outcome = await flow.adopt({ readSource, readSnapshot })
  assert.equal(outcome.kind, 'adopted')
  const afterNewTransfer = prepare()
  assert.deepEqual(afterNewTransfer.dependencies
    .filter(dep => dep.target.document === 'outline').map(dep => dep.revision.number).sort(), [1, 2])
  assert.equal(afterNewTransfer.legacyCount, 3)
  const stillStale = saveMap(doc, afterNewTransfer.dependencies)
  assert.equal(stillStale.ok, false)
  assert.equal(stillStale.value.code, 'stale_inputs')

  outcome = await flow.start({
    source:outlineV2, quote:'第一段：欠条。', target:{ type:'premise', kind:'core' }, readSnapshot,
  })
  assert.equal(outcome.kind, 'preview')
  assert.equal(flow.current.result.status, 'duplicate')
  assert.equal(flow.current.result.canReconfirm, true)
  outcome = await flow.reconfirm({ readSource, readSnapshot })
  assert.equal(outcome.kind, 'confirmed')
  const reconciled = prepare()
  assert.deepEqual(reconciled.dependencies
    .filter(dep => dep.target.document === 'outline').map(dep => dep.revision.number), [2])
  const saved = saveMap(doc, reconciled.dependencies)
  assert.equal(saved.ok, true)
  assert.equal(saved.value.revision.number, 1)

  // 保存成功后编辑器重渲染，保存依据清理；之后来源再变也能继续编辑保存，重开没有遗留依据。
  confirmations.length = 0
  publish(outlineTarget, outlineText + '\n补记：旧稿再次改版。')
  const reopenedDoc = parseMap(serializeMap(doc), project)
  const edited = {
    ...reopenedDoc,
    entries:reopenedDoc.entries.map(entry => entry.kind === 'core' ? { ...entry, body:'作者后来手改。' } : entry),
  }
  assert.equal(saveMap(edited, []).ok, true)

  // 替换保留条目原有依赖；追加同样不丢条目依赖。
  const withDependency = setField(emptyMap(project), 'core', '原内容', {
    dependencies:[{ target:summaryTarget, revision:revisionFor(summaryTarget, 1) }],
  })
  const replaced = applyLegacyTransfer(withDependency, checkLegacyTransfer({
    doc:withDependency, source:outlineV2, quote:'补记：旧稿改版。',
    target:{ type:'premise', kind:'core' }, mode:'replace',
  }))
  assert.equal(parseMap(serializeMap(replaced), project).entries.find(entry => entry.kind === 'core').body, '补记：旧稿改版。')
  assert.deepEqual(parseMap(serializeMap(replaced), project).entries.find(entry => entry.kind === 'core').dependencies,
    [{ target:summaryTarget, revision:revisionFor(summaryTarget, 1) }])
  const appended = applyLegacyTransfer(replaced, checkLegacyTransfer({
    doc:replaced, source:outlineV2, quote:'第三段：账本。',
    target:{ type:'premise', kind:'core' }, mode:'append',
  }))
  assert.deepEqual(parseMap(serializeMap(appended), project).entries.find(entry => entry.kind === 'core').dependencies,
    [{ target:summaryTarget, revision:revisionFor(summaryTarget, 1) }])

  // 目标集空版依据：转入第 6 集后，同季无关第 7 集或另一部作品同号集出现正式稿不误拦；
  // 目标第 6 集出现正式稿则保存拒绝，草稿保留，磁盘正文与地图不变。
  const outlineV3 = legacySource(pageOf(outlineTarget), project, 1, 'outline')
  doc = emptyMap(project)
  confirmations.length = 0
  outcome = await flow.start({
    source:outlineV3, quote:'补记：旧稿再次改版。', target:{ type:'episode', season:1, episode:6 }, readSnapshot,
  })
  assert.equal(outcome.kind, 'preview')
  outcome = await flow.adopt({ readSource, readSnapshot })
  assert.equal(outcome.kind, 'adopted')
  const episodeDraft = prepare()
  assert.deepEqual(episodeDraft.dependencies, [
    { target:outlineTarget, revision:revisionFor(outlineTarget, 3) },
    { target:ep6, revision:revisionFor(ep6, 0) },
  ])
  publish(ep7, '无关第 7 集正文。')
  publish(episodeTarget(otherProject, 1, 6), '另一部作品同号集。')
  const unrelated = saveMap(doc, episodeDraft.dependencies)
  assert.equal(unrelated.ok, true)
  const beforeConflict = pageOf(mapTarget)
  publish(ep6, '第 6 集被另一页写成了正式稿。')
  const draftWithHandEdit = setField(doc, 'world', '草稿仍保留。')
  const conflict = saveMap(draftWithHandEdit, prepare(draftWithHandEdit).dependencies)
  assert.equal(conflict.ok, false)
  assert.equal(conflict.value.code, 'stale_inputs')
  assert.deepEqual(pageOf(mapTarget), beforeConflict)
  assert.equal(pageOf(ep6).text, '第 6 集被另一页写成了正式稿。')
  assert.ok(serializeMap(draftWithHandEdit).includes('补记：旧稿再次改版。'), '草稿文字仍可保留在编辑器')
  assert.ok(serializeMap(draftWithHandEdit).includes('草稿仍保留。'))

  // 冲突后从当前草稿移除转失败的集纲，其他手改与仍在正文里的旧稿依据保留，直接可保存。
  const withoutEpisode = {
    ...draftWithHandEdit,
    entries:draftWithHandEdit.entries.filter(entry => !(entry.kind === 'episode' && entry.position?.episode === 6)),
  }
  const recovered = prepare(withoutEpisode)
  assert.equal(recovered.legacyCount, 0)
  assert.deepEqual(recovered.dependencies, [])
  const retried = saveMap(withoutEpisode, recovered.dependencies)
  assert.equal(retried.ok, true)
  assert.ok(serializeMap(withoutEpisode).includes('草稿仍保留。'))
})

test('D2 未保存转入逐笔保留依据：另一次转入或不同目标不能替前一笔确认', async () => {
  const project = randomUUID()
  const outlineTarget = docTarget(project, 1, 'outline')
  const first = '甲段落旧事实'
  const second = '乙段落新事实'
  const third = '丙段落仍保留'
  const v1Text = [first, third].join('\n')
  const v2Text = [second, third].join('\n')
  const v1Page = savedPage(project, outlineTarget, v1Text, 1, 'outline-v1')
  const v2Page = savedPage(project, outlineTarget, v2Text, 2, 'outline-v2')
  const v1 = legacySource(v1Page, project, 1, 'outline')
  const v2 = legacySource(v2Page, project, 1, 'outline')
  const pages = new Map([[targetKey(outlineTarget), v1Page]])
  let current = v1Page
  const readSource = async () => current
  const state = trackedFlow(project)

  let outcome = await state.flow.start({
    source:v1, quote:first, target:{ type:'premise', kind:'core' }, readSource,
  })
  assert.equal(outcome.kind, 'preview')
  outcome = await state.flow.adopt({ readSource })
  assert.equal(outcome.kind, 'adopted')
  assert.equal(state.pending.length, 1)

  current = v2Page
  pages.set(targetKey(outlineTarget), v2Page)
  outcome = await state.flow.start({
    source:v2, quote:second, target:{ type:'premise', kind:'world' }, readSource,
  })
  assert.equal(outcome.kind, 'preview')
  outcome = await state.flow.adopt({ readSource })
  assert.equal(outcome.kind, 'adopted')
  assert.equal(state.pending.length, 2, '两次转入各自保留一笔确认')
  assert.equal(parseMap(serializeMap(state.doc), project).entries.find(entry => entry.kind === 'core').source.revision, 1)
  assert.equal(parseMap(serializeMap(state.doc), project).entries.find(entry => entry.kind === 'world').source.revision, 2)

  const prepared = preparedFor(state)
  const outlineRevisions = prepared.dependencies
    .filter(dep => dep.target.document === 'outline').map(dep => dep.revision.number).sort()
  assert.deepEqual(outlineRevisions, [1, 2], '不同版本的来源确认都要带到保存依据')
  assert.equal(dependencyStatus(pages, prepared.dependencies), 'stale_inputs',
    '第一笔仍是旧版时不能只凭第二笔的新版依据保存')

  outcome = await state.flow.start({
    source:v2, quote:second, target:{ type:'premise', kind:'core' }, readSource,
  })
  assert.equal(outcome.kind, 'preview')
  outcome = await state.flow.chooseMode({ mode:'replace', readSource })
  assert.equal(outcome.kind, 'preview')
  outcome = await state.flow.adopt({ readSource })
  assert.equal(outcome.kind, 'adopted')
  const afterReplace = preparedFor(state)
  const afterRevisions = afterReplace.dependencies
    .filter(dep => dep.target.document === 'outline').map(dep => dep.revision.number).sort()
  assert.deepEqual(afterRevisions, [2], '显式替换掉旧内容后只留新版本依据')
  assert.equal(afterReplace.legacyCount, 2, '核心和世界两笔新确认仍在')
  assert.equal(dependencyStatus(pages, afterReplace.dependencies), null)
  assert.equal(parseMap(serializeMap(state.doc), project).entries.find(entry => entry.kind === 'world').body, second)
})

test('D2 保留旧段落时重新预览同段可显式确认当前版本，不重复正文', async () => {
  const project = randomUUID()
  const outlineTarget = docTarget(project, 1, 'outline')
  const first = '甲段落旧事实'
  const appendedText = [first, '新增别段'].join('\n')
  const v1Page = savedPage(project, outlineTarget, first, 1, 'outline-v1')
  const v2Page = savedPage(project, outlineTarget, appendedText, 2, 'outline-v2')
  const v1 = legacySource(v1Page, project, 1, 'outline')
  const v2 = legacySource(v2Page, project, 1, 'outline')
  const pages = new Map([[targetKey(outlineTarget), v2Page]])
  let current = v1Page
  const readSource = async () => current
  const state = trackedFlow(project)

  let outcome = await state.flow.start({
    source:v1, quote:first, target:{ type:'premise', kind:'core' }, readSource,
  })
  assert.equal(outcome.kind, 'preview')
  outcome = await state.flow.adopt({ readSource })
  assert.equal(outcome.kind, 'adopted')
  current = v2Page

  outcome = await state.flow.start({
    source:v2, quote:first, target:{ type:'premise', kind:'core' }, readSource,
  })
  assert.equal(outcome.kind, 'preview')
  assert.equal(state.flow.current.result.status, 'duplicate')
  assert.equal(state.flow.current.result.canReconfirm, true)
  const entryId = state.flow.current.result.target.entry.id
  assert.ok(findLegacyConfirmation(state.pending, entryId, v2, first))
  outcome = await state.flow.reconfirm({ readSource })
  assert.equal(outcome.kind, 'confirmed')
  assert.equal(outcome.confirmation.revision.number, 2)
  const entry = parseMap(serializeMap(state.doc), project).entries.find(item => item.kind === 'core')
  assert.equal(entry.body, first, '确认新版本不重复写入正文')
  assert.equal(entry.source.revision, 2)
  assert.equal(state.pending.length, 1)
  assert.equal(findLegacyConfirmation(state.pending, entryId, v2, first).revision.number, 2)
  const prepared = preparedFor(state)
  assert.deepEqual(prepared.dependencies.filter(dep => dep.target.document === 'outline')
    .map(dep => dep.revision.number), [2])
  assert.equal(dependencyStatus(pages, prepared.dependencies), null)
})

test('D2 覆盖或移除旧来源后只保留仍在正文里的确认，其他条目保护不丢', async () => {
  const project = randomUUID()
  const outlineTarget = docTarget(project, 1, 'outline')
  const summaryTarget = docTarget(project, 1, 'summary')
  const first = '甲段落旧事实'
  const third = '丙段落仍保留'
  const v1Text = [first, third].join('\n')
  const v2Text = ['乙段落新事实', '丁段落替代'].join('\n')
  const summaryText = '总结完全替换核心'
  const v1Page = savedPage(project, outlineTarget, v1Text, 1, 'outline-v1')
  const v2Page = savedPage(project, outlineTarget, v2Text, 2, 'outline-v2')
  const summaryPage = savedPage(project, summaryTarget, summaryText, 1, 'summary-v1')
  const v1 = legacySource(v1Page, project, 1, 'outline')
  const summary = legacySource(summaryPage, project, 1, 'summary')
  const pages = new Map([[targetKey(outlineTarget), v2Page], [targetKey(summaryTarget), summaryPage]])
  let current = v1Page
  const readSource = async () => current
  const state = trackedFlow(project)

  let outcome = await state.flow.start({
    source:v1, quote:first, target:{ type:'premise', kind:'core' }, readSource,
  })
  outcome = await state.flow.adopt({ readSource })
  assert.equal(outcome.kind, 'adopted')
  outcome = await state.flow.start({
    source:v1, quote:third, target:{ type:'premise', kind:'world' }, readSource,
  })
  outcome = await state.flow.adopt({ readSource })
  assert.equal(outcome.kind, 'adopted')
  assert.equal(state.pending.length, 2)

  current = summaryPage
  outcome = await state.flow.start({
    source:summary, quote:summaryText, target:{ type:'premise', kind:'core' }, readSource,
  })
  outcome = await state.flow.chooseMode({ mode:'replace', readSource })
  outcome = await state.flow.adopt({ readSource })
  assert.equal(outcome.kind, 'adopted')
  const core = parseMap(serializeMap(state.doc), project).entries.find(entry => entry.kind === 'core')
  assert.equal(core.body, summaryText)
  assert.equal(core.source.document, 'summary')
  const before = preparedFor(state)
  assert.ok(before.dependencies.some(dep => dep.target.document === 'outline' && dep.revision.number === 1),
    '另一个仍含丙段的条目继续保留旧来源保护')
  assert.ok(before.dependencies.some(dep => dep.target.document === 'summary' && dep.revision.number === 1))
  assert.equal(dependencyStatus(pages, before.dependencies), 'stale_inputs',
    '仍被正文引用的旧来源换版后不能绕过')
  assert.equal(before.legacyCount, 2)

  state.doc = setField(state.doc, 'world', '作者另写。')
  const after = preparedFor(state)
  assert.equal(after.legacyCount, 1, '被移除的旧来源确认消失')
  assert.deepEqual(after.dependencies.map(dep => dep.target.document), ['summary'])
  assert.equal(dependencyStatus(pages, after.dependencies), null)
  assert.equal(parseMap(serializeMap(state.doc), project).entries.find(entry => entry.kind === 'core').body, summaryText)
  assert.equal(parseMap(serializeMap(state.doc), project).entries.find(entry => entry.kind === 'world').body, '作者另写。')
})

test('D2 目标集新增正式稿后移除该笔转入即可保存其他手改', async () => {
  const project = randomUUID()
  const outlineTarget = docTarget(project, 1, 'outline')
  const text = '第五集空位。'
  const outlinePage = savedPage(project, outlineTarget, text, 1, 'outline-v1')
  const outline = legacySource(outlinePage, project, 1, 'outline')
  const formal = savedPage(project, episodeTarget(project, 1, 6), '第 6 集正式稿。', 1, 'formal-ep6')
  const pages = new Map([[targetKey(outlineTarget), outlinePage], [targetKey(episodeTarget(project, 1, 6)), formal]])
  const readSnapshot = async () => snapshotOf(outline, emptyEpisodeBasis(project, 1, 6))
  const state = trackedFlow(project)

  let outcome = await state.flow.start({
    source:outline, quote:text, target:{ type:'episode', season:1, episode:6 }, readSnapshot,
  })
  assert.equal(outcome.kind, 'preview')
  outcome = await state.flow.adopt({ readSnapshot })
  assert.equal(outcome.kind, 'adopted')
  assert.equal(state.pending.length, 1)
  const before = preparedFor(state)
  assert.ok(before.dependencies.some(dep => dep.target.episode === 6))
  assert.equal(dependencyStatus(pages, before.dependencies), 'stale_inputs')

  state.doc = setField(state.doc, 'core', '其他手改保留。')
  state.doc = { ...state.doc, entries:state.doc.entries.filter(entry => !(entry.kind === 'episode' && entry.position?.episode === 6)) }
  const after = preparedFor(state)
  assert.equal(after.legacyCount, 0)
  assert.deepEqual(after.dependencies, [])
  assert.equal(dependencyStatus(pages, after.dependencies), null)
  assert.equal(parseMap(serializeMap(state.doc), project).entries.find(entry => entry.kind === 'core').body, '其他手改保留。')
})

test('D2 编辑器按当前草稿重算依据：保留非旧稿依赖，选择已保存版本时清掉旧稿确认', async () => {
  const project = randomUUID()
  const outlineTarget = docTarget(project, 1, 'outline')
  const summaryTarget = docTarget(project, 1, 'summary')
  const text = '甲段落旧事实'
  const v1Page = savedPage(project, outlineTarget, text, 1, 'outline-v1')
  const v1 = legacySource(v1Page, project, 1, 'outline')
  const readSource = async () => v1Page
  const state = trackedFlow(project)
  let outcome = await state.flow.start({
    source:v1, quote:text, target:{ type:'premise', kind:'core' }, readSource,
  })
  assert.equal(outcome.kind, 'preview')
  outcome = await state.flow.adopt({ readSource })
  assert.equal(outcome.kind, 'adopted')
  const baseDependency = {
    target:summaryTarget, revision:revisionFor(summaryTarget, 1), season_end:true,
  }
  const mine = prepareDraftDependencies({
    base:[baseDependency], doc:state.doc, confirmations:state.pending,
  })
  assert.equal(mine.legacyCount, 1)
  assert.deepEqual(mine.dependencies.find(dep => dep.target.document === 'summary'), baseDependency)
  assert.ok(mine.dependencies.some(dep => dep.target.document === 'outline' && dep.revision.number === 1))
  const savedChoice = prepareDraftDependencies({
    base:[], doc:emptyMap(project), confirmations:state.pending,
  })
  assert.equal(savedChoice.legacyCount, 0)
  assert.deepEqual(savedChoice.dependencies, [])
  assert.equal(state.pending.length, 0, '选择已保存版本时旧稿确认随草稿一起清掉')
})
