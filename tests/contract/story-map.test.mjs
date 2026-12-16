import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import {
  applyDirection, candidateStatus, emptyMap, fieldEntry, fieldValue, parseMap, parsePremiseCandidate,
  serializeMap, setField, summaryDependency,
} from '../../apps/desktop/ui/board/story-map-core.mjs'
import { pointer } from '../../apps/desktop/ui/shell/catalog.mjs'
import { createTempDirectory, removeTempDirectory, workspaceRoot } from '../../ops/verify/temp.mjs'

const episodeTarget = (project, season, episode) => ({ project, season, episode })
const seasonDoc = (project, season, document) => ({ project, season, document })
const seriesDoc = (project, document) => ({ project, document })

function setup(t, { file = ':memory:', title = '末班车' } = {}) {
  const dir = file === ':memory:' ? null : createTempDirectory(workspaceRoot, 'story-map-')
  const journalFile = file === ':memory:' ? file : join(dir, 'journal.sqlite')
  let journal = openJournal(journalFile)
  const pages = new Map()
  const operations = new Map()
  const histories = new Map()
  const books = new Map()
  const actions = []
  const modelCalls = []
  let reply = async ({ messages }, emit) => {
    emit('{"directions":[{"choice":"姐姐决定先替妹妹藏住借条","premise":"一家人靠一张借条暂住","world":"借条到期就得搬走","characters":"姐姐想保住住处，妹妹想查清借条来历","conflict":"房东拿借条逼姐妹明天做选择"}]}')
    return { status:'written', usage:{ input:120, output:40 }, reported:'fixture' }
  }
  const keyOf = target => JSON.stringify([target.project, target.season ?? null, target.episode ?? null, target.document ?? null])
  const blank = target => ({
    status:'empty', text:'',
    revision:{
      project:target.project,
      season:target.episode !== undefined ? 's'+target.season : target.season === undefined ? 'series' : 's'+target.season,
      entry:target.episode !== undefined ? 'ep'+target.episode : target.document,
      number:0,
    },
  })
  const pageOf = target => pages.get(keyOf(target)) ?? blank(target)
  function seed(project, target, text, options = {}) {
    return saveRaw(target, text, options)
  }
  function addBook(id, name = title, market = 'CN') {
    books.set(id, { id, title:name, market })
    return { id, title:name, market }
  }
  const project = randomUUID()
  addBook(project, title)
  function saveRaw(target, text, { operation = randomUUID() } = {}) {
    const current = pageOf(target)
    const page = {
      status:'saved', text,
      revision:{ ...current.revision, number:current.revision.number + 1 },
      receipt:{ operation, target },
    }
    pages.set(keyOf(target), page)
    operations.set(operation, { target, page, text })
    const list = histories.get(keyOf(target)) ?? []
    list.push({ operation, target, base:current.revision.number, sha256:'fixture' })
    histories.set(keyOf(target), list)
    return page
  }
  async function shelf(command) {
    actions.push(command)
    const ok = value => ({ ok:true, value })
    const fail = (code, message) => ({ ok:false, value:{ code, message } })
    if (command.action === 'list') return ok([...books.values()])
    if (command.action === 'catalog') return ok([...books.values()].map(book => ({
      project:{ ...book }, updated_ms:0,
      entries:[...pages.values()].flatMap(page => page.receipt?.target?.project === book.id
        ? [page.receipt.target] : []),
    })))
    if (command.action === 'read') return ok(pageOf(command.target))
    if (command.action === 'history') return ok([...(histories.get(keyOf(command.target)) ?? [])])
    if (command.action === 'lookup') {
      const old = operations.get(command.operation)
      if (!old || keyOf(old.target) !== keyOf(command.target))
        return fail('unknown', '没有找到本集的操作记录')
      return ok(old.page)
    }
    if (command.action === 'save') {
      const { target, operation, base, text, dependencies = [] } = command
      if (operations.has(operation)) {
        const old = operations.get(operation)
        if (keyOf(old.target) === keyOf(target) && old.text === text) return ok(old.page)
        return fail('operation_conflict', '同一操作号对应不同写入')
      }
      const current = pageOf(target)
      if (base.number !== current.revision.number)
        return fail('edited', '原稿已经更新。本次文字另存为候选，请对照最新版本。')
      for (const dep of dependencies) {
        if (!dep?.target || dep.target.project !== target.project) return fail('stale_inputs', '创作依据已有更新，保留候选。')
        const page = pageOf(dep.target)
        if (page.revision.number !== dep.revision.number ||
            page.revision.project !== dep.revision.project ||
            page.revision.season !== dep.revision.season ||
            page.revision.entry !== dep.revision.entry)
          return fail('stale_inputs', '创作依据已有更新，保留候选。')
      }
      if (!text.trim()) return fail('empty', '空白内容未覆盖原稿')
      return ok(saveRaw(target, text, { operation }))
    }
    throw new Error('unexpected shelf action ' + command.action)
  }
  async function write(request, emit) {
    modelCalls.push(request)
    return await reply(request, emit, modelCalls.length)
  }
  function make(model = write) {
    return studioAgent({ shelf, journal, write:model })
  }
  let agent = make()
  t.after(() => {
    try { journal.close() } catch {}
    if (dir) removeTempDirectory(workspaceRoot, dir)
  })
  return {
    project, shelf, actions, modelCalls, pages, journalFile, dir,
    get agent() { return agent },
    setReply(fn) { reply = fn },
    addBook, seed, pageOf, make,
    reopen() {
      journal.close()
      journal = openJournal(journalFile)
      agent = make()
      return agent
    },
    room(part, extra = {}) { return agent.room({ project, season:1, part, ...extra }) },
    mapTarget(id = project) { return seriesDoc(id, 'map') },
    summaryTarget(id = project, season = 1) { return seasonDoc(id, season, 'summary') },
    readMap(id = project) { return pageOf(seriesDoc(id, 'map')) },
  }
}

const req = (project, operation, prompt, after = null, extra = {}) => ({
  project, season:1, part:'map', operation:operation ?? randomUUID(), kind:'premise', prompt, after, ...extra,
})
const json = (value) => JSON.stringify(value)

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
  env.seed(p, env.summaryTarget(p), '借条决定一家人的住处，房东明天上门。')
  env.seed(p, seasonDoc(p, 1, 'inspiration'), '旧手记秘密不要带入')
  env.seed(p, seasonDoc(p, 1, 'brief'), '旧简报秘密不要带入')
  env.seed(p, seriesDoc(p, 'characters'), '人物秘密不要带入')
  env.seed(p, seriesDoc(p, 'world'), '世界观秘密不要带入')
  env.seed(p, seasonDoc(p, 1, 'outline'), '大纲秘密不要带入')
  env.seed(p, seasonDoc(p, 2, 'summary'), '第二季总结秘密不要带入')
  env.seed(p, episodeTarget(p, 1, 1), '第一集正文秘密不要带入')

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
  const panel = env.room('map')
  assert.equal(panel.turns.length, 1)
  const turn = panel.turns[0]
  assert.equal(turn.kind, 'premise')
  assert.equal(turn.state, 'written')
  assert.deepEqual(turn.meta.usage, { input:120, output:40 })
  assert.deepEqual(turn.target, { project:p, document:'map' })
  assert.deepEqual(turn.base, { project:p, season:'series', entry:'map', number:0 })
  const dep = summaryDependency(turn, p, 1)
  assert.equal(dep.revision.number, 1)
  assert.equal(env.room(null).turns.length, 0)
  assert.deepEqual(env.room('map', { operation:turn.operation }).turns.length, 1)

  await env.make(async () => { throw new Error('重放不应再调模型') }).run(request, () => {})
  assert.equal(env.modelCalls.length, 1)
  assert.equal(env.journalFile, ':memory:')
})

test('采用、改后再用、取消、旧候选过期与总结更改都不会静默覆盖正式前提', async t => {
  const env = setup(t)
  const p = env.project
  env.seed(p, env.summaryTarget(p), '借条决定一家人的住处。')
  const map = env.mapTarget(p)
  const endpointDoc = setField(emptyMap(p), 'endpoint', '第 200 集成为宗主')
  env.seed(p, map, serializeMap(endpointDoc))
  const endpointId = fieldEntry(endpointDoc, 'endpoint').id

  const firstRequest = req(p, randomUUID(), '按总结整理前提，给具体人物选择。')
  await env.agent.run(firstRequest, () => {})
  assert.equal(env.readMap(p).revision.number, 1)
  const firstTurn = env.room('map').turns.at(-1)

  const parsed = parsePremiseCandidate(firstTurn.body)
  assert.equal(parsed.ok, true)
  const adoptedDoc = applyDirection(parseMap(env.readMap(p).text, p), parsed.directions[0], {
    operation:firstTurn.operation,
    source:{ summary:{ season:1, revision:1 } },
    dependencies:firstTurn.dependencies,
  })
  assert.equal(fieldEntry(adoptedDoc, 'endpoint').id, endpointId)
  const saved = await env.agent.accept({ project:p, season:1, part:'map', operation:firstTurn.operation,
    text:serializeMap(adoptedDoc) })
  assert.equal(saved.ok, true)
  assert.equal(saved.value.status, 'saved')
  assert.equal(saved.value.revision.number, 2)
  assert.equal(saved.value.receipt.operation, firstTurn.operation)
  const stored = parseMap(saved.value.text, p)
  assert.equal(fieldEntry(stored, 'core').source.kind, 'ai')
  assert.equal(fieldEntry(stored, 'core').source.operation, firstTurn.operation)
  assert.equal(fieldEntry(stored, 'endpoint').id, endpointId)
  assert.equal(env.modelCalls.length, 1)
  const replayed = await env.agent.accept({ project:p, season:1, part:'map', operation:firstTurn.operation,
    text:serializeMap(adoptedDoc) })
  assert.deepEqual(replayed, saved)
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
  const secondTurn = env.room('map').turns.at(-1)
  assert.equal(env.readMap(p).revision.number, 2)

  env.seed(p, env.summaryTarget(p), '借条决定一家人的住处，但妹妹已经知道借条是假的。')
  const oldStatus = candidateStatus(secondTurn, { project:p, season:1, summaryRevision:2, mapRevision:2,
    mapOperation:saved.value.receipt.operation })
  assert.equal(oldStatus.adoptable, false)
  assert.match(oldStatus.reason, /灵感总结已有更新/)
  assert.equal(JSON.stringify(env.room('map').turns.map(turn => turn.body)).includes('藏进书包'), true)
  assert.equal(parsePremiseCandidate(secondTurn.body).ok, true)
  const staleText = serializeMap(applyDirection(parseMap(env.readMap(p).text, p), parsePremiseCandidate(secondTurn.body).directions[0], {
    operation:secondTurn.operation, source:{ summary:{ season:1, revision:1 } }, dependencies:secondTurn.dependencies,
  }))
  const stale = await env.agent.accept({ project:p, season:1, part:'map', operation:secondTurn.operation, text:staleText })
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
  assert.equal(env.room('map').turns.length, 3)
  const thirdTurn = env.room('map').turns.at(-1)
  const thirdParsed = parsePremiseCandidate(thirdTurn.body)
  assert.equal(thirdParsed.ok, true)
  const editedDoc = applyDirection(parseMap(env.readMap(p).text, p), thirdParsed.directions[0], {
    operation:thirdTurn.operation, source:{ summary:{ season:1, revision:2 } }, dependencies:thirdTurn.dependencies,
  })
  const editedText = serializeMap(setField(editedDoc, 'conflict', '房东要姐妹明天一早交出新借条。'))
  const editedSaved = await env.agent.accept({ project:p, season:1, part:'map', operation:thirdTurn.operation,
    text:editedText })
  assert.equal(editedSaved.ok, true)
  assert.equal(editedSaved.value.revision.number, 3)
  assert.equal(fieldEntry(parseMap(editedSaved.value.text, p), 'conflict').body, '房东要姐妹明天一早交出新借条。')
  assert.equal(fieldEntry(parseMap(editedSaved.value.text, p), 'core').body, thirdParsed.directions[0].premise)
  assert.equal(fieldEntry(parseMap(editedSaved.value.text, p), 'endpoint').id, endpointId)
  assert.equal((await env.shelf({ action:'history', target:map })).value.length, 3)
  assert.equal(env.room('map').turns.length, 3)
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
  const fourthTurn = env.room('map').turns.at(-1)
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
  env.seed(other, env.summaryTarget(other), '乙作品的总结秘密。')
  env.seed(other, env.mapTarget(other), serializeMap(setField(emptyMap(other), 'core', '乙作品的前提')))

  assert.equal(env.actions.length, 0)
  assert.equal(env.modelCalls.length, 0)
  assert.equal(env.readMap(p).status, 'empty')
  assert.equal(env.room('map').turns.length, 0)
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
  const noSummaryTurn = env.room('map').turns.at(-1)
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
  const badTurn = env.room('map').turns.at(-1)
  assert.equal(badTurn.state, 'written')
  assert.equal(badTurn.body, '这不是 JSON，只有一段原文。')
  assert.equal(parsePremiseCandidate(badTurn.body).ok, false)
  assert.equal(parsePremiseCandidate(badTurn.body).raw, badTurn.body)
  assert.deepEqual(badTurn.meta.usage, { input:31, output:9 })
  const mapBefore = env.readMap(p).text
  assert.equal(mapBefore, manualSaved.value.text)
  await assert.rejects(env.agent.accept({ project:p, season:1, part:'map', operation:badTurn.operation,
    text:badTurn.body }), /故事地图格式无法核对/)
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
  const stopped = env.room('map').turns.at(-1)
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