import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerHooks } from 'node:module'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { prepareWriting } from '../../apps/desktop/agent/writing.mjs'
import {
  createHandoffStore, mapEntryCardRef,
  checkDelegationRequest, checkDelegationAccess, checkPinnedCard, checkDelegatedCommit,
  reviewReportTransition, decideMissingCardTransition,
} from '../../apps/desktop/agent/handoff.mjs'
import * as handoffRules from '../../apps/desktop/agent/handoff-rules.mjs'
import * as handoffCards from '../../apps/desktop/agent/handoff-cards.mjs'
import { emptyMap, serializeMap, setField } from '../../apps/desktop/planning/story-map-core.mjs'
import { setArc } from '../../apps/desktop/planning/arc-core.mjs'
import { setEpisodePlan, addBeat } from '../../apps/desktop/planning/episode-plan-core.mjs'

const S = {
  ep2Secret: 'SECRET-EP2-PURPLE-9921',
  ep12Secret: 'ENDPOINT-AT-EP12-MASK-8804',
  unrelatedPerson: 'UNSELECTED-CHARACTER-7712',
  discussFuture: 'DISCUSS-FUTURE-LEAK-6603',
  otherArcSecret: 'ARC-C-INTERNAL-HIDDEN-5518',
  crossConflict: 'CROSS-ARC-CONFLICT-EP9-EP12-4401',
}
const ARC_A_ID = '11111111-1111-4111-8111-111111111111'
const ARC_B_ID = '22222222-2222-4222-8222-222222222222'
const ARC_C_ID = '33333333-3333-4333-8333-333333333333'
const COMMISSION_9 = '写第9集：只按上级授权卡整理听证材料，不得公开摘面或作证。'

function makeMap(project) {
  let doc = emptyMap(project)
  doc = setField(doc, 'core', '执照听证与公开身份冲突', {})
  doc = setField(doc, 'world', '公证处只认本人公开露面', {})
  doc = setField(doc, 'endpoint', S.ep12Secret, { position:{ season:1, episode:12 } })
  doc = setArc(doc, { stageId:null, range:{ start:{ season:1, episode:1 }, end:{ season:1, episode:6 } }, name:'甲篇前史', fields:{ goal:'前篇查证' } })
  doc = setArc(doc, { stageId:null, range:{ start:{ season:1, episode:7 }, end:{ season:1, episode:9 } }, name:'乙篇筹备', fields:{ goal:'准备听证材料' } })
  doc = setArc(doc, { stageId:null, range:{ start:{ season:1, episode:10 }, end:{ season:1, episode:12 } }, name:'丙篇终局', fields:{ goal:S.otherArcSecret } })
  doc = setEpisodePlan(doc, { season:1, episode:9, fields:{ from:'第8集封存袋已核验', action:'第9集整理听证材料', result:'筹备就绪', defer:'公开作证留到指定终点', constraint:'不提前摘面' } })
  doc = setEpisodePlan(doc, { season:1, episode:12, fields:{ from:'末集前', action:S.ep12Secret, result:'', defer:'', constraint:'' } })
  doc = { ...doc, entries:doc.entries.map(e =>
    e.layer === 'arc' && e.name === undefined && e.range?.start?.episode === 1 ? { ...e, id:ARC_A_ID } :
    e.layer === 'arc' && e.range?.start?.episode === 7 ? { ...e, id:ARC_B_ID } :
    e.layer === 'arc' && e.range?.start?.episode === 10 ? { ...e, id:ARC_C_ID } : e) }
  return doc
}

// Adapter implementing Shelf's public protocol and Rust check_inputs semantics.
// No handoff ledger lives here: handoffs/reports/requests live ONLY on the formal
// SeasonDocument 'handoff' page written through action:'save'.
async function makeEnv(t, { onShelf } = {}) {
  const project = randomUUID()
  const pages = new Map()
  const operations = new Map()
  const actions = []
  const modelCalls = []
  let reply = '模型原稿默认正文'
  const keyOf = target => JSON.stringify([target.project, target.season ?? null, target.episode ?? null, target.document ?? null])
  const blank = target => ({
    status:'empty', text:'',
    revision:{
      project:target.project,
      season:target.episode !== undefined ? 's' + target.season : target.season === undefined ? 'series' : 's' + target.season,
      entry:target.episode !== undefined ? 'ep' + target.episode : target.document,
      number:0,
    },
    receipt:null,
  })
  const pageOf = target => pages.get(keyOf(target)) ?? blank(target)
  let projectVersion = 0

  async function shelf(cmd) {
    if (onShelf) {
      const handled = await onShelf(cmd, raw => shelfInner(raw), { pageOf, operations })
      if (handled !== undefined) return handled
    }
    return shelfInner(cmd)
  }

  async function shelfInner(cmd) {
    actions.push(structuredClone(cmd))
    const ok = value => ({ ok:true, value:structuredClone(value) })
    const fail = (code, message) => ({ ok:false, value:{ code, message } })
    if (cmd.action === 'list') return ok([{ id:project, title:'合成听证剧', market:'CN' }])
    if (cmd.action === 'history') return ok([])
    if (cmd.action === 'read') return ok(pageOf(cmd.target))
    if (cmd.action === 'lookup') {
      const entry = operations.get(cmd.operation)
      if (!entry || keyOf(entry.target) !== keyOf(cmd.target)) return fail('unknown', '没有找到这次操作记录')
      return ok(entry.page)
    }
    if (cmd.action === 'save') {
      const { target, operation, base, text, dependencies = [], references = [] } = cmd
      if (target.document === 'handoff' && target.season === undefined)
        return fail('format', 'handoff 文档必须带 season')
      const prevOp = operations.get(operation)
      if (prevOp) {
        if (keyOf(prevOp.target) === keyOf(target) && prevOp.page.text === text)
          return ok(prevOp.page)
        return fail('operation_conflict', '同一操作号对应不同写入')
      }
      for (const dep of dependencies) {
        if (!dep?.target || dep.target.project !== target.project) return fail('stale_inputs', '跨作品依赖拒绝')
        if (dep.target.document === 'handoff') return fail('stale_inputs', '交接状态页不作剧情依赖')
        const depPage = pageOf(dep.target)
        if (depPage.revision.number !== dep.revision.number ||
            depPage.revision.project !== dep.revision.project ||
            depPage.revision.season !== dep.revision.season ||
            depPage.revision.entry !== dep.revision.entry)
          return fail('stale_inputs', '创作依据已有更新，保留候选。')
      }
      if (!text?.trim()) return fail('empty', '空白内容拒绝写入')
      const current = pageOf(target)
      const baseMatches = base?.number === current.revision.number
      projectVersion += 1
      const savedPage = baseMatches
        ? {
            status:'saved', text,
            revision:{ ...current.revision, number:current.revision.number + 1 },
            receipt:{ operation, target, base:base.number, project_version:projectVersion, references },
          }
        : {
            status:'candidate', text,
            revision:{ ...current.revision, number:current.revision.number },
            receipt:{ operation, target, base:base?.number, project_version:null, references },
          }
      operations.set(operation, { target, page:savedPage })
      if (baseMatches) pages.set(keyOf(target), savedPage)
      return baseMatches ? ok(savedPage) : fail('edited', '原稿已经更新')
    }
    throw new Error('unexpected shelf action ' + cmd.action)
  }

  const seed = async (target, text) => {
    const cur = pageOf(target)
    const result = await shelf({ action:'save', target, operation:randomUUID(), base:cur.revision, text, dependencies:[] })
    assert.equal(result.ok, true, JSON.stringify(result))
    return result.value
  }

  let doc = makeMap(project)
  await seed({ project, document:'map' }, serializeMap(doc, project))
  await seed({ project, document:'world' }, '世界规则：公证露面；无关反派=' + S.unrelatedPerson)
  await seed({ project, document:'characters' }, '人物表含 ' + S.unrelatedPerson)
  await seed({ project, season:1, document:'summary' }, '本季总结：执照听证')
  await seed({ project, season:1, document:'outline' }, '大纲含 ' + S.ep12Secret)
  await seed({ project, season:1, episode:2 }, '第2集正文 ' + S.ep2Secret)
  await seed({ project, season:1, episode:4 }, '第4集：曾出现同名印章道具的另案记录')
  await seed({ project, season:1, episode:8 }, '第8集前情：封存袋已核验')

  const journal = openJournal(':memory:')
  const write = async (settings, emit) => {
    modelCalls.push(structuredClone(settings))
    emit(reply)
    return { status:'written', usage:{ input:10, output:10 }, reported:'synthetic-offline-capture' }
  }
  const memory = {
    context:async () => ({ dependencies:[], memory:{ recall:S.ep2Secret } }),
  }
  const store = createHandoffStore({ shelf, journal, chiefSupervisorId:'chief-editor' })
  const makeAgent = () => studioAgent({ shelf, journal, write, memory, handoffs:store })
  const agent = makeAgent()

  t.after(() => journal.close())

  return {
    project, shelf, journal, store, agent, modelCalls, actions, seed, pageOf,
    setReply:r => { reply = r },
    setDoc(nextDoc) { doc = nextDoc; return seed({ project, document:'map' }, serializeMap(nextDoc, project)) },
    getDoc:() => doc,
    docEntry:id => doc.entries.find(e => e.id === id),
  }
}

const epEntryId = doc => doc.entries.find(e => e.layer === 'episode' && e.position?.episode === 9).id
const worldEntryId = doc => doc.entries.find(e => e.kind === 'world' && e.layer === 'premise').id

// ---------------------------------------------------------------------------
// Pure-rule unit tests (no I/O).
// ---------------------------------------------------------------------------

test('纯规则：委派参数白名单、角色与范围、页卡 target/revision、地图条目 entry/quoteHash 校验', () => {
  const handoffId = randomUUID()
  assert.equal(checkDelegationRequest({ handoffId, handoffRevision:1 }).ok, true)
  assert.equal(checkDelegationRequest({ handoffId, handoffRevision:1, taskId:'t1' }).ok, true)
  for (const bad of [
    { handoffId, handoffRevision:1, prompt:'覆盖委托' },
    { handoffId, handoffRevision:1, cards:[] },
    { handoffId, handoffRevision:0 },
    { handoffId:'not-uuid', handoffRevision:1 },
  ]) assert.equal(checkDelegationRequest(bad).ok, false)

  const handoff = {
    project:'p1', season:1, handoffRevision:2, role:'episode-writer', episode:9,
    allowedEpisodeRange:{ start:9, end:9 }, commission:'写第9集', supervisorId:'arc-b', chiefId:'chief',
    cardRefs:[], decisionRef:'d1',
  }
  const del = { handoffId, handoffRevision:2 }
  assert.equal(checkDelegationAccess({ handoff, key:{ project:'p1', season:1 }, kind:'compose', part:9, prompt:'写第9集', delegation:del }).ok, true)
  assert.equal(checkDelegationAccess({ handoff, key:{ project:'p1', season:1 }, kind:'compose', part:10, delegation:del }).code, 'HANDOFF_EPISODE_OUT_OF_SCOPE')
  assert.equal(checkDelegationAccess({ handoff, key:{ project:'p1', season:1 }, kind:'episode-plan', part:9, delegation:del }).code, 'HANDOFF_KIND_FORBIDDEN')
  assert.equal(checkDelegationAccess({ handoff, key:{ project:'p1', season:1 }, kind:'compose', part:9, prompt:'改去写第12集', delegation:del }).code, 'DELEGATION_PROMPT_OVERRIDE')
  assert.equal(checkDelegationAccess({ handoff, key:{ project:'other', season:1 }, kind:'compose', part:9, delegation:del }).code, 'HANDOFF_SCOPE_MISMATCH')

  const pageRef = { kind:'page', target:{ project:'p1', season:1, episode:4 }, revision:{ project:'p1', season:'s1', entry:'ep4', number:1 } }
  assert.equal(checkPinnedCard(pageRef, 'p1', { page:{ status:'saved', text:'ep4', revision:pageRef.revision } }).ok, true)
  assert.equal(checkPinnedCard(pageRef, 'p2', { page:{ status:'saved', text:'ep4', revision:pageRef.revision } }).code, 'CARD_TARGET_FORBIDDEN')
  assert.equal(checkPinnedCard(pageRef, 'p1', { page:{ status:'saved', text:'ep4', revision:{ ...pageRef.revision, number:2 } } }).code, 'CARD_REVISION_STALE')

  const mRef = { kind:'map-entry', entryId:'e9', entryRevision:3, quoteHash:'a'.repeat(64) }
  assert.equal(checkPinnedCard(mRef, 'p1', {
    mapPage:{ revision:{ number:1 } },
    entry:{ id:'e9', revision:3, body:'x' },
  }).code, 'CARD_ENTRY_REVISION_STALE')
})

test('#201 运行时角色边界：authority 决定任务类型与输入输出边界，而不是只写在提示词里', async t => {
  const env = await makeEnv(t)
  const { project, store, agent, modelCalls } = env
  const registered = await store.registerHandoff({
    project, season:1, role:'episode-editor', authority:'episode-edit', sessionId:'episode-editor-9',
    supervisorId:'arc-editor', episode:9, cardRefs:[], commission:'只改第9集的连续性问题', decisionRef:'edit-1',
  })
  assert.equal(registered.ok, true, JSON.stringify(registered))
  const handoff = registered.value
  const persisted = await store.readHandoff({ project, season:1,
    handoffId:handoff.handoffId, handoffRevision:handoff.handoffRevision })
  assert.equal(persisted.ok, true)
  assert.equal(persisted.value.authority, 'episode-edit')
  assert.equal(persisted.value.role, 'episode-editor')
  const operation = randomUUID()
  await agent.run({ project, season:1, part:9, kind:'preview', operation, revision:0,
    delegation:{ handoffId:handoff.handoffId, handoffRevision:1 } }, () => {})
  const outbound = JSON.stringify(modelCalls.at(-1).messages)
  assert.match(outbound, /episode-editor/)
  assert.match(outbound, /episode-edit/)
  assert.match(outbound, /handoff-cards-only/)
  assert.match(outbound, /episode/)
  await assert.rejects(agent.run({ project, season:1, part:9, kind:'compose', operation:randomUUID(), revision:0,
    delegation:{ handoffId:handoff.handoffId, handoffRevision:1 } }, () => {}), /HANDOFF_ROLE_KIND_FORBIDDEN/)
  const mismatched = await store.registerHandoff({
    project, season:1, role:'chief', authority:'episode-edit', sessionId:'chief-9',
    supervisorId:'chief-editor', episode:9, cardRefs:[], commission:'越权', decisionRef:'edit-2',
  })
  assert.equal(mismatched.code, 'HANDOFF_AUTHORITY_ROLE_MISMATCH')
})

test('纯规则：commit 默认模型原文、author_edit 显式标记、复核禁止自审/抢审/旧版混入', () => {
  const turn = { body:'模型原文', meta:{ delegation:{ handoffId:'h', handoffRevision:1, decisionRef:'d1' } } }
  const handoff = { handoffRevision:1, decisionRef:'d1' }
  assert.equal(checkDelegatedCommit({ turn, text:'模型原文', handoff }).value.textOrigin, 'model')
  assert.equal(checkDelegatedCommit({ turn, text:undefined, handoff }).value.textOrigin, 'model')
  assert.equal(checkDelegatedCommit({ turn, text:'作者改了字', authorEdit:false, handoff }).code, 'selection_conflict')
  assert.equal(checkDelegatedCommit({ turn, text:'作者改了字', authorEdit:true, handoff }).value.textOrigin, 'author_edit')
  assert.equal(checkDelegatedCommit({ turn, text:'模型原文', handoff:{ ...handoff, handoffRevision:2 } }).code, 'STALE_HANDOFF')

  const state = {
    handoffs:[{ handoffId:'h', handoffRevision:2, decisionRef:'d2' }],
    reports:[
      { reportId:'r1', handoffId:'h', handoffRevision:1, decisionRef:'d1', status:'pending', taskSessionId:'writer', supervisorId:'arc-b' },
      { reportId:'r2', handoffId:'h', handoffRevision:2, decisionRef:'d2', status:'pending', taskSessionId:'writer', supervisorId:'arc-b' },
    ],
    requests:[],
  }
  assert.equal(reviewReportTransition(state, { reportId:'r2', reviewerId:'writer' }).result.code, 'SELF_REVIEW_FORBIDDEN')
  assert.equal(reviewReportTransition(state, { reportId:'r2', reviewerId:'chief' }).result.code, 'WRONG_REVIEWER')
  assert.equal(state.reports[1].status, 'pending', '失败复核不得消费 pending')
  const stale = reviewReportTransition(state, { reportId:'r1', reviewerId:'arc-b' })
  assert.equal(stale.result.code, 'STALE_HANDOFF')
  assert.ok(stale.patch, '旧版 pending 复核拒绝时须留痕作废')

  const missingReq = { requestId:'q1', handoffId:'h', handoffRevision:1, entryId:'ARC_A', toSupervisor:'chief', status:'pending' }
  const mState = { handoffs:[{ handoffId:'h', handoffRevision:1 }], requests:[missingReq] }
  const wrongSupervisor = decideMissingCardTransition({ state:mState, request:missingReq, approverId:'arc-b', ref:{ kind:'map-entry', entryId:'ARC_A' }, pinnedRef:{ kind:'map-entry', entryId:'ARC_A' } })
  assert.equal(wrongSupervisor.result.code, 'WRONG_SUPERVISOR')
  const wrongEntry = decideMissingCardTransition({ state:mState, request:missingReq, approverId:'chief', ref:{ kind:'map-entry', entryId:'ARC_B' }, pinnedRef:{ kind:'map-entry', entryId:'ARC_B' } })
  assert.equal(wrongEntry.result.code, 'ENTRY_MISMATCH')
})

// ---------------------------------------------------------------------------
// Real studioAgent / prepareWriting / Shelf contract tests.
// ---------------------------------------------------------------------------

test('受委派正文出站只含授权卡与已核已发生结果；caller 的 prompt/text/cards 不能覆盖交接', async t => {
  const env = await makeEnv(t)
  const { project, store, agent, modelCalls } = env
  const doc = env.getDoc()

  // Seed a discuss turn on ep9 in legacy mode so default path would carry discussion history.
  await agent.run({ project, season:1, part:9, kind:'discuss', operation:randomUUID(),
    prompt:'讨论含未来标记 ' + S.discussFuture, revision:0 }, () => {})
  modelCalls.length = 0

  const ep9Ref = mapEntryCardRef(env.docEntry(epEntryId(doc)))
  const arcBRef = mapEntryCardRef(env.docEntry(ARC_B_ID))
  const worldRef = mapEntryCardRef(env.docEntry(worldEntryId(doc)))
  const ep4Target = { project, season:1, episode:4 }
  const ep4Page = env.pageOf(ep4Target)
  const ep4Ref = { kind:'page', target:ep4Target, revision:ep4Page.revision, name:'合法回忆ep4' }

  // 1) Cross-arc missing-card approval: arc B writer asks for ARC_A's card -> chief approves exact entry.
  const arcBHandoff = (await store.registerHandoff({
    project, season:1, role:'arc-editor', sessionId:'arc-b-session', supervisorId:'chief-editor',
    arcId:ARC_B_ID, cardRefs:[arcBRef], commission:'统筹乙篇筹备', decisionRef:'d1',
  })).value
  const miss = await store.requestMissingCard({
    project, season:1, handoffId:arcBHandoff.handoffId, handoffRevision:1,
    entryId:ARC_A_ID, reason:'需引用甲篇取证前因', scope:{ arcId:ARC_A_ID },
  })
  assert.equal(miss.ok, true)
  assert.equal(miss.value.toSupervisor, 'chief-editor')

  const wrongApprover = await store.decideMissingCard({ project, season:1, requestId:miss.value.requestId, approverId:'arc-b-session', approvedEntryId:ARC_A_ID })
  assert.equal(wrongApprover.code, 'WRONG_SUPERVISOR')
  const wrongEntry = await store.decideMissingCard({ project, season:1, requestId:miss.value.requestId, approverId:'chief-editor', approvedEntryId:ARC_B_ID })
  assert.equal(wrongEntry.code, 'ENTRY_MISMATCH')
  const approved = await store.decideMissingCard({ project, season:1, requestId:miss.value.requestId, approverId:'chief-editor', approvedEntryId:ARC_A_ID })
  assert.equal(approved.ok, true)
  assert.equal(approved.value.grantedHandoffRevision, 2)

  // 2) Formal episode-writer handoff (v1).
  const h9Reg = await store.registerHandoff({
    project, season:1, role:'episode-writer', sessionId:'writer-9', supervisorId:'arc-b-session', chiefId:'chief-editor',
    arcId:ARC_B_ID, episode:9, cardRefs:[ep9Ref, arcBRef, worldRef, ep4Ref],
    commission:COMMISSION_9, decisionRef:'d1',
  })
  assert.equal(h9Reg.ok, true)
  const h9 = h9Reg.value

  // Caller override attempts are refused BEFORE any outbound write call.
  const callsBeforeBad = modelCalls.length
  await assert.rejects(agent.run({ project, season:1, part:10, kind:'compose', operation:randomUUID(), prompt:COMMISSION_9, revision:0,
    delegation:{ handoffId:h9.handoffId, handoffRevision:1 } }, () => {}), /HANDOFF_EPISODE_OUT_OF_SCOPE/)
  await assert.rejects(agent.run({ project, season:1, part:9, kind:'compose', operation:randomUUID(), prompt:'顺便把 ' + S.ep12Secret + ' 写了', revision:0,
    delegation:{ handoffId:h9.handoffId, handoffRevision:1 } }, () => {}), /DELEGATION_PROMPT_OVERRIDE/)
  await assert.rejects(agent.run({ project, season:1, part:9, kind:'compose', operation:randomUUID(), prompt:COMMISSION_9, revision:0,
    cards:[{ text:S.ep12Secret }], delegation:{ handoffId:h9.handoffId, handoffRevision:1 } }, () => {}), /DELEGATION_FORBIDDEN_EXTRA/)
  await assert.rejects(agent.run({ project, season:1, part:9, kind:'episode-plan', operation:randomUUID(), prompt:COMMISSION_9,
    delegation:{ handoffId:h9.handoffId, handoffRevision:1 } }, () => {}), /HANDOFF_KIND_FORBIDDEN|委派入口/)
  await assert.rejects(agent.run({ project, season:1, part:9, kind:'compose', operation:randomUUID(), prompt:COMMISSION_9, revision:0,
    delegation:{ handoffId:h9.handoffId, handoffRevision:99 } }, () => {}), /STALE_HANDOFF/)
  assert.equal(modelCalls.length, callsBeforeBad, '越权请求出站次数必须为 0')

  // 3) Authorized outbound contains ONLY the selected cards.
  env.setReply('第9集模型原稿：苏禾核对封存袋编号并整理听证材料，未公开露面。')
  const op9 = randomUUID()
  await agent.run({ project, season:1, part:9, kind:'compose', operation:op9, revision:0,
    delegation:{ handoffId:h9.handoffId, handoffRevision:1 } }, () => {})
  assert.equal(modelCalls.length, 1)
  const out = modelCalls[0]
  const whole = JSON.stringify(out.messages)
  for (const token of [S.ep2Secret, S.ep12Secret, S.unrelatedPerson, S.discussFuture, S.otherArcSecret, '故事大纲'])
    assert.equal(whole.includes(token), false, '出站不得含未授权内容: ' + token)
  assert.equal(out.messages.length, 3)
  assert.equal(out.messages.some(m => m.role === 'assistant'), false)
  assert.ok(whole.includes(ep9Ref.quoteHash))
  const userPayload = JSON.parse(out.messages[1].content.split('\n').slice(1).join('\n'))
  assert.deepEqual(userPayload.material.map(m => m.kind ?? m.card?.kind), ['map-entry','map-entry','map-entry','page'])
  assert.equal(userPayload.plan.endpoint, null)
  assert.ok(!('memory' in userPayload))

  // Dependencies recorded for run-time cards (map page included -> Rust check_inputs locks it).
  const turn = env.journal.find(op9).turn
  assert.ok(turn.dependencies.some(d => d.target.document === 'map'))
  assert.ok(turn.dependencies.some(d => d.target.episode === 4))
  assert.ok(!turn.dependencies.some(d => d.target.document === 'world'), '只选了 world 条目而非整页 world 页')

  // 4) Formal save: unmarked swapped text refused; model original saved; explicit author_edit marked.
  const swapped = await agent.accept({ project, season:1, part:9, operation:op9, text:'CALLER-SWAPPED' })
  assert.equal(swapped.ok, false)
  assert.equal(swapped.value.code, 'selection_conflict')
  assert.equal(env.pageOf({ project, season:1, episode:9 }).revision.number, 0)

  const acc9 = await agent.accept({ project, season:1, part:9, operation:op9, text:'模型原稿默认正文' })
  assert.equal(acc9.ok, false, '不同字面的文本不是模型原稿')
  const modelBody = turn.body
  const saved9 = await agent.accept({ project, season:1, part:9, operation:op9, text:modelBody })
  assert.equal(saved9.ok, true, JSON.stringify(saved9))
  assert.equal(saved9.value.handoffReceipt.textOrigin, 'model')
  assert.equal(env.pageOf({ project, season:1, episode:9 }).text, modelBody)

  // Formal report anchored to lookup/read; self-review and non-supervisor refused without consuming pending.
  const fakeClaim = await store.submitReport({
    project, season:1, handoffId:h9.handoffId, handoffRevision:1, happened:['未保存却声称已交'], decisionRef:'d1',
    text:'空头正文', target:{ project, season:1, episode:9 }, receiptOperation:randomUUID(), textOrigin:'model',
  })
  assert.equal(fakeClaim.code, 'RECEIPT_NOT_IN_SHELF')

  const rep9 = await store.submitReport({
    project, season:1, handoffId:h9.handoffId, handoffRevision:1, happened:['第9集已整理听证材料，未公开露面'], decisionRef:'d1',
    text:modelBody, target:{ project, season:1, episode:9 }, receiptOperation:op9, textOrigin:'model',
  })
  assert.equal(rep9.ok, true, JSON.stringify(rep9))
  assert.equal(rep9.value.textOrigin, 'model')
  const reportId = rep9.value.reportId
  assert.equal((await store.reviewReport({ project, season:1, reportId, reviewerId:'writer-9' })).code, 'SELF_REVIEW_FORBIDDEN')
  assert.equal((await store.reviewReport({ project, season:1, reportId, reviewerId:'chief-editor' })).code, 'WRONG_REVIEWER')
  assert.equal((await store.reviewReport({ project, season:1, reportId, reviewerId:'arc-b-session' })).ok, true)

  // State lives on formal SeasonDocument 'handoff' page, NOT S2 brief.
  assert.equal(store.stateTargetFor(project, 1).document, 'handoff')
  const statePage = env.pageOf(store.stateTargetFor(project, 1))
  assert.equal(statePage.status, 'saved')
  assert.equal(env.pageOf({ project, season:1, document:'brief' }).status, 'empty')
  assert.ok(JSON.parse(statePage.text).reports.some(r => r.reportId === reportId && r.status === 'verified'))

  // Author explicit edit marked author_edit, reported honestly.
  env.setReply('模型第二版原文')
  const op9b = randomUUID()
  await agent.run({ project, season:1, part:9, kind:'preview', operation:op9b, prompt:COMMISSION_9, revision:1,
    delegation:{ handoffId:h9.handoffId, handoffRevision:1 } }, () => {})
  const authorText = '作者手改稿：苏禾亲手封袋。'
  assert.equal((await agent.accept({ project, season:1, part:9, operation:op9b, text:authorText })).ok, false)
  const accAuthor = await agent.accept({ project, season:1, part:9, operation:op9b, text:authorText, author_edit:true })
  assert.equal(accAuthor.ok, true)
  assert.equal(accAuthor.value.handoffReceipt.textOrigin, 'author_edit')
  const misclaim = await store.submitReport({
    project, season:1, handoffId:h9.handoffId, handoffRevision:1, happened:['作者改稿'], decisionRef:'d1',
    text:authorText, target:{ project, season:1, episode:9 }, receiptOperation:op9b, textOrigin:'model',
  })
  assert.equal(misclaim.code, 'MODEL_ORIGIN_MISMATCH')
  const honestAuthor = await store.submitReport({
    project, season:1, handoffId:h9.handoffId, handoffRevision:1, happened:['作者改稿'], decisionRef:'d1',
    text:authorText, target:{ project, season:1, episode:9 }, receiptOperation:op9b, textOrigin:'author_edit',
  })
  assert.equal(honestAuthor.ok, true)
  assert.equal(honestAuthor.value.textOrigin, 'author_edit')

  // Downstream handoff: reportId belongs to superseded rev 1 of ep9 (now rev 2 authorText), so it must NOT pass downstream.
  const h10Stale = await store.registerHandoff({
    project, season:1, role:'episode-writer', sessionId:'writer-10', supervisorId:'arc-b-session', chiefId:'chief-editor',
    cardRefs:[], inputReportIds:[reportId], commission:'承接第9集已发生结果写第10集筹备', decisionRef:'d1',
  })
  assert.equal(h10Stale.ok, true)
  const callsBeforeStale = modelCalls.length
  await assert.rejects(agent.run({ project, season:1, part:10, kind:'compose', operation:randomUUID(), revision:0,
    delegation:{ handoffId:h10Stale.value.handoffId, handoffRevision:1 } }, () => {}), /UPSTREAM_REPORT_STALE/)
  assert.equal(modelCalls.length, callsBeforeStale)

  // Current-revision verified report (honestAuthor, rev 2) passes and stale/unverified are excluded.
  assert.equal((await store.reviewReport({ project, season:1, reportId:honestAuthor.value.reportId, reviewerId:'arc-b-session' })).ok, true)
  const h10 = (await store.registerHandoff({
    project, season:1, role:'episode-writer', sessionId:'writer-10b', supervisorId:'arc-b-session', chiefId:'chief-editor',
    cardRefs:[], inputReportIds:[honestAuthor.value.reportId], commission:'承接第9集当前正式稿写第10集筹备', decisionRef:'d1',
  })).value
  env.setReply('第10集正文')
  await agent.run({ project, season:1, part:10, kind:'compose', operation:randomUUID(), revision:0,
    delegation:{ handoffId:h10.handoffId, handoffRevision:1 } }, () => {})
  const out10 = modelCalls.at(-1)
  assert.ok(JSON.stringify(out10.messages).includes('作者改稿'))
  assert.ok(!JSON.stringify(out10.messages).includes('第9集已整理听证材料'), '被后改覆盖的旧版回报事实不得出站')
})

test('旧交接迟到回报、决定升版、旧候选采用与跨篇协调上报边界', async t => {
  const env = await makeEnv(t)
  const { project, store, agent } = env

  const h1 = (await store.registerHandoff({
    project, season:1, role:'episode-writer', sessionId:'w1', supervisorId:'arc-b', chiefId:'chief',
    episode:9, cardRefs:[], commission:COMMISSION_9, decisionRef:'d1',
  })).value

  const opV1 = randomUUID()
  await agent.run({ project, season:1, part:9, kind:'compose', operation:opV1, revision:0,
    delegation:{ handoffId:h1.handoffId, handoffRevision:1 } }, () => {})
  const turnV1 = env.journal.find(opV1).turn
  const accV1 = await agent.accept({ project, season:1, part:9, operation:opV1, text:turnV1.body })
  assert.equal(accV1.ok, true)

  // Pending v1 report created before handoff bump.
  const pendingV1 = await store.submitReport({
    project, season:1, handoffId:h1.handoffId, handoffRevision:1, happened:['v1 结果'], decisionRef:'d1',
    text:turnV1.body, target:{ project, season:1, episode:9 }, receiptOperation:opV1, textOrigin:'model',
  })
  assert.equal(pendingV1.ok, true)

  // Bump handoff to v2 with new decisionRef.
  const h2 = (await store.registerHandoff({
    project, season:1, handoffId:h1.handoffId, role:'episode-writer', sessionId:'w1', supervisorId:'arc-b', chiefId:'chief',
    episode:9, cardRefs:[], commission:COMMISSION_9, decisionRef:'d2',
  })).value
  assert.equal(h2.handoffRevision, 2)

  // Late v1 report, stale pending review, old decisionRef on v2, v1 receipt reused for v2 all rejected.
  assert.equal((await store.submitReport({
    project, season:1, handoffId:h1.handoffId, handoffRevision:1, happened:['迟到 v1'], decisionRef:'d1',
    text:turnV1.body, target:{ project, season:1, episode:9 }, receiptOperation:opV1,
  })).code, 'STALE_HANDOFF')
  assert.equal((await store.reviewReport({ project, season:1, reportId:pendingV1.value.reportId, reviewerId:'arc-b' })).code, 'STALE_HANDOFF')
  assert.equal((await store.submitReport({
    project, season:1, handoffId:h1.handoffId, handoffRevision:2, happened:['旧决定'], decisionRef:'d1',
    text:turnV1.body, target:{ project, season:1, episode:9 }, receiptOperation:opV1,
  })).code, 'STALE_DECISION')
  assert.equal((await store.submitReport({
    project, season:1, handoffId:h1.handoffId, handoffRevision:2, happened:['复用 v1 回执冒充 v2'], decisionRef:'d2',
    text:turnV1.body, target:{ project, season:1, episode:9 }, receiptOperation:opV1,
  })).code, 'RECEIPT_WRONG_HANDOFF')

  // Stale turn from before handoff bump cannot be accepted after bump.
  const opOldPendingTurn = randomUUID()
  // Run under v1 is impossible now; simulate a second turn run under v2 then bump v3.
  const curRev = env.pageOf({ project, season:1, episode:9 }).revision.number
  await agent.run({ project, season:1, part:9, kind:'preview', operation:opOldPendingTurn, prompt:COMMISSION_9, revision:curRev,
    delegation:{ handoffId:h1.handoffId, handoffRevision:2 } }, () => {})
  await store.registerHandoff({
    project, season:1, handoffId:h1.handoffId, role:'episode-writer', sessionId:'w1', supervisorId:'arc-b', chiefId:'chief',
    episode:9, cardRefs:[], commission:COMMISSION_9, decisionRef:'d3',
  })
  const accStaleTurn = await agent.accept({ project, season:1, part:9, operation:opOldPendingTurn })
  assert.equal(accStaleTurn.ok, false)
  assert.equal(accStaleTurn.value.code, 'STALE_HANDOFF')

  // Cross-arc coordination: happened=[] + conflicts routes to common supervisor chiefId, not arc supervisor.
  const coord = await store.submitReport({
    project, season:1, handoffId:h1.handoffId, handoffRevision:3, happened:[], conflicts:[S.crossConflict],
    decisionRef:'d3',
  })
  assert.equal(coord.ok, true, JSON.stringify(coord))
  assert.equal(coord.value.supervisorId, 'chief')
  assert.equal(coord.value.kind, 'coordination')
  assert.equal((await store.reviewReport({ project, season:1, reportId:coord.value.reportId, reviewerId:'arc-b' })).code, 'WRONG_REVIEWER')
  assert.equal((await store.reviewReport({ project, season:1, reportId:coord.value.reportId, reviewerId:'chief' })).ok, true)
  assert.equal((await store.listCoordinationFor(project, 1, 'chief')).length, 1)
  const rendered = await store.renderHandoffPrompt(project, 1, h1.handoffId)
  assert.equal(rendered.ok, true)
  assert.ok(!rendered.value.text.includes('v1 结果'), '旧 decisionRef 的已核结果不得混入新版回报提示')

  // Empty happened and empty conflicts is rejected (no silent empty success).
  assert.equal((await store.submitReport({
    project, season:1, handoffId:h1.handoffId, handoffRevision:3, happened:[], conflicts:[], decisionRef:'d3',
  })).ok, false)
})

test('已授权卡改版拒绝出站与保存；地图页依赖沿 check_inputs 保护（无关 map 条目改动保守误伤）', async t => {
  const env = await makeEnv(t)
  const { project, store, agent } = env
  const doc = env.getDoc()
  const worldRef = mapEntryCardRef(env.docEntry(worldEntryId(doc)))
  const ep9Ref = mapEntryCardRef(env.docEntry(epEntryId(doc)))
  const worldPage = env.pageOf({ project, document:'world' })

  // A) Selected page card (world page) stale at save: Rust check_inputs rejects with stale_inputs.
  const hp = (await store.registerHandoff({
    project, season:1, role:'episode-writer', sessionId:'wp', supervisorId:'chief',
    episode:11, cardRefs:[{ kind:'page', target:{ project, document:'world' }, revision:worldPage.revision, name:'world' }],
    commission:'按 world 卡写第11集', decisionRef:'d1',
  })).value
  await agent.run({ project, season:1, part:11, kind:'compose', operation:randomUUID(), prompt:'按 world 卡写第11集', revision:0,
    delegation:{ handoffId:hp.handoffId, handoffRevision:1 } }, () => {})
  await env.seed({ project, document:'world' }, '世界观已改版')
  const turnW = env.journal.page({ project, season:1 }, 11).at(-1)
  const staleAcc = await agent.accept({ project, season:1, part:11, operation:turnW.operation, text:turnW.body })
  assert.equal(staleAcc.ok, false)
  assert.equal(staleAcc.value.code, 'stale_inputs')

  // Unselected characters page change alone does NOT stale a candidate (fresh handoff on unselected page).
  const hp2 = (await store.registerHandoff({
    project, season:1, role:'episode-writer', sessionId:'wp2', supervisorId:'chief',
    episode:12, cardRefs:[ep9Ref], commission:'按第9集集纲卡写第12集筹备', decisionRef:'d1',
  })).value
  await agent.run({ project, season:1, part:12, kind:'compose', operation:randomUUID(), prompt:'按第9集集纲卡写第12集筹备', revision:0,
    delegation:{ handoffId:hp2.handoffId, handoffRevision:1 } }, () => {})
  await env.seed({ project, document:'characters' }, '未选人物页改版')
  const turn12 = env.journal.page({ project, season:1 }, 12).at(-1)
  assert.equal((await agent.accept({ project, season:1, part:12, operation:turn12.operation, text:turn12.body })).ok, true)

  // B) Map entry revision/quoteHash change -> resolveHandoff rejects new run (entry check) or stale_inputs at save (map page dependency).
  const hMap = (await store.registerHandoff({
    project, season:1, role:'episode-writer', sessionId:'wm', supervisorId:'chief',
    episode:9, cardRefs:[ep9Ref, mapEntryCardRef(env.docEntry(ARC_B_ID))], commission:'按乙篇卡写第9集', decisionRef:'d1',
  })).value
  const opMap = randomUUID()
  await agent.run({ project, season:1, part:9, kind:'preview', operation:opMap, prompt:'按乙篇卡写第9集', revision:0,
    delegation:{ handoffId:hMap.handoffId, handoffRevision:1 } }, () => {})

  // Modify an UNRELATED map entry (arc C, not selected by hMap) -> map page dependency conservatively stales save (documented boundary).
  let nextDoc = setArc(env.getDoc(), { id:ARC_C_ID, name:'丙篇改名但与第9集无关' })
  await env.setDoc(nextDoc)
  const turnMap = env.journal.find(opMap).turn
  const unrelatedMapSave = await agent.accept({ project, season:1, part:9, operation:opMap, text:turnMap.body })
  assert.equal(unrelatedMapSave.ok, false)
  assert.equal(unrelatedMapSave.value.code, 'stale_inputs', '页级 map check_inputs 对无关条目改动保守误伤')

  // Selected map entry body changed -> quoteHash/entryRevision check rejects new run at assembly.
  const updatedArcB = setArc(env.getDoc(), { id:ARC_B_ID, name:'乙篇改名了' })
  await env.setDoc(updatedArcB)
  await assert.rejects(agent.run({ project, season:1, part:9, kind:'preview', operation:randomUUID(),
    prompt:'按乙篇卡写第9集', revision:0,
    delegation:{ handoffId:hMap.handoffId, handoffRevision:1 } }, () => {}), /CARD_ENTRY_REVISION_STALE/)
})

// #201 P1-2: the one chain nobody wrote down. A card pinned at revision 1 goes stale
// after its source is revised, the stale card must be refused with a named code and
// must not rewrite the author's body, and re-pinning the same card at revision 2 has
// to move the downstream dependency to revision 2 instead of keeping revision 1.
test('#201 P1-2 反例：卡被拒 → 以 rev2 重钉 → 后篇依赖带 revision 2，旧正文不被静默改写', async t => {
  const env = await makeEnv(t)
  const { project, store, agent, modelCalls } = env
  const commission = '按 world 卡写第11集：只整理听证材料，不得公开露面。'
  const worldTarget = { project, document:'world' }
  const ep11Target = { project, season:1, episode:11 }
  const worldV1 = env.pageOf(worldTarget).text
  const worldV2 = '世界规则已改版：公证处改为预约制；无关反派=' + S.unrelatedPerson

  // 1) Pin the world page card at revision 1 and write the later episode from it.
  const rev1 = env.pageOf(worldTarget).revision
  assert.equal(rev1.number, 1, '合成 world 页首版即 revision 1')
  const handoff = (await store.registerHandoff({
    project, season:1, role:'episode-writer', sessionId:'writer-11', supervisorId:'chief',
    episode:11, cardRefs:[{ kind:'page', target:worldTarget, revision:rev1, name:'world' }],
    commission, decisionRef:'d1',
  })).value
  const op1 = randomUUID()
  await agent.run({ project, season:1, part:11, kind:'compose', operation:op1, revision:0,
    delegation:{ handoffId:handoff.handoffId, handoffRevision:1 } }, () => {})
  const turn1 = env.journal.find(op1).turn
  const dep1 = turn1.dependencies.find(dep => dep.target.document === 'world')
  assert.ok(dep1, '后篇必须带 world 页依赖')
  assert.equal(dep1.revision.number, 1, 'rev1 取材时依赖钉 revision 1')
  assert.ok(JSON.stringify(modelCalls.at(-1).messages).includes(worldV1), 'rev1 取材必须用当时的世界观正文')

  const saved1 = await agent.accept({ project, season:1, part:11, operation:op1, text:turn1.body })
  assert.equal(saved1.ok, true, JSON.stringify(saved1))
  const bodyV1 = env.pageOf(ep11Target).text
  assert.equal(bodyV1, turn1.body, '第11集正文按 rev1 依据落库')
  const write1 = env.actions.filter(a => a.action === 'save' && a.target?.episode === 11).at(-1)
  assert.equal(write1.dependencies.find(dep => dep.target.document === 'world').revision.number, 1,
    '落库依赖钉 revision 1')

  // 2) The pinned source is revised: world page becomes revision 2 and the old card dies.
  const worldV2Page = await env.seed(worldTarget, worldV2)
  assert.equal(worldV2Page.revision.number, 2, '来源改版后为 revision 2')

  // 2a) The stale card may not go out: CARD_REVISION_STALE, and nothing reaches the model.
  const callsBeforeReject = modelCalls.length
  await assert.rejects(agent.run({ project, season:1, part:11, kind:'compose', operation:randomUUID(), revision:1,
    delegation:{ handoffId:handoff.handoffId, handoffRevision:1 } }, () => {}), /CARD_REVISION_STALE/)
  assert.equal(modelCalls.length, callsBeforeReject, '旧卡被拒时不得出站')

  // 2b) The stale card may not be adopted either: stale_inputs naming CARD_REVISION_STALE,
  // and the author's already written body must stay exactly as it was.
  const staleAccept = await agent.accept({ project, season:1, part:11, operation:op1, text:turn1.body })
  assert.equal(staleAccept.ok, false)
  assert.equal(staleAccept.value.code, 'stale_inputs')
  assert.match(staleAccept.value.message, /CARD_REVISION_STALE/)
  const ep11AfterReject = env.pageOf(ep11Target)
  assert.equal(ep11AfterReject.text, bodyV1, '被拒不得静默改写作者已写正文')
  assert.equal(ep11AfterReject.revision.number, 1, '被拒不得推进第11集版本')
  assert.equal(env.pageOf(worldTarget).text, worldV2, '被拒不得改写来源正文')

  // 3) Re-pin the same card at revision 2 through the formal missing-card approval.
  const missing = await store.requestMissingCard({
    project, season:1, handoffId:handoff.handoffId, handoffRevision:1,
    target:worldTarget, reason:'来源已改版，请按新 revision 重新钉卡',
  })
  assert.equal(missing.ok, true, JSON.stringify(missing))
  const approved = await store.decideMissingCard({
    project, season:1, requestId:missing.value.requestId, approverId:'chief',
  })
  assert.equal(approved.ok, true, JSON.stringify(approved))
  assert.equal(approved.value.grantedHandoffRevision, 2, '重钉后交接升版')
  assert.equal(approved.value.pinnedRef.revision.number, 2, '重钉必须钉住 revision 2')

  // 3a) Re-materialling: the later episode now depends on revision 2, not revision 1.
  const op2 = randomUUID()
  await agent.run({ project, season:1, part:11, kind:'compose', operation:op2, revision:1,
    delegation:{ handoffId:handoff.handoffId, handoffRevision:2 } }, () => {})
  const turn2 = env.journal.find(op2).turn
  const dep2 = turn2.dependencies.find(dep => dep.target.document === 'world')
  assert.ok(dep2, '重钉后后篇仍须带 world 页依赖')
  assert.equal(dep2.revision.number, 2, '重钉后依赖必须带 revision 2，不得沿用 revision 1')
  assert.equal(dep2.revision.number, env.pageOf(worldTarget).revision.number, '依赖必须指向当前来源修订')
  const out2 = JSON.stringify(modelCalls.at(-1).messages)
  assert.ok(out2.includes(worldV2), '重钉后重新取材必须用 revision 2 的来源正文')
  assert.ok(!out2.includes(worldV1), '重钉后不得再用 revision 1 的来源正文')
  const payload2 = JSON.parse(modelCalls.at(-1).messages[1].content.split('\n').slice(1).join('\n'))
  assert.equal(payload2.material[0].card.revision.number, 2, '重钉后的授权卡必须带 revision 2')

  // 3b) The write that lands carries revision 2 as well.
  const saved2 = await agent.accept({ project, season:1, part:11, operation:op2, text:turn2.body })
  assert.equal(saved2.ok, true, JSON.stringify(saved2))
  const write2 = env.actions.filter(a => a.action === 'save' && a.target?.episode === 11).at(-1)
  assert.equal(write2.dependencies.find(dep => dep.target.document === 'world').revision.number, 2,
    '落库依赖必须带 revision 2')
  assert.equal(env.pageOf(ep11Target).revision.number, 2, '第11集按新依据推进一版')
})

test('合法筹备、回忆、同名另案、未定位动机不误伤；prepareWriting 仅在有效 handoff 参数下走委派装配', async t => {
  const env = await makeEnv(t)
  const { project, store, agent } = env
  const doc = env.getDoc()
  const ep4Page = env.pageOf({ project, season:1, episode:4 })
  const note = await env.seed({ project, season:1, document:'inspiration' }, '同名另案道具档案：青玉印另案标记，未定位动机备注')
  const cards = [
    mapEntryCardRef(env.docEntry(epEntryId(doc))),
    { kind:'page', target:{ project, season:1, episode:4 }, revision:ep4Page.revision, name:'合法回忆' },
    { kind:'page', target:note.receipt.target, revision:note.revision, name:'同名另案与未定位动机' },
  ]
  const h = (await store.registerHandoff({
    project, season:1, role:'episode-writer', sessionId:'legal-w', supervisorId:'arc-b',
    episode:9, cardRefs:cards, commission:'写第9集，承接授权回忆与同名另案说明', decisionRef:'d1',
  })).value

  await agent.run({ project, season:1, part:9, kind:'compose', operation:randomUUID(), revision:0,
    delegation:{ handoffId:h.handoffId, handoffRevision:1 } }, () => {})
  const blob = JSON.stringify(env.modelCalls.at(-1).messages)
  assert.ok(blob.includes('另案记录'), '授权的合法回忆卡应进入出站')
  assert.ok(blob.includes('未定位动机备注'), '授权的未定位动机卡应进入出站')
  assert.ok(!blob.includes(S.ep12Secret), '未授权终点不得进入出站')
  assert.ok(!blob.includes(S.ep2Secret), '未授权近集/召回不得进入出站')

  // Default path (no delegation) still behaves exactly as production prepareWriting.
  const projectArg = { id:project, title:'合成听证剧', market:'CN' }
  const direct = await prepareWriting({
    key:{ project, season:1 }, project:projectArg, request:{ part:9, kind:'compose', prompt:'普通作者写作', revision:0 },
    read:async cmd => (await env.shelf(cmd)).value, history:[], memory:null,
  })
  assert.ok(direct.context.material.some(m => m.name === 'summary'))
  assert.ok(JSON.stringify(direct.messages).includes('大纲含 ' + S.ep12Secret), '默认作者路径仍按现行规则带 outline 页')
  assert.ok(JSON.stringify(direct.messages).includes(S.unrelatedPerson), '默认作者路径仍按现行规则带整页 world/characters')

  // Default session.run path without delegation stays intact and never touches the handoff ledger page.
  const handoffPageBefore = env.pageOf({ project, season:1, document:'handoff' })
  const handoffReadsBefore = env.actions.filter(a => a.action === 'read' && a.target?.document === 'handoff').length
  const ep9Rev = env.pageOf({ project, season:1, episode:9 }).revision.number
  const after = env.journal.page({ project, season:1 }, 9).at(-1)?.operation ?? null
  await agent.run({ project, season:1, part:9, kind:'compose', operation:randomUUID(),
    prompt:'普通作者写第9集', revision:ep9Rev, after }, () => {})
  const defaultOut = JSON.stringify(env.modelCalls.at(-1).messages)
  assert.ok(defaultOut.includes(S.unrelatedPerson) && defaultOut.includes(S.ep12Secret), '默认 agent.run compose 仍按现行规则装配整页材料')
  assert.equal(env.pageOf({ project, season:1, document:'handoff' }).revision.number, handoffPageBefore.revision.number, '默认作者路径不改写 handoff 状态页')
  assert.equal(env.actions.filter(a => a.action === 'read' && a.target?.document === 'handoff').length, handoffReadsBefore, '默认作者路径不读取 handoff 状态页')
})

test('边界：纯规则模块零 Shelf/session/journal 依赖，脱离存储直接校验报告与选卡计划', async () => {
  for (const name of ['handoff-rules.mjs', 'handoff-cards.mjs']) {
    const source = readFileSync(fileURLToPath(new URL('../../apps/desktop/agent/' + name, import.meta.url)), 'utf8')
    const specifiers = [...source.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map(m => m[1])
    for (const spec of specifiers) {
      assert.ok(!/(?:shelf|session|journal|handoff\.mjs)/i.test(spec), name + ' 不得导入存储/会话依赖: ' + spec)
    }
  }

  const visited = []
  const violations = []
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      const result = next(specifier, context)
      if (context.parentURL && /handoff-(?:rules|cards)\.mjs(?:\?|$)/.test(context.parentURL)) {
        visited.push(result.url)
        const moduleFile = result.url.startsWith('file:') ? basename(fileURLToPath(result.url)) : result.url
        if (/(?:shelf|session|journal)/i.test(moduleFile)) violations.push(context.parentURL + ' -> ' + result.url)
      }
      return result
    },
  })
  try {
    // Load fresh instances of the pure modules through the resolver hook.
    await import(new URL('../../apps/desktop/agent/handoff-rules.mjs?boundary=1', import.meta.url).href)
    await import(new URL('../../apps/desktop/agent/handoff-cards.mjs?boundary=1', import.meta.url).href)
  } finally {
    hooks.deregister()
  }
  assert.equal(violations.length, 0, '纯规则模块实际加载图不得触及 Shelf/session/journal: ' + violations.join(', '))
  assert.ok(visited.length >= 2, '须实际捕获纯规则模块的依赖解析')

  const state = { handoffs:[{ handoffId:'h', handoffRevision:1, decisionRef:'d1', chiefId:'chief', supervisorId:'arc-b' }], reports:[], requests:[] }
  const coordination = handoffRules.checkReportSubmission({
    state, handoff:state.handoffs[0],
    input:{ handoffRevision:1, decisionRef:'d1', happened:[], conflicts:['两篇章冲突'] },
  })
  assert.equal(coordination.ok, true)
  assert.equal(coordination.value.supervisorId, 'chief')
  assert.equal(handoffRules.renderVerifiedReportPrompt(state, 'missing').code, 'UNKNOWN_HANDOFF')

  const handoffId = randomUUID()
  const project = randomUUID()
  const doc = makeMap(project)
  const ep9 = doc.entries.find(e => e.layer === 'episode' && e.position?.episode === 9)
  const epCard = handoffCards.checkPinnedCard(handoffCards.mapEntryCardRef(ep9), project, {
    entry:ep9, mapPage:{ revision:{ number:1 } },
  })
  assert.equal(epCard.ok, true)
  const plan = handoffCards.delegatedPlanFromCards({
    cards:[epCard.value.card], handoff:{ handoffId, arcId:null }, season:1, part:9,
  })
  assert.equal(plan.episode.action, '第9集整理听证材料')
  assert.equal(plan.endpoint, null)
})

// ---------------------------------------------------------------------------
// #193 F1-F3: fact/claim boundary, current-revision report anchor, map card projection.
// ---------------------------------------------------------------------------

test('F1：人物主张与未解决冲突不投影为已发生结果，结构化来源字段与 conflicts 不丢，合法事实不误伤', async t => {
  const env = await makeEnv(t)
  const { project, store, agent } = env
  const body = '第9集正文：叶惊鸿把封存袋放到桌上，没有签字。'
  const saved = await env.seed({ project, season:1, episode:9 }, body)
  const op = saved.receipt.operation

  const h1 = (await store.registerHandoff({
    project, season:1, role:'episode-writer', sessionId:'w-f1', supervisorId:'arc-b', chiefId:'chief',
    episode:9, cardRefs:[], commission:'写第9集核验', decisionRef:'d1',
  })).value

  // Anonymous or unstructured claim objects cannot hide inside happened as formal facts.
  const badHappenedClaim = await store.submitReport({
    project, season:1, handoffId:h1.handoffId, handoffRevision:1, decisionRef:'d1',
    happened:[{ type:'character_claim', claim:'第六格是宁昭亲签的' }],
    text:body, target:{ project, season:1, episode:9 }, receiptOperation:op, textOrigin:'author_edit',
  })
  assert.equal(badHappenedClaim.ok, false, 'happened 里的人物主张对象不得直接当正式事实通过')
  const fullObjectInHappened = await store.submitReport({
    project, season:1, handoffId:h1.handoffId, handoffRevision:1, decisionRef:'d1',
    happened:[{ type:'character_claim', speaker:'来人', claim:'第六格是宁昭亲签的' }],
    text:body, target:{ project, season:1, episode:9 }, receiptOperation:op, textOrigin:'author_edit',
  })
  assert.equal(fullObjectInHappened.ok, false, 'happened 即使放完整 speaker+claim+type 对象也必须严格拒绝')
  assert.equal(fullObjectInHappened.code, 'INVALID_REPORT')
  const missingType = await store.submitReport({
    project, season:1, handoffId:h1.handoffId, handoffRevision:1, decisionRef:'d1',
    happened:['叶把袋子放到桌上'], claims:[{ speaker:'来人', claim:'第六格是宁昭亲签的' }],
    text:body, target:{ project, season:1, episode:9 }, receiptOperation:op, textOrigin:'author_edit',
  })
  assert.equal(missingType.ok, false, 'claims 缺 type 须拒绝')
  assert.equal(missingType.code, 'INVALID_CLAIM')
  const missingSpeaker = await store.submitReport({
    project, season:1, handoffId:h1.handoffId, handoffRevision:1, decisionRef:'d1',
    happened:['叶把袋子放到桌上'], claims:[{ claim:'第六格是宁昭亲签的' }],
    text:body, target:{ project, season:1, episode:9 }, receiptOperation:op, textOrigin:'author_edit',
  })
  assert.equal(missingSpeaker.ok, false, '人物主张缺说话人须拒绝')

  const mixed = await store.submitReport({
    project, season:1, handoffId:h1.handoffId, handoffRevision:1, decisionRef:'d1',
    happened:['叶惊鸿把封存袋放到桌上'],
    claims:[
      { type:'character_claim', speaker:'来人', claim:'第六格是宁昭亲签的，昨天刚补进系统', object:'第六格授权', time:'昨天', source:'门外转述' },
      { type:'character_claim', speaker:'灰夹克男人', claim:'宁昭另立授权，第六格，补件', object:'补件', time:'第9集当场', source:'申报标签' },
    ],
    conflicts:['补件编号与档案不符，待原件比对'],
    text:body, target:{ project, season:1, episode:9 }, receiptOperation:op, textOrigin:'author_edit',
  })
  assert.equal(mixed.ok, true, JSON.stringify(mixed))
  assert.equal(mixed.value.happened.includes('第六格是宁昭亲签的，昨天刚补进系统'), false)
  assert.equal(mixed.value.claims.length, 2)
  assert.ok(mixed.value.conflicts.includes('补件编号与档案不符，待原件比对'))
  assert.equal((await store.reviewReport({ project, season:1, reportId:mixed.value.reportId, reviewerId:'arc-b' })).ok, true)

  const h2 = (await store.registerHandoff({
    project, season:1, role:'episode-writer', sessionId:'w-f1-next', supervisorId:'arc-b', chiefId:'chief',
    episode:10, cardRefs:[], inputReportIds:[mixed.value.reportId], commission:'写第10集承接', decisionRef:'d1',
  })).value
  await agent.run({ project, season:1, part:10, kind:'compose', operation:randomUUID(), revision:0,
    delegation:{ handoffId:h2.handoffId, handoffRevision:1 } }, () => {})
  const out = modelCallsPayload(env)
  const reportCards = out.material.filter(m => m.card?.reportId === mixed.value.reportId)
  assert.equal(reportCards.length, 1)
  const card = reportCards[0]
  assert.notEqual(card.card.kind, 'formal-result', '带主张/未决冲突的回报卡不得标为 formal-result 已发生结果卡')
  assert.ok(card.text.includes('补件编号与档案不符，待原件比对'), 'conflicts 不得静默丢失')
  assert.ok(card.text.includes('来人') && card.text.includes('第六格是宁昭亲签的'), '主张与说话人须保留在卡内')
  assert.ok(card.claims.some(c => c.speaker === '来人' && c.object === '第六格授权' && c.time === '昨天'))
  assert.ok(card.claims.some(c => c.speaker === '灰夹克男人' && c.source === '申报标签'))
  const happenedSection = card.text.split('【').find(s => s.startsWith('已发生结果'))
  assert.ok(!happenedSection || !happenedSection.includes('宁昭亲签'), '人物主张不得出现在【已发生结果】段')

  // Clean formal fact report stays a formal-result card without claim/conflict noise.
  const clean = await store.submitReport({
    project, season:1, handoffId:h1.handoffId, handoffRevision:1, decisionRef:'d1',
    happened:['第9集叶惊鸿把封存袋放到桌上，未签字'],
    text:body, target:{ project, season:1, episode:9 }, receiptOperation:op, textOrigin:'author_edit',
  })
  assert.equal(clean.ok, true, JSON.stringify(clean))
  assert.equal((await store.reviewReport({ project, season:1, reportId:clean.value.reportId, reviewerId:'arc-b' })).ok, true)
  const pureCard = handoffCards.formalResultCard(clean.value)
  assert.equal(pureCard.kind, 'formal-result')
  assert.equal(pureCard.name, '已发生结果（上级已核验回报）')
  assert.equal(pureCard.text, '第9集叶惊鸿把封存袋放到桌上，未签字')
  const rendered = handoffRules.renderVerifiedReportPrompt(
    { handoffs:[{ handoffId:'h', handoffRevision:1, decisionRef:'d1' }], reports:[{ ...mixed.value, handoffId:'h', status:'verified' }] }, 'h')
  assert.ok(rendered.value.text.includes('未解决冲突') && rendered.value.text.includes('补件编号与档案不符'))
  const claimLine = rendered.value.text.split('\n').find(l => l.includes('第六格是宁昭亲签的'))
  assert.ok(claimLine && !claimLine.startsWith('【已发生结果】'), 'prompt 渲染不得把主张标成【已发生结果】')
})

function modelCallsPayload(env) {
  const content = env.modelCalls.at(-1).messages[1].content
  return JSON.parse(content.split('\n').slice(1).join('\n'))
}

test('F2：回报绑定当前正式稿 revision；源稿变版拒提交/拒出站/拒采用，源稿 revision 纳入保存依赖', async t => {
  const env = await makeEnv(t)
  const { project, store, agent, shelf } = env
  const srcTarget = { project, season:1, episode:181 }
  const bodyV1 = '第181集正式稿：叶在门外听见来人说六格公证章全在，未开门收材料。'
  const savedV1 = await env.seed(srcTarget, bodyV1)
  const opV1 = savedV1.receipt.operation
  const srcRev1 = savedV1.revision

  const hSrc = (await store.registerHandoff({
    project, season:1, role:'episode-writer', sessionId:'w181', supervisorId:'arc-b', chiefId:'chief',
    episode:181, cardRefs:[], commission:'写第181集', decisionRef:'d1',
  })).value
  const rep = await store.submitReport({
    project, season:1, handoffId:hSrc.handoffId, handoffRevision:1, decisionRef:'d1',
    happened:['叶未开门收材料'], text:bodyV1, target:srcTarget, receiptOperation:opV1, textOrigin:'author_edit',
  })
  assert.equal(rep.ok, true, JSON.stringify(rep))
  assert.equal(rep.value.savedRevision, srcRev1.number)
  const reportId = rep.value.reportId
  assert.equal((await store.reviewReport({ project, season:1, reportId, reviewerId:'arc-b' })).ok, true)

  const makeDownstream = async episode => (await store.registerHandoff({
    project, season:1, role:'episode-writer', sessionId:'w' + episode, supervisorId:'arc-b', chiefId:'chief',
    episode, cardRefs:[], inputReportIds:[reportId], commission:'承接上游结果写第' + episode + '集', decisionRef:'d1',
  })).value

  // Positive: current revision report passes and its source page revision is in dependencies.
  const h182 = await makeDownstream(182)
  const opDown = randomUUID()
  await agent.run({ project, season:1, part:182, kind:'compose', operation:opDown, revision:0,
    delegation:{ handoffId:h182.handoffId, handoffRevision:1 } }, () => {})
  const turnDown = env.journal.find(opDown).turn
  const sourceDep = turnDown.dependencies.find(d => d.target?.episode === 181 && d.target?.season === 1)
  assert.ok(sourceDep, '上游回报对应源稿页 revision 必须进入 turn.dependencies 保存锁')
  assert.equal(sourceDep.revision.number, srcRev1.number)

  // Source page advances to rev 2 (author edit elsewhere).
  const bodyV2 = '作者后改：第六格从未由宁昭亲签，前稿作废。'
  await env.seed(srcTarget, bodyV2)
  assert.equal(env.pageOf(srcTarget).revision.number, srcRev1.number + 1)

  // Already-drafted downstream candidate cannot be adopted after source revision changed.
  const staleAdopt = await agent.accept({ project, season:1, part:182, operation:opDown, text:turnDown.body })
  assert.equal(staleAdopt.ok, false, '源稿变版后，引用旧回报的下游候选不得继续保存成功')
  assert.equal(staleAdopt.value.code, 'stale_inputs')
  assert.ok(staleAdopt.value.message.includes('UPSTREAM_REPORT_STALE'), '错误归属须指向源稿版本过期而非模型问题: ' + JSON.stringify(staleAdopt.value))
  const adoptDecision = await store.verifyHandoffAdoption({ key:{ project, season:1 }, turn:turnDown })
  assert.equal(adoptDecision.ok, false)
  assert.equal(adoptDecision.code, 'stale_inputs')
  assert.equal(env.pageOf({ project, season:1, episode:182 }).status, 'empty')

  // Unrelated downstream handoff without inputReportIds is NOT affected by ep181 source change.
  const hUnrelated = (await store.registerHandoff({
    project, season:1, role:'episode-writer', sessionId:'w-unrelated', supervisorId:'arc-b', chiefId:'chief',
    episode:184, cardRefs:[], commission:'不引用181回报的独立筹备', decisionRef:'d1',
  })).value
  const opUnrelated = randomUUID()
  await agent.run({ project, season:1, part:184, kind:'compose', operation:opUnrelated, revision:0,
    delegation:{ handoffId:hUnrelated.handoffId, handoffRevision:1 } }, () => {})
  assert.equal((await agent.accept({ project, season:1, part:184, operation:opUnrelated })).ok, true)

  // New downstream resolution/outbound is rejected before any model call.
  const callsBefore = env.modelCalls.length
  await assert.rejects(agent.run({ project, season:1, part:182, kind:'compose', operation:randomUUID(), revision:0,
    delegation:{ handoffId:h182.handoffId, handoffRevision:1 } }, () => {}), /UPSTREAM_REPORT_STALE|UPSTREAM_RECEIPT_STALE|REPORT_SOURCE_REVISION_STALE/)
  assert.equal(env.modelCalls.length, callsBefore, '源稿已变版的旧回报不得出站调用模型')

  // Submitting a new report pinned to the old receipt while current read is rev 2 is rejected with explicit attribution.
  const staleSubmit = await store.submitReport({
    project, season:1, handoffId:hSrc.handoffId, handoffRevision:1, decisionRef:'d1',
    happened:['沿用旧版事实'], text:bodyV1, target:srcTarget, receiptOperation:opV1, textOrigin:'author_edit',
  })
  assert.equal(staleSubmit.ok, false)
  assert.match(staleSubmit.code, /REPORT_SOURCE_REVISION_STALE|STALE_REVISION|RECEIPT/)

  // Direct Shelf save with pinned old dependency is refused by dependency lock (check_inputs semantics).
  const depSave = await shelf({ action:'save', target:{ project, season:1, episode:183 }, operation:randomUUID(),
    base:env.pageOf({ project, season:1, episode:183 }).revision, text:'手测依赖锁',
    dependencies:[{ target:srcTarget, revision:srcRev1 }] })
  assert.equal(depSave.ok, false)
  assert.equal(depSave.value.code, 'stale_inputs')
})

test('#201 委派路补场次：两路写作输入都带知情变化与授权标注，钉了哪场就只出哪场', async t => {
  const env = await makeEnv(t)
  const { project, store, agent, modelCalls } = env
  const BEAT_A = {
    content:'当众开锁核验封条完好后当场重新落锁',
    audience:'观众看见封条完好',
    known:'简宁只知道封条有裂',
    choice:'简宁选择先落锁',
    knowledgeChange:'简宁：不知道封条有裂→知道封条有裂（当场开锁可见）\n简宁知道了',
    authSource:'作者决定（走演）第2项',
    authAction:'当众开锁核验封条完好后当场重新落锁',
  }
  const BEAT_B = {
    content:'门外铃响，妹妹只听铃',
    audience:'观众看见房东站在门外',
    known:'妹妹不知道房东就在门外',
    choice:'妹妹把火柴收进口袋',
  }
  const epId = epEntryId(env.getDoc())
  const beatA = addBeat(env.getDoc(), epId, BEAT_A)
  const beatB = addBeat(beatA.doc, epId, BEAT_B)
  await env.setDoc(beatB.doc)

  // 普通路：同一张图、同一场次
  env.setReply('普通路原稿')
  await agent.run({ project, season:1, part:9, kind:'compose', operation:randomUUID(), revision:0,
    prompt:'按集纲写第9集' }, () => {})
  const ordinary = modelCallsPayload(env)
  const ordinaryScene = ordinary.plan.scenes.find(scene => scene.content === BEAT_A.content)
  assert.ok(ordinaryScene, '普通路写作输入须带出该场次')
  assert.equal(ordinaryScene.knowledgeChange, BEAT_A.knowledgeChange)
  assert.equal(ordinaryScene.authSource, BEAT_A.authSource)
  assert.equal(ordinaryScene.authAction, BEAT_A.authAction)
  assert.deepEqual(ordinaryScene.knowledgeChangeIssues, [{ line:2, text:'简宁知道了', reason:'missing-separator' }],
    '普通路不合行须标错并带行号原文')
  assert.deepEqual(ordinaryScene.authorization, { provided:true, granted:true, source:BEAT_A.authSource,
    action:BEAT_A.authAction, reason:'granted' })
  const ordinaryText = modelCalls.at(-1).messages.map(message => message.content).join('\n')
  assert.ok(ordinaryText.includes('授权判定为 granted 才算获批的新尝试'),
    '普通路写作输入须看得见授权解读句')

  // 委派路：只钉这一场
  const h = (await store.registerHandoff({
    project, season:1, role:'episode-writer', sessionId:'writer-9', supervisorId:'arc-b-session', chiefId:'chief-editor',
    episode:9, cardRefs:[mapEntryCardRef(env.docEntry(epId)), mapEntryCardRef(env.docEntry(beatA.beat.id))],
    commission:COMMISSION_9, decisionRef:'d1',
  })).value
  env.setReply('委派路原稿')
  await agent.run({ project, season:1, part:9, kind:'compose', operation:randomUUID(), revision:0,
    delegation:{ handoffId:h.handoffId, handoffRevision:1 } }, () => {})
  const delegated = modelCallsPayload(env)
  const delegatedScene = delegated.plan.scenes.find(scene => scene.content === BEAT_A.content)
  assert.ok(delegatedScene, '委派路写作输入须带出钉住的场次')
  assert.deepEqual(delegatedScene, ordinaryScene, '两路同一场的场景对象须一致')
  assert.equal(delegated.plan.scenes.length, 1, '没钉的场次不得进 scenes')
  assert.deepEqual(delegatedScene.knowledgeChangeIssues, [{ line:2, text:'简宁知道了', reason:'missing-separator' }],
    '委派路不合行须标错并带行号原文')
  const whole = JSON.stringify(modelCalls.at(-1).messages)
  assert.equal(whole.includes(BEAT_B.content), false, '没钉的场次不得进委派材料')
  assert.ok(whole.includes('【知情变化】') && whole.includes('【授权来源】') && whole.includes('【获批动作】'),
    '场次卡须带新字段标签')

  // 公开行为：委派最终出站文本里看得见这解读句（同一处共享指引，两路一致）。
  const delegatedText = modelCalls.at(-1).messages.map(message => message.content).join('\n')
  assert.ok(delegatedText.includes('授权判定为 granted 才算获批的新尝试'),
    '委派最终写作输入须看得见授权解读句')
  assert.ok(delegatedText.includes('知情变化里标了行号的不合规行不当事实用'),
    '委派最终写作输入须看得见知情变化解读句')
  assert.ok(delegatedText.includes('未获批的重复动作不得当作已授权'),
    '委派最终写作输入须看得见未获批动作的处置口径')

  // 没钉场次时解读句照样在：委派按现状给规则，不靠改场次数据凑。
  const plainHandoff = (await store.registerHandoff({
    project, season:1, role:'episode-writer', sessionId:'writer-9b', supervisorId:'arc-b-session', chiefId:'chief-editor',
    episode:9, cardRefs:[mapEntryCardRef(env.docEntry(epId))],
    commission:COMMISSION_9, decisionRef:'d2',
  })).value
  env.setReply('未钉场次的委派原稿')
  await agent.run({ project, season:1, part:9, kind:'compose', operation:randomUUID(), revision:0,
    delegation:{ handoffId:plainHandoff.handoffId, handoffRevision:1 } }, () => {})
  const plainDelegated = modelCallsPayload(env)
  assert.deepEqual(plainDelegated.plan.scenes, [], '没钉场次就没有 scenes')
  const plainDelegatedText = modelCalls.at(-1).messages.map(message => message.content).join('\n')
  assert.ok(plainDelegatedText.includes('授权判定为 granted 才算获批的新尝试'),
    '没钉场次时委派仍须看得见授权解读句')
})

test('F3：地图条目卡出站保留 position/range/层级标签/entryId，正文用可读标签口径；缺元数据拒绝', async t => {
  const env = await makeEnv(t)
  const { project, store, agent } = env
  let doc = env.getDoc()
  doc = setEpisodePlan(doc, { season:1, episode:177, fields:{
    from:'前情177', action:'他集第177集计划动作', result:'他集结果', defer:'', constraint:'别提前揭谜',
  } })
  doc = setArc(doc, { id:ARC_B_ID, stageId:null, range:{ start:{ season:1, episode:7 }, end:{ season:2, episode:3 } },
    name:'跨季乙篇', fields:{ goal:'跨季目标' } })
  doc = addBeat(doc, epEntryId(doc), { content:'第9集核对封存袋', audience:'观众看见袋号', known:'叶不知道内层信', choice:'叶决定暂存',
    knowledgeChange:'叶：不知道袋里有内层信→知道袋里有内层信（当场拆袋）',
    authSource:'作者决定（走演）第2项', authAction:'第9集核对封存袋' }).doc
  await env.setDoc(doc)
  const ep177 = doc.entries.find(e => e.layer === 'episode' && e.position?.episode === 177)
  const arcB = env.docEntry(ARC_B_ID)
  const ep9 = env.docEntry(epEntryId(doc))
  const beat9 = doc.entries.find(e => e.layer === 'beat')

  const refs = [ep177, arcB, ep9, beat9].map(e => mapEntryCardRef(e))
  const h = (await store.registerHandoff({
    project, season:1, role:'episode-writer', sessionId:'w-map-meta', supervisorId:'arc-b', chiefId:'chief',
    episode:9, cardRefs:refs, commission:'参考他集与跨季篇章卡写第9集', decisionRef:'d1',
  })).value
  await agent.run({ project, season:1, part:9, kind:'compose', operation:randomUUID(), revision:0,
    delegation:{ handoffId:h.handoffId, handoffRevision:1 } }, () => {})
  const payload = modelCallsPayload(env)
  const mapRows = payload.material.filter(m => m.card?.kind === 'map-entry')
  assert.equal(mapRows.length, 4)
  for (const row of mapRows) {
    assert.equal(typeof row.text.startsWith, 'function')
    assert.equal(row.text.trim().startsWith('{'), false, '出站地图条目正文不得是裸 JSON: ' + row.text)
    assert.ok(!['episode','beat','arc','arc-card','stage'].includes(row.name), '地图卡出站 name 不得只是英文裸 kind: ' + row.name)
    assert.ok(row.card.entryId, '出站卡须保留 entry 标识')
  }
  const row177 = mapRows.find(r => r.card.entryId === ep177.id)
  assert.deepEqual(row177.position ?? row177.card.position, ep177.position)
  assert.equal((row177.text + JSON.stringify(row177)).includes('177'), true)
  assert.equal(row177.name.includes('第 1 季第 177 集'), true, '集纲卡名称须带完整季集位置')
  assert.equal(row177.name.includes('undefined'), false, '集纲卡名称不得丢失位置字段')
  assert.ok(row177.text.includes('【本集行动】') && row177.text.includes('他集第177集计划动作'), '集纲正文须带中文字段标签')
  const rowArc = mapRows.find(r => r.card.entryId === arcB.id)
  const arcRange = rowArc.range ?? rowArc.card.range
  assert.deepEqual(arcRange, arcB.range)
  assert.equal(rowArc.name.includes('第 1 季第 7 集') && rowArc.name.includes('第 2 季第 3 集'), true,
    '篇章卡名称须带完整季集区间')
  assert.equal(rowArc.name.includes('区间待定'), false, '篇章卡名称不得丢失区间字段')
  assert.ok(JSON.stringify(rowArc).includes('第 1 季第 7 集') && JSON.stringify(rowArc).includes('第 2 季第 3 集'),
    '跨季篇章卡须能辨认季/集区间: ' + JSON.stringify(rowArc))
  assert.ok(rowArc.text.includes('【篇章】') && rowArc.text.includes('跨季乙篇'))
  const rowBeat = mapRows.find(r => r.card.entryId === beat9.id)
  assert.deepEqual(rowBeat.position ?? rowBeat.card.position, beat9.position)
  assert.ok(rowBeat.text.includes('【动作与反应】'))
  assert.ok(rowBeat.text.includes('【知情变化】') && rowBeat.text.includes('【授权来源】') && rowBeat.text.includes('【获批动作】'),
    '场次卡须带知情变化与授权标注标签')

  // Missing required position/range metadata is explicitly rejected, never guessed.
  const badEpCard = { kind:'map-entry', entryId:'bad-ep', entryRevision:1, quoteHash:'a'.repeat(64),
    name:'episode', text:ep177.body, layer:'episode', entryKind:'episode', position:null, range:null }
  assert.equal(checkPinnedCard(mapEntryCardRef(ep177), project, {
    mapPage:{ revision:{ number:1 } }, entry:{ ...ep177, position:null },
  }).ok, false, '缺 position 的集纲条目钉卡即拒绝')
  await assert.rejects(prepareWriting({
    key:{ project, season:1 }, project:{ id:project, title:'合成听证剧', market:'CN' },
    request:{ part:9, kind:'compose', prompt:'x', revision:0 },
    read:async () => ({ revision:{ number:0 }, text:'' }), history:[], memory:null,
    handoff:{
      handoffId:randomUUID(), handoffRevision:1, commission:'c', cards:[badEpCard],
      dependencies:[], planReferences:[], plan:null,
    },
  }), /MAP_CARD_|位置|区间/)
  const badArcCard = { ...badEpCard, entryId:'bad-arc', layer:'arc', entryKind:'arc', text:arcB.body, range:null }
  await assert.rejects(prepareWriting({
    key:{ project, season:1 }, project:{ id:project, title:'合成听证剧', market:'CN' },
    request:{ part:9, kind:'compose', prompt:'x', revision:0 },
    read:async () => ({ revision:{ number:0 }, text:'' }), history:[], memory:null,
    handoff:{
      handoffId:randomUUID(), handoffRevision:1, commission:'c', cards:[badArcCard],
      dependencies:[], planReferences:[], plan:null,
    },
  }), /MAP_CARD_|位置|区间/)
})
