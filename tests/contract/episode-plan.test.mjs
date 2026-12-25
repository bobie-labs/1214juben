import { candidateStatus } from '../../apps/desktop/planning/candidate-core.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { planningBook, episodeTarget, seasonDoc, seriesDoc } from './planning-book.mjs'
import {
  BEAT_FIELDS, EPISODE_FIELDS, addBeat, applyEpisodeCandidate, applyEpisodeSelection, applySceneCandidate,
  authorizationOf, beatEntries, beatFields, beatScenes, deleteBeat, episodeAdoptionStored, episodeEntries, episodeEntryAt, episodeFields,
  episodePlanText, episodeState, episodeWritingPlan, mapDisplayText, moveBeat, parseBeatBody, parseEpisodeBody,
  parseEpisodePlanCandidate, parseKnowledgeChange, parseSceneCandidate, removeEpisodePlan, reorderBeats, resolveEpisodeDependencies,
  setEpisodePlan, updateBeat,
} from '../../apps/desktop/planning/episode-plan-core.mjs'
import { analyzeImpact } from '../../apps/desktop/planning/impact-core.mjs'
import { emptyMap, fieldEntry, parseMap, serializeMap, setField } from '../../apps/desktop/planning/story-map-core.mjs'
import { setStage } from '../../apps/desktop/planning/structure-core.mjs'
import { setArc, setEpisodeArc } from '../../apps/desktop/planning/arc-core.mjs'
import { startPreview } from '../../ops/preview/host.mjs'
function setup(t, { file = ':memory:', title = '欠条' } = {}) {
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
  return planningBook(t, { file, title, response:candidate, usage })
}

const json = value => JSON.stringify(value)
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

function selectionFixture(t, state = '待定', options = {}) {
  const env = setup(t, options)
  const p = env.project
  const other = randomUUID()
  env.addBook(other)
  env.seed(env.mapTarget(other), serializeMap(setField(emptyMap(other), 'core', '同名另一本')))
  const untouched = env.readMap(other)
  env.seed(env.summaryTarget(), '姐姐必须保住住处。')
  let doc = setField(emptyMap(p), 'core', '一张欠条决定住处')
  doc = setEpisodePlan(doc, { season:2, episode:5, fields:{ action:'次季原稿' } })
  if (state === '手稿') {
    doc = setEpisodePlan(doc, { season:1, episode:6, fields:{ action:'手写原稿' } })
    doc = addBeat(doc, episodeEntryAt(doc, 1, 6).id, { content:'原有场次' }).doc
  }
  if (state === '留白') doc = setEpisodePlan(doc, { season:1, episode:6, blank:true })
  const before = env.seed(env.mapTarget(), serializeMap(doc))
  const request = planReq(p)
  function selection(selected = [5, 7]) {
    const turn = env.room().turns.at(-1)
    return { project:p, season:1, part:'map', operation:turn.operation, selected }
  }
  return { env, request, before, selection, other, untouched }
}

function longMapDoc(project, count) {
  let doc = setField(setField(emptyMap(project), 'core', '一张欠条决定一家人的住处'),
    'endpoint', '最后一集拿回租约', { position:{ season:1, episode:count } })
  for (let episode = 1; episode <= count; episode++)
    doc = setEpisodePlan(doc, { season:1, episode, fields:{
      from:'接上集', action:'递欠条', result:'保住', defer:'', constraint:'下集',
    }, source:{ kind:'author' } })
  return doc
}

function longFixture(t, count) {
  const candidate = { episodes:[{
    episode:5, from:'第4集结尾欠条被房东收走', action:'姐姐把欠条递给房东，换三天宽限',
    result:'房东收下欠条，答应三天后再来', defer:'妹妹还不知道欠条内容',
    constraint:'第6集前欠条在房东手里', dependsOn:[],
    scenes:[{ content:'姐姐把欠条推到桌上，手指压着纸角。', audience:'观众看见欠条上的金额',
      known:'房东知道，妹妹不知道', choice:'姐姐选择先保住住处' }],
  }] }
  const env = planningBook(t, { title:`长剧${count}`, response:candidate, usage:{ input:210, output:90 } })
  const p = env.project
  env.seed(env.summaryTarget(), '姐姐必须保住住处。')
  const before = env.seed(env.mapTarget(), serializeMap(longMapDoc(p, count), p))
  const request = { project:p, season:1, part:'map', operation:randomUUID(), kind:'episode-plan',
    prompt:'只排第5集：姐姐把欠条递给房东，换三天宽限。', after:null, episodes:[5], annotate:true }
  const selection = () => ({ project:p, season:1, part:'map',
    operation:env.room().turns.at(-1).operation, selected:[5] })
  return { env, project:p, before, request, selection }
}

for (const state of ['手稿', '留白', '待定']) {
  test('会话只采用 5 和 7，保留第 6 集' + state, async t => {
    const { env, request, before, selection, other, untouched } = selectionFixture(t, state)
    await env.agent.run(request, () => {})
    const input = selection()
    assert.equal(Object.hasOwn(input, 'text'), false, '页面只交选择意图，不手拼地图')
    const saved = await env.agent.accept(input)
    assert.equal(saved.ok, true)
    assert.equal(saved.value.revision.number, before.revision.number + 1)
    assert.equal(saved.value.receipt.operation, request.operation)
    assert.equal(saved.value.adoption.state, 'saved')
    assert.equal(saved.value.text, env.readMap().text)
    const after = parseMap(env.readMap().text, env.project)
    for (const entry of parseMap(before.text, env.project).entries) {
      assert.deepEqual(after.entries.find(item => item.id === entry.id), entry)
    }
    if (state === '待定') assert.equal(episodeEntryAt(after, 1, 6), null)
    if (state === '留白') assert.equal(episodeFields(episodeEntryAt(after, 1, 6)).blank, true)
    if (state === '手稿') {
      assert.equal(episodeFields(episodeEntryAt(after, 1, 6)).action, '手写原稿')
      assert.equal(beatFields(beatEntries(after, episodeEntryAt(after, 1, 6).id)[0]).content, '原有场次')
    }
    for (const ep of [5, 7]) {
      assert.ok(episodeEntryAt(after, 1, ep))
      assert.equal(episodeEntryAt(after, 1, ep).source.operation, request.operation)
    }
    assert.deepEqual(env.readMap(other), untouched)
    assert.equal(env.actions.filter(a => a.action === 'save').length, 1)
    assert.equal(env.modelCalls.length, 1)
  })
}

test('200 集长地图只采用第5集经原保存入口落一次，重放不另存', async t => {
  const { env, project, before, request, selection } = longFixture(t, 200)
  assert.ok(before.text.length > 48_000, '200 集地图应超过外部正文 48,000 码元上限')
  await env.agent.run(request, () => {})
  const saves = () => env.actions.filter(a => a.action === 'save').length
  const saved = await env.agent.accept(selection())
  assert.equal(saved.ok, true)
  assert.equal(saved.value.adoption.state, 'saved')
  assert.equal(saved.value.revision.number, before.revision.number + 1)
  assert.equal(saved.value.receipt.operation, request.operation)
  assert.ok(saved.value.text.length > 48_000)
  assert.equal(saved.value.text, env.readMap().text)
  const after = parseMap(saved.value.text, project)
  assert.equal(episodeEntries(after, 1).length, 200)
  const adopted = episodeEntryAt(after, 1, 5)
  assert.equal(adopted.source.operation, request.operation)
  assert.match(episodeFields(adopted).action, /换三天宽限/)
  assert.equal(beatEntries(after, adopted.id).length, 1)
  assert.ok(episodeEntryAt(after, 1, 200))
  assert.equal(saves(), 1)
  assert.equal((await env.shelf({ action:'history', target:env.mapTarget() })).value.length, 2)

  const replay = await env.agent.accept(selection())
  assert.equal(replay.ok, true)
  assert.equal(replay.value.adoption.state, 'replayed')
  assert.equal(replay.value.revision.number, saved.value.revision.number)
  assert.equal(replay.value.text, saved.value.text)
  assert.equal(saves(), 1)
  assert.equal(env.modelCalls.length, 1)
})

test('20 集地图仍按原入口保存一次', async t => {
  const { env, before, request, selection } = longFixture(t, 20)
  assert.ok(before.text.length < 48_000)
  await env.agent.run(request, () => {})
  const saved = await env.agent.accept(selection())
  assert.equal(saved.ok, true)
  assert.equal(saved.value.adoption.state, 'saved')
  assert.equal(saved.value.revision.number, before.revision.number + 1)
  assert.equal(env.actions.filter(a => a.action === 'save').length, 1)
  assert.equal(episodeEntries(parseMap(saved.value.text, env.project), 1).length, 20)
})

test('双击同一选择只落库一次，顺序重放不重拼，换选择明确拒绝', async t => {
  const { env, request, before, selection } = selectionFixture(t)
  await env.agent.run(request, () => {})
  const lookups = () => env.actions.filter(a => a.action === 'lookup').length
  const slow = env.make({ storage: async command => {
    if (command.action === 'save' && command.operation === request.operation)
      await new Promise(resolve => setImmediate(resolve))
    return env.shelf(command)
  } })
  const [one, two] = await Promise.all([slow.accept(selection()), slow.accept(selection())])
  assert.equal(one.ok, true)
  assert.equal(two.ok, true)
  assert.equal(one.value.text, two.value.text)
  assert.equal(one.value.revision.number, before.revision.number + 1)
  assert.equal(one.value.receipt.operation, request.operation)
  assert.equal(env.actions.filter(a => a.action === 'save').length, 1)
  assert.equal(lookups(), 1)

  const savedText = one.value.text
  const replay = await slow.accept(selection())
  assert.equal(replay.ok, true)
  assert.equal(replay.value.adoption.state, 'replayed')
  assert.equal(replay.value.text, savedText)
  assert.equal(env.actions.filter(a => a.action === 'save').length, 1)
  assert.equal(lookups(), 2, '正式保存后由落库记录核对，内存不保留整张地图')

  const changed = await slow.accept(selection([5]))
  assert.equal(changed.ok, false)
  assert.equal(changed.value.code, 'selection_conflict')
  assert.equal(env.readMap().text, savedText)
  assert.equal(env.actions.filter(a => a.action === 'save').length, 1)
  assert.equal(lookups(), 3, '换选择重新查落库后拒绝，不依赖内存副本')
  assert.equal((await env.shelf({ action:'history', target:env.mapTarget() })).value.length, 2)
  assert.equal(env.modelCalls.length, 1)
})

test('生成中手改地图，旧选择无法覆盖新稿', async t => {
  const { env, request, before, selection } = selectionFixture(t)
  let manual
  env.setReply(async (_, emit) => {
    const changed = setField(parseMap(before.text, env.project), 'core', '作者手改')
    manual = env.seed(env.mapTarget(), serializeMap(changed))
    emit(JSON.stringify({ episodes:[5,6,7].map(episode => ({
      episode, from:'', action:'追租', result:'', defer:'', constraint:'', dependsOn:[], scenes:[],
    })) }))
    return { status:'written', usage:{ input:20, output:10 }, reported:'fixture' }
  })
  await env.agent.run(request, () => {})
  const response = await env.agent.accept(selection())
  assert.equal(response.ok, false)
  assert.equal(response.value.code, 'edited')
  assert.match(response.value.message, /故事地图已有更新/)
  assert.deepEqual(env.readMap(), manual)
  assert.equal(env.actions.filter(a => a.action === 'save').length, 0)
  assert.equal(env.room().turns.at(-1).operation, request.operation)
  assert.equal(env.modelCalls.length, 1)
})

test('读回中断按原操作号核对落库确认已存，不重拼不重写', async t => {
  const { env, request, before, selection } = selectionFixture(t)
  await env.agent.run(request, () => {})
  let written = false
  let failedRead = false
  const agent = env.make({ storage:async command => {
    if (command.action === 'read' && command.target?.document === 'map' && written && !failedRead) {
      failedRead = true
      return { ok:false, value:{ code:'offline' } }
    }
    const result = await env.shelf(command)
    if (command.action === 'save' && command.operation === request.operation && result.ok) written = true
    return result
  } })
  const baseActions = env.actions.length
  const saved = await agent.accept(selection())
  assert.equal(saved.ok, true)
  assert.equal(saved.value.adoption.state, 'verified')
  assert.match(saved.value.adoption.message, /核对|读回/)
  const used = env.actions.slice(baseActions)
  const receipt = await env.shelf({ action:'lookup', target:env.mapTarget(), operation:request.operation })
  assert.equal(receipt.ok, true)
  assert.equal(receipt.value.text, saved.value.text)
  assert.equal(receipt.value.revision.number, before.revision.number + 1)
  assert.deepEqual(receipt.value, env.readMap())
  assert.equal(used.filter(a => a.action === 'save').length, 1)
  assert.equal(used.filter(a => a.action === 'lookup').length, 2)
  assert.equal(failedRead, true)
  assert.equal(env.modelCalls.length, 1)
  assert.deepEqual(env.room().turns.at(-1).meta.usage, { input:210, output:90 })
})

test('读回中断且查不清时保留候选待核，恢复后核对落库不重拼不重写', async t => {
  const { env, request, before, selection } = selectionFixture(t)
  await env.agent.run(request, () => {})
  let offline = false
  const agent = env.make({ storage:async command => {
    if (offline && ['read', 'lookup'].includes(command.action))
      return { ok:false, value:{ code:'offline' } }
    const result = await env.shelf(command)
    if (command.action === 'save' && command.operation === request.operation && result.ok) offline = true
    return result
  } })
  const first = await agent.accept(selection())
  assert.equal(first.ok, false)
  assert.equal(first.value.code, 'verify')
  assert.match(first.value.message, /核对|重新打开|待核/)
  assert.equal(env.actions.filter(a => a.action === 'save').length, 1)
  assert.equal(env.room().turns.at(-1).operation, request.operation)
  const receipt = await env.shelf({ action:'lookup', target:env.mapTarget(), operation:request.operation })
  assert.equal(receipt.ok, true)
  assert.equal(receipt.value.revision.number, before.revision.number + 1)

  const changed = await agent.accept(selection([5]))
  assert.equal(changed.ok, false)
  assert.equal(changed.value.code, 'selection_conflict')
  assert.equal(env.actions.filter(a => a.action === 'save').length, 1)

  offline = false
  const retried = await agent.accept(selection())
  assert.equal(retried.ok, true)
  assert.equal(retried.value.text, receipt.value.text)
  assert.equal(retried.value.revision.number, receipt.value.revision.number)
  assert.equal(retried.value.adoption.state, 'replayed')
  assert.equal(env.actions.filter(a => a.action === 'save').length, 1)
  assert.equal(env.readMap().text, receipt.value.text)
  assert.equal(env.modelCalls.length, 1)
})

test('未发布副本显示未正式入库冲突，手改后重开仍立即拦住且零重复写入', async t => {
  const { env, request, before, selection } = selectionFixture(t)
  await env.agent.run(request, () => {})
  const map = env.mapTarget()
  let lookups = 0
  const agent = env.make({ storage: async command => {
    if (command.action === 'lookup' && command.operation === request.operation) {
      lookups++
      return { ok:true, value:{ status:'candidate', text:before.text, revision:before.revision,
        receipt:{ operation:request.operation, target:map } } }
    }
    return env.shelf(command)
  } })
  const savesBefore = env.actions.filter(a => a.action === 'save').length
  const response = await agent.accept(selection())
  assert.equal(response.ok, false)
  assert.equal(response.value.code, 'edited')
  assert.equal(response.value.storedStatus, 'candidate')
  assert.match(response.value.message, /未正式入库/)
  assert.match(response.value.message, /冲突副本/)
  assert.equal(lookups, 1)
  assert.equal(env.actions.filter(a => a.action === 'save').length, savesBefore)
  assert.equal(env.readMap().text, before.text)
  assert.equal(env.room().turns.at(-1).operation, request.operation)

  const reopenedFixture = selectionFixture(t, '待定', { file:'reopen' })
  await reopenedFixture.env.agent.run(reopenedFixture.request, () => {})
  const authorDoc = setField(parseMap(reopenedFixture.before.text, reopenedFixture.env.project), 'core', '作者手改')
  const author = reopenedFixture.env.seed(reopenedFixture.env.mapTarget(), serializeMap(authorDoc))
  const savesBeforeReopen = reopenedFixture.env.actions.filter(a => a.action === 'save').length
  const first = await reopenedFixture.env.agent.accept(reopenedFixture.selection())
  assert.equal(first.ok, false)
  assert.equal(first.value.code, 'edited')
  const reopened = reopenedFixture.env.reopen()
  const again = await reopened.accept(reopenedFixture.selection())
  assert.equal(again.ok, false)
  assert.equal(again.value.code, 'edited')
  assert.equal(reopenedFixture.env.actions.filter(a => a.action === 'save').length, savesBeforeReopen)
  assert.equal(reopenedFixture.env.readMap().text, author.text)
  assert.equal(reopenedFixture.env.modelCalls.length, 1)
})

test('采用按会话候选类型收敛：集纲带地图文本不保存，前提仍可改后采用', async t => {
  const { env, request, before, selection } = selectionFixture(t)
  await env.agent.run(request, () => {})
  const savesBefore = env.actions.filter(a => a.action === 'save').length
  const readsBefore = env.actions.filter(a => a.action === 'read').length
  const withText = await env.agent.accept({ ...selection(), text:before.text })
  assert.equal(withText.ok, false)
  assert.equal(withText.value.code, 'selection_invalid')
  assert.match(withText.value.message, /集号|地图文本/)
  assert.equal(env.actions.filter(a => a.action === 'save').length, savesBefore)
  assert.equal(env.actions.filter(a => a.action === 'read').length, readsBefore)
  assert.equal(env.readMap().text, before.text)
  assert.equal(env.room().turns.at(-1).operation, request.operation)

  const premiseEnv = planningBook(t, {
    title:'末班车',
    response:{ directions:[{ choice:'姐姐先藏借条', premise:'靠借条暂住', world:'到期搬走',
      characters:'姐妹查账', conflict:'明天必须有人签新借条' }] },
    usage:{ input:60, output:30 },
  })
  const pp = premiseEnv.project
  premiseEnv.seed(premiseEnv.summaryTarget(pp), '借条决定住处。')
  const premiseRequest = { project:pp, season:1, part:'map', operation:randomUUID(), kind:'premise',
    prompt:'整理前提，给具体人物选择。', after:null }
  await premiseEnv.agent.run(premiseRequest, () => {})
  const turn = premiseEnv.room(1, 'map').turns.at(-1)
  const intent = { project:pp, season:1, part:'map', operation:turn.operation, direction:0,
    edits:{ conflict:'作者改写：明早房东来收房' }, endpoint:{ body:'', position:null } }
  const huge = await premiseEnv.agent.accept({ ...intent, edits:{ conflict:'字'.repeat(48_001) } })
  assert.equal(huge.value.code, 'selection_invalid')
  assert.equal(premiseEnv.actions.filter(a => a.action === 'save').length, 0)
  const accepted = await premiseEnv.agent.accept(intent)
  assert.equal(accepted.ok, true)
  assert.equal(accepted.value.status, 'saved')
  assert.equal(fieldEntry(parseMap(accepted.value.text, pp), 'conflict').body, '作者改写：明早房东来收房')
  assert.equal(premiseEnv.actions.filter(a => a.action === 'save').length, 1)
})

test('前提、阶段与篇章在短图和200集长图共用原操作单写和重放', async t => {
  const at = episode => ({ season:1, episode })
  const proposal = { name:'守约', start:at(1), end:at(8), goal:'带借条找房东' }
  for (const count of [20, 200]) {
    const env = planningBook(t, { file:'reopen', title:'长剧' + count,
      response:{ directions:[{ choice:'先带欠条找房东', premise:'借条决定住处' }] },
      usage:{ input:60, output:30 } })
    const { project } = env
    const map = env.mapTarget()
    env.seed(env.summaryTarget(), '姐姐必须先保住住处。')
    const endpoint = { body:count === 200 ? '末集作者原稿'.repeat(8_001) : '拿回租约', position:at(count) }
    let doc = setField(longMapDoc(project, count), 'endpoint', endpoint.body, { position:endpoint.position })
    doc = setStage(doc, { name:'手写阶段', range:{ start:at(1), end:at(15) }, fields:{ goal:'不失去住处' } })
    const stageId = doc.entries.at(-1).id
    doc = setStage(doc, { name:'另一个阶段', range:{ start:at(16), end:at(count) } })
    const otherStageId = doc.entries.at(-1).id
    const seeded = env.seed(map, serializeMap(doc))
    assert.equal(seeded.text.length > 48_000, count === 200)
    const scopes = { project, season:1, part:'map' }
    let after = null
    for (const kind of ['premise','structure','arc']) {
      if (kind !== 'premise') env.setReply(async (_request, emit) => {
        emit(json(kind === 'structure' ? { stages:[proposal, proposal] } : { arcs:[proposal, proposal] }))
        return { status:'written', usage:{ input:60, output:30 }, reported:'fixture' }
      })
      const operation = randomUUID()
      const request = { ...scopes, operation, after, kind, prompt:'作者委托构思，只采用勾选项。',
        ...(kind === 'arc' ? { stageId } : {}) }
      await env.agent.run(request, () => {})
      assert.equal(env.room().turns.at(-1).state, 'written')
      const before = env.readMap()
      const intent = { ...scopes, operation, ...(kind === 'premise'
        ? { direction:0, edits:{ conflict:'作者改写冲突' }, endpoint }
        : { selected:[1] }) }
      const writes = env.actions.filter(command => command.action === 'save').length
      const bypass = await env.agent.accept({ ...intent, text:before.text })
      assert.equal(bypass.value.code, 'selection_invalid')
      if (kind === 'premise') {
        const oversized = await env.agent.accept({ ...intent, endpoint:{ ...endpoint, body:endpoint.body + '补'.repeat(48_001) } })
        assert.equal(oversized.value.code, 'selection_invalid')
      }
      if (kind === 'arc') {
        const wrongParent = await env.agent.accept({ ...intent, stageId:otherStageId })
        assert.equal(wrongParent.value.code, 'selection_invalid')
      }
      const [saved, duplicate] = await Promise.all([env.agent.accept(intent), env.agent.accept(intent)])
      assert.equal(saved.ok, true, JSON.stringify(saved.value))
      assert.equal(duplicate.value.text, saved.value.text)
      assert.equal(saved.value.revision.number, before.revision.number + 1)
      const stored = parseMap(saved.value.text, project)
      assert.deepEqual(episodeEntryAt(stored, 1, 5), episodeEntryAt(doc, 1, 5))
      assert.deepEqual(stored.entries.find(entry => entry.id === stageId), doc.entries.find(entry => entry.id === stageId))
      if (kind === 'premise') {
        assert.equal(fieldEntry(stored, 'conflict').body, '作者改写冲突')
        assert.deepEqual(fieldEntry(stored, 'endpoint'), fieldEntry(doc, 'endpoint'))
      } else {
        const added = stored.entries.filter(entry => entry.source?.operation === operation)
        assert.equal(added.length, 1)
        assert.equal(added[0].source.candidateIndex, 1)
        assert.equal(added[0].parent, kind === 'arc' ? stageId : null)
      }
      const reopened = env.reopen()
      const replayed = await reopened.accept(intent)
      assert.equal(replayed.value.adoption.state, 'replayed')
      assert.equal(replayed.value.text, saved.value.text)
      const changed = await reopened.accept({ ...intent, ...(kind === 'premise'
        ? { edits:{ conflict:'' } } : { selected:[0] }) })
      assert.equal(changed.value.code, 'selection_conflict')
      assert.equal(env.actions.filter(command => command.action === 'save').length, writes + 1)
      after = operation
    }
    assert.equal(env.modelCalls.length, 3)
  }
})

test('跨重开重复采用不重拼，后改新版提示已存不覆盖，换选择可区分', async t => {
  const { env, request, before, selection } = selectionFixture(t, '待定', { file:'reopen' })
  await env.agent.run(request, () => {})
  const saved = await env.agent.accept(selection())
  assert.equal(saved.ok, true)
  const receiptText = saved.value.text
  assert.equal(saved.value.revision.number, before.revision.number + 1)
  assert.equal(env.actions.filter(a => a.action === 'save').length, 1)

  const reopened = env.reopen()
  const replay = await reopened.accept(selection())
  assert.equal(replay.ok, true)
  assert.equal(replay.value.text, receiptText)
  assert.equal(replay.value.adoption.state, 'replayed')
  assert.equal(replay.value.adoption.via, 'stored')
  assert.equal(env.actions.filter(a => a.action === 'save').length, 1)

  const changed = await reopened.accept(selection([5]))
  assert.equal(changed.ok, false)
  assert.equal(changed.value.code, 'selection_conflict')
  assert.equal(env.readMap().text, receiptText)
  assert.equal(env.actions.filter(a => a.action === 'save').length, 1)

  const current = parseMap(env.readMap().text, env.project)
  const edited = setEpisodePlan(current, { season:1, episode:6, fields:{ action:'作者后补的第6集' }, source:{ kind:'author' } })
  const author = await env.shelf({ action:'save', target:env.mapTarget(), operation:randomUUID(),
    base:env.readMap().revision, text:serializeMap(edited) })
  assert.equal(author.ok, true)
  const savesAfterAuthor = env.actions.filter(a => a.action === 'save').length
  const superseded = await reopened.accept(selection())
  assert.equal(superseded.ok, true)
  assert.equal(superseded.value.adoption.state, 'superseded')
  assert.match(superseded.value.adoption.message, /新版/)
  assert.equal(superseded.value.text, receiptText)
  assert.equal(env.readMap().text, author.value.text)
  assert.equal(env.actions.filter(a => a.action === 'save').length, savesAfterAuthor)
  assert.equal(env.modelCalls.length, 1)
})

for (const state of ['待定', '手稿']) {
  test('无场次候选保留手写' + state + '：生成、采用、同会话与重开核对只保存一次', async t => {
    const candidate = { episodes:[
      { episode:5, from:'第4集', action:'采用第5集新纲', result:'', defer:'', constraint:'', dependsOn:[],
        scenes:[{ content:'第5集新场次', audience:'', known:'', choice:'' }] },
      { episode:6, from:'第5集', action:'采用第6集不换场', result:'', defer:'', constraint:'', dependsOn:[], scenes:[] },
    ] }
    const env = planningBook(t, { file:'reopen', title:'保留旧场', response:candidate, usage:{ input:80, output:30 } })
    const p = env.project
    env.seed(env.summaryTarget(p), '姐姐必须保住住处。')
    let doc = setField(emptyMap(p), 'core', '一张欠条决定住处')
    let oldEntry = null
    let oldBeat = null
    if (state === '手稿') {
      doc = setEpisodePlan(doc, { season:1, episode:6,
        fields:{ from:'', action:'手写第6集旧纲', result:'', defer:'', constraint:'' }, source:{ kind:'author' } })
      oldEntry = episodeEntryAt(doc, 1, 6)
      doc = addBeat(doc, oldEntry.id, { content:'手写第6集原有场次', audience:'观众看见欠条', known:'', choice:'' },
        { source:{ kind:'author' } }).doc
      oldBeat = beatEntries(doc, oldEntry.id)[0]
      oldEntry = episodeEntryAt(doc, 1, 6)
    }
    const before = env.seed(env.mapTarget(p), serializeMap(doc))
    const request = { project:p, season:1, part:'map', operation:randomUUID(), kind:'episode-plan',
      prompt:'只排第5、6集，第6集不附新场次。', after:null, episodes:[5, 6], annotate:true }
    await env.agent.run(request, () => {})
    const selection = () => ({ project:p, season:1, part:'map', operation:request.operation, selected:[5, 6] })
    const saves = () => env.actions.filter(a => a.action === 'save').length
    const saved = await env.agent.accept(selection())
    assert.equal(saved.ok, true, JSON.stringify(saved.value))
    assert.equal(saved.value.adoption.state, 'saved')
    assert.equal(saved.value.revision.number, before.revision.number + 1)
    assert.equal(saved.value.receipt.operation, request.operation)
    assert.equal(saves(), 1)
    assert.equal(env.modelCalls.length, 1)
    const after = parseMap(saved.value.text, p)
    assert.equal(episodeFields(episodeEntryAt(after, 1, 5)).action, '采用第5集新纲')
    assert.equal(beatFields(beatEntries(after, episodeEntryAt(after, 1, 5).id)[0]).content, '第5集新场次')
    const six = episodeEntryAt(after, 1, 6)
    assert.equal(episodeFields(six).action, '采用第6集不换场')
    if (state === '手稿') {
      assert.equal(six.id, oldEntry.id)
      assert.equal(six.revision, oldEntry.revision + 1)
      const kept = beatEntries(after, six.id)
      assert.equal(kept.length, 1)
      assert.equal(kept[0].id, oldBeat.id)
      assert.equal(beatFields(kept[0]).content, '手写第6集原有场次')
      assert.deepEqual(kept[0].source, oldBeat.source)
      assert.equal(kept[0].revision, oldBeat.revision)
    } else {
      assert.equal(beatEntries(after, six.id).length, 0)
    }
    const replay = await env.agent.accept(selection())
    assert.equal(replay.ok, true, JSON.stringify(replay.value))
    assert.equal(replay.value.adoption.state, 'replayed')
    assert.match(replay.value.adoption.message, /核对本机记录/)
    assert.equal(replay.value.text, saved.value.text)
    assert.equal(replay.value.revision.number, saved.value.revision.number)
    assert.equal(saves(), 1)
    assert.equal(env.modelCalls.length, 1)
    const reopened = env.reopen()
    assert.equal(reopened.room({ project:p, season:1, part:'map' }).turns.at(-1).operation, request.operation)
    const reopenedReplay = await reopened.accept(selection())
    assert.equal(reopenedReplay.ok, true, JSON.stringify(reopenedReplay.value))
    assert.equal(reopenedReplay.value.adoption.state, 'replayed')
    assert.equal(reopenedReplay.value.text, saved.value.text)
    assert.equal(saves(), 1)
    assert.equal(env.modelCalls.length, 1)
    const changed = await reopened.accept({ ...selection(), selected:[5] })
    assert.equal(changed.ok, false)
    assert.equal(changed.value.code, 'selection_conflict')
    assert.equal(env.readMap(p).text, saved.value.text)
    assert.equal(saves(), 1)
  })
}

test('无新场采用后作者后改只标已存，旧场采用上补写单场重开核对仍只认原场', async t => {
  const planResponse = { episodes:[
    { episode:6, from:'', action:'采用第6集不换场', result:'', defer:'', constraint:'', dependsOn:[], scenes:[] },
  ] }
  const env = planningBook(t, { file:'reopen', title:'后改补写', response:planResponse, usage:{ input:70, output:20 } })
  const p = env.project
  env.seed(env.summaryTarget(p), '姐姐必须保住住处。')
  let doc = setField(emptyMap(p), 'core', '一张欠条决定住处')
  doc = setEpisodePlan(doc, { season:1, episode:6, fields:{ action:'手写第6集旧纲' }, source:{ kind:'author' } })
  const oldEntry = episodeEntryAt(doc, 1, 6)
  doc = addBeat(doc, oldEntry.id, { content:'手写第6集原有场次' }, { source:{ kind:'author' } }).doc
  const oldBeat = beatEntries(doc, oldEntry.id)[0]
  env.seed(env.mapTarget(p), serializeMap(doc))
  const request = planReq(p, { episodes:[6], prompt:'只排第6集，不附新场次。' })
  await env.agent.run(request, () => {})
  const intent = { project:p, season:1, part:'map', operation:request.operation, selected:[6] }
  const saved = await env.agent.accept(intent)
  assert.equal(saved.ok, true, JSON.stringify(saved.value))
  const saves = () => env.actions.filter(a => a.action === 'save').length
  assert.equal(saves(), 1)
  const authorDoc = updateBeat(parseMap(saved.value.text, p), oldBeat.id,
    { ...beatFields(oldBeat), content:'作者后改的手写场次' }, { source:{ kind:'author' } }).doc
  const author = await env.shelf({ action:'save', target:env.mapTarget(p), operation:randomUUID(),
    base:env.readMap(p).revision, text:serializeMap(authorDoc) })
  assert.equal(author.ok, true)
  const reopened = env.reopen()
  const superseded = await reopened.accept(intent)
  assert.equal(superseded.ok, true, JSON.stringify(superseded.value))
  assert.equal(superseded.value.adoption.state, 'superseded')
  assert.equal(superseded.value.text, saved.value.text)
  assert.equal(env.readMap(p).text, author.value.text)
  const authorMap = parseMap(env.readMap(p).text, p)
  assert.equal(beatFields(beatEntries(authorMap, episodeEntryAt(authorMap, 1, 6).id)[0]).content, '作者后改的手写场次')
  assert.equal(saves(), 2)
  assert.equal(reopened.room({ project:p, season:1, part:'map' }).turns.at(-1).operation, request.operation)
  assert.equal(reopened.room({ project:p, season:1, part:'map' }).turns.at(-1).state, 'written')

  const sceneEnv = setup(t, { file:'reopen' })
  const sp = sceneEnv.project
  sceneEnv.seed(sceneEnv.summaryTarget(sp), '姐姐必须保住住处。')
  let sdoc = setEpisodePlan(emptyMap(sp), { season:1, episode:6, fields:{ action:'妹妹盯着欠条' }, source:{ kind:'author' } })
  const one = addBeat(sdoc, episodeEntryAt(sdoc, 1, 6).id, { content:'原有场一' }, { source:{ kind:'author' } })
  sdoc = one.doc
  const two = addBeat(sdoc, episodeEntryAt(sdoc, 1, 6).id, { content:'原有场二' }, { source:{ kind:'author' } })
  sdoc = two.doc
  sceneEnv.seed(sceneEnv.mapTarget(sp), serializeMap(sdoc))
  sceneEnv.setReply(async (_, emit) => {
    emit(json({ episode:6, scene:{ content:'补写后的动作', audience:'观众看见欠条完好' } }))
    return { status:'written', usage:{ input:20, output:10 }, reported:'fixture' }
  })
  const sceneRequest = { project:sp, season:1, part:'map', operation:randomUUID(), kind:'episode-plan',
    prompt:'只补写这一场。', after:null, scene:{ episode:6, beatId:one.beat.id, content:'原有场一' } }
  await sceneEnv.agent.run(sceneRequest, () => {})
  const sceneIntent = { project:sp, season:1, part:'map', operation:sceneRequest.operation }
  const sceneSaved = await sceneEnv.agent.accept(sceneIntent)
  assert.equal(sceneSaved.ok, true, JSON.stringify(sceneSaved.value))
  assert.equal(sceneSaved.value.adoption.state, 'saved')
  const sceneSaves = () => sceneEnv.actions.filter(a => a.action === 'save').length
  assert.equal(sceneSaves(), 1)
  const sceneReplay = await sceneEnv.agent.accept(sceneIntent)
  assert.equal(sceneReplay.ok, true, JSON.stringify(sceneReplay.value))
  assert.equal(sceneReplay.value.adoption.state, 'replayed')
  const sceneReopened = sceneEnv.reopen()
  const sceneAgain = await sceneReopened.accept(sceneIntent)
  assert.equal(sceneAgain.ok, true, JSON.stringify(sceneAgain.value))
  assert.equal(sceneAgain.value.adoption.state, 'replayed')
  assert.equal(sceneAgain.value.text, sceneSaved.value.text)
  assert.equal(sceneSaves(), 1)
  assert.equal(sceneEnv.modelCalls.length, 1)
  const wrongTarget = await sceneReopened.accept({ ...sceneIntent, scene:{ episode:6, beatId:'不是这一场' } })
  assert.equal(wrongTarget.ok, false)
  assert.equal(wrongTarget.value.code, 'scene_mismatch')
  const stored = parseMap(sceneSaved.value.text, sp)
  const beats = beatEntries(stored, episodeEntryAt(stored, 1, 6).id)
  assert.equal(beats.length, 2)
  assert.equal(beats[0].id, one.beat.id)
  assert.equal(beats[0].revision, 2)
  assert.equal(beatFields(beats[0]).content, '补写后的动作')
  assert.equal(beats[1].id, two.beat.id)
  assert.equal(beatFields(beats[1]).content, '原有场二')
})

test('有场次候选严格核数量顺序内容归属，无场次候选禁止本操作额外写场', () => {
  const project = randomUUID()
  let doc = setField(emptyMap(project), 'core', '一张欠条')
  doc = setEpisodePlan(doc, { season:1, episode:6, fields:{ action:'手写第6集' }, source:{ kind:'author' } })
  const oldSix = episodeEntryAt(doc, 1, 6)
  doc = addBeat(doc, oldSix.id, { content:'旧场次' }, { source:{ kind:'author' } }).doc
  const body = json({ episodes:[
    { episode:5, action:'有场次第5集', dependsOn:[], scenes:[
      { content:'第5集场一', audience:'观众一', known:'', choice:'选择一' },
      { content:'第5集场二', audience:'观众二', known:'', choice:'选择二' },
    ] },
    { episode:6, action:'第6集无新场次', dependsOn:[], scenes:[] },
  ] })
  const parsed = parseEpisodePlanCandidate(body, { episodes:[5, 6] })
  const op = 'op-strict-scenes'
  const savedDoc = applyEpisodeSelection(doc, 1, parsed.episodes, [5, 6], { operation:op })
  const turn = { kind:'episode-plan', operation:op, state:'written', body, episodes:[5, 6] }
  const intent = { mode:'episodes', selected:[5, 6] }
  const check = value => episodeAdoptionStored({ status:'saved', text:serializeMap(value), receipt:{ operation:op } },
    turn, intent, { project, season:1 }).match
  assert.equal(check(savedDoc), true)
  const five = episodeEntryAt(savedDoc, 1, 5)
  const six = episodeEntryAt(savedDoc, 1, 6)
  const fiveBeats = beatEntries(savedDoc, five.id)
  assert.equal(fiveBeats.length, 2)
  assert.equal(beatEntries(savedDoc, six.id).length, 1, '无新场次保留旧场')
  assert.equal(beatFields(beatEntries(savedDoc, six.id)[0]).content, '旧场次')
  assert.equal(check(deleteBeat(savedDoc, fiveBeats[1].id)), false, '数量少不匹配')
  const extra = addBeat(savedDoc, five.id, { content:'多写一场' }, { source:{ kind:'ai', operation:op } }).doc
  assert.equal(check(extra), false, '数量多不匹配')
  assert.equal(check(reorderBeats(savedDoc, five.id, [fiveBeats[1].id, fiveBeats[0].id])), false, '顺序不匹配')
  const changedContent = updateBeat(savedDoc, fiveBeats[0].id,
    { ...beatFields(fiveBeats[0]), content:'被改过的内容' }, { source:fiveBeats[0].source }).doc
  assert.equal(check(changedContent), false, '内容不匹配')
  const wrongOwner = { ...savedDoc, entries:savedDoc.entries.map(entry =>
    entry.id === fiveBeats[0].id ? { ...entry, source:{ ...entry.source, operation:'op-other' } } : entry) }
  assert.equal(check(wrongOwner), false, '操作归属不匹配')
  const wrongParent = { ...savedDoc, entries:savedDoc.entries.map(entry =>
    entry.id === fiveBeats[0].id ? { ...entry, parent:six.id } : entry) }
  assert.equal(check(wrongParent), false, '所属集不匹配')
  const wrongPosition = { ...savedDoc, entries:savedDoc.entries.map(entry =>
    entry.id === fiveBeats[0].id ? { ...entry, position:{ season:1, episode:6 } } : entry) }
  assert.equal(check(wrongPosition), false, '季集归属不匹配')
  const extraOldScene = addBeat(savedDoc, six.id, { content:'本操作额外写场' }, { source:{ kind:'ai', operation:op } }).doc
  assert.equal(check(extraOldScene), false, '无新场次时本操作不得额外写场')
})

test('真实应用入口保留手写旧场采用后可重放，本操作额外写场与换选择仍拒绝', async t => {
  const candidate = { episodes:[
    { episode:5, from:'', action:'采用第5集', result:'', defer:'', constraint:'', dependsOn:[],
      scenes:[{ content:'第5集新场次' }] },
    { episode:6, from:'', action:'采用第6集不换场', result:'', defer:'', constraint:'', dependsOn:[], scenes:[] },
  ] }
  const env = planningBook(t, { title:'入口保留旧场', response:candidate, usage:{ input:50, output:20 } })
  const p = env.project
  env.seed(env.summaryTarget(p), '姐姐必须保住住处。')
  let doc = setField(emptyMap(p), 'core', '一张欠条决定住处')
  doc = setEpisodePlan(doc, { season:1, episode:6, fields:{ action:'手写第6集旧纲' }, source:{ kind:'author' } })
  const six = episodeEntryAt(doc, 1, 6)
  const old = addBeat(doc, six.id, { content:'手写旧场' }, { source:{ kind:'author' } })
  doc = old.doc
  const oldBeat = old.beat
  env.seed(env.mapTarget(p), serializeMap(doc))
  const request = { project:p, season:1, part:'map', operation:randomUUID(), kind:'episode-plan',
    prompt:'只排第5、6集，第6集不附场次。', after:null, episodes:[5, 6], annotate:true }
  let tamper = false
  const wrappedShelf = async command => {
    const result = await env.shelf(command)
    if (tamper && command.action === 'lookup' && command.operation === request.operation && result.ok && result.value?.text) {
      const stored = parseMap(result.value.text, p)
      const sixEntry = episodeEntryAt(stored, 1, 6)
      const extra = addBeat(stored, sixEntry.id, { content:'本操作多写的场' },
        { source:{ kind:'ai', operation:request.operation } }).doc
      return { ok:true, value:{ ...result.value, text:serializeMap(extra) } }
    }
    return result
  }
  const agent = env.make({ storage:wrappedShelf })
  await agent.run(request, () => {})
  const ui = await startPreview({ shelf:env.shelf, agent })
  t.after(() => ui.close())
  const headers = { 'Content-Type':'application/json', 'X-Studio-Request':'desktop', Origin:ui.origin }
  const post = async (path, body) => {
    const response = await fetch(ui.origin + path, { method:'POST', headers, body:JSON.stringify(body) })
    return { status:response.status, body:await response.json() }
  }
  const intent = { project:p, season:1, part:'map', operation:request.operation, selected:[5, 6] }
  const first = await post('/api/accept', intent)
  assert.equal(first.status, 200, JSON.stringify(first.body))
  assert.equal(first.body.adoption.state, 'saved')
  const replay = await post('/api/accept', intent)
  assert.equal(replay.status, 200, JSON.stringify(replay.body))
  assert.equal(replay.body.adoption.state, 'replayed')
  assert.match(replay.body.adoption.message, /核对本机记录/)
  assert.equal(replay.body.text, first.body.text)
  const room = await post('/api/room', { project:p, season:1, part:'map' })
  assert.equal(room.status, 200)
  assert.ok(room.body.turns.some(turn => turn.operation === request.operation), '候选保留在工作台列表')
  const stored = parseMap(first.body.text, p)
  const beats = beatEntries(stored, episodeEntryAt(stored, 1, 6).id)
  assert.equal(beats.length, 1)
  assert.equal(beats[0].id, oldBeat.id)
  assert.equal(beatFields(beats[0]).content, '手写旧场')
  assert.equal(env.actions.filter(a => a.action === 'save').length, 1)
  assert.equal(env.modelCalls.length, 1)

  tamper = true
  const tooMany = await post('/api/accept', intent)
  assert.equal(tooMany.status, 409)
  assert.equal(tooMany.body.code, 'selection_conflict')
  assert.equal(env.readMap(p).text, first.body.text)
  assert.equal(env.actions.filter(a => a.action === 'save').length, 1)

  tamper = false
  const changed = await post('/api/accept', { ...intent, selected:[5] })
  assert.equal(changed.status, 409)
  assert.equal(changed.body.code, 'selection_conflict')
  assert.equal(env.readMap(p).text, first.body.text)
  assert.equal(env.actions.filter(a => a.action === 'save').length, 1)
  assert.equal(env.modelCalls.length, 1)
})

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
  assert.equal(candidateStatus(turn, { project, season:1, summaryRevision:2, mapRevision:3 }).adoptable, true)
  assert.equal(candidateStatus(turn, { project, season:1, summaryRevision:2, mapRevision:3, mapOperation:'op-partial' }).adopted, true)
  assert.match(candidateStatus(turn, { project, season:1, summaryRevision:2, mapRevision:4 }).reason, /故事地图已有更新/)
  assert.match(candidateStatus(turn, { project, season:1, summaryRevision:3, mapRevision:3 }).reason, /灵感总结已有更新/)
  assert.equal(candidateStatus({ ...turn, state:'stopped' }, { project, season:1, summaryRevision:2, mapRevision:3 }).adoptable, false)
  assert.equal(candidateStatus({ ...turn, state:'running' }, { project, season:1, summaryRevision:2, mapRevision:3 }).adoptable, false)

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

test('只采用第5、6集时正序倒序都指向同批最终修订，重放与正文取材一致', async t => {
  async function adoptBatch({ reversed, existingFive }) {
    const env = setup(t)
    const p = env.project
    env.seed(env.summaryTarget(p), '欠条决定一家人能不能留下。')
    let base = setField(emptyMap(p), 'core', '一张欠条决定住处')
    if (existingFive)
      base = setEpisodePlan(base, { season:1, episode:5,
        fields:{ action:'第5集第1版旧任务' }, source:{ kind:'author' } })
    const fiveBefore = existingFive ? episodeEntryAt(base, 1, 5) : null
    const before = env.seed(env.mapTarget(p), serializeMap(base))
    const candidate = [
      { episode:5, from:'第4集', action:'同批第5集新任务', result:'欠条换了三天宽限',
        defer:'', constraint:'', dependsOn:[], scenes:[] },
      { episode:6, from:'第5集', action:'同批第6集新任务', result:'妹妹暂不烧欠条',
        defer:'', constraint:'', dependsOn:[5], scenes:[] },
    ]
    env.setReply(async (_, emit) => {
      emit(json({ episodes:reversed ? [...candidate].reverse() : candidate }))
      return { status:'written', usage:{ input:20, output:10 }, reported:'fixture' }
    })
    const request = planReq(p, { episodes:[5, 6], prompt:'同批排第5、6集。' })
    await env.agent.run(request, () => {})
    assert.equal(env.modelCalls.length, 1)
    const saved = await env.agent.accept({ project:p, season:1, part:'map',
      operation:request.operation, selected:[6, 5] })
    assert.equal(saved.ok, true)
    assert.equal(saved.value.adoption.state, 'saved')
    assert.equal(saved.value.revision.number, before.revision.number + 1)
    assert.equal(saved.value.receipt.operation, request.operation)
    assert.equal(saved.value.text, env.readMap(p).text)
    assert.equal(env.actions.filter(a => a.action === 'save').length, 1)
    assert.equal((await env.shelf({ action:'history', target:env.mapTarget(p) })).value.length, 2)

    const expectedRev = existingFive ? 2 : 1
    const after = parseMap(saved.value.text, p)
    const five = episodeEntryAt(after, 1, 5)
    const six = episodeEntryAt(after, 1, 6)
    assert.equal(five.revision, expectedRev, '第5集只生成一次新修订')
    assert.equal(episodeFields(five).action, '同批第5集新任务')
    if (existingFive) assert.equal(five.id, fiveBefore.id)
    assert.equal(six.revision, 1)
    assert.equal(episodeFields(six).action, '同批第6集新任务')
    assert.equal(six.dependencies.length, 1)
    const dep = six.dependencies[0]
    assert.equal(dep.target.project, p)
    assert.equal(dep.target.season, 1)
    assert.equal(dep.target.episode, 5)
    assert.equal(dep.target.document, 'map')
    assert.equal(dep.target.entry, five.id)
    assert.equal(dep.revision.entry, five.id)
    assert.equal(dep.revision.number, expectedRev, '第6集承接同批第5集的最终修订')
    assert.deepEqual(episodeWritingPlan(after, 1, 6).upstream, [{ season:1, episode:5 }])

    const replay = await env.agent.accept({ project:p, season:1, part:'map',
      operation:request.operation, selected:[5, 6] })
    assert.equal(replay.ok, true)
    assert.equal(replay.value.adoption.state, 'replayed')
    assert.equal(replay.value.text, saved.value.text)
    assert.equal(env.actions.filter(a => a.action === 'save').length, 1)
    const conflict = await env.agent.accept({ project:p, season:1, part:'map',
      operation:request.operation, selected:[6] })
    assert.equal(conflict.ok, false)
    assert.equal(conflict.value.code, 'selection_conflict')
    assert.equal(env.readMap(p).text, saved.value.text)

    // 改上游后再看影响：第6集按同批最终引用被提示，不因旧版或缺失引用漏报。
    const edited = setEpisodePlan(after, { season:1, episode:5,
      fields:{ ...episodeFields(five), action:'第5集再次改稿' }, source:{ kind:'author' } })
    const impact = analyzeImpact({ project:p, season:1, beforeText:saved.value.text, afterDoc:edited })
    assert.ok(impact.staleEntries.some(item => item.sourceEntryId === six.id && item.entryId === five.id))
    assert.ok(impact.affected.some(item => item.id === six.id))

    // 正文取材读回采用后的地图与正式第5集原文。
    env.seed(episodeTarget(p, 1, 5), '第5集正式正文：姐姐把欠条递给房东。')
    env.setReply(async ({ messages }, emit) => {
      const sent = json(messages)
      assert.ok(sent.includes('同批第6集新任务'))
      assert.ok(sent.includes('第5集正式正文：姐姐把欠条递给房东。'))
      emit('第6集正式正文。')
      return { status:'written', usage:{ input:30, output:10 }, reported:'fixture' }
    })
    const composeOp = randomUUID()
    await env.agent.run({ project:p, season:1, part:6, kind:'compose', revision:0,
      operation:composeOp, prompt:'按集纲写第6集。' }, () => {})
    const turn = env.room(1, 6).turns.find(item => item.operation === composeOp)
    assert.ok(turn.dependencies.some(item => item.target?.document === 'map' &&
      item.target?.project === p && item.revision?.number === saved.value.revision.number))
    assert.ok(Array.isArray(turn.planReferences) && turn.planReferences.some(ref =>
      ref.target?.entry === five.id && ref.revision?.number === expectedRev))
  }
  for (const existingFive of [false, true])
    for (const reversed of [false, true]) await adoptBatch({ reversed, existingFive })
})

test('只选第6集只引用正式已有第5集，自引重复非相邻与无来源按最终图核对', () => {
  const project = randomUUID()
  let base = setField(emptyMap(project), 'core', '一张欠条')
  base = setEpisodePlan(base, { season:1, episode:2,
    fields:{ action:'第2集正式旧版' }, source:{ kind:'author' } })
  base = setEpisodePlan(base, { season:2, episode:5,
    fields:{ action:'第二季第5集正式稿' }, source:{ kind:'author' } })
  const original2 = episodeEntryAt(base, 1, 2)
  const originalSeason2Five = episodeEntryAt(base, 2, 5)
  const parsed = parseEpisodePlanCandidate(json({ episodes:[
    { episode:5, from:'', action:'未选中的候选第5集', result:'', defer:'', constraint:'', dependsOn:[], scenes:[] },
    { episode:6, from:'', action:'只采用第6集', result:'', defer:'', constraint:'',
      dependsOn:[6, 6, 5, 5, 99], scenes:[] },
    { episode:7, from:'第2集', action:'非相邻承接第2集', result:'', defer:'', constraint:'',
      dependsOn:[2, 2, 7, 5], scenes:[] },
  ] }), { episodes:[5, 6, 7] })
  assert.equal(parsed.ok, true)
  const out = applyEpisodeSelection(base, 1, parsed.episodes, [6, 7], { operation:'op-final-map' })
  assert.equal(episodeEntryAt(out, 1, 5), null, '未选且不存在的候选不成为已保存事实')
  const six = episodeEntryAt(out, 1, 6)
  const seven = episodeEntryAt(out, 1, 7)
  assert.equal(six.revision, 1)
  assert.deepEqual(six.dependencies, [], '自引与本季无有效来源不产生承接')
  assert.equal(seven.dependencies.length, 1)
  assert.equal(seven.dependencies[0].target.entry, original2.id)
  assert.equal(seven.dependencies[0].target.episode, 2)
  assert.equal(seven.dependencies[0].revision.number, original2.revision)
  assert.equal(seven.dependencies[0].revision.entry, original2.id)
  assert.equal(JSON.stringify(episodeEntryAt(out, 1, 2)), JSON.stringify(original2))
  assert.equal(JSON.stringify(episodeEntryAt(out, 2, 5)), JSON.stringify(originalSeason2Five))

  let withFive = setEpisodePlan(base, { season:1, episode:5,
    fields:{ action:'第5集正式第1版' }, source:{ kind:'author' } })
  const five = episodeEntryAt(withFive, 1, 5)
  const onlySix = parseEpisodePlanCandidate(json({ episodes:[
    { episode:5, action:'候选第5集不应写入', dependsOn:[], scenes:[] },
    { episode:6, from:'第5集', action:'只选第6集', dependsOn:[5, 5], scenes:[] },
  ] }), { episodes:[5, 6] })
  assert.equal(onlySix.ok, true)
  const bound = applyEpisodeSelection(withFive, 1, [...onlySix.episodes].reverse(), [6], { operation:'op-six' })
  const sixBound = episodeEntryAt(bound, 1, 6)
  assert.equal(sixBound.dependencies.length, 1, '重复承接只记一次')
  assert.equal(sixBound.dependencies[0].target.entry, five.id)
  assert.equal(sixBound.dependencies[0].revision.number, 1)
  assert.equal(JSON.stringify(episodeEntryAt(bound, 1, 5)), JSON.stringify(five),
    '未选中的已有第5集保持原稿，不被候选覆盖')
  const reread = parseMap(serializeMap(bound), project)
  assert.equal(JSON.stringify(episodeEntryAt(reread, 1, 6).dependencies), JSON.stringify(sixBound.dependencies))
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
  await env.make({ model:async () => { throw new Error('重放不应再调模型') } }).run(request, () => {})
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
  const adopted = await env.agent.accept({ project:p, season:1, part:'map', operation:turn.operation,
    selected:[5, 7] })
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

  // 同一操作同一选择重放返回原写入，不重复推进版本。
  const replayed = await env.agent.accept({ project:p, season:1, part:'map', operation:turn.operation,
    selected:[7, 5] })
  assert.equal(replayed.ok, true)
  assert.equal(replayed.value.adoption.state, 'replayed')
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

  // 同一候选操作换成另一组选择不能冒充同一次成功，也不会覆盖作者新稿。
  const conflict = await env.agent.accept({ project:p, season:1, part:'map', operation:turn.operation,
    selected:[6] })
  assert.equal(conflict.ok, false)
  assert.equal(conflict.value.code, 'selection_conflict')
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
  const staleBase = await env.agent.accept({ project:p, season:1, part:'map',
    operation:staleBaseTurn.operation, selected:[6] })
  assert.equal(staleBase.ok, false)
  assert.equal(staleBase.value.code, 'edited')
  assert.match(staleBase.value.message, /故事地图已有更新/)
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
  const staleSummary = await env.agent.accept({ project:p, season:1, part:'map',
    operation:freshTurn.operation, selected:[6] })
  assert.equal(staleSummary.ok, false)
  assert.equal(staleSummary.value.code, 'stale_inputs')
  assert.match(staleSummary.value.message, /灵感总结已有更新/)
  assert.equal(env.readMap(p).text, authorEditSaved.value.text)
  assert.equal(candidateStatus(freshTurn, { project:p, season:1, summaryRevision:2,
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
  const savesBeforeStopAccept = env.actions.filter(a => a.action === 'save').length
  const stoppedWithText = await env.agent.accept({ project:p, season:1, part:'map', operation:stopped.operation,
    text:env.readMap().text })
  assert.equal(stoppedWithText.ok, false)
  assert.equal(stoppedWithText.value.code, 'selection_invalid')
  assert.equal(env.actions.filter(a => a.action === 'save').length, savesBeforeStopAccept)
  const stoppedSelection = await env.agent.accept({ project:p, season:1, part:'map',
    operation:stopped.operation, selected:[6] })
  assert.equal(stoppedSelection.ok, false)
  assert.equal(stoppedSelection.value.code, 'not_written')
  assert.match(stoppedSelection.value.message, /已停止|保留片段/)
  assert.equal(env.actions.filter(a => a.action === 'save').length, savesBeforeStopAccept)
  assert.equal(stopped.body, '{"episodes":[{"episode":6,"action":"中断前片段')
  assert.deepEqual(stopped.meta.usage, { input:42, output:11 })
  assert.equal(candidateStatus(stopped, { project:p, season:1, summaryRevision:2,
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
  assert.equal(candidateStatus(interrupted, { project:p, season:1, summaryRevision:2,
    mapRevision:env.readMap(p).revision.number }).adoptable, false)
  const interruptedSaves = env.actions.filter(a => a.action === 'save').length
  const interruptedSelection = await env.agent.accept({ project:p, season:1, part:'map',
    operation:interrupted.operation, selected:[6] })
  assert.equal(interruptedSelection.ok, false)
  assert.equal(interruptedSelection.value.code, 'not_written')
  assert.equal(env.actions.filter(a => a.action === 'save').length, interruptedSaves)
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
  const saved = await env.agent.accept({ project:p, season:1, part:'map', operation:turn.operation })
  assert.equal(saved.ok, true)
  assert.equal(saved.value.adoption.state, 'saved')
  const replay = await env.agent.accept({ project:p, season:1, part:'map', operation:turn.operation })
  assert.equal(replay.ok, true)
  assert.equal(replay.value.adoption.state, 'replayed')
  assert.equal(replay.value.text, saved.value.text)
  assert.equal(env.actions.filter(a => a.action === 'save').length, 1)
  const wrongTarget = await env.agent.accept({ project:p, season:1, part:'map', operation:turn.operation,
    scene:{ episode:6, beatId:'不是这一场' } })
  assert.equal(wrongTarget.ok, false)
  assert.equal(wrongTarget.value.code, 'scene_mismatch')
  const wrongSelection = await env.agent.accept({ project:p, season:1, part:'map', operation:turn.operation,
    selected:[6] })
  assert.equal(wrongSelection.ok, false)
  assert.equal(wrongSelection.value.code, 'selection_invalid')
  assert.equal(env.actions.filter(a => a.action === 'save').length, 1)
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

test('未选、越界选择不写；单场只认原候选定位，目标场已删不写', async t => {
  const { env, request, before, selection } = selectionFixture(t)
  await env.agent.run(request, () => {})
  const saves = () => env.actions.filter(a => a.action === 'save').length
  const none = await env.agent.accept(selection([]))
  assert.equal(none.ok, false)
  assert.equal(none.value.code, 'selection_empty')
  const outside = await env.agent.accept(selection([5, 8]))
  assert.equal(outside.ok, false)
  assert.equal(outside.value.code, 'selection_out_of_range')
  assert.equal(saves(), 0)
  assert.equal(env.readMap().text, before.text)
  const accepted = await env.agent.accept(selection([5, 7]))
  assert.equal(accepted.ok, true)
  assert.equal(saves(), 1)

  const sceneEnv = setup(t)
  const p = sceneEnv.project
  sceneEnv.seed(sceneEnv.summaryTarget(p), '欠条决定一家人能不能留下。')
  let doc = setEpisodePlan(emptyMap(p), { season:1, episode:6,
    fields:{ action:'妹妹盯着欠条' }, source:{ kind:'author' } })
  const one = addBeat(doc, episodeEntryAt(doc, 1, 6).id, { content:'原有场一' }, { source:{ kind:'author' } })
  doc = one.doc
  const two = addBeat(doc, episodeEntryAt(doc, 1, 6).id, { content:'原有场二' }, { source:{ kind:'author' } })
  doc = two.doc
  sceneEnv.seed(sceneEnv.mapTarget(p), serializeMap(doc))
  sceneEnv.setReply(async (_, emit) => {
    emit(json({ episode:6, scene:{ content:'补写后的动作' } }))
    return { status:'written', usage:{ input:20, output:10 }, reported:'fixture' }
  })
  const sceneRequest = { project:p, season:1, part:'map', operation:randomUUID(), kind:'episode-plan',
    prompt:'只补写这一场。', after:null, scene:{ episode:6, beatId:one.beat.id, content:'原有场一' } }
  await sceneEnv.agent.run(sceneRequest, () => {})
  const deleted = deleteBeat(parseMap(sceneEnv.readMap().text, p), one.beat.id)
  const author = await sceneEnv.shelf({ action:'save', target:sceneEnv.mapTarget(), operation:randomUUID(),
    base:sceneEnv.readMap().revision, text:serializeMap(deleted) })
  assert.equal(author.ok, true)
  const savesBefore = sceneEnv.actions.filter(a => a.action === 'save').length
  const response = await sceneEnv.agent.accept({ project:p, season:1, part:'map', operation:sceneRequest.operation })
  assert.equal(response.ok, false)
  assert.equal(response.value.code, 'scene_deleted')
  assert.equal(sceneEnv.actions.filter(a => a.action === 'save').length, savesBefore)
  assert.equal(sceneEnv.readMap().text, author.value.text)
  assert.equal(sceneEnv.modelCalls.length, 1)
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
  assert.equal(BEAT_FIELDS.length, 7)
})
class FakeEvent {
  constructor(type, bubbles = false) { this.type = type; this.bubbles = bubbles }
}

test('真实应用入口 /api/accept 接收选择意图，同选择重放不重拼，换选择可区分', async t => {
  const { env, request, before } = selectionFixture(t)
  await env.agent.run(request, () => {})
  const ui = await startPreview({ shelf: env.shelf, agent: env.agent })
  t.after(() => ui.close())
  const headers = { 'Content-Type':'application/json', 'X-Studio-Request':'desktop', Origin: ui.origin }
  const post = async (path, body) => {
    const response = await fetch(ui.origin + path, { method:'POST', headers, body:JSON.stringify(body) })
    return { status:response.status, body:await response.json() }
  }
  const room = await post('/api/room', { project:env.project, season:1, part:'map' })
  assert.equal(room.status, 200)
  assert.equal(room.body.turns.at(-1).operation, request.operation)
  const intent = { project:env.project, season:1, part:'map', operation:request.operation, selected:[5, 7] }
  const first = await post('/api/accept', intent)
  assert.equal(first.status, 200)
  assert.equal(first.body.revision.number, before.revision.number + 1)
  assert.equal(first.body.adoption.state, 'saved')
  const second = await post('/api/accept', { ...intent, selected:[7, 5] })
  assert.equal(second.status, 200)
  assert.equal(second.body.adoption.state, 'replayed')
  assert.equal(second.body.text, first.body.text)
  const changed = await post('/api/accept', { ...intent, selected:[5] })
  assert.equal(changed.status, 409)
  assert.equal(changed.body.code, 'selection_conflict')
  const bypass = await post('/api/accept', { ...intent, text:env.readMap().text })
  assert.equal(bypass.status, 409)
  assert.equal(bypass.body.code, 'selection_invalid')
  assert.equal(env.actions.filter(a => a.action === 'save').length, 1)
  assert.equal(env.readMap().revision.number, before.revision.number + 1)
  assert.equal(env.modelCalls.length, 1)
})

const materialRange = (s1, e1, s2, e2) => ({ start:{ season:s1, episode:e1 }, end:{ season:s2, episode:e2 } })
const stageFieldsFor = label => ({ goal:`${label}目标`, turns:`${label}转折动机`, completion:`${label}完成秘密`,
  promise:`${label}承诺秘密`, unfinished:'', next:'' })

function materialFixture(t) {
  const env = planningBook(t, { title:'取材投影', response:{ episodes:[] }, usage:{ input:30, output:10 } })
  const payloadOf = input => JSON.parse(input.messages[1].content.split('\n').slice(1).join('\n'))
  env.setReply(async (input, emit) => {
    const payload = payloadOf(input)
    const scene = payload.选中场次
    emit(JSON.stringify(scene
      ? { episode:scene.episode, scene:{ content:'补写后的动作', audience:'', known:'', choice:'' } }
      : { episodes:payload.选中集.map(episode => ({ episode, from:'', action:`候选第${episode}集`,
        result:'', defer:'', constraint:'', dependsOn:[], scenes:[] })) }))
    return { status:'written', usage:{ input:30, output:10 }, reported:'fixture' }
  })
  const p = env.project
  env.seed(env.summaryTarget(p), '本季总结：欠条决定住处。')
  let doc = setField(emptyMap(p), 'core', '一句前提：一张欠条。')
  doc = setField(doc, 'endpoint', '作者终点原话：第50集拿回住处。', { position:{ season:1, episode:50 } })
  const firstFields = stageFieldsFor('第一篇章')
  doc = setStage(doc, { range:materialRange(1, 1, 1, 10), name:'第一篇章阶段', fields:firstFields,
    milestones:[
      { event:'第5集唯一里程碑行动', character:'第5集人物变化', emotion:'第5集情感变化',
        actual:'done', actualNote:'第5集实绩已兑现', at:{ season:1, episode:5 } },
      { event:'第9集里程碑行动', character:'第9集人物计划', emotion:'第9集情感',
        actual:'pending', actualNote:'第9集尚未发生', at:{ season:1, episode:9 } },
      { event:'无集位里程碑上下文', character:'', emotion:'',
        actual:'unmet', actualNote:'无集位实绩尚未兑现', at:null },
      { event:'第二季里程碑行动', character:'', emotion:'',
        actual:'pending', actualNote:'', at:{ season:2, episode:5 } },
    ] })
  for (let index = 2; index <= 5; index++)
    doc = setStage(doc, { range:materialRange(1, (index - 1) * 10 + 1, 1, index * 10),
      name:`第${index}阶段`, fields:stageFieldsFor(`第${index}阶段`) })
  const stage1 = doc.entries.find(entry => entry.kind === 'stage')
  const homeFields = {
    goal:'目标A：先解决今晚住处。', turn:'房东掏出欠条秘密。', result:'拿到钥匙秘密。',
    cost:'欠条落名秘密。', promise:'欠条会兑现秘密。', reveal:'房东只是经手人秘密。',
    later:'父亲把欠条交给谁秘密。', impact:'妹妹背着债务秘密。',
    character:'妹妹从躲事转为交底秘密。', emotion:'紧张里带一点解脱。',
  }
  doc = setArc(doc, { stageId:stage1.id, range:materialRange(1, 1, 1, 6), name:'住处篇', fields:homeFields })
  const homeArc = doc.entries.filter(entry => entry.kind === 'arc').at(-1)
  doc = setArc(doc, { stageId:stage1.id, range:materialRange(1, 1, 1, 10), name:'重叠副线篇', fields:{
    goal:'重叠副线目标不应进入。', later:'副线后续秘密。',
  } })
  const sideArc = doc.entries.filter(entry => entry.kind === 'arc').at(-1)
  doc = setArc(doc, { stageId:stage1.id, range:materialRange(1, 8, 1, 12), name:'债务篇', fields:{
    goal:'债务目标：撑过月底。', later:'债主背后是谁秘密。',
  } })
  const debtArc = doc.entries.filter(entry => entry.kind === 'arc').at(-1)
  doc = setArc(doc, { stageId:stage1.id, range:materialRange(1, 10, 1, 20), name:'寻父篇', fields:{
    goal:'寻父目标：查清下落。', later:'父亲在哪秘密。',
  } })
  const searchArc = doc.entries.filter(entry => entry.kind === 'arc').at(-1)
  doc = setStage(doc, { range:materialRange(2, 1, 2, 10), name:'第二季阶段',
    fields:stageFieldsFor('第二季阶段') })
  const stageS2 = doc.entries.filter(entry => entry.kind === 'stage').at(-1)
  doc = setArc(doc, { stageId:stageS2.id, range:materialRange(2, 1, 2, 10), name:'第二季篇章', fields:{
    goal:'第二季篇章目标秘密。', later:'第二季后续秘密。',
  } })
  const arcS2 = doc.entries.filter(entry => entry.kind === 'arc').at(-1)
  doc = setEpisodePlan(doc, { season:2, episode:5, fields:{ action:'第二季第5集行动秘密。' } })
  doc = setEpisodeArc(doc, 2, 5, arcS2.id)
  const episodeS2 = episodeEntryAt(doc, 2, 5)
  doc = addBeat(doc, episodeS2.id, { content:'第二季第5集场次秘密。' }, { source:{ kind:'author' } }).doc
  doc = setEpisodePlan(doc, { season:1, episode:5, fields:{ action:'第5集去借钥匙。', result:'先问房东。' } })
  const episode5 = episodeEntryAt(doc, 1, 5)
  const one = addBeat(doc, episode5.id, { content:'第5集场一：妹妹举起火柴。' }, { source:{ kind:'author' } })
  doc = one.doc
  doc = addBeat(doc, episode5.id, { content:'第5集场二：门外铃响。' }, { source:{ kind:'author' } }).doc
  doc = setEpisodeArc(doc, 1, 5, homeArc.id)
  for (const [episode, action] of [[9, '第9集筹备债务。'], [10, '第10集查父亲下落。'],
    [11, '第11集未挂篇。'], [12, '第12集越界挂篇。']])
    doc = setEpisodePlan(doc, { season:1, episode, fields:{ action } })
  doc = setEpisodeArc(doc, 1, 9, debtArc.id)
  doc = setEpisodeArc(doc, 1, 10, searchArc.id)
  doc = setEpisodeArc(doc, 1, 12, homeArc.id)
  doc = setEpisodePlan(doc, { season:1, episode:13, blank:true })
  doc = setEpisodeArc(doc, 1, 13, searchArc.id)
  env.seed(env.mapTarget(p), serializeMap(doc))
  async function runPlan(episodes, { season = 1, ...extra } = {}) {
    const operation = randomUUID()
    const after = env.room(season, 'map').turns.at(-1)?.operation ?? null
    await env.agent.run({ project:p, season, part:'map', operation, kind:'episode-plan',
      prompt:'只排选中集。', after, ...(extra.scene ? {} : { episodes }), ...extra }, () => {})
    return payloadOf(env.modelCalls.at(-1))
  }
  return { env, p, doc, firstFields, homeFields, stage1, homeArc, sideArc, debtArc, searchArc, arcS2, stageS2, episode5, one, runPlan }
}

test('集纲请求按选定集投影适用阶段与明确篇章，目标和阶段边界 A/B 都见新版', async t => {
  const f = materialFixture(t)
  const A = await f.runPlan([5])
  const entries = A.故事地图.entries
  const stages = entries.filter(entry => entry.kind === 'stage')
  assert.equal(stages.length, 1)
  assert.deepEqual(stages[0].range, materialRange(1, 1, 1, 10))
  assert.match(stages[0].rangeText, /第 10 集/)
  assert.equal(stages[0].goal, '第一篇章目标')
  assert.equal(stages[0].turns, '第一篇章转折动机')
  assert.equal('completion' in stages[0], false)
  assert.deepEqual(stages[0].milestones.map(item => item.event), ['第5集唯一里程碑行动', '无集位里程碑上下文'])
  assert.deepEqual(stages[0].milestones[0].at, { season:1, episode:5 })
  assert.equal(stages[0].milestones[0].event, '第5集唯一里程碑行动')
  assert.equal(stages[0].milestones[0].actual, 'done')
  assert.equal(stages[0].milestones[0].actualNote, '第5集实绩已兑现')
  assert.equal(stages[0].milestones[1].at, null)
  assert.equal(stages[0].milestones[1].actual, 'unmet')
  const arcs = entries.filter(entry => entry.kind === 'arc')
  assert.equal(arcs.length, 1)
  assert.equal(arcs[0].id, f.homeArc.id)
  assert.equal(arcs[0].episode, 5)
  assert.deepEqual(arcs[0].episodes, [5])
  assert.deepEqual(arcs[0].range, materialRange(1, 1, 1, 6))
  assert.equal(arcs[0].goal, '目标A：先解决今晚住处。')
  const wireA = JSON.stringify(A)
  for (const hidden of ['第2阶段目标', '第5阶段转折动机', '第一篇章完成秘密', '第一篇章承诺秘密',
    '第9集里程碑行动', '第二季里程碑行动',
    '第二季阶段目标', '第二季篇章目标秘密', '第二季第5集行动秘密', '第二季第5集场次秘密',
    '重叠副线目标不应进入', '副线后续秘密', '债主背后是谁秘密', '父亲在哪秘密',
    '房东掏出欠条秘密', '拿到钥匙秘密', '父亲把欠条交给谁秘密', '第9集筹备债务', '第10集查父亲下落'])
    assert.equal(wireA.includes(hidden), false, hidden)
  assert.ok(entries.some(entry => entry.layer === 'premise' && entry.body.includes('一张欠条')))
  const endpoint = entries.find(entry => entry.kind === 'endpoint')
  assert.equal(endpoint.body, '作者终点原话：第50集拿回住处。')
  assert.deepEqual(endpoint.position, { season:1, episode:50 })
  assert.deepEqual(entries.filter(entry => entry.layer === 'episode').map(entry => entry.episode), [5])
  assert.equal(entries.filter(entry => entry.layer === 'beat').length, 2)

  const docGoalB = setArc(f.doc, { id:f.homeArc.id, stageId:f.stage1.id,
    range:materialRange(1, 1, 1, 6), name:'住处篇', fields:{ ...f.homeFields, goal:'目标B：先拿钥匙再还债。' } })
  f.env.seed(f.env.mapTarget(f.p), serializeMap(docGoalB))
  const goalB = await f.runPlan([5])
  assert.notEqual(JSON.stringify(goalB), JSON.stringify(A))
  assert.equal(goalB.故事地图.entries.find(entry => entry.kind === 'arc')?.goal, '目标B：先拿钥匙再还债。')
  assert.equal(JSON.stringify(goalB).includes('目标A：先解决今晚住处。'), false)

  const docRange6 = setStage(docGoalB, { id:f.stage1.id, range:materialRange(1, 1, 1, 6),
    name:'第一篇章阶段', fields:f.firstFields })
  f.env.seed(f.env.mapTarget(f.p), serializeMap(docRange6))
  const range6 = await f.runPlan([5])
  const moved = range6.故事地图.entries.find(entry => entry.kind === 'stage')
  assert.deepEqual(moved.range, materialRange(1, 1, 1, 6))
  assert.match(moved.rangeText, /第 6 集/)
  assert.equal(moved.revision, stages[0].revision + 1)
  assert.notEqual(JSON.stringify(moved), JSON.stringify(stages[0]))

  const docRange4 = setStage(docRange6, { id:f.stage1.id, range:materialRange(1, 1, 1, 4),
    name:'第一篇章阶段', fields:f.firstFields })
  f.env.seed(f.env.mapTarget(f.p), serializeMap(docRange4))
  const range4 = await f.runPlan([5])
  assert.equal(range4.故事地图.entries.some(entry => entry.kind === 'stage'), false)
  assert.equal(JSON.stringify(range4).includes('第一篇章目标'), false)
})

test('集纲取材不补猜归属：混窗、未绑定重叠越界留白、旧图、其他季与单场边界', async t => {
  const f = materialFixture(t)
  const mixed = await f.runPlan([9, 10])
  const arcs = mixed.故事地图.entries.filter(entry => entry.kind === 'arc')
  assert.deepEqual(arcs.map(entry => [entry.id, entry.episode, entry.episodes]).sort(),
    [[f.debtArc.id, 9, [9]], [f.searchArc.id, 10, [10]]].sort())
  assert.equal(JSON.stringify(mixed).includes('住处篇'), false)
  assert.equal(JSON.stringify(mixed).includes('重叠副线篇'), false)
  const mixedStage = mixed.故事地图.entries.find(entry => entry.kind === 'stage')
  assert.equal(mixedStage.completion, '第一篇章完成秘密')
  assert.deepEqual(mixedStage.milestones.map(item => item.event),
    ['第9集里程碑行动', '无集位里程碑上下文'])
  assert.equal(JSON.stringify(mixed).includes('第5集唯一里程碑行动'), false)
  assert.equal(JSON.stringify(mixed).includes('第二季里程碑行动'), false)
  const both = await f.runPlan([5, 9])
  const bothStage = both.故事地图.entries.find(entry => entry.kind === 'stage')
  assert.deepEqual(bothStage.milestones.map(item => item.event),
    ['第5集唯一里程碑行动', '第9集里程碑行动', '无集位里程碑上下文'])
  assert.equal('completion' in bothStage, false)
  assert.deepEqual(mixed.故事地图.entries.filter(entry => entry.layer === 'episode').map(entry => entry.episode),
    [5, 9, 10])
  assert.equal(mixed.故事地图.entries.filter(entry => entry.layer === 'beat').length, 2)
  assert.ok(JSON.stringify(mixed).includes('第5集去借钥匙。'))

  const unbound = await f.runPlan([11])
  assert.equal(unbound.故事地图.entries.filter(entry => entry.kind === 'arc').length, 0)
  assert.ok(unbound.故事地图.entries.some(entry => entry.kind === 'stage' && entry.name === '第2阶段'))
  assert.ok(JSON.stringify(unbound).includes('第11集未挂篇。'))

  const outside = await f.runPlan([12])
  assert.equal(outside.故事地图.entries.filter(entry => entry.kind === 'arc').length, 0)
  assert.ok(JSON.stringify(outside).includes('第12集越界挂篇。'))

  const blank = await f.runPlan([13])
  assert.equal(blank.故事地图.entries.filter(entry => entry.kind === 'arc').length, 0)
  assert.equal(blank.故事地图.entries.find(entry => entry.layer === 'episode' && entry.episode === 13).blank, true)

  const seasonTwo = await f.runPlan([5], { season:2 })
  assert.deepEqual(seasonTwo.故事地图.entries.filter(entry => entry.kind === 'stage').map(entry => entry.name),
    ['第二季阶段'])
  assert.deepEqual(seasonTwo.故事地图.entries.filter(entry => entry.kind === 'arc').map(entry => entry.goal),
    ['第二季篇章目标秘密。'])
  assert.deepEqual(seasonTwo.故事地图.entries.filter(entry => entry.layer === 'episode').map(entry => entry.action),
    ['第二季第5集行动秘密。'])
  assert.equal(JSON.stringify(seasonTwo).includes('第一篇章目标'), false)
  assert.equal(JSON.stringify(seasonTwo).includes('第5集去借钥匙'), false)
  assert.equal(JSON.stringify(seasonTwo).includes('第5集唯一里程碑行动'), false)

  const scene = await f.runPlan(null, { scene:{
    episode:5, beatId:f.one.beat.id, content:'第5集场一：妹妹举起火柴。',
  } })
  assert.equal(scene.故事地图.entries.filter(entry => entry.kind === 'arc').length, 0)
  assert.equal(scene.故事地图.entries.filter(entry => entry.layer === 'beat').length, 1)
  assert.equal(scene.故事地图.entries.find(entry => entry.layer === 'beat').content, '第5集场一：妹妹举起火柴。')
  assert.deepEqual(scene.故事地图.entries.filter(entry => entry.layer === 'episode').map(entry => entry.episode), [5])
  assert.ok(scene.故事地图.entries.some(entry => entry.kind === 'stage' && entry.name === '第一篇章阶段'))
  const sceneStage = scene.故事地图.entries.find(entry => entry.kind === 'stage')
  assert.deepEqual(sceneStage.milestones.map(item => item.event),
    ['第5集唯一里程碑行动', '无集位里程碑上下文'])
  assert.equal('completion' in sceneStage, false)
  const sceneWire = JSON.stringify(scene)
  for (const hidden of ['住处篇', '目标A：先解决今晚住处。', '第5集场二：门外铃响。',
    '第9集里程碑行动', '第9集筹备债务', '第10集查父亲下落', '第二季'])
    assert.equal(sceneWire.includes(hidden), false, hidden)

  const legacyBase = setField(emptyMap(f.p), 'core', '旧图前提。')
  const legacyDoc = { ...legacyBase, entries:[...legacyBase.entries,
    { id:randomUUID(), project:f.p, layer:'structure', kind:'stage', body:'旧图阶段原文不是JSON',
      parent:null, position:null, status:'adopted', source:{ kind:'author' }, revision:1, dependencies:[] },
    { id:randomUUID(), project:f.p, layer:'arc', kind:'arc', body:JSON.stringify({
      name:'旧图篇章', goal:'旧图目标', turn:'', result:'', cost:'', promise:'', reveal:'',
      later:'旧图后续', impact:'', character:'', emotion:'',
    }), parent:null, position:{ season:1, episode:5 }, status:'adopted',
      source:{ kind:'author' }, revision:1, dependencies:[] },
    ...setEpisodePlan(legacyBase, { season:1, episode:5, fields:{ action:'旧图第5集行动。' } })
      .entries.filter(entry => entry.layer === 'episode')] }
  f.env.seed(f.env.mapTarget(f.p), serializeMap(legacyDoc))
  const legacy = await f.runPlan([5])
  assert.equal(legacy.故事地图.entries.some(entry => entry.kind === 'stage' || entry.kind === 'arc'), false)
  assert.ok(JSON.stringify(legacy).includes('旧图第5集行动。'))
  assert.ok(JSON.stringify(legacy).includes('旧图前提。'))
  assert.equal(JSON.stringify(legacy).includes('旧图篇章'), false)
  assert.equal(JSON.stringify(legacy).includes('旧图阶段原文'), false)
})

// #201 G1 场次字段契约：知情变化的解析与可见性。
test('#201 G1 知情变化：合法行回传记录，缺字段按未提供，非法行保留原文与行号且合法行同回', () => {
  const ok = parseKnowledgeChange('简宁：未知→已知（简舟低声自述应承）')
  assert.deepEqual(ok, {
    provided:true, valid:true,
    records:[{ who:'简宁', from:'未知', to:'已知', trigger:'简舟低声自述应承' }],
    errors:[],
  })
  for (const absent of ['', '   ', undefined, null])
    assert.deepEqual(parseKnowledgeChange(absent),
      { provided:false, valid:true, records:[], errors:[] }, '旧卡缺该字段或空串按未提供，不伪造明确无变化')

  const mixed = parseKnowledgeChange('简宁：未知→已知（简舟低声自述应承）\n简宁知道了')
  assert.equal(mixed.provided, true)
  assert.equal(mixed.valid, false)
  assert.deepEqual(mixed.records, [{ who:'简宁', from:'未知', to:'已知', trigger:'简舟低声自述应承' }],
    '合法行须与错误行同回，不许只留合法行')
  assert.deepEqual(mixed.errors, [{ line:2, text:'简宁知道了', reason:'missing-separator' }],
    '错误行须带行号与原文')

  assert.equal(parseKnowledgeChange('简宁：未知→已知').errors[0].reason, 'missing-trigger')
  assert.equal(parseKnowledgeChange('简宁：未知到已知（依据）').errors[0].reason, 'missing-arrow')
  assert.equal(parseKnowledgeChange('简宁：未知→已知（依据）').valid, true)
  assert.equal(parseKnowledgeChange('\n简宁：未知→已知（依据）\n\n').records.length, 1, '空行忽略')
})

test('#201 G1 知情变化出现在卡文本与正文 plan.scenes，known/audience 原值不改', () => {
  const project = randomUUID()
  let doc = setEpisodePlan(emptyMap(project), { season:1, episode:5, fields:{ action:'当众开锁核验封条' } })
  const episode = episodeEntryAt(doc, 1, 5)
  doc = addBeat(doc, episode.id, {
    content:'当众开锁核验封条完好后当场重新落锁',
    audience:'观众看见封条完好',
    known:'简宁只知道封条有裂',
    choice:'简宁选择先落锁',
    knowledgeChange:'简宁：不知道封条有裂→知道封条有裂（当场开锁可见）',
  }).doc
  const plan = episodeWritingPlan(doc, 1, 5)
  assert.equal(plan.scenes.length, 1)
  assert.equal(plan.scenes[0].knowledgeChange, '简宁：不知道封条有裂→知道封条有裂（当场开锁可见）')
  assert.equal(plan.scenes[0].known, '简宁只知道封条有裂', 'known 原值不被改写')
  assert.equal(plan.scenes[0].audience, '观众看见封条完好', 'audience 原值不被改写')
  const text = mapDisplayText(serializeMap(doc, project), project)
  assert.ok(text.includes('知情变化：'), '地图显示须带知情变化标签')
  assert.ok(text.includes('简宁：不知道封条有裂→知道封条有裂（当场开锁可见）'))
})

// #201 G2 场次字段契约：授权来源与获批动作的判定与可见性。
test('#201 G2 授权：来源动作齐备且动作落在本场动作里才算获批，三种不算各回原由', () => {
  const granted = authorizationOf({
    content:'当众开锁核验封条完好后当场重新落锁', choice:'',
    authSource:'作者决定（走演）第2项', authAction:'当众开锁核验封条完好后当场重新落锁' })
  assert.equal(granted.provided, true)
  assert.equal(granted.granted, true)
  assert.equal(granted.reason, 'granted')
  assert.equal(granted.source, '作者决定（走演）第2项')
  assert.equal(granted.action, '当众开锁核验封条完好后当场重新落锁')
  assert.equal(authorizationOf({ content:'妹妹把钥匙递过去',
    choice:'当众开锁核验封条完好后当场重新落锁', authSource:'作者决定（走演）第2项',
    authAction:'当众开锁核验封条完好后当场重新落锁' }).granted, true, '获批动作落在 choice 里也算获批')
  assert.equal(authorizationOf({ content:'当众开锁 核验封条完好后当场重新落锁',
    authSource:'作者决定第2项', authAction:'当众开锁核验封条完好后当场重新落锁' }).granted, true, '去空白后仍须匹配')

  const noSource = authorizationOf({ content:'当众开锁', authSource:'', authAction:'当众开锁' })
  assert.equal(noSource.granted, false)
  assert.equal(noSource.reason, 'missing-source')
  assert.equal(noSource.source, '')
  assert.equal(noSource.action, '当众开锁')
  const noAction = authorizationOf({ content:'当众开锁', authSource:'作者决定第2项', authAction:'' })
  assert.equal(noAction.granted, false, '只写“作者决定第2项”而无动作文本视同缺动作，不算授权')
  assert.equal(noAction.reason, 'missing-action')
  assert.equal(noAction.source, '作者决定第2项')
  assert.equal(noAction.action, '')
  const mismatch = authorizationOf({ content:'当众开锁', authSource:'作者决定第2项', authAction:'拆掉封条' })
  assert.equal(mismatch.granted, false)
  assert.equal(mismatch.reason, 'action-mismatch')
  assert.equal(mismatch.source, '作者决定第2项')
  assert.equal(mismatch.action, '拆掉封条')
  for (const absent of [{ content:'当众开锁', authSource:'', authAction:'' }, { content:'当众开锁' }, null]) {
    const none = authorizationOf(absent)
    assert.equal(none.provided, false)
    assert.equal(none.granted, false)
    assert.equal(none.reason, 'not-provided')
    assert.equal(none.source, '')
    assert.equal(none.action, '')
  }
})

test('#201 G2 授权口径：获批动作须整句或完整分句等值，短子串不算获批', () => {
  const of = fields => authorizationOf({ authSource:'作者决定（走演）第2项', ...fields })
  assert.equal(of({ content:'当众开锁核验封条完好后当场重新落锁', authAction:'砸封条' }).granted, false)
  assert.equal(of({ content:'当众开锁核验封条完好后当场重新落锁', authAction:'砸封条' }).reason, 'action-mismatch')
  assert.equal(of({ content:'当众开锁核验封条完好后当场重新落锁', authAction:'开锁' }).granted, false,
    '短子串不得获批')
  assert.equal(of({ content:'当众开锁核验封条完好后，当场重新落锁', authAction:'当场重新落锁' }).granted, true,
    '完整分句等值算获批')
  assert.equal(of({ content:'当众开锁核验封条完好后当场重新落锁',
    authAction:'当众开锁核验封条完好后当场重新落锁' }).granted, true, '整句等值算获批')
  assert.equal(of({ content:'档案员翻出已提交的更正回执；旧公文仍影响那户居民在新水灾中的安置。',
    authAction:'档案员翻出已提交的更正回执' }).granted, true, '分号分句等值算获批')
  assert.equal(of({ content:'当众开锁核验封条完好后当场重新落锁', choice:'',
    authAction:'核验封条完好后当场重新落锁' }).granted, false, '句中片段不算获批')
})

test('#201 G2 授权标注进入 plan.scenes 与地图显示，普通首次行动不受门禁影响', () => {
  const project = randomUUID()
  let doc = setEpisodePlan(emptyMap(project), { season:1, episode:5, fields:{ action:'当众开锁核验封条' } })
  const episode = episodeEntryAt(doc, 1, 5)
  doc = addBeat(doc, episode.id, {
    content:'当众开锁核验封条完好后当场重新落锁',
    audience:'观众看见封条完好',
    known:'简宁只知道封条有裂',
    choice:'简宁选择先落锁',
    knowledgeChange:'简宁：不知道封条有裂→知道封条有裂（当场开锁可见）',
    authSource:'作者决定（走演）第2项',
    authAction:'当众开锁核验封条完好后当场重新落锁',
  }).doc
  const plan = episodeWritingPlan(doc, 1, 5)
  assert.equal(plan.scenes[0].authSource, '作者决定（走演）第2项')
  assert.equal(plan.scenes[0].authAction, '当众开锁核验封条完好后当场重新落锁')
  assert.equal(authorizationOf(plan.scenes[0]).granted, true)
  const text = mapDisplayText(serializeMap(doc, project), project)
  assert.ok(text.includes('授权来源：') && text.includes('获批动作：'), '地图显示须带授权标签')

  // 护栏：没有全局“禁止重复动作”门禁，普通首次行动照旧落库，判定只回传不拦截。
  let plain = setEpisodePlan(emptyMap(project), { season:1, episode:6, fields:{ action:'第一次把欠条递给房东' } })
  plain = addBeat(plain, episodeEntryAt(plain, 1, 6).id,
    { content:'第一次把欠条递给房东，换三天宽限', choice:'姐姐选择先保住住处' }).doc
  const plainPlan = episodeWritingPlan(plain, 1, 6)
  assert.equal(plainPlan.scenes.length, 1)
  assert.equal(plainPlan.scenes[0].authSource, undefined, '未标授权的场次不留授权字段')
  const unmarked = authorizationOf(plainPlan.scenes[0])
  assert.equal(unmarked.granted, false)
  assert.equal(unmarked.reason, 'not-provided')
  assert.equal(unmarked.source, '')
  assert.equal(unmarked.action, '')
})

// #201 委派接线：普通路与委派路共用的场次构造器，旧卡场景逐字不变。
test('#201 beatScenes：空场跳过、顺序按给定 bodies，授权与不合行只在有内容时出现', () => {
  const plain = JSON.stringify({ content:'门外铃响，妹妹只听铃', audience:'', known:'', choice:'' })
  const marked = JSON.stringify({
    content:'当众开锁核验封条完好后当场重新落锁',
    audience:'观众看见封条完好',
    known:'简宁只知道封条有裂',
    choice:'简宁选择先落锁',
    knowledgeChange:'简宁：不知道封条有裂→知道封条有裂（当场开锁可见）\n简宁知道了',
    authSource:'作者决定（走演）第2项',
    authAction:'当众开锁核验封条完好后当场重新落锁',
  })
  const mismatch = JSON.stringify({ content:'门外铃响，妹妹只听铃',
    authSource:'作者决定（走演）第2项', authAction:'拆掉封条' })
  const sourceOnly = JSON.stringify({ content:'门外铃响，妹妹只听铃', authSource:'作者决定第2项' })
  const scenes = beatScenes([plain, marked, mismatch, sourceOnly])
  assert.equal(scenes.length, 4)
  assert.deepEqual(scenes[0], { order:1, content:'门外铃响，妹妹只听铃' }, '旧卡场景对象逐字不变')
  assert.equal('authorization' in scenes[0], false, '无授权字段的场景不含 authorization 键')
  assert.equal(scenes[1].order, 2)
  assert.equal(scenes[1].knowledgeChange.includes('简宁知道了'), true, '不合行原文仍在 knowledgeChange 里')
  assert.deepEqual(scenes[1].knowledgeChangeIssues, [{ line:2, text:'简宁知道了', reason:'missing-separator' }],
    '不合行带行号与原文回传')
  assert.equal(scenes[1].authorization.granted, true)
  assert.equal(scenes[1].authorization.reason, 'granted')
  assert.equal(scenes[1].authorization.source, '作者决定（走演）第2项')
  assert.equal(scenes[1].authorization.action, '当众开锁核验封条完好后当场重新落锁')
  assert.equal(scenes[2].authorization.granted, false)
  assert.equal(scenes[2].authorization.reason, 'action-mismatch', '动作与本场动作不匹配')
  assert.equal(scenes[3].authorization.granted, false)
  assert.equal(scenes[3].authorization.reason, 'missing-action', '只写“作者决定第2项”而无动作文本视同缺动作')
  assert.equal(beatScenes([JSON.stringify({ content:'', audience:'', known:'', choice:'' })]).length, 0, '全空场跳过')
  assert.equal(beatScenes(['不是JSON']).length, 0, '解析不出的 body 跳过')
  assert.deepEqual(beatScenes([]), [])
})
