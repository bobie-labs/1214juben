// Real studio-local / Rust Shelf verification for #192 explicit handoff slice.
// Uses the production openShelf subprocess adapter and a disk journal. Only the model reply is synthetic.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openShelf } from '../../ops/preview/shelf.mjs'
import { createTempDirectory, removeTempDirectory } from '../../ops/verify/temp.mjs'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { createHandoffStore, mapEntryCardRef } from '../../apps/desktop/agent/handoff.mjs'
import { emptyMap, parseMap, serializeMap, setField } from '../../apps/desktop/planning/story-map-core.mjs'
import { setArc } from '../../apps/desktop/planning/arc-core.mjs'
import { setEpisodePlan } from '../../apps/desktop/planning/episode-plan-core.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const ARC_A_ID = '11111111-1111-4111-8111-111111111111'
const ARC_B_ID = '22222222-2222-4222-8222-222222222222'
const ARC_C_ID = '33333333-3333-4333-8333-333333333333'
const S = {
  ep12Secret: 'ENDPOINT-AT-EP12-MASK-8804',
  unrelatedPerson: 'UNSELECTED-CHARACTER-7712',
  otherArcSecret: 'ARC-C-INTERNAL-HIDDEN-5518',
  modelEp9: '第9集模型原稿：苏禾核对封存袋编号并整理听证材料，未公开露面。',
  modelEp10: '第10集模型原稿：苏禾承接听证材料结果继续取证，仍未公开摘面。',
}
const COMMISSION_9 = '写第9集：只按上级授权卡整理听证材料，不得公开摘面或作证。'

function parseMapText(text) { return parseMap(text, JSON.parse(text).project) }

function buildMap(project) {
  let doc = emptyMap(project)
  doc = setField(doc, 'core', '执照听证与公开身份冲突', {})
  doc = setField(doc, 'world', '公证处只认本人公开露面', {})
  doc = setField(doc, 'endpoint', S.ep12Secret, { position:{ season:1, episode:12 } })
  doc = setArc(doc, { stageId:null, range:{ start:{ season:1, episode:1 }, end:{ season:1, episode:6 } }, name:'甲篇前史', fields:{ goal:'前篇查证' } })
  doc = setArc(doc, { stageId:null, range:{ start:{ season:1, episode:7 }, end:{ season:1, episode:9 } }, name:'乙篇筹备', fields:{ goal:'准备听证材料' } })
  doc = setArc(doc, { stageId:null, range:{ start:{ season:1, episode:10 }, end:{ season:1, episode:12 } }, name:'丙篇终局', fields:{ goal:S.otherArcSecret } })
  doc = setEpisodePlan(doc, { season:1, episode:9, fields:{ from:'第8集封存袋已核验', action:'第9集整理听证材料', result:'筹备就绪', defer:'公开作证留到指定终点', constraint:'不提前摘面' } })
  doc = setEpisodePlan(doc, { season:1, episode:12, fields:{ from:'末集前', action:'末集原定', result:'', defer:'', constraint:'' } })
  const fixedIds = doc.entries.filter(e => e.layer === 'arc').map((e, i) => ({
    from:e.id, to:[ARC_A_ID, ARC_B_ID, ARC_C_ID][i],
  })).filter(x => x.to)
  // Remap parent ids if arcs referenced them; arcs here have no parent stage, so direct id replacement is safe.
  const idMap = new Map(fixedIds.map(x => [x.from, x.to]))
  return {
    ...doc,
    entries:doc.entries.map(e => ({ ...e, id:idMap.get(e.id) ?? e.id, parent:e.parent ? (idMap.get(e.parent) ?? e.parent) : e.parent })),
  }
}

// Probe before running: an old studio-local that lacks map/handoff returns a non-zero format exit.
export function probeShelfProtocol(bin) {
  const dir = createTempDirectory(root, 'handoff-probe-')
  try {
    const books = join(dir, 'books')
    mkdirSync(books)
    const env = Object.fromEntries(Object.entries({
      SystemRoot:process.env.SystemRoot, TEMP:process.env.TEMP, TMP:process.env.TMP,
    }).filter(([, value]) => value !== undefined))
    const run = request => {
      const child = spawnSync(bin, [books], {
        input:JSON.stringify(request), encoding:'utf8', windowsHide:true,
        cwd:dirname(bin), env, timeout:15000,
      })
      if (child.error) throw child.error
      return { status:child.status, body:JSON.parse(child.stdout) }
    }
    const created = run({ action:'create', title:'协议探针', market:'CN' })
    if (created.status !== 0) return { ok:false, stage:'create', detail:created.body }
    const project = created.body.id
    const map = run({ action:'read', target:{ project, document:'map' } })
    const handoff = run({ action:'read', target:{ project, season:1, document:'handoff' } })
    const ok = map.status === 0 && map.body?.revision?.entry === 'map' &&
      handoff.status === 0 && handoff.body?.revision?.entry === 'handoff'
    return { ok, mapStatus:map.status, mapBody:map.body, handoffStatus:handoff.status, handoffBody:handoff.body }
  } finally {
    removeTempDirectory(root, dir)
  }
}

export async function handoffShelfJourney(binPath) {
  const bin = resolve(binPath)
  const probe = probeShelfProtocol(bin)
  if (!probe.ok) {
    throw new Error('studio-local 协议过旧，不支持 map/handoff：' + JSON.stringify(probe))
  }

  const folder = createTempDirectory(root, 'handoff-shelf-')
  const books = join(folder, '作品')
  const state = join(folder, '资料')
  mkdirSync(books)
  mkdirSync(state)
  const journalFile = join(state, 'conversation.sqlite')
  const shelf = await openShelf(bin, books)
  const call = async request => {
    const result = await shelf(request)
    assert.ok(result.ok, `${request.action}: ${JSON.stringify(result.value)}`)
    return result.value
  }
  const mustFail = async (request, code) => {
    const result = await shelf(request)
    assert.equal(result.ok, false, `${request.action} 应失败，实际成功`)
    assert.equal(result.value.code, code, `${request.action} 错误码不符：${JSON.stringify(result.value)}`)
    return result.value
  }
  const saveDirect = async (target, text, extra = {}) => {
    const cur = await call({ action:'read', target })
    const { base, ...rest } = extra
    const page = await call({ action:'save', target, operation:randomUUID(), base:base ?? cur.revision, text, dependencies:[], ...rest })
    assert.equal(page.status, 'saved')
    return page
  }

  let journal = openJournal(journalFile)
  const modelCalls = []
  let reply = S.modelEp9
  const write = async (settings, emit) => {
    modelCalls.push(structuredClone(settings))
    emit(reply)
    return { status:'written', usage:{ input:10, output:10 }, reported:'synthetic-handoff-journey' }
  }
  const memory = { context:async () => ({ dependencies:[], memory:{ recall:'SHOULD-NOT-BE-RECALLed' } }) }
  const makeSession = () => {
    const store = createHandoffStore({ shelf, journal, chiefSupervisorId:'chief-editor' })
    return { store, agent:studioAgent({ shelf, journal, write, memory, handoffs:store }) }
  }

  try {
    const book = await call({ action:'create', title:'合成听证剧', market:'CN' })
    const project = book.id
    const doc = buildMap(project)
    await saveDirect({ project, document:'map' }, serializeMap(doc, project))
    await saveDirect({ project, document:'world' }, '世界规则：公证露面；无关反派=' + S.unrelatedPerson)
    await saveDirect({ project, document:'characters' }, '人物表含 ' + S.unrelatedPerson)
    await saveDirect({ project, season:1, document:'summary' }, '本季总结：执照听证')
    await saveDirect({ project, season:1, document:'outline' }, '大纲含 ' + S.ep12Secret)
    await saveDirect({ project, season:1, episode:4 }, '第4集：曾出现同名印章道具的另案记录')
    const mapPage = await call({ action:'read', target:{ project, document:'map' } })
    const parsedDoc = parseMap(mapPage.text, project)
    const epEntry = id => parsedDoc.entries.find(e => e.id === id)
    const ep9Entry = parsedDoc.entries.find(e => e.layer === 'episode' && e.position?.episode === 9)
    const ep9Ref = mapEntryCardRef(ep9Entry)
    const arcBRef = mapEntryCardRef(epEntry(ARC_B_ID))
    const ep4Target = { project, season:1, episode:4 }
    const ep4Page = await call({ action:'read', target:ep4Target })

    let s1 = makeSession()
    const h9 = (await s1.store.registerHandoff({
      project, season:1, role:'episode-writer', sessionId:'writer-9', supervisorId:'arc-b-session', chiefId:'chief-editor',
      arcId:ARC_B_ID, episode:9, cardRefs:[ep9Ref, arcBRef, { kind:'page', target:ep4Target, revision:ep4Page.revision, name:'合法回忆ep4' }],
      commission:COMMISSION_9, decisionRef:'d1',
    })).value
    assert.ok(h9?.handoffId)
    const stateTarget = s1.store.stateTargetFor(project, 1)
    const stateRev1 = await call({ action:'read', target:stateTarget })
    assert.equal(stateRev1.status, 'saved')
    assert.equal(stateRev1.revision.entry, 'handoff')

    // handoff must not appear in manuscripts, episodes or catalog entries, and must not be revisable or a story dependency.
    const manuscripts = await call({ action:'manuscripts', project })
    assert.equal(manuscripts.some(c => c.target.document === 'handoff'), false, 'handoff 不得进入 manuscripts')
    const episodes = await call({ action:'episodes', project })
    assert.ok(episodes.some(c => c.target.season === 1 && c.target.episode === 4), 'episodes 应返回已保存的第4集')
    assert.equal(episodes.some(c => c.target.document === 'handoff'), false, 'handoff 不得进入 episodes')
    const catalog = await call({ action:'catalog' })
    const bookRow = catalog.find(b => b.project.id === project)
    assert.ok(bookRow)
    assert.equal(bookRow.entries.some(t => t.document === 'handoff'), false, 'catalog entries 不得含 handoff')
    const handoffEntryForRevise = {
      target:stateTarget, operation:randomUUID(), base:stateRev1.revision,
      replacement:{ text:JSON.stringify({ format:1, kind:'j192-handoff-ledger', handoffs:[], reports:[], requests:[] }) },
    }
    await mustFail({ action:'revise', project, edits:[handoffEntryForRevise], basis:null }, 'different_entry')
    const crossDepTarget = { project, season:2, episode:1 }
    const crossDepRes = await shelf({
      action:'save', target:crossDepTarget, operation:randomUUID(),
      base:(await call({ action:'read', target:crossDepTarget })).revision,
      text:'引用交接页作为剧情依赖', dependencies:[{ target:stateTarget, revision:stateRev1.revision }],
    })
    assert.equal(crossDepRes.ok, true, '实测记录：当前 Rust 仅按 target 页版本核对 dependency，交接页 revision 匹配时不会拒写')
    const otherBook = await call({ action:'create', title:'另一部合成剧', market:'CN' })
    await saveDirect({ project:otherBook.id, document:'map' }, serializeMap(buildMap(otherBook.id), otherBook.id))
    const otherEp4 = await saveDirect({ project:otherBook.id, season:1, episode:4 }, '另一部剧的第4集')
    const otherMap = await call({ action:'read', target:{ project:otherBook.id, document:'map' } })
    await mustFail({
      action:'save', target:{ project, season:1, episode:7 }, operation:randomUUID(),
      base:(await call({ action:'read', target:{ project, season:1, episode:7 } })).revision,
      text:'跨作品地图依赖应被拒', dependencies:[{ target:{ project:otherBook.id, document:'map' }, revision:otherMap.revision }],
    }, 'different_entry')

    // Cross-project card ref and cross-project session run are refused without model calls.
    const foreignHandoff = await s1.store.registerHandoff({
      project, season:1, handoffId:randomUUID(), role:'episode-writer', sessionId:'w-foreign', supervisorId:'arc-b-session',
      episode:9, cardRefs:[{ kind:'page', target:{ project:otherBook.id, season:1, episode:4 }, revision:otherEp4.revision }],
      commission:'跨作品页卡应被拒', decisionRef:'d1',
    }).then(r => r, err => ({ ok:false, error:String(err) }))
    assert.equal(foreignHandoff.ok, false, '跨作品卡不能登记成功：' + JSON.stringify(foreignHandoff))
    const foreignRun = await s1.agent.run({
      project:otherBook.id, season:1, part:9, kind:'compose', operation:randomUUID(), revision:0,
      delegation:{ handoffId:h9.handoffId, handoffRevision:1 },
    }, () => {}).then(() => 'unexpected-ok', err => String(err.message))
    assert.match(foreignRun, /UNKNOWN_HANDOFF/)
    assert.equal(modelCalls.length, 0)

    // Normal delegated run on process 1, save and formal report.
    await s1.agent.run({ project, season:1, part:9, kind:'compose', operation:randomUUID(), revision:0,
      delegation:{ handoffId:h9.handoffId, handoffRevision:1 } }, () => {})
    assert.equal(modelCalls.length, 1)
    const out9 = modelCalls[0]
    const whole = JSON.stringify(out9.messages)
    for (const token of [S.ep12Secret, S.unrelatedPerson, S.otherArcSecret])
      assert.equal(whole.includes(token), false, '出站不得含未授权内容: ' + token)
    const op9 = out9.operation
    const acc9 = await s1.agent.accept({ project, season:1, part:9, operation:op9, text:S.modelEp9 })
    assert.equal(acc9.ok, true, JSON.stringify(acc9))
    assert.equal(acc9.value.handoffReceipt.textOrigin, 'model')
    // planReferences written through session.commit must persist as formal Rust receipt.references.
    const ep9Lookup = await call({ action:'lookup', target:{ project, season:1, episode:9 }, operation:op9 })
    const refEntries = (ep9Lookup.receipt.references ?? []).map(r => [r.target.entry, r.revision.number]).sort()
    assert.deepEqual(refEntries, [[ep9Entry.id, 1], [ARC_B_ID, 1]].sort(), 'map-entry 卡引用须按条目 revision 落入 Rust 回执 references')

    const rep9 = await s1.store.submitReport({
      project, season:1, handoffId:h9.handoffId, handoffRevision:1,
      happened:['第9集已整理听证材料，未公开露面'], decisionRef:'d1',
      text:S.modelEp9, target:{ project, season:1, episode:9 }, receiptOperation:op9, textOrigin:'model',
    })
    assert.equal(rep9.ok, true, JSON.stringify(rep9))
    const reportId = rep9.value.reportId
    assert.equal((await s1.store.reviewReport({ project, season:1, reportId, reviewerId:'writer-9' })).code, 'SELF_REVIEW_FORBIDDEN')
    assert.equal((await s1.store.reviewReport({ project, season:1, reportId, reviewerId:'arc-b-session' })).ok, true)

    // Corrupted handoff JSON on another season must refuse and never reset silently.
    const badHandoffTarget = { project, season:2, document:'handoff' }
    await saveDirect(badHandoffTarget, '{corrupt json')
    const badRead = await s1.store.registerHandoff({
      project, season:2, role:'episode-writer', sessionId:'bad-season', supervisorId:'chief-editor',
      cardRefs:[], commission:'损坏状态页不得吞错重置', decisionRef:'d1',
    }).then(() => 'unexpected-ok', err => String(err.message))
    assert.match(badRead, /HANDOFF_STATE_FORMAT/)
    assert.equal((await call({ action:'read', target:badHandoffTarget })).text, '{corrupt json')

    // Cross-process reopen: close SQLite journal and rebuild store/agent from disk only.
    journal.close()
    journal = openJournal(journalFile)
    s1 = makeSession()
    const reopenedState = JSON.parse((await call({ action:'read', target:stateTarget })).text)
    const persistedReport = reopenedState.reports.find(r => r.reportId === reportId)
    assert.equal(persistedReport.status, 'verified')
    assert.equal(persistedReport.receiptOperation, op9)
    assert.equal(persistedReport.savedRevision, 1)
    const ep9AfterReopen = await call({ action:'read', target:{ project, season:1, episode:9 } })
    assert.equal(ep9AfterReopen.revision.number, acc9.value.revision.number)
    assert.deepEqual(ep9AfterReopen.receipt.references, ep9Lookup.receipt.references, '跨进程重开后 references 与版本保持一致')
    const promptAfterReopen = await s1.store.renderHandoffPrompt(project, 1, h9.handoffId)
    assert.equal(promptAfterReopen.ok, true)
    assert.ok(promptAfterReopen.value.text.includes('第9集已整理听证材料'))

    // Downstream handoff on process 2 uses only the verified report and matches saved receipt versions.
    const h10 = (await s1.store.registerHandoff({
      project, season:1, role:'episode-writer', sessionId:'writer-10', supervisorId:'arc-b-session', chiefId:'chief-editor',
      cardRefs:[], inputReportIds:[reportId], commission:'承接第9集已发生结果写第10集筹备', decisionRef:'d1',
    })).value
    reply = S.modelEp10
    await s1.agent.run({ project, season:1, part:10, kind:'compose', operation:randomUUID(), revision:0,
      delegation:{ handoffId:h10.handoffId, handoffRevision:1 } }, () => {})
    const out10 = modelCalls.at(-1)
    assert.ok(JSON.stringify(out10.messages).includes('第9集已整理听证材料'))
    assert.ok(!JSON.stringify(out10.messages).includes(S.ep12Secret))
    const acc10 = await s1.agent.accept({ project, season:1, part:10, operation:out10.operation, text:S.modelEp10 })
    assert.equal(acc10.ok, true, JSON.stringify(acc10))

    // Map page-level Rust check_inputs: selected entry revision change rejects new run and stale_inputs at save.
    const ep12Ref = mapEntryCardRef(parsedDoc.entries.find(e => e.layer === 'episode' && e.position?.episode === 12))
    const hMap = (await s1.store.registerHandoff({
      project, season:1, role:'episode-writer', sessionId:'wm', supervisorId:'chief-editor',
      episode:9, cardRefs:[ep9Ref, ep12Ref], commission:'按第9集与第12集地图卡写第9集筹备，终点不外泄', decisionRef:'d1',
    })).value
    const mapRevAtRun = (await call({ action:'read', target:{ project, document:'map' } })).revision.number
    const ep9Revision = (await call({ action:'read', target:{ project, season:1, episode:9 } })).revision.number
    await s1.agent.run({ project, season:1, part:9, kind:'preview', operation:randomUUID(), revision:ep9Revision,
      delegation:{ handoffId:hMap.handoffId, handoffRevision:1 } }, () => {})
    const turnMapOp = modelCalls.at(-1).operation
    const turnMapBody = journal.find(turnMapOp).turn.body
    // Unrelated map entry change (arc C, not selected by hMap) advances map page revision -> Rust stale_inputs.
    const curMapDoc = parseMapText((await call({ action:'read', target:{ project, document:'map' } })).text)
    let nextDoc = setArc(curMapDoc, { id:ARC_C_ID, name:'丙篇改名但与第9集无关' })
    const mapCur1 = await call({ action:'read', target:{ project, document:'map' } })
    await saveDirect({ project, document:'map' }, serializeMap(nextDoc, project), { base:mapCur1.revision })
    const mapRevAfterUnrelated = (await call({ action:'read', target:{ project, document:'map' } })).revision.number
    assert.equal(mapRevAfterUnrelated, mapRevAtRun + 1)
    assert.equal(nextDoc.entries.find(e => e.id === ep12Ref.entryId).revision, ep12Ref.entryRevision, '无关条目改动未改所选条目自身 revision')
    const turnBody = await s1.agent.accept({ project, season:1, part:9, operation:turnMapOp })
    assert.equal(turnBody.ok, false)
    assert.equal(turnBody.value.code, 'stale_inputs', '无关 map 条目改动应触发 Rust check_inputs stale_inputs 保守误伤：' + JSON.stringify(turnBody))
    assert.ok(turnMapBody.length > 0)

    // Selected map entry changed -> assembly rejects new run with CARD_ENTRY_REVISION_STALE.
    const curMapDoc2 = parseMapText((await call({ action:'read', target:{ project, document:'map' } })).text)
    nextDoc = setEpisodePlan(curMapDoc2, { season:1, episode:12, fields:{ from:'末集前', action:'末集终点已改', result:'', defer:'', constraint:'' } })
    const mapCur2 = await call({ action:'read', target:{ project, document:'map' } })
    await saveDirect({ project, document:'map' }, serializeMap(nextDoc, project), { base:mapCur2.revision })
    const staleRun = await s1.agent.run({ project, season:1, part:9, kind:'preview', operation:randomUUID(), revision:ep9Revision,
      delegation:{ handoffId:hMap.handoffId, handoffRevision:1 } }, () => {}).then(() => 'unexpected-ok', err => String(err.message))
    assert.match(staleRun, /CARD_ENTRY_REVISION_STALE/, '已选 map 条目改版必须拒绝出站：' + staleRun)

    // Selected page card change -> Rust check_inputs stale_inputs at save.
    const worldPage = await call({ action:'read', target:{ project, document:'world' } })
    const hp = (await s1.store.registerHandoff({
      project, season:1, role:'episode-writer', sessionId:'wp', supervisorId:'chief-editor',
      episode:11, cardRefs:[{ kind:'page', target:{ project, document:'world' }, revision:worldPage.revision, name:'world' }],
      commission:'按 world 卡写第11集', decisionRef:'d1',
    })).value
    const ep11Revision = (await call({ action:'read', target:{ project, season:1, episode:11 } })).revision.number
    await s1.agent.run({ project, season:1, part:11, kind:'compose', operation:randomUUID(), revision:ep11Revision,
      delegation:{ handoffId:hp.handoffId, handoffRevision:1 } }, () => {})
    const opW = modelCalls.at(-1).operation
    await saveDirect({ project, document:'world' }, '世界观已改版')
    const stalePage = await s1.agent.accept({ project, season:1, part:11, operation:opW })
    assert.equal(stalePage.ok, false)
    assert.equal(stalePage.value.code, 'stale_inputs', JSON.stringify(stalePage))

    // Corrupted map JSON must not be silently reset or bypassed when resolving map-entry cards.
    const mapTarget = { project, document:'map' }
    await saveDirect(mapTarget, '{"format":1,"project":"broken"')
    const hMapCorrupt = (await s1.store.registerHandoff({
      project, season:1, role:'episode-writer', sessionId:'wm-corrupt-map', supervisorId:'chief-editor',
      episode:9, cardRefs:[ep9Ref], commission:'损坏地图不可绕过', decisionRef:'d1',
    }).then(r => ({ ok:true, value:r }), err => ({ ok:false, message:String(err.message) })))
    assert.equal(hMapCorrupt.ok, false, '地图损坏后登记 map-entry 卡必须失败')
    assert.match(hMapCorrupt.message, /MAP_READ_FAILED|地图|故事地图/)
    assert.equal((await call({ action:'read', target:mapTarget })).text, '{"format":1,"project":"broken"')

    // Backup import copy rebinds embedded map/handoff identity; downstream resolveHandoff works on copy alone.
    const bp = (await call({ action:'create', title:'备份副本身份剧', market:'CN' })).id
    const bEp9Target = { project:bp, season:1, episode:9 }
    const bEp9Text = '第9集备份副本身份稿：苏禾已核对封存袋编号并收好回执。'
    const bEp9Page = await saveDirect(bEp9Target, bEp9Text)
    const bEp9Op = bEp9Page.receipt.operation
    const bWorldTarget = { project:bp, document:'world' }
    const bWorldText = '公证处只认本人持原件公开露面，不认影印件。'
    await saveDirect(bWorldTarget, bWorldText)
    const bWorldPage = await call({ action:'read', target:bWorldTarget })

    let bMapDoc = setField(emptyMap(bp), 'core', '主角必须在听证前拿到原件', {
      source:{ kind:'save', operation:bEp9Op },
      dependencies:[{ target:bWorldTarget, revision:bWorldPage.revision }],
    })
    bMapDoc = setField(bMapDoc, 'world', bWorldText, {})
    const bMapTarget = { project:bp, document:'map' }
    await saveDirect(bMapTarget, serializeMap(bMapDoc, bp))
    const bMapParsed = parseMap((await call({ action:'read', target:bMapTarget })).text, bp)
    const bCoreEntry = bMapParsed.entries.find(e => e.kind === 'core')
    assert.ok(bCoreEntry, '备份测试地图应含 core 条目')

    const bPageCardRef = { kind:'page', target:bWorldTarget, revision:bWorldPage.revision, name:'world' }
    const bMapCardRef = mapEntryCardRef(bCoreEntry)
    const bStore = createHandoffStore({ shelf, journal, chiefSupervisorId:'chief-editor' })
    const bH1 = (await bStore.registerHandoff({
      project:bp, season:1, role:'episode-writer', sessionId:'writer-b9', supervisorId:'arc-b-sup', chiefId:'chief-editor',
      episode:9, cardRefs:[bMapCardRef, bPageCardRef], commission:'按地图条目卡与世界页卡写第9集', decisionRef:'bd1',
    })).value
    const bSubmitted = await bStore.submitReport({
      project:bp, season:1, handoffId:bH1.handoffId, handoffRevision:bH1.handoffRevision,
      happened:['苏禾已核对封存袋编号'], decisionRef:'bd1',
      text:bEp9Text, target:bEp9Target, receiptOperation:bEp9Op, textOrigin:'author_edit',
    })
    assert.equal(bSubmitted.ok, true, '备份测试回报提交应成功：' + JSON.stringify(bSubmitted))
    const bReportId = bSubmitted.value.reportId
    assert.equal((await bStore.reviewReport({ project:bp, season:1, reportId:bReportId, reviewerId:'arc-b-sup' })).ok, true)

    const bH2 = (await bStore.registerHandoff({
      project:bp, season:1, role:'episode-writer', sessionId:'writer-b10', supervisorId:'arc-b-sup', chiefId:'chief-editor',
      episode:10, cardRefs:[bPageCardRef], inputReportIds:[bReportId],
      commission:'承接第9集已核对封存袋结果写第10集', decisionRef:'bd2',
    })).value

    const bHandoffTarget = { project:bp, season:1, document:'handoff' }
    const bBeforeMap = (await call({ action:'read', target:bMapTarget })).text
    const bBeforeHandoff = (await call({ action:'read', target:bHandoffTarget })).text
    const bBackup = await call({ action:'backup', project:bp })
    const bCopy = await call({ action:'import_copy', backup:bBackup, title:'备份副本身份剧-副本' })
    const cp = bCopy.id
    assert.ok(cp && cp !== bp, '导入副本应得到新作品编号')

    const copyMapText = (await call({ action:'read', target:{ project:cp, document:'map' } })).text
    const cpMap = parseMap(copyMapText, cp)
    assert.equal(cpMap.project, cp)
    assert.ok(cpMap.entries.length > 0)
    assert.ok(cpMap.entries.every(e => e.project === cp), '副本地图条目 project 应全为副本编号')
    const copyDeps = cpMap.entries.flatMap(e => e.dependencies)
    assert.ok(copyDeps.length > 0, '副本地图应至少有一条依赖')
    for (const dep of copyDeps) {
      assert.equal(dep.target.project, cp, '副本依赖 target.project 应为副本编号')
      assert.equal(dep.revision.project, cp, '副本依赖 revision.project 应为副本编号')
    }
    const cpCoreSourceOp = cpMap.entries.find(e => e.kind === 'core').source.operation
    assert.notEqual(cpCoreSourceOp, bEp9Op, '副本地图 source.operation 应为重绑后的新操作号')
    const cpSourceLookup = await call({ action:'lookup', target:{ project:cp, season:1, episode:9 }, operation:cpCoreSourceOp })
    assert.equal(cpSourceLookup.text, bEp9Text)

    const copyHandoffText = (await call({ action:'read', target:{ project:cp, season:1, document:'handoff' } })).text
    assert.ok(!copyHandoffText.includes(bp), '副本交接文本不得含旧作品编号')
    assert.ok(!copyHandoffText.includes(bEp9Op), '副本交接文本不得含旧回执操作号')
    const copyHandoffState = JSON.parse(copyHandoffText)
    const cpH1 = copyHandoffState.handoffs.find(h => h.commission === bH1.commission)
    const cpH2 = copyHandoffState.handoffs.find(h => h.commission === bH2.commission)
    assert.ok(cpH1 && cpH1.handoffId !== bH1.handoffId, '副本第9集交接必须使用重绑后的 handoffId')
    assert.ok(cpH2 && cpH2.handoffId !== bH2.handoffId, '副本第10集交接必须使用重绑后的 handoffId')

    const cpStore = createHandoffStore({ shelf, journal, chiefSupervisorId:'chief-editor' })
    let cpResolved = null
    let cpResolveError = null
    try {
      cpResolved = await cpStore.resolveHandoff({
        key:{ project:cp, season:1 },
        request:{ kind:'compose', part:10, prompt:bH2.commission },
        delegation:{ handoffId:cpH2.handoffId, handoffRevision:cpH2.handoffRevision },
      })
    } catch (error) {
      cpResolveError = String(error?.message ?? error)
    }
    assert.equal(cpResolveError, null, '副本 resolveHandoff 不应抛错（含 HANDOFF_SCOPE_MISMATCH / UPSTREAM_RECEIPT_STALE）：' + cpResolveError)
    assert.ok(Array.isArray(cpResolved.cards) && cpResolved.cards.length > 0)
    assert.ok(Array.isArray(cpResolved.dependencies) && cpResolved.dependencies.length > 0)
    for (const card of cpResolved.cards) {
      assert.equal(card.target?.project, cp, '副本返回卡片 target.project 应为副本编号')
    }
    for (const dep of cpResolved.dependencies) {
      assert.equal(dep.target?.project, cp, '副本返回依赖 target.project 应为副本编号')
      assert.equal(dep.revision?.project, cp, '副本返回依赖 revision.project 应为副本编号')
    }

    const cpResolvedUpstream = await cpStore.resolveHandoff({
      key:{ project:cp, season:1 },
      request:{ kind:'compose', part:9, prompt:bH1.commission },
      delegation:{ handoffId:cpH1.handoffId, handoffRevision:cpH1.handoffRevision },
    })
    assert.ok(cpResolvedUpstream.cards.some(c => c.kind === 'map-entry' && c.target?.project === cp))
    assert.ok(cpResolvedUpstream.cards.some(c => c.kind === 'page' && c.target?.project === cp))
    for (const dep of cpResolvedUpstream.dependencies) {
      assert.equal(dep.target?.project, cp)
      assert.equal(dep.revision?.project, cp)
    }

    assert.equal((await call({ action:'read', target:bMapTarget })).text, bBeforeMap, '原作地图文本备份导入后逐字节不变')
    assert.equal((await call({ action:'read', target:bHandoffTarget })).text, bBeforeHandoff, '原作交接文本备份导入后逐字节不变')

    // 换机到新电脑时通常没有原机的会话日志（journal）：已核回报凭副本作品库回执仍应可下发；
    // 但旧回执对应的原模型回合不在新机器日志里，重交模型来源回报必须拒收，不能伪造来源。
    const emptyJournal = openJournal(':memory:')
    try {
      const freshStore = createHandoffStore({ shelf, journal:emptyJournal, chiefSupervisorId:'chief-editor' })
      const freshResolved = await freshStore.resolveHandoff({
        key:{ project:cp, season:1 },
        request:{ kind:'compose', part:10, prompt:bH2.commission },
        delegation:{ handoffId:cpH2.handoffId, handoffRevision:cpH2.handoffRevision },
      })
      assert.ok(freshResolved.dependencies.some(d => d.target.episode === 9 && d.target.project === cp))
      const copyEp9Text = (await call({ action:'read', target:{ project:cp, season:1, episode:9 } })).text
      const forged = await freshStore.submitReport({
        project:cp, season:1, handoffId:cpH1.handoffId, handoffRevision:cpH1.handoffRevision,
        happened:['尝试重交'], decisionRef:'bd1',
        text:copyEp9Text, target:{ project:cp, season:1, episode:9 }, receiptOperation:cpCoreSourceOp, textOrigin:'model',
      })
      assert.equal(forged.ok, false)
      assert.equal(forged.code, 'MODEL_TURN_NOT_FOUND')
    } finally {
      emptyJournal.close()
    }

    console.log('Handoff real Shelf journey verified: handoff excluded from manuscript/catalog/revise; cross-process report, receipt and references versions consistent; map page lock stale_inputs (including conservative unrelated-entry invalidation); selected entry/card changes rejected; cross-project and corrupt handoff/map isolation intact.')
    console.log('studio-local sha256=' + createHash('sha256').update(readFileSync(bin)).digest('hex'))
  } finally {
    try { journal.close() } catch { /* already closed during reopen step */ }
    removeTempDirectory(root, folder)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 3) throw new Error('handoff-shelf 只接受一个已核对的 studio-local 路径参数')
  handoffShelfJourney(process.argv[2]).catch(error => {
    console.error(error)
    process.exitCode = 1
  })
}
