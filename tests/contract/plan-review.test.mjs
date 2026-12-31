import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { compareReview, inspectScene, planText, reviewPlanSummary } from '../../apps/desktop/agent/review.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { emptyMap, serializeMap } from '../../apps/desktop/planning/story-map-core.mjs'
import { setEpisodePlan } from '../../apps/desktop/planning/episode-plan-core.mjs'

const plan = {
  status:'planned', season:1, episode:6,
  episode:{ from:'第5集欠条还在房东手里。', action:'第6集烧毁欠条。', result:'欠条烧成灰。',
    defer:'妹妹暂时不告诉姐姐。', constraint:'第7集房东来讨债。' },
  scenes:[{ order:1, content:'妹妹把欠条举到火盆上方，实际点燃。' }],
}
const issue = {
  type:'未兑现', plan:'第6集烧毁欠条。', quote:'她把火柴举到欠条上方，又停住了。',
  reason:'正文只举火柴并停住，尚未出现烧毁结果。',
}
const current = '她把火柴举到欠条上方，又停住了。'
const context = { current, season:1, part:6, material:[], plan }

test('#149 对照计划与原稿：计划单独成页只读，差异核实计划原句与原稿定位', async () => {
  assert.equal(planText(context.plan).includes('本集行动：第6集烧毁欠条。'), true)
  const result = await inspectScene(async (input, send) => {
    const { 本集及参考原文:pages } = JSON.parse(input.messages[1].content)
    const planPage = pages.find(page => page.part === '本集计划')
    assert.ok(planPage)
    assert.match(planPage.text, /第6集烧毁欠条/)
    assert.match(input.messages[0].content, /未兑现/)
    const seen = []
    send(JSON.stringify({ 对照:[{ 类型:'未兑现', 计划:'第6集烧毁欠条。', 原句:'她把火柴举到欠条上方，又停住了。', 说明:issue.reason }], edits:[] }))
    return { status:'written', usage:{ input:30, output:20 } }
  }, {}, context, '对照计划看看', () => {})
  assert.deepEqual(result.findings, [{
    type:'未兑现', plan:'第6集烧毁欠条。', quote:'她把火柴举到欠条上方，又停住了。',
    reason:issue.reason, at:0, line:1,
  }])
  assert.deepEqual(result.reviewPlan, {
    status:'planned', from:'第5集欠条还在房东手里。', action:'第6集烧毁欠条。', result:'欠条烧成灰。',
    defer:'妹妹暂时不告诉姐姐。', constraint:'第7集房东来讨债。', scenes:1,
  })
  assert.equal(result.edits.length, 0)
})

test('#149 明确留白或已改为延期后，计划页显示新意图；旧计划原句不再算数', async () => {
  const blank = { status:'blank', season:1, episode:6 }
  assert.match(planText(blank), /明确留白/)
  assert.deepEqual(reviewPlanSummary(blank), { status:'blank' })
  const reply = async (input, send) => {
    const { 本集及参考原文:pages } = JSON.parse(input.messages[1].content)
    assert.match(pages.find(page => page.part === '本集计划').text, /明确留白/)
    send(JSON.stringify({ 对照:[{
      类型:'刻意延期', 计划:'明确留白', 原句:'她把火柴举到欠条上方，又停住了。', 说明:'作者已改成本集明确留白。',
    }] }))
    return { status:'written' }
  }
  const result = await inspectScene(reply, {}, { ...context, plan:blank }, '再看看', () => {})
  assert.equal(result.findings[0].type, '刻意延期')
  assert.equal(result.reviewPlan.status, 'blank')
  assert.throws(() => compareReview(JSON.stringify({ 对照:[issue] }), { ...context, plan:blank }))
})

test('#149 原句不在本集、计划原句不在计划页都会被拒绝；修改依据后要重新核对', () => {
  assert.throws(() => compareReview(JSON.stringify({ 对照:[{ ...issue, quote:'正文没有这句。' }] }), context))
  assert.throws(() => compareReview(JSON.stringify({ 对照:[{ ...issue, plan:'第6集改去码头。' }] }), context))
  assert.throws(() => compareReview(JSON.stringify({ 对照:[{ ...issue, 类型:'随意类型' }] }), context))
  assert.throws(() => compareReview(JSON.stringify({ 对照:[{ ...issue, 说明:'' }] }), context))
  assert.throws(() => compareReview(JSON.stringify({ 对照:[issue] }), { ...context, plan:null }))
})

test('#149 妹妹只听铃却知真相：知情依据不足必须给计划之外的原文，观众范围不能作证', async () => {
  const scene = {
    current:'妹妹听清门外只有铃响，却点头说她已经知道欠条是假的。',
    season:1, part:6,
    material:[
      { name:'characters', text:'妹妹的设定：隔着门只听得到铃声，听不清屋里说话。' },
      { name:'audience', text:'观众看见：母亲昨晚把欠条是假的告诉了妹妹。' },
    ],
    memory:{ sources:[{ season:1, episode:7, text:'母亲推门进来，把欠条是假的事告诉了妹妹。' }] },
    plan:blankPlan(),
  }
  async function ask(make, proofCheck) {
    return inspectScene(async (input, send) => {
      const { 本集及参考原文:pages } = JSON.parse(input.messages[1].content)
      const proofPage = make(pages)
      if (proofCheck) proofCheck(pages, proofPage)
      send(JSON.stringify({ 对照:[{
        类型:'知情依据不足', 计划:'明确留白', 原句:'却点头说她已经知道欠条是假的',
        说明:'查稿时点本集妹妹只听见铃声，尚无被告知的原文。', ...proofPage,
      }] }))
      return { status:'written' }
    }, {}, scene, '她怎么知道真相？', () => {})
  }
  const rejected = await ask(pages => {
    const planIndex = pages.findIndex(page => page.part === '本集计划')
    return { proof:`${planIndex}-1` }
  })
  assert.equal(rejected.status, 'unverified', '不能用计划页给人物补知情依据')
  assert.equal(rejected.findings, undefined)
  const found = await ask(pages => {
    const index = pages.findIndex(page => page.part === 'characters')
    assert.ok(index >= 0)
    return { proof:`${index}-1` }
  })
  assert.equal(found.findings[0].type, '知情依据不足')
  assert.equal(found.findings[0].part, 'characters')
  assert.match(found.findings[0].source, /只听得到铃声/)
  const later = await ask(pages => {
    const index = pages.findIndex(page => page.part === 7)
    assert.ok(index >= 0)
    return { proof:`${index}-1` }
  })
  assert.equal(later.findings[0].season, 1)
  assert.equal(later.findings[0].part, 7)
  assert.match(later.findings[0].source, /母亲推门进来/)
})

function blankPlan() {
  return { status:'blank', season:1, episode:6 }
}

function shelfFor(t, project, currentText, mapText, summaryText = '妹妹替姐姐藏起欠条。') {
  const pages = new Map([
    ['summary', { status:'saved', revision:{ number:1 }, text:summaryText }],
  ])
  const saves = []
  let episode = { status:'saved', revision:{ number:2 }, text:currentText,
    receipt:{ operation:'old-op', target:{ project, season:1, episode:6 } } }
  const read = async ({ action, target, base, text, operation, dependencies }) => {
    if (action === 'list') return { ok:true, value:[{ id:project, title:'欠条', market:'CN' }] }
    if (action === 'history') return { ok:true, value:[] }
    if (action === 'read') {
      if (target.episode === 6) return { ok:true, value:episode }
      if (target.episode !== undefined) return { ok:true, value:{ status:'empty', revision:{ number:0 }, text:'', receipt:null } }
      if (target.document === 'map') return { ok:true, value:{ status:'saved', revision:{ number:1 }, text:mapText() } }
      if (target.document === 'summary') return { ok:true, value:pages.get('summary') }
      return { ok:true, value:{ status:'empty', revision:{ number:0 }, text:'', receipt:null } }
    }
    if (action === 'save') {
      saves.push({ target, base, text, operation, dependencies })
      episode = { status:'saved', revision:{ number:base.number + 1 }, text,
        receipt:{ operation, target, base:base.number } }
      return { ok:true, value:episode }
    }
    throw new Error('unexpected shelf action ' + action)
  }
  return { read, saves }
}

function mapTextWithPlan(project, status) {
  let doc = emptyMap(project)
  doc = setEpisodePlan(doc, {
    season:1, episode:6,
    ...(status === 'blank' ? { blank:true } : { fields:{
      from:'第5集欠条还在房东手里。', action:'第6集烧毁欠条。', result:'欠条烧成灰。',
      defer:'妹妹暂时不告诉姐姐。', constraint:'第7集房东来讨债。',
    } }),
  })
  return serializeMap(doc, project)
}

test('#149 独立查稿：计划记入请求与意见，保留原稿和计划不改；后改计划回看旧意见，改写仍须主动采用', async t => {
  const project = randomUUID()
  let mode = 'planned'
  const shelf = shelfFor(t, project, current, () => mapTextWithPlan(project, mode))
  const journal = openJournal(':memory:')
  t.after(journal.close)
  const calls = []
  const write = async (input, send) => {
    calls.push(input)
    const { 本集及参考原文:pages } = JSON.parse(input.messages[1].content)
    const planPage = pages.find(page => page.part === '本集计划')
    if (mode === 'planned') {
      assert.match(planPage.text, /第6集烧毁欠条/)
      send(JSON.stringify({
        对照:[{ 类型:'未兑现', 计划:'第6集烧毁欠条。', 原句:'她把火柴举到欠条上方，又停住了。', 说明:issue.reason }],
        edits:[{ change:'0-1', proof:`${pages.findIndex(page => page.part === '本集计划')}-1`, reason:'把停住改成实际烧毁结果。', after:'她点燃欠条，欠条烧成灰。' }],
      }))
    } else {
      assert.match(planPage.text, /明确留白/)
      send(JSON.stringify({ 对照:[{
        类型:'刻意延期', 计划:'明确留白', 原句:'她点燃欠条，欠条烧成灰。', 说明:'这一集作者明确留白，不再追烧毁结果。',
      }] }))
    }
    return { status:'written', usage:{ input:40, output:25 }, reported:'judge' }
  }
  const agent = studioAgent({ journal, shelf:shelf.read, write })
  const key = { project, season:1, part:6, revision:2 }
  let after = null
  const ask = async (prompt, operation = randomUUID()) => {
    const query = { ...key, kind:'review', reviewRoute:'backup', operation, prompt, after }
    await agent.run(query, () => {})
    after = operation
    return agent.room(key).turns.find(turn => turn.operation === operation)
  }
  const first = await ask('对照本集计划看看这版稿。')
  assert.equal(calls.length, 1)
  assert.equal(first.kind, 'review')
  assert.equal(first.state, 'written')
  assert.equal(first.meta.reviewPlan.status, 'planned')
  assert.equal(first.meta.reviewPlan.action, '第6集烧毁欠条。')
  assert.equal(first.meta.findings[0].type, '未兑现')
  assert.equal(first.meta.findings[0].line, 1)
  assert.equal(first.meta.usage.input, 40)
  assert.match(first.body, /烧成灰/)
  assert.equal(shelf.saves.length, 0, '查稿只留候选，不自动改正文')
  assert.match((await shelf.read({ action:'read', target:{ project, document:'map' } })).value.text, /烧毁欠条/)

  const accepted = await agent.accept({ ...key, operation:first.operation, text:first.body, kind:'review' })
  assert.equal(accepted.ok, true)
  assert.equal(shelf.saves.length, 1)
  assert.match(shelf.saves[0].text, /烧成灰/)
  assert.equal(shelf.saves[0].base.number, 2)
  key.revision = 3

  mode = 'blank'
  const second = await ask('这一集先留白，再对照看看。')
  assert.equal(second.meta.reviewPlan.status, 'blank')
  assert.equal(second.meta.findings[0].type, '刻意延期')
  assert.equal(second.meta.usage.input, 40)
  assert.equal(shelf.saves.length, 1, '新查稿没有自动改稿或改计划')

  const writesBefore = calls.length
  const turns = agent.room(key).turns
  assert.equal(turns.length, 2)
  const old = turns.find(turn => turn.operation === first.operation)
  assert.equal(old.meta.findings[0].type, '未兑现')
  assert.equal(old.meta.reviewPlan.action, '第6集烧毁欠条。', '修改依据后旧意见保留原样回看')
  assert.equal(old.meta.usage.input, 40)
  assert.equal(calls.length, writesBefore, '重开只读记录，不重发请求')
  const records = journal.page(key, 6)
  assert.equal(records.length, 2)
  assert.equal(records[0].meta.findings[0].type, '未兑现')
  assert.equal(records[0].meta.reviewPlan.status, 'planned')
  assert.equal(records[1].meta.findings[0].type, '刻意延期')
  assert.equal(records[1].meta.reviewPlan.status, 'blank')
})

test('#149 查稿停写留片段不采用，重放不重发也不重复计算用量', async t => {
  const project = randomUUID()
  const shelf = shelfFor(t, project, current, () => mapTextWithPlan(project, 'planned'))
  const journal = openJournal(':memory:')
  t.after(journal.close)
  const controller = new AbortController()
  let requests = 0
  const write = async (input, send) => {
    requests++
    assert.equal(input.slot, 'backup')
    send('{"对照":[{"类型":"未兑现"')
    controller.abort()
    return { status:'written', usage:{ input:31, output:17 }, reported:'judge' }
  }
  const agent = studioAgent({ journal, shelf:shelf.read, write })
  const key = { project, season:1, part:6, revision:2 }
  const query = { ...key, kind:'review', reviewRoute:'backup', operation:randomUUID(), prompt:'停一下', after:null }
  const first = []
  await agent.run(query, event => first.push(event), controller.signal)
  const stopped = agent.room(key).turns.at(-1)
  assert.equal(stopped.state, 'stopped')
  assert.equal(stopped.body, '', '原始审稿回复不在停写时冒充正文片段')
  assert.equal(stopped.meta.usage.input, 31)
  assert.equal(stopped.meta.usage.output, 17)
  assert.equal(stopped.meta.findings, undefined)
  assert.equal(stopped.meta.edits, undefined)
  assert.equal(shelf.saves.length, 0, '停写不留可采用稿')
  const replay = []
  await agent.run(query, event => replay.push(event))
  assert.equal(requests, 1, '重放不重新请求模型')
  assert.equal(journal.page(key, 6).length, 1, '重放不新增轮次')
  assert.equal(journal.page(key, 6)[0].meta.usage.input, 31)
  assert.equal(journal.page(key, 6)[0].meta.usage.output, 17)
  assert.ok(replay.length >= 2)
  assert.equal(replay[0].type, 'RUN_STARTED')
  assert.equal(replay.at(-1).type, 'RUN_ERROR')
  assert.equal(replay.at(-1).code, 'stopped')
})

test('#240 约定在总结页、实际动作相反时，查稿输出稳定类型和可回读的约定/动作证据', async () => {
  const agreement = '导演和她约好，听到铃响就拉红绳，听不到铃响就不拉。'
  const action = '铃声已经响过，阿禾攥着红绳没拉，纸花没落。'
  const reason = '约定听到铃响就拉红绳；本集写铃声已响、她却没拉，实际动作与约定相反。'
  const scene = {
    current: action, season:1, part:2,
    material:[{ name:'summary', text:agreement }],
  }
  let system = ''
  let sent
  const result = await inspectScene(async (input, send) => {
    system = input.messages[0].content
    sent = JSON.parse(input.messages[1].content)
    send(JSON.stringify({ 对照:[{
      类型:'动作与约定相反', 约定:agreement, 原句:action, 说明:reason, proof:'1-1',
    }], edits:[] }))
    return { status:'written', usage:{ input:30, output:20 } }
  }, {}, scene, '对照约定检查本集。', () => {})
  assert.equal(result.status, 'written')
  assert.deepEqual(result.findings, [{
    type:'动作与约定相反', agreement, quote:action, reason, at:0, line:1,
    season:1, part:'summary', source:agreement,
  }])
  assert.deepEqual(result.edits, [])
  assert.deepEqual(sent.本集及参考原文.map(page => page.part), [2, 'summary'])
  assert.equal(sent.本集及参考原文[0].text, '【0-1】' + action)
  assert.equal(sent.本集及参考原文[1].text, '【1-1】' + agreement)
  assert.match(system, /动作与约定相反/)
  assert.match(system, /只有约定、愿望、承诺、预告、待核/)
  const planResult = await inspectScene(async (input, send) => {
    const pages = JSON.parse(input.messages[1].content).本集及参考原文
    const planPage = pages.find(page => page.part === '本集计划')
    const shot = planPage?.text.match(/【([^】]+)】本集行动：第6集烧毁欠条。/u)?.[1]
    assert.ok(shot)
    send(JSON.stringify({ 对照:[{
      类型:'动作与约定相反', 约定:'第6集烧毁欠条。', 原句:'她把欠条还给房东。',
      说明:'计划要烧欠条，本集实际把欠条还给房东，动作相反。', proof:shot,
    }], edits:[] }))
    return { status:'written' }
  }, {}, { current:'她把欠条还给房东。', season:1, part:6, material:[], plan }, '对照本集计划检查。', () => {})
  assert.equal(planResult.status, 'written')
  assert.equal(planResult.findings[0].type, '动作与约定相反')
  assert.equal(planResult.findings[0].agreement, '第6集烧毁欠条。')
  assert.equal(planResult.findings[0].part, '本集计划')
  assert.equal(planResult.findings[0].season, 1)
  assert.equal(planResult.findings[0].source, '本集行动：第6集烧毁欠条。')
})

test('#240 相反动作证据合同：缺本集动作、缺有效约定出处或自证都不能成立，不靠默认值补事实', async () => {
  const agreement = '导演和她约好，听到铃响就拉红绳，听不到铃响就不拉。'
  const action = '铃声已经响过，阿禾攥着红绳没拉，纸花没落。'
  const reason = '约定与动作相反。'
  const scene = { current:action, season:1, part:2, material:[{ name:'summary', text:agreement }] }
  const base = { 类型:'动作与约定相反', 约定:agreement, 原句:action, 说明:reason, proof:'1-1' }
  const parse = finding => compareReview(JSON.stringify({ 对照:[finding] }), scene)
  assert.equal(parse(base).findings[0].agreement, agreement)
  assert.throws(() => parse({ ...base, 原句:'' }), RangeError)
  assert.throws(() => parse({ ...base, 原句:agreement }), RangeError)
  assert.throws(() => parse({ ...base, 原句:'她打算明天再拉绳。' }), RangeError)
  assert.throws(() => parse({ ...base, 约定:'' }), RangeError)
  assert.throws(() => parse({ ...base, 约定:'听到就拉绳' }), RangeError)
  assert.throws(() => parse({ ...base, proof:undefined }), RangeError)
  assert.throws(() => parse({ ...base, proof:'1-9' }), RangeError)
  assert.throws(() => parse({ ...base, proof:'0-1' }), RangeError)
  const promiseOnly = { current:'两人约好明早还票。', season:1, part:2, material:[] }
  assert.throws(() => compareReview(JSON.stringify({ 对照:[{
    类型:'动作与约定相反', 约定:'两人约好明早还票。', 原句:'两人约好明早还票。', 说明:reason, proof:'0-1',
  }] }), promiseOnly), RangeError)
  const blankPlan = { current:action, season:1, part:2, material:[{ name:'summary', text:agreement }], plan:{ status:'blank', season:1, episode:2 } }
  assert.equal(compareReview(JSON.stringify({ 对照:[{
    类型:'动作与约定相反', 约定:agreement, 原句:action, 说明:reason, proof:'1-1',
  }] }), blankPlan).findings[0].type, '动作与约定相反')
  const rejected = await inspectScene(async (input, send) => {
    send(JSON.stringify({ 对照:[{ ...base, 原句:'' }] }))
    return { status:'written' }
  }, {}, scene, '只看约定。', () => {})
  assert.equal(rejected.status, 'unverified')
  assert.equal(rejected.findings, undefined)
})

test('#240 新旧评审 JSON 兼容：旧类型继续用计划字段，新类型只认约定与本集证据，不互相补默认值', () => {
  const legacy = compareReview(JSON.stringify({ 对照:[issue] }), context)
  assert.deepEqual(legacy.findings, [{
    type:'未兑现', plan:issue.plan, quote:issue.quote, reason:issue.reason, at:0, line:1,
  }])
  const blank = { status:'blank', season:1, episode:6 }
  const deferred = compareReview(JSON.stringify({ 对照:[{
    类型:'刻意延期', 计划:'明确留白', 原句:issue.quote, 说明:'作者已改成本集明确留白。',
  }] }), { ...context, plan:blank })
  assert.equal(deferred.findings[0].type, '刻意延期')
  assert.equal(Object.hasOwn(deferred.findings[0], 'agreement'), false)
  assert.throws(() => compareReview(JSON.stringify({ 对照:[{ ...issue, 类型:'动作与约定相反' }] }), context))
  assert.throws(() => compareReview(JSON.stringify({ 对照:[{
    类型:'未兑现', 约定:'第6集烧毁欠条。', 原句:issue.quote, 说明:issue.reason,
  }] }), context))
})

test('#240 查稿到采用只读链：相反动作意见与证据写入记录、原稿不动；作者采用候选后才保存并重开回读', async t => {
  const project = randomUUID()
  const agreement = '导演和她约好，听到铃响就拉红绳，听不到铃响就不拉。'
  const action = '铃声已经响过，阿禾攥着红绳没拉，纸花没落。'
  const fixed = '铃声已经响过，阿禾攥紧红绳一拉到底，纸花簌簌落下。'
  const reason = '约定听到铃响就拉红绳；本集写铃声已响、她却没拉，实际动作与约定相反。'
  const shelf = shelfFor(t, project, action, () => serializeMap(emptyMap(project), project), agreement)
  const journal = openJournal(':memory:')
  t.after(journal.close)
  const write = async (input, send) => {
    const pages = JSON.parse(input.messages[1].content).本集及参考原文
    const summaryIndex = pages.findIndex(page => page.part === 'summary')
    assert.ok(summaryIndex >= 0)
    const proof = pages[summaryIndex].text.match(/【([^】]+)】/u)?.[1]
    assert.ok(proof)
    send(JSON.stringify({
      对照:[{ 类型:'动作与约定相反', 约定:agreement, 原句:action, 说明:reason, proof }],
      edits:[{ change:'0-1', proof, reason:'把相反动作改成约定动作的候选。', after:fixed }],
    }))
    return { status:'written', usage:{ input:40, output:25 }, reported:'fixture' }
  }
  const agent = studioAgent({ journal, shelf:shelf.read, write })
  const key = { project, season:1, part:6, revision:2 }
  const review = { ...key, kind:'review', reviewRoute:'backup', operation:randomUUID(), prompt:'对照约定检查本集。', after:null }
  await agent.run(review, () => {})
  assert.equal(shelf.saves.length, 0, '查稿只留候选，不自动改稿')
  const turn = agent.room(key).turns.find(item => item.operation === review.operation)
  assert.equal(turn.state, 'written')
  assert.deepEqual(turn.meta.findings, [{
    type:'动作与约定相反', agreement, quote:action, reason, at:0, line:1,
    season:1, part:'summary', source:agreement,
  }])
  assert.equal(turn.meta.edits[0].before, action)
  assert.equal(turn.meta.edits[0].source, agreement)
  assert.equal(turn.meta.edits[0].part, 'summary')
  assert.equal(turn.body, fixed)
  assert.equal(shelf.saves.length, 0)
  assert.equal((await shelf.read({ action:'read', target:{ project, season:1, episode:6 } })).value.text, action)
  const accepted = await agent.accept({ ...key, operation:review.operation, text:turn.body, kind:'review' })
  assert.equal(accepted.ok, true)
  assert.equal(shelf.saves.length, 1)
  assert.equal(shelf.saves[0].text, fixed)
  assert.equal(shelf.saves[0].base.number, 2)
  const records = journal.page(key, 6)
  assert.equal(records.length, 1)
  const reread = agent.room(key).turns.find(item => item.operation === review.operation)
  assert.deepEqual(reread.meta.findings, turn.meta.findings)
  assert.equal(reread.meta.edits[0].source, agreement)
})
