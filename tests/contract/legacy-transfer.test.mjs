import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { emptyMap, serializeMap, parseMap } from '../../apps/desktop/ui/board/story-map-core.mjs'
import {
  legacySource, pickLegacyQuote, sourceUnchanged, checkLegacyTransfer,
  applyLegacyTransfer, legacyRecords, LEGACY_DOCUMENTS,
} from '../../apps/desktop/ui/board/legacy-core.mjs'
import { stageEntries, parseStageBody } from '../../apps/desktop/ui/board/structure-core.mjs'
import { arcEntries, parseArcBody } from '../../apps/desktop/ui/board/arc-core.mjs'
import { episodeEntryAt, parseEpisodeBody } from '../../apps/desktop/ui/board/episode-plan-core.mjs'

const page = (text, number = 1, operation = randomUUID()) => ({
  status:'saved', text, revision:{ number }, receipt:{ operation },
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