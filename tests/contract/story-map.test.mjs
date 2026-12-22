import { candidateStatus, summaryDependency } from '../../apps/desktop/planning/candidate-core.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { planningBook, episodeTarget, seasonDoc, seriesDoc } from './planning-book.mjs'
import {
  applyDirection, emptyMap, fieldEntry, fieldValue, parseMap, parsePremiseCandidate,
  serializeMap, setField,
} from '../../apps/desktop/planning/story-map-core.mjs'
import { pointer } from '../../apps/desktop/ui/shell/catalog.mjs'
import { mapDraft } from '../../apps/desktop/ui/board/map-draft.mjs'
function setup(t, { file = ':memory:', title = '末班车' } = {}) {
  const response = {"directions":[{"choice":"姐姐决定先替妹妹藏住借条","premise":"一家人靠一张借条暂住","world":"借条到期就得搬走","characters":"姐姐想保住住处，妹妹想查清借条来历","conflict":"房东拿借条逼姐妹明天做选择"}]}
  return planningBook(t, { file, title, response, usage:{ input:120, output:40 } })
}

const req = (project, operation, prompt, after = null, extra = {}) => ({
  project, season:1, part:'map', operation:operation ?? randomUUID(), kind:'premise', prompt, after, ...extra,
})
const json = (value) => JSON.stringify(value)

test('地图打开和放弃候选按已存基线，保留本地时只更新基线', () => {
  const project = randomUUID()
  const original = setField(emptyMap(project), 'core', '已保存的前提')
  const text = JSON.stringify(original, null, 2)
  const draft = mapDraft(project, { text })
  assert.equal(draft.dirty, false)
  assert.equal(fieldValue(draft.doc, 'core'), '已保存的前提')
  const candidate = setField(draft.doc, 'core', '候选')
  const dependencies = [{ target:seasonDoc(project, 1, 'summary'), revision:{ number:2 } }]
  draft.loadCandidate(candidate, { dependencies })
  assert.equal(draft.dirty, true)
  assert.deepEqual(draft.submission().dependencies, dependencies)
  draft.cancelCandidate()
  assert.equal(draft.dirty, false)
  assert.equal(fieldValue(draft.doc, 'core'), '已保存的前提')
  assert.deepEqual(draft.submission().dependencies, [])

  const theirs = setField(original, 'core', '另一处先保存')
  draft.edit(setField(draft.doc, 'core', '我的修改'))
  draft.keepAgainst({ text:serializeMap(theirs) })
  assert.equal(draft.dirty, true)
  assert.equal(fieldValue(parseMap(draft.submission().text, project), 'core'), '我的修改')
  draft.cancelCandidate()
  assert.equal(fieldValue(draft.doc, 'core'), '另一处先保存')
  assert.equal(draft.dirty, false)
})

test('空白或格式错误的原图只作显示，编辑后才有可保存的地图', () => {
  const project = randomUUID()
  for (const text of ['', '{broken']) {
    const draft = mapDraft(project, { text })
    assert.equal(draft.invalidBaseline, text !== '')
    assert.equal(draft.dirty, false)
    draft.edit(setField(draft.doc, 'core', '作者明确写下'))
    assert.equal(draft.dirty, true)
    assert.equal(fieldValue(parseMap(draft.submission().text, project), 'core'), '作者明确写下')
  }
})

test('前提条目可只写一句、分项修订并单存终点，格式与候选解析如实拒绝坏输入', () => {
  const project = randomUUID()
  const empty = serializeMap(emptyMap(project))
  assert.deepEqual(parseMap(empty, project), emptyMap(project))
  assert.deepEqual(parseMap('', project), emptyMap(project))

  let doc = emptyMap(project)
  doc = setField(doc, 'core', '借条决定一家人的住处')
  assert.equal(doc.entries.length, 1)
  const core = fieldEntry(doc, 'core')
  assert.match(core.id, /^[0-9a-f-]{36}$/)
  assert.equal(core.project, project)
  assert.equal(core.layer, 'premise')
  assert.equal(core.kind, 'core')
  assert.equal(core.body, '借条决定一家人的住处')
  assert.equal(core.parent, null)
  assert.equal(core.position, null)
  assert.equal(core.status, 'adopted')
  assert.deepEqual(core.source, { kind:'author' })
  assert.equal(core.revision, 1)
  assert.deepEqual(core.dependencies, [])
  assert.equal(fieldValue(doc, 'world'), '')

  const coreId = core.id
  doc = setField(doc, 'world', '借条到期房东就收房')
  doc = setField(doc, 'characters', '姐姐想留下，妹妹想查清借条')
  doc = setField(doc, 'conflict', '明天必须决定谁去签新借条')
  const worldId = fieldEntry(doc, 'world').id
  doc = setField(doc, 'world', '借条到期房东就收房，不能延期')
  assert.equal(fieldEntry(doc, 'core').id, coreId)
  assert.equal(fieldEntry(doc, 'core').revision, 1)
  assert.equal(fieldEntry(doc, 'world').id, worldId)
  assert.equal(fieldEntry(doc, 'world').revision, 2)
  assert.equal(fieldEntry(doc, 'conflict').revision, 1)
  assert.equal(doc.entries.length, 4)

  const parsed = parseMap(serializeMap(doc), project)
  assert.deepEqual(parsed, doc)
  assert.equal(fieldEntry(parsed, 'world').body, '借条到期房东就收房，不能延期')

  let endpointOnly = emptyMap(project)
  endpointOnly = setField(endpointOnly, 'endpoint', '第 200 集成为宗主', { position:{ season:1, episode:200 } })
  assert.equal(endpointOnly.entries.length, 1)
  const endpoint = fieldEntry(endpointOnly, 'endpoint')
  assert.equal(endpoint.layer, 'structure')
  assert.deepEqual(endpoint.position, { season:1, episode:200 })
  assert.equal(endpoint.parent, null)
  const loadedEndpoint = parseMap(serializeMap(endpointOnly), project)
  assert.equal(fieldEntry(loadedEndpoint, 'endpoint').position.episode, 200)
  assert.equal(fieldEntry(loadedEndpoint, 'core'), undefined)

  const cleared = setField(doc, 'characters', '   ')
  assert.equal(fieldEntry(cleared, 'characters'), undefined)
  assert.equal(cleared.entries.length, 3)

  assert.throws(() => parseMap(json({ ...doc, project:randomUUID() }), project), /故事地图格式无法核对/)
  assert.throws(() => parseMap(json({ ...doc, format:2 }), project), /故事地图格式无法核对/)
  assert.throws(() => parseMap(json({ ...doc, entries:[{ ...doc.entries[0], revision:0 }] }), project),
    /故事地图格式无法核对/)

  const candidate = parsePremiseCandidate(json({ directions:[{
    choice:'姐姐决定先替妹妹藏住借条', premise:'一家人靠借条暂住', world:'借条到期收房',
    characters:'姐姐想保住处，妹妹想查来历', conflict:'明天必须有人签新借条',
  }] }))
  assert.equal(candidate.ok, true)
  assert.equal(candidate.directions[0].choice, '姐姐决定先替妹妹藏住借条')
  assert.equal(parsePremiseCandidate('```json\n' + json({ directions:[candidate.directions[0]] }) + '\n```').ok, true)
  assert.deepEqual(parsePremiseCandidate('不是 JSON'), { ok:false, raw:'不是 JSON' })
  assert.equal(parsePremiseCandidate(json({ directions:[{ premise:'没人做选择' }] })).ok, false)
  assert.equal(parsePremiseCandidate(json({ directions:[{ choice:'想选', world:3 }] })).ok, false)
  assert.equal(parsePremiseCandidate(json({ directions:[] })).ok, false)

  let directed = emptyMap(project)
  directed = setField(directed, 'endpoint', '第 200 集成为宗主')
  const before = fieldEntry(directed, 'endpoint')
  const direction = candidate.directions[0]
  const dependencies = [{ target:seasonDoc(project, 1, 'summary'), revision:{ project, season:'s1', entry:'summary', number:3 } }]
  const next = applyDirection(directed, direction, { operation:'op-1', source:{ summary:{ season:1, revision:3 } }, dependencies })
  assert.equal(fieldEntry(next, 'core').body, direction.premise)
  assert.equal(fieldEntry(next, 'world').body, direction.world)
  assert.equal(fieldEntry(next, 'world').source.kind, 'ai')
  assert.equal(fieldEntry(next, 'world').source.operation, 'op-1')
  assert.deepEqual(fieldEntry(next, 'world').dependencies, dependencies)
  assert.equal(fieldEntry(next, 'endpoint').id, before.id)
  assert.equal(fieldEntry(next, 'endpoint').body, '第 200 集成为宗主')

  const turn = { kind:'premise', operation:'op-1', state:'written', body:'{}', base:{ number:2 },
    dependencies:[{ target:seasonDoc(project, 1, 'summary'), revision:{ number:3 } }] }
  assert.equal(candidateStatus(turn, { project, season:1, summaryRevision:3, mapRevision:2, mapOperation:'old' }).adoptable, true)
  const staleSummary = candidateStatus(turn, { project, season:1, summaryRevision:4, mapRevision:2, mapOperation:'old' })
  assert.equal(staleSummary.adoptable, false)
  assert.match(staleSummary.reason, /灵感总结已有更新/)
  const staleMap = candidateStatus(turn, { project, season:1, summaryRevision:3, mapRevision:3, mapOperation:'old' })
  assert.equal(staleMap.adoptable, false)
  assert.match(staleMap.reason, /故事地图已有更新/)
  assert.equal(candidateStatus(turn, { project, season:1, summaryRevision:99, mapRevision:9, mapOperation:'op-1' }).adopted, true)
  assert.equal(candidateStatus({ ...turn, state:'stopped' }, { project, season:1, summaryRevision:3, mapRevision:2 }).adoptable, false)
  assert.deepEqual(pointer(project, 2, 'map'), { project, document:'map' })
})

test('明确委托构思只读本季总结和作者补充，候选留本机不写正式前提，重放不重调', async t => {
  const env = setup(t)
  const p = env.project
  env.seed(env.summaryTarget(p), '借条决定一家人的住处，房东明天上门。')
  env.seed(seasonDoc(p, 1, 'inspiration'), '旧手记秘密不要带入')
  env.seed(seasonDoc(p, 1, 'brief'), '旧简报秘密不要带入')
  env.seed(seriesDoc(p, 'characters'), '人物秘密不要带入')
  env.seed(seriesDoc(p, 'world'), '世界观秘密不要带入')
  env.seed(seasonDoc(p, 1, 'outline'), '大纲秘密不要带入')
  env.seed(seasonDoc(p, 2, 'summary'), '第二季总结秘密不要带入')
  env.seed(episodeTarget(p, 1, 1), '第一集正文秘密不要带入')

  const operation = randomUUID()
  const prompt = '借条决定一家人的住处。请给具体人物选择。'
  const request = req(p, operation, prompt)
  await env.agent.run(request, () => {})
  assert.equal(env.modelCalls.length, 1)
  const sent = json(env.modelCalls[0].messages)
  assert.ok(sent.includes('借条决定一家人的住处，房东明天上门。'))
  assert.ok(sent.includes(prompt))
  for (const secret of ['旧手记秘密', '旧简报秘密', '人物秘密', '世界观秘密', '大纲秘密', '第二季总结秘密', '第一集正文秘密'])
    assert.equal(sent.includes(secret), false, secret)
  assert.equal(env.modelCalls[0].messages.length, 2)
  assert.equal(env.modelCalls[0].operation, operation)
  assert.ok(env.modelCalls[0].maxTokens >= 4500)

  const readCommands = env.actions.filter(command => command.action === 'read')
  assert.equal(readCommands.length, 2)
  assert.deepEqual(readCommands.map(command => command.target).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    [env.mapTarget(p), env.summaryTarget(p)].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))))
  assert.equal(env.readMap(p).status, 'empty')
  assert.equal(env.readMap(p).text, '')
  const panel = env.room(1, 'map')
  assert.equal(panel.turns.length, 1)
  const turn = panel.turns[0]
  assert.equal(turn.kind, 'premise')
  assert.equal(turn.state, 'written')
  assert.deepEqual(turn.meta.usage, { input:120, output:40 })
  assert.deepEqual(turn.target, { project:p, document:'map' })
  assert.deepEqual(turn.base, { project:p, season:'series', entry:'map', number:0 })
  const dep = summaryDependency(turn, p, 1)
  assert.equal(dep.revision.number, 1)
  assert.equal(env.room(1, null).turns.length, 0)
  assert.deepEqual(env.room(1, 'map', { operation:turn.operation }).turns.length, 1)

  await env.make({ model:async () => { throw new Error('重放不应再调模型') } }).run(request, () => {})
  assert.equal(env.modelCalls.length, 1)
  assert.equal(env.journalFile, ':memory:')
})

test('采用、改后再用、取消、旧候选过期与总结更改都不会静默覆盖正式前提', async t => {
  const env = setup(t, { file:'reopen' })
  const p = env.project
  env.seed(env.summaryTarget(p), '借条决定一家人的住处。')
  const map = env.mapTarget(p)
  const endpointDoc = setField(emptyMap(p), 'endpoint', '第 200 集成为宗主')
  env.seed(map, serializeMap(endpointDoc))
  const endpointId = fieldEntry(endpointDoc, 'endpoint').id

  const firstRequest = req(p, randomUUID(), '按总结整理前提，给具体人物选择。')
  await env.agent.run(firstRequest, () => {})
  assert.equal(env.readMap(p).revision.number, 1)
  const firstTurn = env.room(1, 'map').turns.at(-1)

  const parsed = parsePremiseCandidate(firstTurn.body)
  assert.equal(parsed.ok, true)
  const adoptedDoc = applyDirection(parseMap(env.readMap(p).text, p), parsed.directions[0], {
    operation:firstTurn.operation,
    source:{ summary:{ season:1, revision:1 } },
    dependencies:firstTurn.dependencies,
  })
  assert.equal(fieldEntry(adoptedDoc, 'endpoint').id, endpointId)
  const intent = { project:p, season:1, part:'map', operation:firstTurn.operation, direction:0,
    endpoint:{ body:fieldValue(adoptedDoc, 'endpoint'), position:fieldEntry(adoptedDoc, 'endpoint').position } }
  const saved = await env.agent.accept(intent)
  assert.equal(saved.ok, true)
  assert.equal(saved.value.status, 'saved')
  assert.equal(saved.value.revision.number, 2)
  assert.equal(saved.value.receipt.operation, firstTurn.operation)
  const stored = parseMap(saved.value.text, p)
  assert.equal(fieldEntry(stored, 'core').source.kind, 'ai')
  assert.equal(fieldEntry(stored, 'core').source.operation, firstTurn.operation)
  assert.equal(fieldEntry(stored, 'endpoint').id, endpointId)
  assert.equal(env.modelCalls.length, 1)
  const replayed = await env.agent.accept(intent)
  assert.equal(replayed.value.adoption.state, 'replayed')
  assert.equal(replayed.value.text, saved.value.text)
  assert.equal(env.modelCalls.length, 1)
  assert.equal((await env.shelf({ action:'history', target:map })).value.length, 2)

  const secondRequest = req(p, randomUUID(), '先给一版，我还没采用。', firstTurn.operation)
  env.setReply(async ({ messages }, emit) => {
    emit(json({ directions:[{ choice:'妹妹偷偷把借条藏进书包', premise:'妹妹藏起借条，姐姐去和房东周旋',
      world:'借条到期就收房', characters:'妹妹想拖一天，姐姐想保住住处', conflict:'房东说明天一早来收房' }] }))
    return { status:'written', usage:{ input:50, output:30 }, reported:'fixture' }
  })
  await env.agent.run(secondRequest, () => {})
  assert.equal(env.modelCalls.length, 2)
  const secondTurn = env.room(1, 'map').turns.at(-1)
  assert.equal(env.readMap(p).revision.number, 2)

  env.seed(env.summaryTarget(p), '借条决定一家人的住处，但妹妹已经知道借条是假的。')
  const oldStatus = candidateStatus(secondTurn, { project:p, season:1, summaryRevision:2, mapRevision:2,
    mapOperation:saved.value.receipt.operation })
  assert.equal(oldStatus.adoptable, false)
  assert.match(oldStatus.reason, /灵感总结已有更新/)
  assert.equal(JSON.stringify(env.room(1, 'map').turns.map(turn => turn.body)).includes('藏进书包'), true)
  assert.equal(parsePremiseCandidate(secondTurn.body).ok, true)
  const stale = await env.agent.accept({ ...intent, operation:secondTurn.operation })
  assert.equal(stale.ok, false)
  assert.equal(stale.value.code, 'stale_inputs')
  assert.equal(env.readMap(p).revision.number, 2)
  assert.equal(env.readMap(p).text, saved.value.text)

  const thirdRequest = req(p, randomUUID(), '按更新后的总结重新想两个方向。', secondTurn.operation)
  env.setReply(async ({ messages }, emit) => {
    assert.ok(json(messages).includes('妹妹已经知道借条是假的'))
    emit(json({ directions:[
      { choice:'妹妹把假借条藏起来', premise:'假借条逼一家人站队', world:'房东只认借条', characters:'妹妹想拆穿，姐姐想先住下', conflict:'明天签不签新借条' },
      { choice:'姐姐去找房东对质', premise:'姐姐拿假借条换期限', world:'房东只认借条', characters:'姐姐要期限，妹妹要真相', conflict:'房东要姐妹当场选一个' },
    ] }))
    return { status:'written', usage:{ input:80, output:50 }, reported:'fixture' }
  })
  await env.agent.run(thirdRequest, () => {})
  assert.equal(env.modelCalls.length, 3)
  assert.equal(env.room(1, 'map').turns.length, 3)
  const thirdTurn = env.room(1, 'map').turns.at(-1)
  const thirdParsed = parsePremiseCandidate(thirdTurn.body)
  assert.equal(thirdParsed.ok, true)
  const editedIntent = { ...intent, operation:thirdTurn.operation, edits:{ conflict:'房东要姐妹明天一早交出新借条。' },
    endpoint:{ ...intent.endpoint, position:{ season:1, episode:201 } } }
  const editedSaved = await env.agent.accept(editedIntent)
  assert.equal(editedSaved.ok, true)
  assert.equal(editedSaved.value.revision.number, 3)
  assert.deepEqual(fieldEntry(parseMap(editedSaved.value.text, p), 'endpoint').position, { season:1, episode:201 })
  assert.equal((await env.reopen().accept(editedIntent)).value.adoption.state, 'replayed')
  assert.equal((await env.reopen().accept({ ...editedIntent, endpoint:intent.endpoint })).value.code, 'selection_conflict')
  assert.equal(fieldEntry(parseMap(editedSaved.value.text, p), 'conflict').body, '房东要姐妹明天一早交出新借条。')
  assert.equal(fieldEntry(parseMap(editedSaved.value.text, p), 'core').body, thirdParsed.directions[0].premise)
  assert.equal(fieldEntry(parseMap(editedSaved.value.text, p), 'endpoint').id, endpointId)
  assert.equal((await env.shelf({ action:'history', target:map })).value.length, 3)
  assert.equal(env.room(1, 'map').turns.length, 3)
  assert.equal(candidateStatus(secondTurn, { project:p, season:1, summaryRevision:2, mapRevision:2,
    mapOperation:editedSaved.value.receipt.operation }).adoptable, false)
  assert.equal(candidateStatus(thirdTurn, { project:p, season:1, summaryRevision:2, mapRevision:3,
    mapOperation:editedSaved.value.receipt.operation }).adopted, true)

  const fourthRequest = req(p, randomUUID(), '先留一版候选，我不采用。', thirdTurn.operation)
  env.setReply(async ({ messages }, emit) => {
    emit(json({ directions:[{ choice:'两人一起撕掉借条', premise:'撕掉借条', world:'房东只认借条',
      characters:'姐妹联手', conflict:'房东仍有底账' }] }))
    return { status:'written', usage:{ input:70, output:30 }, reported:'fixture' }
  })
  await env.agent.run(fourthRequest, () => {})
  const beforeCancel = env.readMap(p)
  const fourthTurn = env.room(1, 'map').turns.at(-1)
  assert.equal(fourthTurn.state, 'written')
  assert.equal(env.readMap(p).text, beforeCancel.text)
  assert.equal(env.readMap(p).revision.number, 3)
  assert.equal(candidateStatus(fourthTurn, { project:p, season:1, summaryRevision:2, mapRevision:3,
    mapOperation:editedSaved.value.receipt.operation }).adoptable, true)
})

test('旧作没有总结也能手写和构思；格式坏了保留原文，中断保住用量，重开与同名书隔离', async t => {
  const env = setup(t, { file:'reopen', title:'同名作品' })
  const p = env.project
  const other = randomUUID()
  env.addBook(other, '同名作品')
  env.seed(env.summaryTarget(other), '乙作品的总结秘密。')
  env.seed(env.mapTarget(other), serializeMap(setField(emptyMap(other), 'core', '乙作品的前提')))

  assert.equal(env.actions.length, 0)
  assert.equal(env.modelCalls.length, 0)
  assert.equal(env.readMap(p).status, 'empty')
  assert.equal(env.room(1, 'map').turns.length, 0)
  assert.equal(env.modelCalls.length, 0)
  let manual = setField(emptyMap(p), 'core', '第 200 集成为宗主')
  const manualSaved = await env.shelf({ action:'save', target:env.mapTarget(p), operation:randomUUID(),
    base:{ project:p, season:'series', entry:'map', number:0 }, text:serializeMap(manual) })
  assert.equal(manualSaved.ok, true)
  assert.equal(env.modelCalls.length, 0)
  assert.equal(fieldEntry(parseMap(env.readMap(p).text, p), 'core').body, '第 200 集成为宗主')
  assert.equal(fieldEntry(parseMap(env.readMap(other).text, other), 'core').body, '乙作品的前提')

  env.setReply(async ({ messages }, emit) => {
    assert.equal(json(messages).includes('乙作品的总结秘密'), false)
    emit(json({ directions:[{ choice:'宗主收下这个孩子做徒弟', premise:'第 200 集成为宗主',
      world:'宗门只看修为', characters:'主角想留下，师父想考验', conflict:'第一次试炼就要逐出师门' }] }))
    return { status:'written', usage:{ input:60, output:25 }, reported:'fixture' }
  })
  const noSummaryRequest = req(p, randomUUID(), '第 200 集成为宗主。从这个终点倒着想。', null)
  await env.agent.run(noSummaryRequest, () => {})
  const noSummaryTurn = env.room(1, 'map').turns.at(-1)
  assert.equal(noSummaryTurn.state, 'written')
  assert.equal(summaryDependency(noSummaryTurn, p, 1).revision.number, 0)
  assert.equal(env.modelCalls.at(-1).messages[1].content.includes('乙作品的总结秘密'), false)
  assert.equal(fieldEntry(parseMap(env.readMap(other).text, other), 'core').body, '乙作品的前提')

  const badRequest = req(p, randomUUID(), '再给一个方向。', noSummaryTurn.operation)
  env.setReply(async ({ messages }, emit) => {
    emit('这不是 JSON，只有一段原文。')
    return { status:'written', usage:{ input:31, output:9 }, reported:'fixture' }
  })
  await env.agent.run(badRequest, () => {})
  const badTurn = env.room(1, 'map').turns.at(-1)
  assert.equal(badTurn.state, 'written')
  assert.equal(badTurn.body, '这不是 JSON，只有一段原文。')
  assert.equal(parsePremiseCandidate(badTurn.body).ok, false)
  assert.equal(parsePremiseCandidate(badTurn.body).raw, badTurn.body)
  assert.deepEqual(badTurn.meta.usage, { input:31, output:9 })
  const mapBefore = env.readMap(p).text
  assert.equal(mapBefore, manualSaved.value.text)
  const invalid = await env.agent.accept({ project:p, season:1, part:'map', operation:badTurn.operation,
    direction:0, endpoint:{ body:'', position:null } })
  assert.equal(invalid.value.code, 'invalid_candidate')
  assert.equal(env.readMap(p).text, mapBefore)
  const callsBeforeSave = env.modelCalls.length
  const retryManual = await env.shelf({ action:'save', target:env.mapTarget(p), operation:randomUUID(),
    base:env.readMap(p).revision, text:serializeMap(setField(parseMap(mapBefore, p), 'world', '宗门只看修为')),
    dependencies:badTurn.dependencies })
  assert.equal(retryManual.ok, true)
  assert.equal(env.modelCalls.length, callsBeforeSave)

  const stop = new AbortController()
  env.setReply(async ({ messages }, emit) => {
    emit('{"directions":[{"choice":"写到一半')
    stop.abort()
    return { status:'written', usage:{ input:44, output:11 }, reported:'fixture' }
  })
  const abortedRequest = req(p, randomUUID(), '停一下试试。', badTurn.operation)
  await env.agent.run(abortedRequest, () => {}, stop.signal)
  const stopped = env.room(1, 'map').turns.at(-1)
  assert.equal(stopped.state, 'stopped')
  assert.equal(stopped.body, '{"directions":[{"choice":"写到一半')
  assert.deepEqual(stopped.meta.usage, { input:44, output:11 })
  assert.equal(parsePremiseCandidate(stopped.body).ok, false)
  assert.equal(env.readMap(p).text, retryManual.value.text)

  const reopenCalls = env.modelCalls.length
  const reopened = env.reopen()
  const turns = reopened.room({ project:p, season:1, part:'map' }).turns
  assert.equal(turns.length, 3)
  assert.equal(turns.at(-1).operation, stopped.operation)
  assert.equal(turns.at(-1).body, stopped.body)
  assert.equal(env.modelCalls.length, reopenCalls)
  assert.equal(fieldEntry(parseMap(env.readMap(p).text, p), 'world').body, '宗门只看修为')
})
