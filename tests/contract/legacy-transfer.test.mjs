import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { emptyMap, serializeMap, parseMap } from '../../apps/desktop/ui/board/story-map-core.mjs'
import {
  legacySource, pickLegacyQuote, sourceUnchanged, checkLegacyTransfer,
  applyLegacyTransfer, createLegacyTransferFlow, legacyRecords, LEGACY_DOCUMENTS,
} from '../../apps/desktop/ui/board/legacy-core.mjs'
import { stageEntries, parseStageBody } from '../../apps/desktop/ui/board/structure-core.mjs'
import { arcEntries, parseArcBody } from '../../apps/desktop/ui/board/arc-core.mjs'
import { episodeEntryAt, parseEpisodeBody } from '../../apps/desktop/ui/board/episode-plan-core.mjs'

const page = (text, number = 1, operation = randomUUID()) => ({
  status:'saved', text, revision:{ number }, receipt:{ operation },
})
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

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
  const outline = legacySource(page('第一季旧纲：第 1 集已有正式稿。\n第 5 集空位。', 1, 'outline-v1'), project, 1, 'outline')
  let doc = emptyMap(project)
  let writes = 0
  const flow = createLegacyTransferFlow({ getDoc:() => doc, setDoc:next => { doc = next; writes++ } })
  const episode = (episodeNumber, quote = '第一季旧纲：第 1 集已有正式稿。') => ({
    source:outline, quote, target:{ type:'episode', season:1, episode:episodeNumber },
  })
  const fresh = () => page(outline.text, 1, 'outline-v1')
  let failHeads = true
  const readHeads = async () => {
    if (failHeads) throw new Error('模拟目录权限被拒绝')
    return []
  }

  // 预览阶段读取失败，不能当成空目录，更不能产生可采用预览。
  let outcome = await flow.start({ ...episode(1), readHeads })
  assert.equal(outcome.kind, 'error')
  assert.match(outcome.message, /分集目录/)
  assert.match(outcome.message, /模拟目录权限被拒绝/)
  assert.match(outcome.message, /地图没有改动/)
  assert.equal(flow.current, null)
  assert.equal(writes, 0)
  assert.equal(serializeMap(doc), serializeMap(emptyMap(project)))

  // 合法空目录可预览；预览成功后目录读取失败必须使可采用状态失效且不改地图。
  failHeads = false
  outcome = await flow.start({ ...episode(1), readHeads })
  assert.equal(outcome.kind, 'preview')
  assert.equal(flow.current.result.status, 'ready')
  const beforeAdopt = serializeMap(doc)
  failHeads = true
  outcome = await flow.adopt({ readSource: async () => fresh(), readHeads })
  assert.equal(outcome.kind, 'error')
  assert.match(outcome.message, /分集目录/)
  assert.equal(flow.current, null)
  assert.equal(writes, 0)
  assert.equal(serializeMap(doc), beforeAdopt)

  // 恢复后重新核实；目标在预览后新增正文，旧预览失效并保留原稿。
  failHeads = false
  let heads = []
  const liveHeads = async () => heads
  outcome = await flow.start({ ...episode(1), readHeads: liveHeads })
  assert.equal(outcome.kind, 'preview')
  heads = [{ target:{ project, season:1, episode:1 }, operation:'formal-ep1' }]
  outcome = await flow.adopt({ readSource: async () => fresh(), readHeads: liveHeads })
  assert.equal(outcome.kind, 'blocked')
  assert.match(outcome.message, /已有正式稿/)
  assert.equal(flow.current.result.status, 'occupied')
  assert.equal(flow.current.result.ok, false)
  assert.equal(writes, 0)
  assert.equal(serializeMap(doc), beforeAdopt)

  // 解析/部分结果不是空目录。
  outcome = await flow.start({ ...episode(2), readHeads: async () => [
    { target:{ project, season:1, episode:3 }, operation:'ok-head' },
    { target:{ project, season:1, episode:2 } },
  ] })
  assert.equal(outcome.kind, 'error')
  assert.match(outcome.message, /分集目录/)
  assert.equal(flow.current, null)
  assert.equal(writes, 0)

  // 来源换版与来源读取失败都不采用、不改地图。
  heads = []
  outcome = await flow.start({ ...episode(5, '第 5 集空位。'), readHeads: liveHeads })
  assert.equal(outcome.kind, 'preview')
  outcome = await flow.adopt({
    readSource: async () => page(outline.text + '\n补记：来源改版。', 2, 'outline-v2'),
    readHeads: liveHeads,
  })
  assert.equal(outcome.kind, 'source_changed')
  assert.equal(outcome.refreshed.revision, 2)
  assert.equal(flow.current, null)
  assert.equal(writes, 0)
  assert.equal(serializeMap(doc), beforeAdopt)

  outcome = await flow.start({ ...episode(5, '第 5 集空位。'), readHeads: liveHeads })
  assert.equal(outcome.kind, 'preview')
  outcome = await flow.adopt({
    readSource: async () => { throw new Error('模拟读旧稿失败') },
    readHeads: liveHeads,
  })
  assert.equal(outcome.kind, 'error')
  assert.match(outcome.message, /地图没有改动/)
  assert.equal(flow.current, null)
  assert.equal(writes, 0)
  assert.equal(serializeMap(doc), beforeAdopt)

  // 改选/预览请求迟到：已失效的旧响应不得复活预览。
  const late = deferred()
  const latePreview = flow.start({ ...episode(6), readHeads: () => late.promise })
  flow.invalidate()
  late.resolve([])
  outcome = await latePreview
  assert.equal(outcome.kind, 'stale')
  assert.equal(flow.current, null)
  assert.equal(writes, 0)

  const older = deferred()
  const oldRequest = flow.start({ ...episode(6), readHeads: () => older.promise })
  const newerRequest = flow.start({ ...episode(7), readHeads: async () => [] })
  outcome = await newerRequest
  assert.equal(outcome.kind, 'preview')
  const current = flow.current
  assert.equal(current.target.episode, 7)
  older.resolve([{ target:{ project, season:1, episode:6 }, operation:'occupied-6' }])
  outcome = await oldRequest
  assert.equal(outcome.kind, 'stale')
  assert.equal(flow.current, current)
  assert.equal(flow.current.target.episode, 7)

  // 采用请求迟到：改选后旧采用不得写入地图。
  const sourceGate = deferred()
  const adopting = flow.adopt({ readSource: () => sourceGate.promise, readHeads: liveHeads })
  flow.invalidate()
  sourceGate.resolve(fresh())
  outcome = await adopting
  assert.equal(outcome.kind, 'stale')
  assert.equal(flow.current, null)
  assert.equal(writes, 0)
  assert.equal(serializeMap(doc), beforeAdopt)
})

test('D2 有效空目录可采用到草稿，非分集不依赖目录；改选失败使可采用状态失效', async () => {
  const project = randomUUID()
  const outline = legacySource(page('第一季旧纲：第 1 集已有正式稿。\n第 5 集空位。', 1, 'outline-v1'), project, 1, 'outline')
  let doc = emptyMap(project)
  let writes = 0
  const flow = createLegacyTransferFlow({ getDoc:() => doc, setDoc:next => { doc = next; writes++ } })
  const fresh = () => page(outline.text, 1, 'outline-v1')
  let headCalls = 0
  const forbiddenHeads = async () => { headCalls++; throw new Error('非分集不应读目录') }

  // 有效空目录：采用只进地图草稿，不落新正文版本，后续显式保存由调用方负责。
  let outcome = await flow.start({
    source:outline, quote:'第 5 集空位。', target:{ type:'episode', season:1, episode:5 },
    readHeads: async () => [],
  })
  assert.equal(outcome.kind, 'preview')
  outcome = await flow.adopt({ readSource: async () => fresh(), readHeads: async () => [] })
  assert.equal(outcome.kind, 'adopted')
  assert.equal(writes, 1)
  assert.equal(flow.current, null)
  assert.equal(parseEpisodeBody(episodeEntryAt(doc, 1, 5).body).action, '第 5 集空位。')
  assert.equal(episodeEntryAt(doc, 1, 5).source.kind, 'legacy')

  // 非分集转入不读分集目录，目录不可用也不阻断。
  headCalls = 0
  outcome = await flow.start({
    source:outline, quote:'第一季旧纲：第 1 集已有正式稿。',
    target:{ type:'premise', kind:'core' }, readHeads: forbiddenHeads,
  })
  assert.equal(outcome.kind, 'preview')
  assert.equal(headCalls, 0)
  outcome = await flow.adopt({ readSource: async () => fresh(), readHeads: forbiddenHeads })
  assert.equal(outcome.kind, 'adopted')
  assert.equal(headCalls, 0)
  assert.equal(writes, 2)
  assert.equal(parseMap(serializeMap(doc), project).entries.find(entry => entry.kind === 'core').body,
    '第一季旧纲：第 1 集已有正式稿。')

  // 集纲已有草稿时选择追加：目录读取失败清掉可采用预览，地图保持原样。
  outcome = await flow.start({
    source:outline, quote:'第一季旧纲：第 1 集已有正式稿。',
    target:{ type:'episode', season:1, episode:5 },
    readHeads: async () => [],
  })
  assert.equal(outcome.kind, 'preview')
  assert.equal(flow.current.result.status, 'needs_choice')
  const beforeChoice = serializeMap(doc)
  outcome = await flow.chooseMode({
    mode:'append', readHeads: async () => { throw new Error('模拟目录突然不可读') },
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
    readHeads: async () => [],
  })
  assert.equal(outcome.kind, 'preview')
  const modeGate = deferred()
  const firstMode = flow.chooseMode({ mode:'append', readHeads: () => modeGate.promise })
  const secondMode = flow.chooseMode({ mode:'replace', readHeads: async () => [] })
  outcome = await secondMode
  assert.equal(outcome.kind, 'preview')
  assert.equal(flow.current.mode, 'replace')
  modeGate.resolve([])
  outcome = await firstMode
  assert.equal(outcome.kind, 'stale')
  assert.equal(flow.current.mode, 'replace')
  assert.equal(writes, 2)
})