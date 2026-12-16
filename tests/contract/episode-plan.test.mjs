import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import {
  BEAT_FIELDS, EPISODE_FIELDS, addBeat, applyEpisodeCandidate, applyEpisodeSelection, applySceneCandidate,
  beatEntries, beatFields, deleteBeat, episodeCandidateStatus, episodeEntries, episodeEntryAt, episodeFields,
  episodePlanText, episodeState, mapDisplayText, moveBeat, parseBeatBody, parseEpisodeBody,
  parseEpisodePlanCandidate, parseSceneCandidate, removeEpisodePlan, reorderBeats, resolveEpisodeDependencies,
  setEpisodePlan, updateBeat,
} from '../../apps/desktop/ui/board/episode-plan-core.mjs'
import { emptyMap, fieldEntry, parseMap, serializeMap, setField } from '../../apps/desktop/ui/board/story-map-core.mjs'
import { createTempDirectory, removeTempDirectory, workspaceRoot } from '../../ops/verify/temp.mjs'

const episodeTarget = (project, season, episode) => ({ project, season, episode })
const seasonDoc = (project, season, document) => ({ project, season, document })
const seriesDoc = (project, document) => ({ project, document })
const json = value => JSON.stringify(value)

function setup(t, { file = ':memory:', title = '欠条' } = {}) {
  const dir = file === ':memory:' ? null : createTempDirectory(workspaceRoot, 'episode-plan-')
  const journalFile = file === ':memory:' ? file : join(dir, 'journal.sqlite')
  let journal = openJournal(journalFile)
  const pages = new Map()
  const operations = new Map()
  const histories = new Map()
  const books = new Map()
  const actions = []
  const modelCalls = []
  const usage = { input:210, output:90 }
  const candidate = {
    episodes:[
      { episode:5, from:'第4集结尾欠条被房东收走', action:'姐姐把欠条递给房东，换三天宽限',
        result:'房东收下欠条，答应三天后再来', defer:'妹妹还不知道欠条内容', constraint:'第6集前欠条在房东手里',
        dependsOn:[], scenes:[{ content:'姐姐把欠条推到桌上，手指压着纸角。', audience:'观众看见欠条上的金额',
          known:'房东知道，妹妹不知道', choice:'姐姐选择先保住住处' }] },
      { episode:6, from:'第5集交欠条', action:'妹妹举起火柴，暂不烧毁',
        result:'火柴停在欠条上方，没有落下', defer:'欠条还在，房东不知道妹妹已经拿到',
        constraint:'第7集房东来追租时欠条仍在', dependsOn:[5],
        scenes:[
          { content:'妹妹把欠条举到火盆上方，举起火柴，暂不烧毁。', audience:'观众看见欠条完好，火柴没有落下',
            known:'妹妹知道欠条内容，房东不知道', choice:'妹妹选择先不烧' },
          { content:'门外铃响，妹妹只听铃。', audience:'观众看见房东站在门外', known:'妹妹只听门外铃，不知道房东就在门外',
            choice:'妹妹把火柴收进口袋' },
        ] },
      { episode:7, from:'第6集妹妹没烧欠条', action:'房东上门追租', result:'房东堵在门口要租',
        defer:'妹妹还没答应搬走', constraint:'第8集姐妹必须决定搬不搬', dependsOn:[5],
        scenes:[{ content:'房东拍门追租，姐妹隔着门商量。', audience:'观众知道房东手里还有欠条', known:'房东知道欠条在手',
          choice:'姐姐决定先拖一天' }] },
    ],
  }
  let reply = async ({ messages }, emit) => {
    emit(json(candidate))
    return { status:'written', usage, reported:'fixture' }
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
  function addBook(id, name = title) {
    books.set(id, { id, title:name, market:'CN' })
    return { id, title:name, market:'CN' }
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
  function seed(target, text) { return saveRaw(target, text) }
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
        return fail('unknown', '没有找到这次操作记录')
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
    project, candidate, shelf, actions, modelCalls, pages, journalFile,
    get agent() { return agent },
    setReply(fn) { reply = fn },
    addBook, seed, pageOf, make,
    readMap(id = project) { return pageOf(seriesDoc(id, 'map')) },
    readSummary(id = project, season = 1) { return pageOf(seasonDoc(id, season, 'summary')) },
    mapTarget(id = project) { return seriesDoc(id, 'map') },
    summaryTarget(id = project, season = 1) { return seasonDoc(id, season, 'summary') },
    reopen() {
      journal.close()
      journal = openJournal(journalFile)
      agent = make()
      return agent
    },
    room(season = 1, part = 'map', extra = {}) { return agent.room({ project, season, part, ...extra }) },
  }
}

const planReq = (project, extra = {}) => ({
  project, season:1, part:'map', operation:randomUUID(), kind:'episode-plan',
  prompt:'只排第5到7集：5交欠条，6烧毁（可先举起火柴暂不烧毁），7房东追租。',
  after:null, episodes:[5, 6, 7], annotate:true, ...extra,
})

function candidateFrom(body, episodes = [5, 6, 7]) {
  const parsed = parseEpisodePlanCandidate(body, { episodes })
  assert.equal(parsed.ok, true)
  return parsed
}

test('集纲按季集位置定位，五字段与关键场次独立修订，留白、重开与同号跨季不串', () => {
  const project = randomUUID()
  let doc = setField(emptyMap(project), 'core', '一张欠条决定一家人能不能留下')
  doc = setField(doc, 'endpoint', '第 200 集成为宗主', { position:{ season:1, episode:200 } })

  doc = setEpisodePlan(doc, { season:1, episode:5, fields:{
    from:'房东收欠条', action:'姐姐递欠条', result:'房东答应三天宽限', defer:'妹妹不知情', constraint:'欠条仍在房东手里',
  }, source:{ kind:'author' } })
  assert.equal(episodeState(episodeEntryAt(doc, 1, 5)), '已计划')
  assert.equal(episodeState(episodeEntryAt(doc, 1, 6)), '待定')
  assert.equal(episodeState(episodeEntryAt(doc, 1, 5), true), '已计划 · 已交正文')

  const original5 = episodeEntryAt(doc, 1, 5)
  doc = setEpisodePlan(doc, { season:1, episode:5, fields:episodeFields(original5), source:{ kind:'author' } })
  assert.equal(episodeEntryAt(doc, 1, 5).revision, 1, '内容没改不增修订')
  assert.equal(setEpisodePlan(doc, { season:1, episode:5, fields:episodeFields(original5) }), doc)

  const fiveId = original5.id
  doc = setEpisodePlan(doc, { season:1, episode:5, fields:{ ...episodeFields(original5), action:'姐姐改口先不交欠条' } })
  assert.equal(episodeEntryAt(doc, 1, 5).id, fiveId)
  assert.equal(episodeEntryAt(doc, 1, 5).revision, 2)
  assert.equal(episodeEntryAt(doc, 1, 5).body.includes('姐姐改口先不交欠条'), true)

  doc = setEpisodePlan(doc, { season:1, episode:6, blank:true })
  assert.equal(episodeState(episodeEntryAt(doc, 1, 6)), '明确留白')
  assert.equal(parseMap(serializeMap(doc), project).entries.length, 4)
  assert.equal(episodePlanText(episodeEntryAt(doc, 1, 6)), '【明确留白】这一集暂不安排任务。')
  assert.throws(() => addBeat(doc, episodeEntryAt(doc, 1, 6).id, { content:'不能加' }), /明确留白/)

  doc = setEpisodePlan(doc, { season:1, episode:6, fields:{ action:'妹妹举起火柴，暂不烧毁' }, source:{ kind:'author' } })
  assert.equal(episodeEntryAt(doc, 1, 6).revision, 2)
  assert.deepEqual(episodeFields(episodeEntryAt(doc, 1, 6)).action, '妹妹举起火柴，暂不烧毁')

  // 同一作品跨季同号集按 (季, 集) 分开定位。
  doc = setEpisodePlan(doc, { season:2, episode:6, fields:{ action:'第二季第6集的另一条任务' } })
  assert.equal(episodeFields(episodeEntryAt(doc, 1, 6)).action, '妹妹举起火柴，暂不烧毁')
  assert.equal(episodeFields(episodeEntryAt(doc, 2, 6)).action, '第二季第6集的另一条任务')
  assert.equal(episodeEntries(doc, 1).length, 2)
  assert.equal(episodeEntries(doc, 2).length, 1)

  // 条目标题和数组顺序都不是定位依据；交换顺序再解析仍读回正确集。
  const swapped = { ...doc, entries:[...doc.entries].reverse() }
  const loaded = parseMap(serializeMap(swapped), project)
  assert.equal(episodeFields(episodeEntryAt(loaded, 1, 5)).action, '姐姐改口先不交欠条')
  assert.equal(episodeFields(episodeEntryAt(loaded, 1, 6)).action, '妹妹举起火柴，暂不烧毁')
  assert.equal(episodeFields(episodeEntryAt(loaded, 2, 6)).action, '第二季第6集的另一条任务')

  // 留白清理本集场次，普通修改保留其他集与前提。
  let located = parseMap(serializeMap(doc), project)
  const six = episodeEntryAt(located, 1, 6)
  located = addBeat(located, six.id, { content:'妹妹听见门外铃响，只听铃不看见房东', audience:'观众看见房东站在门外',
    known:'妹妹只听铃，不知道房东已到门外', choice:'妹妹把火柴收回口袋' }).doc
  const secondBeat = addBeat(located, six.id, { content:'无对白收尾，只剩铃声和火柴落地的声音' })
  located = secondBeat.doc
  const beat2 = secondBeat.beat
  const beat1Id = beatEntries(located, six.id)[0].id
  located = moveBeat(located, six.id, beat2.id, -1)
  assert.deepEqual(beatEntries(located, six.id).map(entry => entry.id), [beat2.id, beat1Id])
  const reordered = reorderBeats(located, six.id, [beat1Id, beat2.id])
  assert.deepEqual(beatEntries(reordered, six.id).map(entry => entry.id), [beat1Id, beat2.id])
  const reloadedOrder = parseMap(serializeMap(reordered), project)
  assert.deepEqual(beatEntries(reloadedOrder, episodeEntryAt(reloadedOrder, 1, 6).id).map(entry => entry.id),
    [beat1Id, beat2.id])
  assert.equal(beatFields(beatEntries(reloadedOrder, episodeEntryAt(reloadedOrder, 1, 6).id)[1]).content,
    '无对白收尾，只剩铃声和火柴落地的声音')
  const ep5Before = JSON.stringify(episodeEntryAt(reordered, 1, 5))
  located = updateBeat(reordered, beat1Id, {
    content:'妹妹举起火柴，暂不烧毁。', audience:'观众看见欠条完好，妹妹只听门外铃',
    known:'妹妹只听铃，不知道房东就在门外', choice:'妹妹把火柴收进口袋',
  }).doc
  assert.equal(JSON.stringify(episodeEntryAt(located, 1, 5)), ep5Before)
  assert.equal(updateBeat(located, beat1Id, beatFields(located.entries.find(entry => entry.id === beat1Id))).beat.revision, 2)
  assert.equal(episodeFields(episodeEntryAt(located, 1, 6)).action, '妹妹举起火柴，暂不烧毁')
  const deleted = deleteBeat(located, beat2.id)
  assert.equal(beatEntries(deleted, six.id).length, 1)
  assert.equal(beatEntries(located, six.id).length, 2)

  assert.equal(parseBeatBody(located.entries.find(entry => entry.id === beat1Id).body).content, '妹妹举起火柴，暂不烧毁。')
  assert.equal(parseEpisodeBody(JSON.stringify({ blank:true })).blank, true)
  assert.equal(parseEpisodeBody('{}'), null)
  assert.equal(parseEpisodeBody(json({ action:'   ' })), null)
  assert.equal(parseBeatBody(json({ content:'   ' })), null)

  // 留白和移除只影响本集，其他集不动。
  const blanked = setEpisodePlan(parseMap(serializeMap(located), project), { season:1, episode:6, blank:true })
  assert.equal(beatEntries(blanked, six.id).length, 0)
  assert.equal(episodeFields(episodeEntryAt(blanked, 1, 5)).action, '姐姐改口先不交欠条')
  const removed = removeEpisodePlan(blanked, 1, 6)
  assert.equal(episodeEntryAt(removed, 1, 6), null)
  assert.equal(episodeEntryAt(removed, 1, 5).id, fiveId)
  assert.equal(mapDisplayText(serializeMap(blanked), project).includes('【明确留白】'), true)
})

test('只采用第5、7集时第6集仍是待定，明确承接记录上游版本，其他材料和集不改', () => {
  const project = randomUUID()
  const base = setField(setField(emptyMap(project), 'core', '一张欠条'), 'endpoint', '第 200 集成为宗主')
  let doc = setEpisodePlan(base, { season:1, episode:5, fields:{ action:'手写的第5集旧任务' }, source:{ kind:'author' } })
  doc = setEpisodePlan(doc, { season:1, episode:8, fields:{ action:'第8集未来安排不应进入本次生成材料' }, source:{ kind:'author' } })
  doc = setEpisodePlan(doc, { season:2, episode:6, fields:{ action:'第二季第6集的秘密安排' }, source:{ kind:'author' } })

  const parsed = candidateFrom(json({
    episodes:[
      { episode:5, from:'第4集', action:'姐姐交欠条', result:'房东收下', defer:'', constraint:'', dependsOn:[],
        scenes:[{ content:'递交欠条，手指压住纸角' }] },
      { episode:6, from:'第5集', action:'妹妹举起火柴，暂不烧毁', result:'火柴停在欠条上方', defer:'', constraint:'', dependsOn:[5],
        scenes:[{ content:'妹妹举起火柴，暂不烧毁。', audience:'观众看见欠条完好', known:'妹妹知道内容，房东不知道',
          choice:'妹妹选择暂不烧毁' }, { content:'门外铃响，妹妹只听铃。', audience:'观众看见房东站在门外',
          known:'妹妹只听铃，不知道房东已到门外', choice:'妹妹把火柴收进口袋' }] },
      { episode:7, from:'第6集', action:'房东追租', result:'房东堵门', defer:'', constraint:'', dependsOn:[5],
        scenes:[{ content:'房东拍门追租' }] },
    ],
  }))
  const selected5and7 = applyEpisodeSelection(doc, 1, parsed.episodes, [5, 7], { operation:'op-partial' })
  assert.equal(episodeFields(episodeEntryAt(selected5and7, 1, 5)).action, '姐姐交欠条')
  assert.equal(episodeEntryAt(selected5and7, 1, 6), null)
  assert.equal(episodeState(episodeEntryAt(selected5and7, 1, 6)), '待定')
  assert.equal(episodeFields(episodeEntryAt(selected5and7, 1, 7)).action, '房东追租')
  assert.equal(episodeEntryAt(selected5and7, 1, 8).body, episodeEntryAt(doc, 1, 8).body)
  assert.equal(episodeEntryAt(selected5and7, 2, 6).body, episodeEntryAt(doc, 2, 6).body)
  assert.equal(fieldEntry(selected5and7, 'core').body, '一张欠条')
  assert.equal(episodeEntryAt(selected5and7, 1, 5).source.kind, 'ai')
  assert.equal(episodeEntryAt(selected5and7, 1, 5).source.operation, 'op-partial')
  assert.equal(beatEntries(selected5and7, episodeEntryAt(selected5and7, 1, 5).id).length, 1)
  assert.equal(beatEntries(selected5and7, episodeEntryAt(selected5and7, 1, 7).id).length, 1)
  assert.equal(beatEntries(selected5and7, episodeEntryAt(selected5and7, 1, 8).id).length, 0)

  const bare = candidateFrom(json({ episodes:[{ episode:6, from:'', action:'无事前节拍也能采用集纲',
    result:'', defer:'', constraint:'', dependsOn:[] }] })).episodes[0]
  const bareApplied = applyEpisodeCandidate(selected5and7, 1, bare, { operation:'op-bare' })
  assert.equal(episodeFields(episodeEntryAt(bareApplied, 1, 6)).action, '无事前节拍也能采用集纲')
  assert.equal(beatEntries(bareApplied, episodeEntryAt(bareApplied, 1, 6).id).length, 0)
  assert.equal(JSON.stringify(episodeEntryAt(bareApplied, 1, 7)), JSON.stringify(episodeEntryAt(selected5and7, 1, 7)))

  const ep5 = episodeEntryAt(selected5and7, 1, 5)
  const ep7 = episodeEntryAt(selected5and7, 1, 7)
  const upstream = ep7.dependencies.find(dep => dep.target.entry === ep5.id)
  assert.ok(upstream)
  assert.equal(upstream.target.season, 1)
  assert.equal(upstream.target.episode, 5)
  assert.equal(upstream.revision.number, ep5.revision)
  assert.equal(upstream.revision.entry, ep5.id)

  // 只展开/查看场次不改条目，也不发请求；主动补写只影响选中场。
  const ep6 = applyEpisodeCandidate(selected5and7, 1, parsed.episodes[1], { operation:'op-six' })
  assert.equal(episodeFields(episodeEntryAt(ep6, 1, 6)).action, '妹妹举起火柴，暂不烧毁')
  const six = episodeEntryAt(ep6, 1, 6)
  const beats = beatEntries(ep6, six.id)
  assert.equal(beats.length, 2)
  assert.ok(beatFields(beats[0]).content.includes('举起火柴'))
  assert.ok(beatFields(beats[1]).known.includes('只听铃'))
  const ep7Before = JSON.stringify(episodeEntryAt(ep6, 1, 7))
  const ep5Before = JSON.stringify(episodeEntryAt(ep6, 1, 5))
  const supplement = applySceneCandidate(ep6, 1, { episode:6, beatId:beats[0].id },
    { content:'妹妹举起火柴，暂不烧毁，眼睛盯着门外。', audience:'观众看见火柴没有落下', known:'妹妹只听铃',
      choice:'妹妹决定先不烧' }, { operation:'op-scene' })
  assert.equal(beatFields(beatEntries(supplement, six.id)[0]).content, '妹妹举起火柴，暂不烧毁，眼睛盯着门外。')
  assert.equal(JSON.stringify(beatEntries(supplement, six.id)[1]), JSON.stringify(beats[1]))
  assert.equal(JSON.stringify(episodeEntryAt(supplement, 1, 7)), ep7Before)
  assert.equal(JSON.stringify(episodeEntryAt(supplement, 1, 5)), ep5Before)
  const added = applySceneCandidate(supplement, 1, { episode:6, beatId:null },
    { content:'无对白场，门外铃响后只靠声音收尾' }, { operation:'op-add-scene' })
  assert.equal(beatEntries(added, six.id).length, 3)
  assert.equal(JSON.stringify(episodeEntryAt(added, 1, 7)), ep7Before)

  // 上游改动不自动改写下集已记录的承接版本。
  const ep5Edited = setEpisodePlan(added, { season:1, episode:5,
    fields:{ ...episodeFields(episodeEntryAt(added, 1, 5)), action:'姐姐改口' } })
  const recorded = episodeEntryAt(ep5Edited, 1, 7).dependencies.find(dep => dep.target.entry === ep5.id)
  assert.equal(recorded.revision.number, ep5.revision)
  assert.equal(episodeEntryAt(ep5Edited, 1, 5).revision, ep5.revision + 1)

  // 候选状态：当前可采、已采用、地图更新、总结更新、已停止都不能误标。
  const turn = { kind:'episode-plan', operation:'op-partial', state:'written', base:{ number:3 },
    dependencies:[{ target:seasonDoc(project, 1, 'summary'), revision:{ number:2 } }] }
  assert.equal(episodeCandidateStatus(turn, { project, season:1, summaryRevision:2, mapRevision:3 }).adoptable, true)
  assert.equal(episodeCandidateStatus(turn, { project, season:1, summaryRevision:2, mapRevision:3, mapOperation:'op-partial' }).adopted, true)
  assert.match(episodeCandidateStatus(turn, { project, season:1, summaryRevision:2, mapRevision:4 }).reason, /故事地图已有更新/)
  assert.match(episodeCandidateStatus(turn, { project, season:1, summaryRevision:3, mapRevision:3 }).reason, /灵感总结已有更新/)
  assert.equal(episodeCandidateStatus({ ...turn, state:'stopped' }, { project, season:1, summaryRevision:2, mapRevision:3 }).adoptable, false)
  assert.equal(episodeCandidateStatus({ ...turn, state:'running' }, { project, season:1, summaryRevision:2, mapRevision:3 }).adoptable, false)

  // 坏格式保留原文，不自动变更；越界集号、重复集号、空字段、坏 dependsOn 明确拒绝。
  assert.deepEqual(parseEpisodePlanCandidate('不是 JSON', { episodes:[5] }), { ok:false, raw:'不是 JSON' })
  assert.equal(parseEpisodePlanCandidate(json({ episodes:[{ ...parsed.episodes[0], episode:8 }] }), { episodes:[5, 6, 7] }).ok, false)
  assert.equal(parseEpisodePlanCandidate(json({ episodes:[parsed.episodes[0], parsed.episodes[0]] })).ok, false)
  assert.equal(parseEpisodePlanCandidate(json({ episodes:[{ episode:5, action:'  ' }] })).ok, false)
  assert.equal(parseEpisodePlanCandidate(json({ episodes:[{ ...parsed.episodes[0], dependsOn:['a'] }] })).ok, false)
  assert.equal(parseEpisodePlanCandidate(json({ episodes:[{ episode:5, action:'只排第5集' }] }), { episodes:[5, 6, 7] }).ok, true)
  assert.equal(parseSceneCandidate('乱写', { episode:6 }).ok, false)
  assert.equal(parseSceneCandidate(json({ episode:7, scene:{ content:'收尾' } }), { episode:6 }).ok, false)
  assert.equal(parseSceneCandidate('```json\n' + json({ episode:6, scene:{ content:'只靠声音收尾', audience:'' } }) + '\n```', { episode:6 }).ok, true)
})

test('受控请求只带指定范围材料，有无附注两种提示都不设必填，生成不写正文也不进剧情事实', async t => {
  const env = setup(t)
  const p = env.project
  env.seed(env.summaryTarget(p), '欠条决定一家人能不能留下。')
  env.seed(seasonDoc(p, 1, 'inspiration'), '灵感旧稿秘密不要带入')
  env.seed(seasonDoc(p, 1, 'brief'), '简报秘密不要带入')
  env.seed(seasonDoc(p, 1, 'outline'), '大纲秘密不要带入')
  env.seed(seriesDoc(p, 'characters'), '人物秘密不要带入')
  env.seed(seriesDoc(p, 'world'), '世界观秘密不要带入')
  env.seed(seasonDoc(p, 2, 'summary'), '第二季总结秘密不要带入')
  env.seed(episodeTarget(p, 1, 1), '第一集正文秘密不要带入')
  let doc = setField(setField(emptyMap(p), 'core', '一张欠条决定住处'), 'endpoint', '第 200 集成为宗主')
  doc = setEpisodePlan(doc, { season:1, episode:5, fields:{ action:'姐姐交欠条' }, source:{ kind:'author' } })
  doc = setEpisodePlan(doc, { season:1, episode:8, fields:{ action:'第8集未来安排秘密不要带入' }, source:{ kind:'author' } })
  doc = setEpisodePlan(doc, { season:2, episode:6, fields:{ action:'第二季同号集秘密不要带入' }, source:{ kind:'author' } })
  env.seed(env.mapTarget(p), serializeMap(doc))
  const mapBefore = env.readMap(p)
  const catalogBefore = env.actions.length

  const request = planReq(p, { episodes:[5, 6, 7], annotate:true })
  await env.agent.run(request, () => {})
  assert.equal(env.modelCalls.length, 1)
  const call = env.modelCalls[0]
  assert.equal(call.messages.length, 2)
  assert.ok(call.maxTokens >= 4500)
  const sent = json(call.messages)
  assert.ok(sent.includes('一张欠条决定住处'))
  assert.ok(sent.includes('第 200 集成为宗主'))
  assert.ok(sent.includes('姐姐交欠条'))
  assert.ok(sent.includes('欠条决定一家人能不能留下'))
  for (const secret of ['灵感旧稿秘密', '简报秘密', '大纲秘密', '人物秘密', '世界观秘密', '第二季总结秘密',
    '第一集正文秘密', '第8集未来安排秘密', '第二季同号集秘密'])
    assert.equal(sent.includes(secret), false, secret)
  const system = call.messages[0].content
  assert.ok(system.includes('观众在期待什么') && system.includes('回报') && system.includes('选择或情感'))
  assert.ok(system.includes('不设必填项'))
  assert.ok(system.includes('无对白') && system.includes('只靠声音收尾'))
  assert.ok(system.includes('不要写正文') && system.includes('不推进'))
  assert.ok(system.includes('不擅自补纲'))
  assert.ok(system.includes('全剧转折') && system.includes('篇章转折'))
  assert.ok(system.includes('dependsOn'))
  assert.ok(call.messages[1].content.includes('选中集'))

  assert.deepEqual(env.readMap(p).text, mapBefore.text)
  assert.equal(env.readMap(p).revision.number, mapBefore.revision.number)
  assert.deepEqual(env.room(1, 'map').turns.map(turn => turn.kind), ['episode-plan'])
  const turn = env.room(1, 'map').turns.at(-1)
  assert.equal(turn.state, 'written')
  assert.deepEqual(turn.episodes, [5, 6, 7])
  assert.equal(turn.annotate, true)
  assert.deepEqual(turn.meta.usage, { input:210, output:90 })
  assert.deepEqual(turn.target, { project:p, document:'map' })
  assert.equal(turn.base.number, mapBefore.revision.number)
  assert.equal(parseEpisodePlanCandidate(turn.body, { episodes:turn.episodes }).ok, true)
  // 没有写任何正文或推进正式集号：作品库只有原来的地图和总结，没有新增分集文档。
  const savedTargets = env.actions.filter(command => command.action === 'save').map(command => command.target)
  assert.equal(savedTargets.length, 0)
  assert.equal(env.pageOf(episodeTarget(p, 1, 5)).status, 'empty')
  assert.equal(env.actions.length > catalogBefore, true)

  // 同一请求重放不再调模型。
  await env.make(async () => { throw new Error('重放不应再调模型') }).run(request, () => {})
  assert.equal(env.modelCalls.length, 1)

  // 不带附注的对照请求：仍提示期待/回报/人物变化且非必填，但输出格式不加 scenes。
  env.setReply(async ({ messages }, emit) => {
    const text = json(messages)
    assert.ok(messages[0].content.includes('观众在期待什么') && messages[0].content.includes('回报'))
    assert.ok(messages[0].content.includes('选择或情感'))
    assert.ok(messages[0].content.includes('不设必填项'))
    assert.equal(messages[0].content.includes('"scenes":[{"content"'), false)
    assert.equal(text.includes('第8集未来安排秘密'), false)
    emit(json({ episodes:[{ episode:5, from:'', action:'不附场次的一版', result:'', defer:'', constraint:'', dependsOn:[] }] }))
    return { status:'written', usage:{ input:100, output:20 }, reported:'fixture' }
  })
  await env.agent.run(planReq(p, { episodes:[5], annotate:false, prompt:'只排第5集，不要附注。',
    after:turn.operation }), () => {})
  assert.equal(env.modelCalls.length, 2)
  const noAnnotate = env.room(1, 'map').turns.at(-1)
  assert.equal(noAnnotate.annotate, false)
  assert.equal(parseEpisodePlanCandidate(noAnnotate.body, { episodes:[5] }).episodes[0].scenes.length, 0)
  assert.equal(env.readMap(p).revision.number, mapBefore.revision.number)
})

test('部分采用、取消、重开与恢复保留作者稿；旧候选不覆盖作者更新，坏格式原文与用量保留', async t => {
  const env = setup(t, { file:'reopen' })
  const p = env.project
  env.seed(env.summaryTarget(p), '欠条决定一家人能不能留下。')
  env.seed(env.mapTarget(p), serializeMap(setField(emptyMap(p), 'core', '一张欠条决定住处')))
  const map = env.mapTarget(p)
  const mapBefore = env.readMap(p)

  const request = planReq(p)
  await env.agent.run(request, () => {})
  assert.equal(env.modelCalls.length, 1)
  const turn = env.room(1, 'map').turns.at(-1)
  const parsed = candidateFrom(turn.body, turn.episodes)
  assert.equal(env.readMap(p).text, mapBefore.text)

  // 先验证取消：候选只是留在本机，不采用时正式地图完全没动。
  assert.equal(env.readMap(p).revision.number, mapBefore.revision.number)

  // 部分采用：只勾 5、7 集；同一次采用只写一次地图版本，6 仍待定。
  const adoptedDoc = applyEpisodeSelection(parseMap(env.readMap(p).text, p), 1, parsed.episodes, [5, 7], {
    operation:turn.operation, source:{ summary:{ season:1, revision:1 } },
  })
  const adopted = await env.agent.accept({ project:p, season:1, part:'map', operation:turn.operation,
    text:serializeMap(adoptedDoc) })
  assert.equal(adopted.ok, true)
  assert.equal(adopted.value.revision.number, 2)
  assert.equal(adopted.value.receipt.operation, turn.operation)
  const stored = parseMap(adopted.value.text, p)
  assert.equal(episodeFields(episodeEntryAt(stored, 1, 5)).action, '姐姐把欠条递给房东，换三天宽限')
  assert.equal(episodeEntryAt(stored, 1, 6), null)
  assert.equal(episodeFields(episodeEntryAt(stored, 1, 7)).action, '房东上门追租')
  assert.equal(episodeFields(episodeEntryAt(stored, 1, 5)).action.includes('烧毁'), false)
  assert.equal(fieldEntry(stored, 'core').body, '一张欠条决定住处')
  assert.deepEqual((await env.shelf({ action:'history', target:map })).value.length, 2)
  assert.equal(env.readMap(p).text, adopted.value.text)

  // 同一操作同文重放返回原写入，不重复推进版本。
  const replayed = await env.agent.accept({ project:p, season:1, part:'map', operation:turn.operation,
    text:adopted.value.text })
  assert.equal(replayed.ok, true)
  assert.equal(replayed.value.text, adopted.value.text)
  assert.equal((await env.shelf({ action:'history', target:map })).value.length, 2)

  // 采用后只改第 6 集为作者原话，不动第 5、7 集和其他条目；保存后重开仍读回。
  let doc6 = setEpisodePlan(stored, { season:1, episode:6,
    fields:{ from:'第5集交欠条', action:'妹妹举起火柴，暂不烧毁', result:'火柴没落下', defer:'欠条还在', constraint:'第7集仍在' },
    source:{ kind:'author' }, dependencies:resolveEpisodeDependencies(stored, 1, [5], 6) })
  doc6 = addBeat(doc6, episodeEntryAt(doc6, 1, 6).id, {
    content:'妹妹举起火柴，暂不烧毁，只听门外铃响。', audience:'观众看见欠条完好；妹妹只听铃',
    known:'妹妹只听铃，不知道房东已到门外', choice:'妹妹选择先不烧',
  }, { source:{ kind:'author' } }).doc
  const saved6 = await env.shelf({ action:'save', target:map, operation:randomUUID(),
    base:env.readMap(p).revision, text:serializeMap(doc6) })
  assert.equal(saved6.ok, true)
  assert.equal(episodeEntryAt(parseMap(saved6.value.text, p), 1, 5).body,
    episodeEntryAt(stored, 1, 5).body)
  assert.equal(episodeEntryAt(parseMap(saved6.value.text, p), 1, 7).body,
    episodeEntryAt(stored, 1, 7).body)
  assert.equal(episodeFields(episodeEntryAt(parseMap(saved6.value.text, p), 1, 6)).action, '妹妹举起火柴，暂不烧毁')
  assert.equal(episodeEntryAt(parseMap(saved6.value.text, p), 1, 6).dependencies.some(dep =>
    dep.target.entry === episodeEntryAt(stored, 1, 5).id), true)
  assert.equal(episodeEntryAt(parseMap(saved6.value.text, p), 1, 6).dependencies.some(dep =>
    dep.target.document === 'summary'), false, '读过的总结不算集纲剧情依赖')
  assert.equal((await env.shelf({ action:'history', target:map })).value.length, 3)

  // 同一候选操作换成另一份文字仍是 operation_conflict，不会覆盖作者新稿。
  const conflict = await env.agent.accept({ project:p, season:1, part:'map', operation:turn.operation,
    text:serializeMap(applyEpisodeSelection(parseMap(env.readMap(p).text, p), 1, parsed.episodes, [6],
      { operation:turn.operation })) })
  assert.equal(conflict.ok, false)
  assert.equal(conflict.value.code, 'operation_conflict')
  assert.equal(env.readMap(p).text, saved6.value.text)

  // 地图又更新后，未采用的后端候选因 base 不匹配被拦住，也不覆盖作者新稿。
  env.setReply(async ({ messages }, emit) => {
    emit(json({ episodes:[{ episode:6, from:'', action:'按旧地图排的一版', result:'', defer:'', constraint:'', dependsOn:[] }] }))
    return { status:'written', usage:{ input:80, output:35 }, reported:'fixture' }
  })
  await env.agent.run(planReq(p, { episodes:[6], annotate:false, prompt:'按当前地图再排第6集。',
    after:turn.operation }), () => {})
  const staleBaseTurn = env.room(1, 'map').turns.at(-1)
  const authorEdit = setEpisodePlan(parseMap(env.readMap(p).text, p), { season:1, episode:6,
    fields:{ ...episodeFields(episodeEntryAt(parseMap(env.readMap(p).text, p), 1, 6)), action:'作者手改：妹妹举起火柴，暂不烧毁' } })
  const authorEditSaved = await env.shelf({ action:'save', target:map, operation:randomUUID(),
    base:env.readMap(p).revision, text:serializeMap(authorEdit) })
  assert.equal(authorEditSaved.ok, true)
  const staleBaseDoc = applyEpisodeSelection(parseMap(env.readMap(p).text, p), 1,
    parseEpisodePlanCandidate(staleBaseTurn.body, { episodes:[6] }).episodes, [6], { operation:staleBaseTurn.operation })
  const staleByBase = await env.agent.accept({ project:p, season:1, part:'map', operation:staleBaseTurn.operation,
    text:serializeMap(staleBaseDoc) })
  assert.equal(staleByBase.ok, false)
  assert.equal(staleByBase.value.code, 'edited')
  assert.equal(env.readMap(p).text, authorEditSaved.value.text)
  assert.equal(episodeFields(episodeEntryAt(parseMap(env.readMap(p).text, p), 1, 6)).action,
    '作者手改：妹妹举起火柴，暂不烧毁')

  // 重新生成一版，仅改总结后旧候选仍被 stale_inputs 拦住。
  env.setReply(async ({ messages }, emit) => {
    emit(json({ episodes:[{ episode:6, from:'', action:'按新总结改写', result:'', defer:'', constraint:'', dependsOn:[] }] }))
    return { status:'written', usage:{ input:80, output:35 }, reported:'fixture' }
  })
  await env.agent.run(planReq(p, { episodes:[6], annotate:false, prompt:'再排第6集。',
    after:staleBaseTurn.operation }), () => {})
  const freshTurn = env.room(1, 'map').turns.at(-1)
  env.seed(env.summaryTarget(p), '欠条决定一家人能不能留下，妹妹已经知道欠条是假的。')
  const staleSummaryDoc = applyEpisodeSelection(parseMap(env.readMap(p).text, p), 1,
    parseEpisodePlanCandidate(freshTurn.body, { episodes:[6] }).episodes, [6], { operation:freshTurn.operation })
  const staleSummary = await env.agent.accept({ project:p, season:1, part:'map', operation:freshTurn.operation,
    text:serializeMap(staleSummaryDoc) })
  assert.equal(staleSummary.ok, false)
  assert.equal(staleSummary.value.code, 'stale_inputs')
  assert.equal(env.readMap(p).text, authorEditSaved.value.text)
  assert.equal(episodeCandidateStatus(freshTurn, { project:p, season:1, summaryRevision:2,
    mapRevision:env.readMap(p).revision.number }).adoptable, false)

  // 坏格式原文原样保留，手动整理不会自动追加模型收费。
  env.setReply(async ({ messages }, emit) => {
    emit('{"episodes":[{"episode":6,"action":"写到一半')
    return { status:'written', usage:{ input:37, output:13 }, reported:'fixture' }
  })
  await env.agent.run(planReq(p, { episodes:[6], annotate:false, prompt:'给坏格式。',
    after:freshTurn.operation }), () => {})
  const badTurn = env.room(1, 'map').turns.at(-1)
  assert.equal(parseEpisodePlanCandidate(badTurn.body, { episodes:[6] }).ok, false)
  assert.equal(parseEpisodePlanCandidate(badTurn.body, { episodes:[6] }).raw, badTurn.body)
  assert.deepEqual(badTurn.meta.usage, { input:37, output:13 })
  const callsBefore = env.modelCalls.length
  const manual = setEpisodePlan(parseMap(env.readMap(p).text, p), { season:1, episode:6,
    fields:episodeFields(episodeEntryAt(parseMap(env.readMap(p).text, p), 1, 6)), source:{ kind:'author' } })
  const manualSaved = await env.shelf({ action:'save', target:map, operation:randomUUID(),
    base:env.readMap(p).revision, text:serializeMap(manual) })
  assert.equal(manualSaved.ok, true)
  assert.equal(env.modelCalls.length, callsBefore)
  assert.equal(env.readMap(p).text, manualSaved.value.text)

  // 中断保留片段和用量，不能采用；重开后回合和地图仍在。
  const stop = new AbortController()
  env.setReply(async ({ messages }, emit) => {
    emit('{"episodes":[{"episode":6,"action":"中断前片段')
    stop.abort()
    return { status:'written', usage:{ input:42, output:11 }, reported:'fixture' }
  })
  await env.agent.run(planReq(p, { episodes:[6], annotate:false, prompt:'停一下。',
    after:badTurn.operation }), () => {}, stop.signal)
  const stopped = env.room(1, 'map').turns.at(-1)
  assert.equal(stopped.state, 'stopped')
  assert.equal(stopped.body, '{"episodes":[{"episode":6,"action":"中断前片段')
  assert.deepEqual(stopped.meta.usage, { input:42, output:11 })
  assert.equal(episodeCandidateStatus(stopped, { project:p, season:1, summaryRevision:2,
    mapRevision:env.readMap(p).revision.number }).adoptable, false)

  // 中途失败保留已收片段，不覆盖地图，也不能被当成候选采用。
  env.setReply(async ({ messages }, emit) => {
    emit('{"episodes":[{"episode":6,')
    throw new Error('网关中途断开')
  })
  await assert.rejects(env.agent.run(planReq(p, { episodes:[6], annotate:false, prompt:'中途失败。',
    after:stopped.operation }), () => {}), /网关中途断开/)
  const interrupted = env.room(1, 'map').turns.at(-1)
  assert.equal(interrupted.state, 'interrupted')
  assert.equal(interrupted.body, '{"episodes":[{"episode":6,')
  assert.equal(episodeCandidateStatus(interrupted, { project:p, season:1, summaryRevision:2,
    mapRevision:env.readMap(p).revision.number }).adoptable, false)
  assert.equal(env.readMap(p).text, manualSaved.value.text)
  const callsBeforeReopen = env.modelCalls.length
  const reopened = env.reopen()
  const turns = reopened.room({ project:p, season:1, part:'map' }).turns
  assert.equal(turns.length, 6)
  assert.equal(turns.at(-2).operation, stopped.operation)
  assert.equal(turns.at(-1).operation, interrupted.operation)
  assert.equal(turns.at(-1).body, interrupted.body)
  assert.equal(env.modelCalls.length, callsBeforeReopen)
  const reopenedDoc = parseMap(env.readMap(p).text, p)
  assert.equal(episodeFields(episodeEntryAt(reopenedDoc, 1, 6)).action, '作者手改：妹妹举起火柴，暂不烧毁')
  assert.equal(episodeFields(episodeEntryAt(reopenedDoc, 1, 5)).action, '姐姐把欠条递给房东，换三天宽限')
  assert.equal(episodeFields(episodeEntryAt(reopenedDoc, 1, 7)).action, '房东上门追租')
})

test('主动补写选中场只读目标集和该场，采用后其他场、其他集与集纲不变', async t => {
  const env = setup(t)
  const p = env.project
  env.seed(env.summaryTarget(p), '欠条决定一家人能不能留下。')
  env.seed(seasonDoc(p, 1, 'inspiration'), '旧灵感秘密不要带入')
  env.seed(episodeTarget(p, 1, 1), '正文秘密不要带入')
  let doc = setField(emptyMap(p), 'core', '一张欠条决定住处')
  doc = setEpisodePlan(doc, { season:1, episode:5, fields:{ action:'第5集秘密安排' }, source:{ kind:'author' } })
  doc = setEpisodePlan(doc, { season:1, episode:6,
    fields:{ from:'第5集', action:'妹妹盯着欠条', result:'还没点火', defer:'欠条在手', constraint:'不要早烧' },
    source:{ kind:'author' } })
  const six = episodeEntryAt(doc, 1, 6)
  const first = addBeat(doc, six.id, { content:'妹妹举起火柴，暂不烧毁', audience:'观众看见欠条完好',
    known:'妹妹知道欠条内容', choice:'妹妹犹豫' }, { source:{ kind:'author' } })
  doc = first.doc
  const second = addBeat(doc, six.id, { content:'门外铃响，妹妹只听铃', audience:'观众看见房东站在门外',
    known:'妹妹只听铃，不知道房东已到门外', choice:'妹妹收起火柴' }, { source:{ kind:'author' } })
  doc = second.doc
  doc = setEpisodePlan(doc, { season:1, episode:7, fields:{ action:'第7集秘密安排' }, source:{ kind:'author' } })
  env.seed(env.mapTarget(p), serializeMap(doc))
  const before = env.readMap(p)

  env.setReply(async ({ messages }, emit) => {
    assert.equal(messages.length, 2)
    const system = messages[0].content
    assert.equal(typeof system, 'string')
    assert.ok(system.includes('全剧转折') && system.includes('篇章转折'))
    assert.ok(system.includes('无对白') && system.includes('只靠声音收尾'))
    assert.ok(system.includes('不要写正文') && system.includes('不推进'))
    const sent = json(messages)
    assert.ok(sent.includes('一张欠条决定住处'))
    assert.ok(sent.includes('妹妹盯着欠条'))
    assert.ok(sent.includes('妹妹举起火柴，暂不烧毁'))
    assert.ok(sent.includes('欠条决定一家人能不能留下'))
    for (const secret of ['第5集秘密安排', '第7集秘密安排', '门外铃响，妹妹只听铃', '旧灵感秘密', '正文秘密'])
      assert.equal(sent.includes(secret), false, secret)
    emit(json({ episode:6, scene:{ content:'补写后的动作', audience:'观众看见欠条完好',
      known:'妹妹只听铃', choice:'妹妹决定先不烧' } }))
    return { status:'written', usage:{ input:66, output:22 }, reported:'fixture' }
  })
  const request = { project:p, season:1, part:'map', operation:randomUUID(), kind:'episode-plan',
    prompt:'只补写这一场，允许无对白。', after:null,
    scene:{ episode:6, beatId:first.beat.id, content:'妹妹举起火柴，暂不烧毁' } }
  await env.agent.run(request, () => {})
  assert.equal(env.modelCalls.length, 1)
  const turn = env.room(1, 'map').turns.at(-1)
  assert.deepEqual(turn.scene, request.scene)
  assert.equal(turn.episodes, undefined)
  assert.equal(env.readMap(p).text, before.text)
  const parsed = parseSceneCandidate(turn.body, { episode:6 })
  assert.equal(parsed.ok, true)
  const next = applySceneCandidate(parseMap(env.readMap(p).text, p), 1,
    { episode:6, beatId:first.beat.id }, parsed.scene, { operation:turn.operation })
  const saved = await env.agent.accept({ project:p, season:1, part:'map', operation:turn.operation,
    text:serializeMap(next) })
  assert.equal(saved.ok, true)
  const stored = parseMap(saved.value.text, p)
  const storedSix = episodeEntryAt(stored, 1, 6)
  const storedBeats = beatEntries(stored, storedSix.id)
  assert.equal(storedBeats.length, 2)
  assert.equal(beatFields(storedBeats[0]).content, '补写后的动作')
  assert.equal(beatFields(storedBeats[0]).choice, '妹妹决定先不烧')
  assert.equal(beatFields(storedBeats[1]).content, '门外铃响，妹妹只听铃')
  assert.equal(JSON.stringify(episodeEntryAt(stored, 1, 5)), JSON.stringify(episodeEntryAt(doc, 1, 5)))
  assert.equal(JSON.stringify(episodeEntryAt(stored, 1, 7)), JSON.stringify(episodeEntryAt(doc, 1, 7)))
  assert.equal(storedSix.revision, episodeEntryAt(doc, 1, 6).revision)
  assert.equal(storedBeats[0].revision, 2)
  assert.equal(storedBeats[1].revision, 1)
})

test('只有前提、终点和手写第5集也能保存重开；同名作品与跨季同号集互不串版', async t => {
  const env = setup(t, { file:'minimal', title:'同名作品' })
  const p = env.project
  const other = randomUUID()
  env.addBook(other, '同名作品')
  env.seed(env.summaryTarget(other), '乙作品总结秘密。')
  let otherDoc = setEpisodePlan(emptyMap(other), { season:1, episode:5, fields:{ action:'乙作品第5集任务' } })
  otherDoc = setEpisodePlan(otherDoc, { season:1, episode:6, fields:{ action:'乙作品第6集任务' } })
  env.seed(env.mapTarget(other), serializeMap(otherDoc))

  let minimal = setField(emptyMap(p), 'core', '一张欠条决定住处')
  minimal = setField(minimal, 'endpoint', '第 200 集成为宗主', { position:{ season:2, episode:10 } })
  minimal = setEpisodePlan(minimal, { season:1, episode:5, fields:{ action:'姐姐交欠条' }, source:{ kind:'author' } })
  assert.equal(minimal.entries.length, 3)
  assert.deepEqual(episodeEntryAt(minimal, 1, 5).position, { season:1, episode:5 })
  assert.equal(minimal.entries.some(entry => ['arc', 'structure'].includes(entry.layer) && entry.kind !== 'endpoint'), false)
  assert.equal(beatEntries(minimal, episodeEntryAt(minimal, 1, 5).id).length, 0)
  const saved = await env.shelf({ action:'save', target:env.mapTarget(p), operation:randomUUID(),
    base:{ project:p, season:'series', entry:'map', number:0 }, text:serializeMap(minimal) })
  assert.equal(saved.ok, true)
  assert.equal(env.modelCalls.length, 0)

  const reopened = env.reopen()
  const loaded = parseMap(env.readMap(p).text, p)
  assert.equal(fieldEntry(loaded, 'core').body, '一张欠条决定住处')
  assert.equal(fieldEntry(loaded, 'endpoint').position.episode, 10)
  assert.equal(episodeFields(episodeEntryAt(loaded, 1, 5)).action, '姐姐交欠条')
  assert.equal(episodeEntryAt(loaded, 1, 6), null)
  assert.equal(episodeState(episodeEntryAt(loaded, 1, 6)), '待定')
  assert.equal(beatEntries(loaded, episodeEntryAt(loaded, 1, 5).id).length, 0)
  assert.equal(loaded.entries.some(entry => entry.layer === 'arc' || entry.kind === 'chapter'), false)
  assert.equal(episodeEntries(loaded, 1).length, 1)
  assert.equal(loaded.entries.some(entry => entry.position?.season === 2 && entry.layer !== 'structure'), false)

  // 同名另一作品不串版。
  const otherLoaded = parseMap(env.readMap(other).text, other)
  assert.equal(episodeFields(episodeEntryAt(otherLoaded, 1, 5)).action, '乙作品第5集任务')
  assert.equal(episodeFields(episodeEntryAt(otherLoaded, 1, 6)).action, '乙作品第6集任务')
  assert.equal(fieldEntry(otherLoaded, 'core'), undefined)
  assert.equal(reopened.room({ project:other, season:1, part:'map' }).turns.length, 0)
  assert.equal(reopened.room({ project:p, season:1, part:'map' }).turns.length, 0)

  // 跨季同号集彼此独立，写入第二季第6集不覆盖第一季第6集。
  let cross = setEpisodePlan(loaded, { season:1, episode:6, fields:{ action:'第一季第6集任务' } })
  cross = setEpisodePlan(cross, { season:2, episode:6, fields:{ action:'第二季第6集任务' } })
  assert.equal(episodeFields(episodeEntryAt(cross, 1, 6)).action, '第一季第6集任务')
  assert.equal(episodeFields(episodeEntryAt(cross, 2, 6)).action, '第二季第6集任务')
  assert.equal(episodeEntries(cross, 1).length, 2)
  assert.equal(episodeEntries(cross, 2).length, 1)
  assert.equal(EPISODE_FIELDS.length, 5)
  assert.equal(BEAT_FIELDS.length, 4)
})