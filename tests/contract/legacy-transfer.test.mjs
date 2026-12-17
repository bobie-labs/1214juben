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

function createLegacyHarness({ project, outlineText, outlineRevision = 1, shared, isActive, episodes }) {
  const state = shared ?? { doc:emptyMap(project), writes:0 }
  const host = new FakeNode('div')
  host.isConnected = true
  const calls = []
  state.episodes ??= episodes ?? (async () => [])
  const outline = { document:'outline', text:outlineText, revision:outlineRevision, operation:'outline-v' + outlineRevision }
  const previousFetch = globalThis.fetch
  const savedPage = () => ({
    status:'saved', text:outline.text, revision:{ number:outline.revision }, receipt:{ operation:outline.operation },
  })
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body)
    calls.push(body)
    if (body.action === 'read') {
      return { ok:true, json:async() => body.target?.document === 'outline'
        ? savedPage()
        : { status:'empty', text:'', revision:{ number:0 } } }
    }
    if (body.action === 'episodes') {
      try {
        const heads = await state.episodes(body)
        return { ok:true, json:async() => heads }
      } catch (error) {
        return { ok:false, status:409, json:async() => ({ code:'storage', message:error.message }) }
      }
    }
    if (body.action === 'lookup') return { ok:true, json:async() => savedPage() }
    throw new Error('unexpected shelf action: ' + body.action)
  }
  return {
    host, state, calls,
    open: async () => {
      const legacyView = await loadLegacyView()
      await legacyView({
        host, book:{ project:{ id:project } }, season:1,
        getDoc: () => state.doc,
        setDoc: next => { state.doc = next; state.writes++ },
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

test('D2 旧作界面事件：改选或清空选区使在途预览失效，同一选区不误取消有效预览', async () => {
  const project = randomUUID()
  const first = '甲段：第 1 集交出欠条。'
  const second = '乙段：第 3 集债主上门。'
  const outlineText = [first, second].join('\n')
  let gate = deferred()
  const harness = createLegacyHarness({ project, outlineText, episodes: () => gate.promise })
  try {
    const host = await harness.open()
    chooseEpisodeTarget(host, 1)
    const previewArea = host.querySelector('[data-legacy-preview-area]')

    selectFakeText(host, outlineText, first)
    clickFake(host.querySelector('[data-legacy-preview]'))
    await flushTurns()
    selectFakeText(host, outlineText, second)
    gate.resolve([])
    await flushTurns()
    assert.equal(previewArea.innerHTML, '', '改选到乙段后，甲的迟到结果不能生成预览卡')

    gate = deferred()
    harness.state.episodes = () => gate.promise
    selectFakeText(host, outlineText, first)
    clickFake(host.querySelector('[data-legacy-preview]'))
    await flushTurns()
    const textArea = host.querySelector('[data-legacy-text]')
    textArea.selectionStart = 0
    textArea.selectionEnd = 0
    textArea.dispatchEvent(new FakeEvent('select'))
    gate.resolve([])
    await flushTurns()
    assert.equal(previewArea.innerHTML, '', '清空选区后，旧请求不能生成预览卡')

    harness.state.episodes = async () => []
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
    harness.state.episodes = () => staleGate.promise
    clickFake(host.querySelector('[data-legacy-preview]'))
    await flushTurns()
    harness.state.episodes = async () => []
    clickFake(host.querySelector('[data-legacy-preview]'))
    await flushTurns()
    staleGate.resolve([])
    await flushTurns()
    assert.ok(previewArea.querySelector('.legacy-preview-card'), '重复预览的新结果应保留')
    const duplicateShown = previewArea.innerHTML
    host.querySelector('[data-legacy-text]').dispatchEvent(new FakeEvent('select'))
    await flushTurns()
    assert.equal(previewArea.innerHTML, duplicateShown, '旧预览迟到不能清掉新预览的选区绑定')
  } finally { harness.restore() }
})

test('D2 旧作界面采用：卸载、切出或取消不写地图，重新进入正常采用只写一次', async () => {
  const project = randomUUID()
  const quote = '第五集空位：旧稿里的行动。'
  const outlineText = '前言。\n' + quote
  const shared = { doc:emptyMap(project), writes:0 }

  const openPreview = async (harness, gate) => {
    const host = await harness.open()
    chooseEpisodeTarget(host, 5)
    selectFakeText(host, outlineText, quote)
    clickFake(host.querySelector('[data-legacy-preview]'))
    await flushTurns()
    assert.ok(host.querySelector('.legacy-preview-card'), '应先生成有效预览')
    harness.state.episodes = () => gate.promise
    clickFake(adoptButton(host))
    for (let index = 0; index < 20 && harness.calls.filter(call => call.action === 'episodes').length < 2; index++)
      await flushTurns()
    assert.equal(harness.calls.filter(call => call.action === 'episodes').length, 2, '采用已开始读取目录')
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
    shared.episodes = async () => []
    const enteredGate = deferred()
    entered = createLegacyHarness({ project, outlineText, shared, isActive: () => mount === 2 })
    const host = await openPreview(entered, enteredGate)
    gate.resolve([])
    await flushTurns()
    assert.equal(shared.writes, 0, '旧视图迟到不能写入新视图共享的草稿')
    assert.equal(serializeMap(shared.doc), serializeMap(emptyMap(project)))
    enteredGate.resolve([])
    await flushTurns()
    assert.equal(shared.writes, 1, '重新进入后正常采用只写一次')
    assert.match(host.querySelector('[data-legacy-status]').textContent, /已采用到地图草稿/)
    assert.equal(parseEpisodeBody(episodeEntryAt(shared.doc, 1, 5).body).action, quote)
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
    gate.resolve([])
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
    gate.resolve([])
    await flushTurns()
    assert.equal(cancelled.state.writes, 0)
    assert.equal(serializeMap(cancelled.state.doc), serializeMap(emptyMap(project)))
  } finally { cancelled.restore() }
})

test('D2 采用授权绑定已展示的目标内容：目标手改要求重新预览，无关条目变动不误伤', async () => {
  const project = randomUUID()
  const outline = legacySource(page('原地图\n替换内容\n后来手改\n无关条目内容'), project, 1, 'outline')
  const target = { type:'episode', season:1, episode:5 }
  const fresh = () => page(outline.text, 1, outline.operation)
  let doc = emptyMap(project)
  doc = applyLegacyTransfer(doc, checkLegacyTransfer({
    doc, source:outline, quote:'原地图', target, heads:[],
  }))
  let writes = 0
  const flow = createLegacyTransferFlow({ getDoc:() => doc, setDoc:next => { doc = next; writes++ } })

  let outcome = await flow.start({ source:outline, quote:'替换内容', target, readHeads:async () => [] })
  assert.equal(outcome.kind, 'preview')
  assert.equal(flow.current.result.status, 'needs_choice')
  outcome = await flow.chooseMode({ mode:'replace', readHeads:async () => [] })
  assert.equal(outcome.kind, 'preview')
  assert.equal(flow.current.result.ok, true)
  assert.equal(flow.current.result.nextBody, '替换内容')

  doc = applyLegacyTransfer(doc, checkLegacyTransfer({
    doc, source:outline, quote:'后来手改', target, heads:[], mode:'replace',
  }))
  assert.equal(parseEpisodeBody(episodeEntryAt(doc, 1, 5).body).action, '后来手改')
  const handEdited = serializeMap(doc)
  outcome = await flow.adopt({ readSource:async () => fresh(), readHeads:async () => [] })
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
    readHeads:async () => [],
  })
  assert.equal(outcome.kind, 'preview')
  otherDoc = applyLegacyTransfer(otherDoc, checkLegacyTransfer({
    doc:otherDoc, source:outline, quote:'无关条目内容', target:{ type:'premise', kind:'world' },
  }))
  outcome = await otherFlow.adopt({ readSource:async () => fresh(), readHeads:async () => { throw new Error('非分集不应读目录') } })
  assert.equal(outcome.kind, 'adopted')
  assert.equal(otherWrites, 1)
  assert.equal(parseMap(serializeMap(otherDoc), project).entries.find(entry => entry.kind === 'core').body, '替换内容')
})

test('D2 采用前复核来源与目录：等待期间来源换版、相反次序新增正式稿均不采用', async () => {
  const project = randomUUID()
  const quote = '第五集空位。'
  const outlineText = quote + '\n补记：来源改版。'
  const outline = legacySource(page(outlineText, 1, 'outline-v1'), project, 1, 'outline')
  const target = { type:'episode', season:1, episode:5 }

  const setup = () => {
    let doc = emptyMap(project)
    let writes = 0
    const flow = createLegacyTransferFlow({ getDoc:() => doc, setDoc:next => { doc = next; writes++ } })
    return { flow, get doc(){ return doc }, get writes(){ return writes } }
  }

  // 来源先返回第 1 版；等待目录期间来源变第 2 版，目录才返回 []。
  {
    const state = setup()
    let outcome = await state.flow.start({ source:outline, quote, target, readHeads:async () => [] })
    assert.equal(outcome.kind, 'preview')
    let sourcePage = page(outlineText, 1, 'outline-v1')
    let headCalls = 0
    const headGate = deferred()
    const adopting = state.flow.adopt({
      readSource:async () => sourcePage,
      readHeads:() => { headCalls++; return headCalls === 1 ? headGate.promise : Promise.resolve([]) },
    })
    await flushTurns()
    assert.equal(headCalls, 1)
    sourcePage = page(outlineText + '\n又一次改版。', 2, 'outline-v2')
    headGate.resolve([])
    outcome = await adopting
    assert.equal(outcome.kind, 'source_changed')
    assert.equal(outcome.refreshed?.revision, 2)
    assert.equal(state.flow.current, null)
    assert.equal(state.writes, 0)
    assert.equal(serializeMap(state.doc), serializeMap(emptyMap(project)))
  }

  // 目录先返回 []；等待来源期间新增同名正式稿，随后来源才返回。
  {
    const state = setup()
    let outcome = await state.flow.start({ source:outline, quote, target, readHeads:async () => [] })
    assert.equal(outcome.kind, 'preview')
    const sourceGate = deferred()
    const headGate = deferred()
    let sourceCalls = 0
    let headCalls = 0
    let liveHeads = []
    const adopting = state.flow.adopt({
      readSource:() => {
        sourceCalls++
        return sourceCalls === 1 ? sourceGate.promise : Promise.resolve(page(outlineText, 1, 'outline-v1'))
      },
      readHeads:() => {
        headCalls++
        return headCalls === 1 ? headGate.promise : Promise.resolve(liveHeads)
      },
    })
    await flushTurns()
    headGate.resolve([])
    liveHeads = [{ target:{ project, season:1, episode:5 }, operation:'formal-ep5' }]
    sourceGate.resolve(page(outlineText, 1, 'outline-v1'))
    outcome = await adopting
    assert.equal(outcome.kind, 'blocked')
    assert.match(outcome.message, /已有正式稿/)
    assert.equal(state.flow.current.result.status, 'occupied')
    assert.equal(state.writes, 0)
    assert.equal(serializeMap(state.doc), serializeMap(emptyMap(project)))
  }
})
