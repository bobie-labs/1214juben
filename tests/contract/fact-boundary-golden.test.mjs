// FACT-01 到 FACT-12：事实与评审边界固定样本（对应 docs/执行分解/作者主链任务拆解-2026-12-24.md 任务三）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formalResultCard, mapEntryPresentation, hasMapEntryMetadata } from '../../apps/desktop/agent/handoff-cards.mjs'
import {
  reportFactSections,
  renderVerifiedReportPrompt,
  reviewReportTransition,
  selectCurrentVerifiedReports,
  checkUpstreamReportSource,
} from '../../apps/desktop/agent/handoff-rules.mjs'
import { checkFact, viewFact, searchLedger, knowledgeFor } from '../../apps/desktop/agent/memory/ledger.mjs'
import { compareReview } from '../../apps/desktop/agent/review.mjs'

const baseReport = overrides => ({
  reportId:'r1',
  handoffId:'h1',
  handoffRevision:1,
  decisionRef:'d1',
  taskSessionId:'worker-1',
  supervisorId:'chief-1',
  status:'verified',
  textOrigin:'model',
  target:{ project:'11111111-1111-4111-8111-111111111111', season:1, episode:3 },
  happened:['林夏把票放进窗缝。'],
  claims:[],
  conflicts:[],
  ...overrides,
})

const basePage = () => ({
  project:'11111111-1111-4111-8111-111111111111',
  season:1,
  episode:3,
  revision:2,
  body:'林夏说：“父亲提前离岗了。”',
  note:{ facts:[] },
})

const claimEntry = () => ({ about:'父亲', knowledge:'提前离岗', quote:'父亲提前离岗了', kind:'character_claim' })

test('FACT-01 纯已发生结果', () => {
  const card = formalResultCard(baseReport())
  assert.equal(card.kind, 'formal-result')
  assert.deepEqual(card.happened, ['林夏把票放进窗缝。'])
  assert.deepEqual(card.claims, [])
  assert.deepEqual(card.conflicts, [])
})

test('FACT-02 只有人物主张', () => {
  const r = baseReport({
    happened:[],
    claims:[{ type:'character_claim', speaker:'林夏', claim:'父亲提前离岗了', object:'离岗单' }],
  })
  assert.equal(reportFactSections(r).formalOnly, false)
  const card = formalResultCard(r)
  assert.equal(card.kind, 'unverified-report')
  assert.ok(card.text.includes('人物主张/待核'), card.text)
  assert.ok(card.text.includes('林夏'), card.text)
  assert.notEqual(card.kind, 'formal-result')
  assert.ok(!card.text.includes('formal-result'), card.text)
  assert.ok(!JSON.stringify(card).includes('formal-result'))
})

test('FACT-03 只有待核证据', () => {
  const r = baseReport({
    claims:[{ type:'pending_evidence', speaker:'经办员', claim:'编号对不上', object:'签名单' }],
    happened:[],
  })
  const card = formalResultCard(r)
  assert.equal(card.kind, 'unverified-report')
  assert.equal(card.claims[0].type, 'pending_evidence')
})

test('FACT-04 有结果但同时有未解决冲突', () => {
  const r = baseReport({
    happened:['林夏把票放进窗缝。'],
    conflicts:['甲说票在窗缝，乙说票已交给姐姐'],
  })
  const card = formalResultCard(r)
  assert.equal(card.kind, 'unverified-report')
  assert.deepEqual(card.conflicts, ['甲说票在窗缝，乙说票已交给姐姐'])
  assert.ok(card.text.includes('待核，未确认为正式事实'), card.text)
  assert.ok(card.text.includes('未解决冲突'), card.text)
})

test('FACT-05 结果和人物主张混在一起', () => {
  const r = baseReport({
    happened:['林夏把票放进窗缝。'],
    claims:[{ type:'character_claim', speaker:'林夏', claim:'父亲提前离岗了' }],
  })
  const card = formalResultCard(r)
  assert.equal(card.kind, 'unverified-report')
  assert.ok(card.text.includes('结果申报（待核，未确认为正式事实）'), card.text)
  assert.ok(card.text.includes('人物主张/待核'), card.text)
})

test('FACT-06 跨篇协调上报不能当已发生结果', () => {
  const r = baseReport({
    kind:'coordination',
    scope:'cross_arc',
    happened:['东区已封桥'],
    conflicts:['西区说桥未封'],
  })
  assert.equal(formalResultCard(r).kind, 'coordination')
  const state = {
    handoffs:[{ handoffId:'h1', handoffRevision:1, decisionRef:'d1' }],
    reports:[r],
  }
  const out = renderVerifiedReportPrompt(state, 'h1')
  assert.equal(out.ok, true)
  assert.ok(out.value.text.startsWith('【跨篇协调上报（非已发生结果）】'), out.value.text)
  assert.ok(out.value.text.includes('西区说桥未封'), out.value.text)
  assert.ok(!out.value.text.includes('【已发生结果】'), out.value.text)
})

test('FACT-07 回报复核权限与旧版本作废', () => {
  const report = baseReport({ status:'pending' })
  const state = {
    handoffs:[{ handoffId:'h1', handoffRevision:1, decisionRef:'d1', supervisorId:'chief-1' }],
    reports:[report],
  }
  const selfReview = reviewReportTransition(state, { reportId:'r1', reviewerId:'worker-1' })
  assert.equal(selfReview.result.code, 'SELF_REVIEW_FORBIDDEN')

  const wrongReviewer = reviewReportTransition(state, { reportId:'r1', reviewerId:'other' })
  assert.equal(wrongReviewer.result.code, 'WRONG_REVIEWER')

  const verified = reviewReportTransition(state, { reportId:'r1', reviewerId:'chief-1' })
  assert.equal(verified.result.ok, true)
  assert.equal(verified.result.value.status, 'verified')
  assert.equal(verified.result.value.reviewedBy, 'chief-1')

  const staleState = { ...state, reports:[{ ...report, handoffRevision:0 }] }
  const stale = reviewReportTransition(staleState, { reportId:'r1', reviewerId:'chief-1' })
  assert.equal(stale.result.code, 'STALE_HANDOFF')

  const upstream = checkUpstreamReportSource(
    { handoffs:[{ handoffId:'h1', handoffRevision:2, decisionRef:'d2' }] },
    baseReport(),
  )
  assert.equal(upstream.code, 'STALE_UPSTREAM_REPORT')
})

test('FACT-08 版本有效的已核回报才进入下游选择', () => {
  const state = {
    handoffs:[{ handoffId:'h1', handoffRevision:1, decisionRef:'d1', supervisorId:'chief-1' }],
    reports:[
      baseReport({ reportId:'cur', status:'verified' }),
      baseReport({ reportId:'oldRev', handoffRevision:0, status:'verified' }),
      baseReport({ reportId:'oldDec', decisionRef:'d0', status:'verified' }),
      baseReport({ reportId:'pend', status:'pending' }),
    ],
  }
  assert.deepEqual(selectCurrentVerifiedReports(state, 'h1').value.map(r => r.reportId), ['cur'])
})

test('FACT-09 事实账本不能把主张冒充已确认事实', () => {
  const page = basePage()
  assert.throws(() => checkFact(claimEntry(), page), RangeError)

  const claimFact = checkFact({ ...claimEntry(), speaker:'林夏' }, page)
  const claimView = viewFact(claimFact, page)
  assert.equal(claimView.kind, 'character_claim')
  assert.equal(claimView.status, 'unconfirmed')
  assert.equal(claimView.speaker, '林夏')

  const factFact = checkFact({ about:'父亲', knowledge:'提前离岗', quote:'父亲提前离岗了', kind:'fact' }, page)
  const factView = viewFact(factFact, page)
  assert.equal(factView.status, 'confirmed')
})

test('FACT-10 账本检索保留类别与人物知情边界', () => {
  const page = basePage()
  const claimFact = checkFact({ ...claimEntry(), speaker:'林夏' }, page)
  const factFact = checkFact({ about:'父亲', knowledge:'提前离岗', quote:'父亲提前离岗了', kind:'fact' }, page)
  const pages = [{ ...page, note:{ facts:[claimFact, factFact] } }]

  const found = searchLedger(pages, { query:'父亲' })
  assert.equal(found.length, 2)
  assert.deepEqual(
    found.map(row => `${row.kind}:${row.status}`).sort(),
    ['character_claim:unconfirmed', 'fact:confirmed'],
  )

  const fact = { ...factFact, knows:[{ who:'姐姐', state:'misbelieves' }] }
  const knowledge = knowledgeFor(fact, '姐姐')
  assert.equal(knowledge.state, 'misbelieves')
  assert.equal(knowledge.explicit, true)
})

test('FACT-11 审稿能区分“约定存在”与“动作相反”并拒绝自证', () => {
  const agreement = '导演和她约好，听到铃响就拉红绳。'
  const action = '铃声已经响过，阿禾攥着红绳没拉。'
  const scene = { current:action, season:1, part:2, material:[{ name:'summary', text:agreement }] }
  const item = { 类型:'动作与约定相反', 约定:agreement, 原句:action, 说明:'铃响未拉，与约定相反', proof:'1-1' }

  const reviewed = compareReview(JSON.stringify({ 对照:[item], edits:[] }), scene)
  assert.equal(reviewed.findings[0].type, '动作与约定相反')
  assert.equal(reviewed.findings[0].source, agreement)
  assert.equal(reviewed.findings[0].quote, action)

  assert.throws(
    () => compareReview(JSON.stringify({ 对照:[{ ...item, proof:'0-1' }], edits:[] }), scene),
    RangeError,
  )
  const withoutProof = { 类型:item.类型, 约定:item.约定, 原句:item.原句, 说明:item.说明 }
  assert.throws(
    () => compareReview(JSON.stringify({ 对照:[withoutProof], edits:[] }), scene),
    RangeError,
  )
  assert.throws(
    () => compareReview(JSON.stringify({ 对照:[{ ...item, 原句:'她拉了红绳。' }], edits:[] }), scene),
    RangeError,
  )
})

test('FACT-12 地图卡范围标签不再出现 undefined 或 区间待定', () => {
  const episode = mapEntryPresentation({
    layer:'episode',
    kind:'episode',
    position:{ season:1, episode:177 },
    body:'本集行动：核对封存袋。\n可观察结果：发现袋底夹层。',
  })
  assert.ok(episode.label.includes('第 1 季第 177 集'), episode.label)
  assert.ok(!episode.label.includes('undefined'), episode.label)

  const arc = mapEntryPresentation({
    layer:'arc',
    kind:'arc',
    range:{ start:{ season:1, episode:7 }, end:{ season:2, episode:3 } },
    body:'测试篇章正文',
  })
  assert.ok(arc.label.includes('第 1 季第 7 集'), arc.label)
  assert.ok(arc.label.includes('第 2 季第 3 集'), arc.label)
  assert.ok(!arc.label.includes('区间待定'), arc.label)
  assert.ok(!arc.label.includes('undefined'), arc.label)

  assert.equal(
    hasMapEntryMetadata({ kind:'map-entry', entryId:'e1', layer:'episode', entryKind:'episode' }),
    false,
  )
})
