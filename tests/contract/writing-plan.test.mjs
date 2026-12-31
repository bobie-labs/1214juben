import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { emptyMap, setField, serializeMap } from '../../apps/desktop/planning/story-map-core.mjs'
import {
  addBeat, episodeEntryAt, resolveEpisodeDependencies, setEpisodePlan,
} from '../../apps/desktop/planning/episode-plan-core.mjs'
import { setStage } from '../../apps/desktop/planning/structure-core.mjs'
import { setArc, setEpisodeArc } from '../../apps/desktop/planning/arc-core.mjs'

const reply = (body, usage = { input:20, output:6 }, extra = {}) =>
  async (input, output) => {
    if (body) output(body)
    return { status:'written', usage, reported:'fixture', ...extra }
  }

async function setup(t) {
  const project = randomUUID()
  const pages = new Map()
  const actions = []
  const calls = []
  let projectVersion = 0
  const directory = await mkdtemp(join(tmpdir(), 'juben-writing-plan-'))
  let journal = openJournal(join(directory, 'conversation.sqlite'))
  let current = reply('第一版正文。')
  const keyOf = target => target.episode !== undefined
    ? `episode:${target.project}:${target.season ?? 1}:${target.episode}`
    : target.document === 'map'
      ? `map:${target.project}`
      : `document:${target.project}:${target.season ?? 0}:${target.document}`
  const blank = target => ({
    revision: target.document === 'map'
      ? { project:target.project, season:'series', entry:'map', number:0 }
      : target.episode !== undefined
        ? { project:target.project, season:'s'+(target.season ?? 1), entry:'ep'+target.episode, number:0 }
        : { project:target.project, season:'s'+(target.season ?? 1), entry:target.document, number:0 },
    status:'empty', text:'',
  })
  const pageOf = target => pages.get(keyOf(target)) ?? blank(target)
  function put(target, text, operation = randomUUID()) {
    const previous = pageOf(target)
    const page = {
      revision:{ ...previous.revision, number:previous.revision.number + 1 },
      status:'saved', text, receipt:{
        operation, target, base:previous.revision.number, project_version:++projectVersion,
        restored_from:null, sha256:'fixture',
      },
    }
    pages.set(keyOf(target), page)
    return page
  }
  async function shelf(request) {
    const { action, target } = request
    actions.push(action)
    if (action === 'list') return { ok:true, value:[{ id:project, title:'末班车', market:'CN' }] }
    if (action === 'read') return { ok:true, value:pageOf(target) }
    if (action === 'lookup') {
      const page = [...pages.values()].find(item => item.receipt?.operation === request.operation &&
        JSON.stringify(item.receipt.target) === JSON.stringify(target))
      return page ? { ok:true, value:page } : { ok:false, value:{ code:'unknown' } }
    }
    if (action === 'history') return { ok:true, value:[] }
    if (action === 'episodes') {
      return { ok:true, value:[...pages.values()].flatMap(page =>
        page.receipt?.target?.episode !== undefined ? [{
          base:page.receipt.base, operation:page.receipt.operation,
          project_version:page.receipt.project_version, restored_from:page.receipt.restored_from,
          sha256:page.receipt.sha256, target:page.receipt.target,
        }] : []) }
    }
    if (action === 'catalog') {
      return { ok:true, value:[{
        project:{ id:project, title:'末班车', market:'CN' }, updated_ms:0,
        entries:[...pages.values()].flatMap(page => page.receipt ? [page.receipt.target] : []),
      }] }
    }
    if (action === 'save') {
      const existing = pageOf(target)
      if (request.base?.number !== existing.revision.number) return { ok:false, value:{ code:'edited' } }
      const stale = (request.dependencies ?? []).some(dep => !dep?.target ||
        dep.target.project !== project ||
        JSON.stringify(pageOf(dep.target).revision) !== JSON.stringify(dep.revision))
      if (stale) return { ok:false, value:{ code:'stale_inputs' } }
      const page = {
        revision:{ ...request.base, number:request.base.number + 1 },
        status:'saved', text:request.text,
        receipt:{ operation:request.operation, target, references:request.references ?? [] },
      }
      pages.set(keyOf(target), page)
      return { ok:true, value:page }
    }
    if (action === 'canonical_sha256')
      return { ok:true, value:createHash('sha256').update(JSON.stringify(request.value)).digest('hex') }
    throw new Error('unexpected shelf action ' + action)
  }
  const write = async (input, output) => {
    calls.push(input)
    return await current(input, output)
  }
  const make = () => studioAgent({ shelf, journal, write })
  const state = { project, shelf, pageOf, put, actions, calls, agent:make(),
    setReply(fn) { current = fn },
    reopen() {
      journal.close()
      journal = openJournal(join(directory, 'conversation.sqlite'))
      state.agent = make()
      return state.agent
    } }
  t.after(async () => {
    try { journal.close() } catch {}
    await rm(directory, { recursive: true, force:true })
  })
  return state
}

const payloadOf = input => JSON.parse(input.messages[1].content.split('\n').slice(1).join('\n'))
const mapOf = project => ({ project, document:'map' })
const summaryOf = project => ({ project, season:1, document:'summary' })
const episode = (project, part) => ({ project, season:1, episode:part })

test('新篇章请求读取已确认 author_handoff 并保留未采用内容隔离', async t => {
  const s = await setup(t)
  const p = s.project
  const arc1 = { id:'arc-1', project:p, layer:'arc', kind:'arc', body:'第一篇', parent:null, position:null,
    range:{ start:{ season:1, episode:1 }, end:{ season:1, episode:50 } }, status:'adopted',
    source:{ kind:'author' }, revision:1, dependencies:[] }
  const arc2 = { id:'arc-2', project:p, layer:'arc', kind:'arc', body:'第二篇', parent:null, position:null,
    range:{ start:{ season:1, episode:51 }, end:{ season:1, episode:100 } }, status:'planned',
    source:{ kind:'author' }, revision:1, dependencies:[] }
  s.put(mapOf(p), serializeMap({ format:1, project:p, entries:[arc1, arc2] }, p))
  s.put(episode(p, 50), '篇末正式稿。')
  const sessionId = randomUUID()
  s.put({ project:p, season:1, document:'writing_session' }, JSON.stringify({
    format:1, kind:'writing_session', sessionId, sourceSessionId:null, arcId:'arc-2',
    seasonRange:{ start:1, end:50 }, structureRefs:[{ target:{ project:p, document:'map', entry:'arc-2' }, revision:{ number:1 } }], progressRef:null,
    createdFormalRevision:{ number:1 }, createdAt:'2026-12-31T00:00:00.000Z', creationOperation:randomUUID(),
    status:'open', closedAt:null, closeReason:null, closingOperation:null, lastConfirmedRevision:null,
  }))
  const handoffContent = {
    fromArcId:'arc-1', toArcId:'arc-2',
    sourceRefs:[
      { target:{ project:p, document:'map', entry:'arc-1' }, revision:{ number:1 } },
      { target:episode(p, 50), revision:s.pageOf(episode(p, 50)).revision },
    ],
    confirmedFacts:['门已锁'], unresolvedItems:['钥匙去向未决'],
    downstreamConstraints:['本篇先查钥匙'], commitments:['守住门'],
    exclusions:[{ candidateId:'candidate-unused', reason:'未采用' }],
  }
  s.put({ project:p, season:1, document:'author_handoff' }, JSON.stringify({
    format:1, kind:'author_handoff', handoffId:randomUUID(), handoffRevision:1,
    sourceSessionId:randomUUID(), fromArcId:'arc-1', toArcId:'arc-2',
    ...handoffContent,
    authorConfirmation:{ operation:randomUUID(), sourceOperation:null, confirmedAt:'2026-12-31T00:00:00.000Z',
      confirmedFormalRevision:s.pageOf(episode(p, 50)).revision,
      contentSha256:await s.shelf({ action:'canonical_sha256', value:handoffContent }).then(result => result.value) },
  }))
  s.setReply(async input => {
    const data = payloadOf(input)
    assert.deepEqual(data.authorHandoff.confirmedFacts, ['门已锁'])
    assert.deepEqual(data.authorHandoff.unresolvedItems, ['钥匙去向未决'])
    assert.equal(JSON.stringify(data.authorHandoff).includes('candidate-unused'), true)
    return { status:'written', usage:{ input:20, output:6 }, reported:'fixture' }
  })
  await s.agent.run({ project:p, season:1, part:1, kind:'compose', revision:0,
    writingSessionId:sessionId, operation:randomUUID(), after:null, prompt:'写新篇第1集。' }, () => {})
  s.put(episode(p, 50), '篇末正式稿的新版。')
  await assert.rejects(
    s.agent.run({ project:p, season:1, part:2, kind:'compose', revision:0,
      writingSessionId:sessionId, operation:randomUUID(), after:null, prompt:'继续写新篇第2集。' }, () => {}),
    /操作与当前作品不一致/)
})

test('篇章 Session 按采用操作精确重放，迟到旧集不回退进度', async t => {
  const s = await setup(t)
  const p = s.project
  const arc = { id:'arc-1', project:p, layer:'arc', kind:'arc', body:'第一篇', parent:null,
    position:null, range:{ start:{ season:1, episode:1 }, end:{ season:1, episode:3 } },
    status:'adopted', source:{ kind:'author' }, revision:1, dependencies:[] }
  s.put(mapOf(p), serializeMap({ format:1, project:p, entries:[arc] }, p))
  const sessionId = randomUUID()
  s.put({ project:p, season:1, document:'writing_session' }, JSON.stringify({
    format:1, kind:'writing_session', sessionId, sourceSessionId:null, arcId:'arc-1',
    seasonRange:{ start:1, end:3 }, structureRefs:[{ target:{ project:p, document:'map', entry:'arc-1' }, revision:{ number:1 } }],
    progressRef:null, createdFormalRevision:{ number:1 }, createdAt:'2026-12-31T00:00:00.000Z',
    creationOperation:randomUUID(), status:'open', closedAt:null, closeReason:null,
    closingOperation:null, lastConfirmedRevision:null,
  }))
  const first = { project:p, season:1, part:1, kind:'compose', revision:0,
    writingSessionId:sessionId, operation:randomUUID(), after:null, prompt:'写第1集。' }
  await s.agent.run(first, () => {})
  const firstTurn = s.agent.room(first).turns.at(-1)
  const adoptedFirst = await s.agent.accept({ ...first, text:firstTurn.body })
  assert.equal(adoptedFirst.ok, true)
  const second = { project:p, season:1, part:2, kind:'compose', revision:0,
    writingSessionId:sessionId, operation:randomUUID(), after:first.operation, prompt:'写第2集。' }
  await s.agent.run(second, () => {})
  const secondTurn = s.agent.room(second).turns.at(-1)
  const adoptedSecond = await s.agent.accept({ ...second, text:secondTurn.body })
  assert.equal(adoptedSecond.ok, true)
  const late = await s.agent.accept({ ...first, text:firstTurn.body })
  assert.equal(late.ok, true)
  assert.equal(late.value.adoption.state, 'replayed')
  const session = JSON.parse(s.pageOf({ project:p, season:1, document:'writing_session' }).text)
  assert.equal(session.progressRef.target.episode, 2)
})

test('同一份第5集集纲从对话、稿纸和预览进入请求，只带本集与已采用的前提终点', async t => {
  const s = await setup(t)
  const p = s.project
  s.put(summaryOf(p), '本季约定：妹妹替姐姐藏起蓝漆车票。')
  let doc = emptyMap(p)
  doc = setField(doc, 'core', '妹妹要在末班车上找回父亲的票根。')
  doc = setField(doc, 'endpoint', '姐妹在终点站下车。', { position:{ season:1, episode:8 } })
  doc = setEpisodePlan(doc, {
    season:1, episode:5,
    fields:{
      from:'上一集妹妹把蓝漆票藏进袖口。',
      action:'第5集任务：妹妹把欠条交给调度员。',
      result:'姐姐看见欠条上的日期。',
      defer:'车票留到下一集再处理。',
      constraint:'本集不要说出父亲下落。',
    },
  })
  const fifth = episodeEntryAt(doc, 1, 5)
  doc = addBeat(doc, fifth.id, {
    content:'妹妹把欠条拍在桌上。',
    audience:'观众看见欠条日期。',
    known:'姐姐不知道欠条金额。',
    choice:'妹妹决定不再替姐姐隐瞒。',
  }).doc
  doc = setEpisodePlan(doc, {
    season:1, episode:6,
    fields:{
      from:'第5集欠条已交。',
      action:'第6集才烧掉车票。',
      result:'父亲其实还活着的谜底揭开。',
      defer:'', constraint:'',
    },
  })
  const sixth = episodeEntryAt(doc, 1, 6)
  doc = addBeat(doc, sixth.id, {
    content:'第6集烧掉车票并说父亲其实还活着。',
    audience:'观众得知父亲其实还活着。', known:'', choice:'',
  }).doc
  s.put(mapOf(p), serializeMap(doc, p))

  const authorWords = '照第一种写第5集。'
  const options = '第一种让妹妹把欠条交给调度员；第二种让姐姐先下车。'
  const proposalReply = '我让稿纸交办第5集。'
  const authorPromptForPaper = '稿纸旧讨论：让妹妹哭出来。'
  const oldPaperReply = '旧稿纸讨论回答。'
  s.setReply(async (input, output) => {
    const last = input.messages.at(-1).content
    if (input.episodeDraft === true) {
      if (last === '给两个开场办法。') {
        output(options)
        return { status:'written', usage:{ input:10, output:4 }, reported:'fixture' }
      }
      assert.equal(last, authorWords)
      output(proposalReply)
      return { status:'proposed', proposal:{ episode:5, destination:'paper' },
        usage:{ input:30, output:5 }, reported:'fixture' }
    }
    if (last === authorPromptForPaper) {
      output(oldPaperReply)
      return { status:'written', usage:{ input:11, output:3 }, reported:'fixture' }
    }
    if (last === authorWords) {
      const data = payloadOf(input)
      assert.equal(data.plan.status, 'planned')
      assert.equal(data.plan.entryRevision, 1)
      assert.equal(data.plan.episode.action, '第5集任务：妹妹把欠条交给调度员。')
      assert.equal(data.plan.episode.from, '上一集妹妹把蓝漆票藏进袖口。')
      assert.equal(data.plan.episode.defer, '车票留到下一集再处理。')
      assert.equal(data.plan.episode.constraint, '本集不要说出父亲下落。')
      assert.equal(data.plan.scenes.length, 1)
      assert.equal(data.plan.scenes[0].content, '妹妹把欠条拍在桌上。')
      assert.equal(data.plan.scenes[0].audience, '观众看见欠条日期。')
      assert.equal(data.plan.scenes[0].known, '姐姐不知道欠条金额。')
      assert.equal(data.plan.scenes[0].choice, '妹妹决定不再替姐姐隐瞒。')
      assert.ok(data.plan.premise.some(item => item.text.includes('找回父亲的票根')))
      assert.ok(data.plan.endpoint.text.includes('终点站'))
      const text = JSON.stringify(input.messages)
      assert.equal(text.includes('第6集才烧掉车票'), false)
      assert.equal(text.includes('父亲其实还活着'), false)
      assert.equal(text.includes('第6集烧掉车票'), false)
      output('第5集正文：妹妹交出欠条。')
      return { status:'written', usage:{ input:20, output:6 }, reported:'fixture' }
    }
    if (last === '先看第6集。' || last === '直接写第6集。') {
      const data = payloadOf(input)
      assert.equal(data.plan.status, 'planned')
      assert.equal(data.plan.episode.action, '第6集才烧掉车票。')
      assert.equal(data.plan.episode.result, '父亲其实还活着的谜底揭开。')
      assert.ok(data.plan.scenes.some(scene => scene.content.includes('烧掉车票')))
      assert.equal(data.material.find(row => row.name === 5).text, '第5集正文：妹妹交出欠条。')
      assert.ok(input.messages[0].content.includes('plan'))
      output('第6集候选：她把车票放回口袋。')
      return { status:'written', usage:{ input:21, output:7 }, reported:'fixture' }
    }
    if (last === '先看第5集另一版。') {
      const data = payloadOf(input)
      assert.equal(data.plan.episode.action, '第5集任务：妹妹把欠条交给调度员。')
      output('第5集预览候选：妹妹把欠条折好。')
      return { status:'written', usage:{ input:22, output:8 }, reported:'fixture' }
    }
    throw new Error('未预期的请求：' + last)
  })

  const base = { project:p, season:1 }
  const talk = (prompt, after) => ({ ...base, operation:randomUUID(), kind:'talk',
    prompt, after:after ?? null })
  const firstTalk = talk('给两个开场办法。')
  await s.agent.run(firstTalk, () => {})
  const firstTurn = s.agent.room(base).turns.at(-1)
  const proposalReq = talk(authorWords, firstTalk.operation)
  await s.agent.run(proposalReq, () => {})
  const proposalTurn = s.agent.room(base).turns.at(-1)
  assert.equal(proposalTurn.state, 'proposed')
  assert.deepEqual(proposalTurn.meta.proposal, { episode:5, destination:'paper' })
  assert.deepEqual(proposalTurn.meta.discussion, [firstTurn.operation])
  const draftOperation = proposalTurn.meta.draftOperation

  const oldPaper = { ...base, part:5, operation:randomUUID(), kind:'discuss',
    revision:0, prompt:authorPromptForPaper, after:null }
  await s.agent.run(oldPaper, () => {})

  const handoffPrompt = authorWords
  const handoff = { ...base, part:5, operation:draftOperation, kind:'compose', revision:0,
    prompt:handoffPrompt, after:oldPaper.operation, proposal:proposalReq.operation }
  await s.agent.run(handoff, () => {})
  const handoffInput = s.calls.at(-1)
  const handoffText = JSON.stringify(handoffInput.messages)
  assert.ok(handoffText.includes(options))
  assert.ok(handoffText.includes(authorWords))
  assert.equal(handoffText.includes(proposalReply), false)
  assert.equal(handoffText.includes(authorPromptForPaper), false)
  assert.equal(handoffText.includes(oldPaperReply), false)
  const handoffTurn = s.agent.room({ ...base, part:5 }).turns.at(-1)
  assert.equal(handoffTurn.state, 'written')
  assert.deepEqual(handoffTurn.meta.usage, { input:20, output:6 })
  assert.ok(handoffTurn.dependencies.some(dep => dep.target.document === 'map' &&
    dep.target.project === p && dep.revision.number === 1))
  const savedFifth = await s.agent.accept({ ...base, part:5, operation:draftOperation,
    text:handoffTurn.body })
  assert.equal(savedFifth.ok, true)
  assert.equal(s.pageOf(episode(p, 5)).text, '第5集正文：妹妹交出欠条。')

  const reopened = s.reopen()
  const readBack = await reopened.room({ ...base, part:5 })
  assert.ok(readBack.turns.some(turn => turn.operation === draftOperation &&
    turn.body === '第5集正文：妹妹交出欠条。' && turn.meta.usage.input === 20))

  const previewSixth = { ...base, part:6, operation:randomUUID(), kind:'preview',
    revision:0, prompt:'先看第6集。', after:null }
  await s.agent.run(previewSixth, () => {})
  const previewSixthTurn = s.agent.room({ ...base, part:6 }).turns.at(-1)
  assert.ok(previewSixthTurn.dependencies.some(dep => dep.target.document === 'map' && dep.revision.number === 1))
  assert.ok(previewSixthTurn.dependencies.some(dep => dep.target.episode === 5 && dep.revision.number === 1))
  assert.equal(s.pageOf(episode(p, 6)).status, 'empty')
  assert.equal(s.pageOf(episode(p, 6)).text, '')

  const directSixth = { ...base, part:6, operation:randomUUID(), kind:'compose',
    revision:0, prompt:'直接写第6集。', after:previewSixth.operation }
  await s.agent.run(directSixth, () => {})
  const directTurn = s.agent.room({ ...base, part:6 }).turns.at(-1)
  assert.equal(directTurn.state, 'written')
  assert.ok(directTurn.dependencies.some(dep => dep.target.document === 'map' && dep.revision.number === 1))
  assert.ok(directTurn.dependencies.some(dep => dep.target.episode === 5 && dep.revision.number === 1))
  const savedSixth = await s.agent.accept({ ...base, part:6, operation:directSixth.operation,
    text:directTurn.body })
  assert.equal(savedSixth.ok, true)
  assert.equal(s.pageOf(episode(p, 6)).text, '第6集候选：她把车票放回口袋。')

  const previewFifth = { ...base, part:5, operation:randomUUID(), kind:'preview',
    revision:1, prompt:'先看第5集另一版。', after:draftOperation }
  await s.agent.run(previewFifth, () => {})
  const previewFifthTurn = s.agent.room({ ...base, part:5 }).turns.at(-1)
  assert.ok(previewFifthTurn.dependencies.some(dep => dep.target.document === 'map' && dep.revision.number === 1))
  assert.equal(s.pageOf(episode(p, 5)).text, '第5集正文：妹妹交出欠条。')
  assert.equal(s.pageOf(episode(p, 5)).revision.number, 1)
  assert.equal(s.pageOf(episode(p, 5)).text.includes('预览候选'), false)
  assert.ok(s.calls.length === 7)
})

test('#201 离线主链：连续保存100集后逐层读取真实正文改稿并独立审稿', async t => {
  const s = await setup(t)
  const p = s.project
  const initialBodies = new Map()
  const receipts = []
  const initialTurns = []
  const prompts = []
  let generated = 0
  let latestOperation = null

  s.setReply(async (input, output) => {
    prompts.push(input)
    generated += 1
    const part = generated <= 100 ? generated : 100
    const layerBodies = [
      '第一层改稿 Agent 改稿证据：改变选择、代价或状态。',
      '篇章合并 Agent 改稿证据：改变选择、代价或状态。',
      '总编 Agent 改稿证据：改变选择、代价或状态.',
    ]
    output(generated === 104 ? '[]' : generated > 100
      ? `第100集初稿。${layerBodies[generated - 101]}`
      : `第${part}集初稿。承接第${part - 1}集的状态，留下第${part + 1}集的新行动。`)
    return {
      status:'written',
      usage:{ input:20, output:6 },
      reported:'offline-fixture',
    }
  })

  for (let part = 1; part <= 100; part += 1) {
    const operation = randomUUID()
    await s.agent.run({ project:p, season:1, part, kind:'compose', operation, revision:0,
      prompt:`执笔 Agent 写第${part}集，保留真实错误并交回集末状态。`, after:null }, () => {})
    const turn = s.agent.room({ project:p, season:1, part }).turns.at(-1)
    assert.equal(turn.state, 'written')
    assert.equal(turn.meta.usage.output, 6)
    const accepted = await s.agent.accept({ project:p, season:1, part, operation, text:turn.body })
    assert.equal(accepted.ok, true, JSON.stringify(accepted))
    initialBodies.set(part, turn.body)
    initialTurns.push(turn)
    receipts.push(accepted.value.receipt)
    if (part === 100) latestOperation = operation
  }

  assert.equal(receipts.length, 100)
  assert.equal(new Set(receipts.map(receipt => receipt.target.episode)).size, 100)
  for (const [index, turn] of initialTurns.slice(1).entries()) {
    const part = index + 2
    assert.ok(turn.dependencies.some(dep => dep.target.episode === part - 1 &&
      dep.revision.number === 1), `第${part}集必须承接上一集正式 revision 1`)
  }
  assert.equal(s.pageOf(episode(p, 100)).revision.number, 1)
  assert.match(s.pageOf(episode(p, 100)).text, /第100集初稿/)
  assert.match(s.pageOf(episode(p, 100)).text, /第101集的新行动/)

  const layers = [
    ['layer-1', '第一层改稿 Agent', '连续性与集内承接'],
    ['arc-editor', '篇章合并 Agent', '跨集因果与人物弧'],
    ['chief', '总编 Agent', '全剧主因果与最终接管'],
  ]
  let revision = 1
  const layerBodies = []
  for (const [layer, role, decision] of layers) {
    const operation = randomUUID()
    await s.agent.run({ project:p, season:1, part:100, kind:'preview', operation,
      revision, after:latestOperation,
      prompt:`${role}读取第1–100集真实正文，决定是否接管${decision}，保留原稿并提出可回滚改稿。` }, () => {})
    const turn = s.agent.room({ project:p, season:1, part:100 }).turns.at(-1)
    assert.equal(turn.state, 'written')
    assert.equal(turn.meta.usage.output, 6)
    const revisedBody = `${turn.body}\n${layer}改稿证据：改变选择、代价或状态。`
    const accepted = await s.agent.accept({ project:p, season:1, part:100, operation, text:revisedBody })
    assert.equal(accepted.ok, true, JSON.stringify(accepted))
    revision += 1
    latestOperation = operation
    layerBodies.push({ layer, role, before:initialBodies.get(100), after:revisedBody,
      revision:accepted.value.revision.number, decision })
  }

  assert.deepEqual(layerBodies.map(item => item.revision), [2, 3, 4])
  assert.ok(layerBodies.every(item => item.before.includes('第100集初稿')))
  assert.ok(layerBodies.every(item => item.after.includes('改变选择、代价或状态')))
  assert.equal(s.pageOf(episode(p, 100)).revision.number, 4)
  assert.equal(s.pageOf(episode(p, 100)).text, layerBodies.at(-1).after)
  assert.ok(prompts.some(input => input.messages?.some(message => message.content.includes('第一层改稿 Agent'))))
  assert.ok(prompts.some(input => input.messages?.some(message => message.content.includes('篇章合并 Agent'))))
  assert.ok(prompts.some(input => input.messages?.some(message => message.content.includes('总编 Agent'))))

  const judgeOperation = randomUUID()
  await s.agent.run({ project:p, season:1, part:100, kind:'review', operation:judgeOperation,
    revision:4, reviewRoute:'primary', after:latestOperation,
    prompt:'独立 Judge 只读第1–100集全部版本，定位首处问题并判断是否净改善。' }, () => {})
  const judgeTurn = s.agent.room({ project:p, season:1, part:100 }).turns.at(-1)
  assert.equal(judgeTurn.state, 'written')
  assert.equal(judgeTurn.meta.usage.output, 6)
  assert.ok(prompts.at(-1).messages?.length >= 2, 'Judge 必须通过正式审稿入口获得独立上下文')
  assert.equal(s.pageOf(episode(p, 100)).revision.number, 4, 'Judge 只读，不覆盖总编版本')

  const reopened = s.reopen()
  const readback = await s.shelf({ action:'read', target:episode(p, 100) })
  assert.equal(readback.ok, true)
  assert.equal(readback.value.revision.number, 4)
  assert.equal(readback.value.text, layerBodies.at(-1).after)
  const reopenedTurns = await reopened.room({ project:p, season:1, part:100 })
  assert.equal(reopenedTurns.turns.length, 5, '重开后仍能读回初稿、三层改稿和独立 Judge 回执')
  assert.equal(reopenedTurns.turns[0].body, initialBodies.get(100), '重开后初稿仍作为失败候选保留')
  assert.ok(reopenedTurns.turns.slice(1, 4).every(turn => turn.body.includes('改变选择、代价或状态')),
    '重开后逐层改稿版本仍可逐一读回')
  assert.equal(initialBodies.get(100).includes('改变选择、代价或状态'), false)
})

test('没有集纲时明确单写、预览和手写照常，不暗中生成计划', async t => {
  const s = await setup(t)
  const p = s.project
  s.put(summaryOf(p), '本季约定：姐妹在末班车上相遇。')
  s.setReply(async (input, output) => {
    const data = payloadOf(input)
    assert.equal(Object.hasOwn(data, 'plan'), false)
    output('单写正文。')
    return { status:'written', usage:{ input:12, output:4 }, reported:'fixture' }
  })
  const base = { project:p, season:1 }
  const compose = { ...base, part:1, operation:randomUUID(), kind:'compose',
    revision:0, prompt:'直接写第一集。', after:null }
  await s.agent.run(compose, () => {})
  const turn = s.agent.room({ ...base, part:1 }).turns.at(-1)
  assert.equal((await s.agent.accept({ ...base, part:1, operation:compose.operation,
    text:turn.body })).ok, true)
  assert.equal(s.pageOf(episode(p, 1)).text, '单写正文。')

  const preview = { ...base, part:2, operation:randomUUID(), kind:'preview',
    revision:0, prompt:'先看第二集。', after:null }
  await s.agent.run(preview, () => {})
  assert.equal(s.pageOf(episode(p, 2)).status, 'empty')
  assert.equal(s.pageOf(mapOf(p)).status, 'empty')
  assert.equal(s.pageOf(mapOf(p)).revision.number, 0)
  assert.equal(s.pageOf(mapOf(p)).text, '')
  const manual = await s.shelf({ action:'save', target:episode(p, 3), operation:randomUUID(),
    base:s.pageOf(episode(p, 3)).revision, text:'作者手写第三集。', dependencies:[] })
  assert.equal(manual.ok, true)
  assert.equal(s.pageOf(episode(p, 3)).text, '作者手写第三集。')
  assert.equal(s.calls.length, 2)
  assert.equal(s.pageOf(mapOf(p)).status, 'empty')
})

test('明确承接的旧原文带版本入请求，写作期间改前情保住两版与用量', async t => {
  const s = await setup(t)
  const p = s.project
  s.put(summaryOf(p), '本季约定：票号前后要一致。')
  let doc = emptyMap(p)
  doc = setEpisodePlan(doc, { season:1, episode:1, fields:{
    from:'开场。', action:'第1集发现旧票。', result:'票号出现。', defer:'', constraint:'',
  } })
  doc = setEpisodePlan(doc, { season:1, episode:5, fields:{
    from:'第1集的旧票。', action:'第5集交欠条。', result:'欠条交到调度员手里。', defer:'', constraint:'',
  }, dependencies:resolveEpisodeDependencies(doc, 1, [1], 5) })
  s.put(mapOf(p), serializeMap(doc, p))
  s.put(episode(p, 1), '第1集旧正文：票号是 17 号。')
  s.setReply(async (input, output) => {
    const data = payloadOf(input)
    assert.equal(data.plan.fromText[0].season, 1)
    assert.equal(data.plan.fromText[0].episode, 1)
    assert.equal(data.plan.fromText[0].text, '第1集旧正文：票号是 17 号。')
    output('第5集候选一。')
    return { status:'written', usage:{ input:40, output:9 }, reported:'fixture' }
  })
  const base = { project:p, season:1 }
  const first = { ...base, part:5, operation:randomUUID(), kind:'compose',
    revision:0, prompt:'写第五集。', after:null }
  await s.agent.run(first, () => {})
  const firstTurn = s.agent.room({ ...base, part:5 }).turns.at(-1)
  assert.ok(firstTurn.dependencies.some(dep => dep.target.episode === 1 && dep.revision.number === 1))
  assert.ok(firstTurn.dependencies.some(dep => dep.target.document === 'map' && dep.revision.number === 1))
  assert.equal(s.pageOf(episode(p, 5)).status, 'empty')

  s.put(episode(p, 1), '第1集新正文：票号是 71 号。')
  const stale = await s.agent.accept({ ...base, part:5, operation:first.operation, text:firstTurn.body })
  assert.equal(stale.ok, false)
  assert.equal(stale.value.code, 'stale_inputs')
  assert.equal(s.pageOf(episode(p, 5)).status, 'empty')
  assert.equal(s.pageOf(episode(p, 1)).text, '第1集新正文：票号是 71 号。')
  const kept = s.agent.room({ ...base, part:5 }).turns.find(turn => turn.operation === first.operation)
  assert.equal(kept.body, '第5集候选一。')
  assert.deepEqual(kept.meta.usage, { input:40, output:9 })

  s.setReply(async (input, output) => {
    const data = payloadOf(input)
    assert.equal(data.plan.fromText[0].text, '第1集新正文：票号是 71 号。')
    output('第5集候选二。')
    return { status:'written', usage:{ input:41, output:10 }, reported:'fixture' }
  })
  const second = { ...base, part:5, operation:randomUUID(), kind:'compose',
    revision:0, prompt:'按改好的第一集写第五集。', after:first.operation }
  await s.agent.run(second, () => {})
  const secondTurn = s.agent.room({ ...base, part:5 }).turns.at(-1)
  assert.ok(secondTurn.dependencies.some(dep => dep.target.episode === 1 && dep.revision.number === 2))
  assert.equal((await s.agent.accept({ ...base, part:5, operation:second.operation,
    text:secondTurn.body })).ok, true)
  assert.equal(s.pageOf(episode(p, 5)).text, '第5集候选二。')
  assert.equal(s.agent.room({ ...base, part:5 }).turns.some(turn =>
    turn.operation === first.operation && turn.body === '第5集候选一。'), true)
})

test('写作期间改纲保住新纲、旧候选与本笔用量，再按新纲写', async t => {
  const s = await setup(t)
  const p = s.project
  s.put(summaryOf(p), '本季约定：按集纲写。')
  let doc = emptyMap(p)
  doc = setEpisodePlan(doc, { season:1, episode:5, fields:{
    from:'开场。', action:'第5集旧纲：交出旧欠条。', result:'旧结果。', defer:'', constraint:'',
  } })
  s.put(mapOf(p), serializeMap(doc, p))
  s.setReply(async (input, output) => {
    const data = payloadOf(input)
    assert.ok(data.plan.episode.action.includes('旧纲'))
    output('旧纲候选。')
    return { status:'written', usage:{ input:50, output:12 }, reported:'fixture' }
  })
  const base = { project:p, season:1 }
  const staleTurn = s.agent.room({ ...base, part:5 })
  assert.equal(staleTurn.turns.length, 0)
  const oldDraft = { ...base, part:5, operation:randomUUID(), kind:'compose',
    revision:0, prompt:'先按旧纲写。', after:null }
  await s.agent.run(oldDraft, () => {})
  const candidate = s.agent.room({ ...base, part:5 }).turns.at(-1)
  assert.equal(candidate.body, '旧纲候选。')
  assert.ok(candidate.dependencies.some(dep => dep.target.document === 'map' && dep.revision.number === 1))

  let changed = emptyMap(p)
  changed = setEpisodePlan(changed, { season:1, episode:5, fields:{
    from:'开场。', action:'第5集新纲一：重写欠条。', result:'新结果一。', defer:'', constraint:'',
  } })
  s.put(mapOf(p), serializeMap(changed, p))
  const stale = await s.agent.accept({ ...base, part:5, operation:oldDraft.operation, text:candidate.body })
  assert.equal(stale.ok, false)
  assert.equal(stale.value.code, 'stale_inputs')
  assert.equal(s.pageOf(episode(p, 5)).status, 'empty')
  assert.ok(s.pageOf(mapOf(p)).text.includes('第5集新纲一'))
  const kept = s.agent.room({ ...base, part:5 }).turns.find(turn => turn.operation === oldDraft.operation)
  assert.equal(kept.body, '旧纲候选。')
  assert.deepEqual(kept.meta.usage, { input:50, output:12 })

  s.setReply(async (input, output) => {
    const data = payloadOf(input)
    assert.ok(data.plan.episode.action.includes('新纲一'))
    output('新纲一候选。')
    return { status:'written', usage:{ input:51, output:11 }, reported:'fixture' }
  })
  const secondDraft = { ...base, part:5, operation:randomUUID(), kind:'compose',
    revision:0, prompt:'按新纲一写。', after:oldDraft.operation }
  await s.agent.run(secondDraft, () => {})
  const secondTurn = s.agent.room({ ...base, part:5 }).turns.at(-1)
  assert.ok(secondTurn.dependencies.some(dep => dep.target.document === 'map' && dep.revision.number === 2))
  assert.equal((await s.agent.accept({ ...base, part:5, operation:secondDraft.operation,
    text:secondTurn.body })).ok, true)
  assert.equal(s.pageOf(episode(p, 5)).text, '新纲一候选。')

  const thirdDraft = { ...base, part:5, operation:randomUUID(), kind:'compose',
    revision:1, prompt:'按改后的新纲二再改一版。', after:secondDraft.operation }
  // Change the adopted map while this write is in flight.
  s.setReply(async (input, output) => {
    const data = payloadOf(input)
    assert.ok(data.plan.episode.action.includes('新纲一'))
    output('新纲二候选。')
    return { status:'written', usage:{ input:54, output:15 }, reported:'fixture' }
  })
  await s.agent.run(thirdDraft, () => {})
  const thirdTurn = s.agent.room({ ...base, part:5 }).turns.at(-1)
  assert.ok(thirdTurn.dependencies.some(dep => dep.target.document === 'map' && dep.revision.number === 2))
  changed = emptyMap(p)
  changed = setEpisodePlan(changed, { season:1, episode:5, fields:{
    from:'开场。', action:'第5集新纲二：再改一次欠条。', result:'新结果二。', defer:'', constraint:'',
  } })
  s.put(mapOf(p), serializeMap(changed, p))
  const staleMap = await s.agent.accept({ ...base, part:5, operation:thirdDraft.operation, text:thirdTurn.body })
  assert.equal(staleMap.ok, false)
  assert.equal(staleMap.value.code, 'stale_inputs')
  assert.equal(s.pageOf(episode(p, 5)).text, '新纲一候选。')
  assert.ok(s.pageOf(mapOf(p)).text.includes('第5集新纲二'))
  const keptThird = s.agent.room({ ...base, part:5 }).turns.find(turn => turn.operation === thirdDraft.operation)
  assert.equal(keptThird.body, '新纲二候选。')
  assert.deepEqual(keptThird.meta.usage, { input:54, output:15 })

  s.setReply(async (input, output) => {
    const data = payloadOf(input)
    assert.ok(data.plan.episode.action.includes('新纲二'))
    output('重开后的新纲二正文。')
    return { status:'written', usage:{ input:55, output:16 }, reported:'fixture' }
  })
  const fourthDraft = { ...base, part:5, operation:randomUUID(), kind:'compose',
    revision:1, prompt:'按新纲二写。', after:thirdDraft.operation }
  await s.agent.run(fourthDraft, () => {})
  const fourthTurn = s.agent.room({ ...base, part:5 }).turns.at(-1)
  assert.ok(fourthTurn.dependencies.some(dep => dep.target.document === 'map' && dep.revision.number === 3))
  assert.equal((await s.agent.accept({ ...base, part:5, operation:fourthDraft.operation,
    text:fourthTurn.body })).ok, true)
  assert.equal(s.pageOf(episode(p, 5)).text, '重开后的新纲二正文。')
  assert.equal(s.agent.room({ ...base, part:5 }).turns.some(turn =>
    turn.operation === thirdDraft.operation && turn.body === '新纲二候选。'), true)
})
test('第200集单集路径带当前阶段边界与完成标志，不带后续阶段答案，保存后可读回', async t => {
  const s = await setup(t)
  const p = s.project
  s.put(summaryOf(p), '本季约定：欠条必须烧掉。')
  let doc = emptyMap(p)
  doc = setField(doc, 'core', '妹妹要在末班车上烧掉欠条。')
  doc = setField(doc, 'endpoint', '第300集拿回住处。', { position:{ season:1, episode:300 } })
  doc = setStage(doc, { range:{ start:{ season:1, episode:1 }, end:{ season:1, episode:200 } }, name:'失去住处', fields:{
    goal:'第一阶段目标：先拿到新租约。', turns:'第5集交出欠条。', completion:'第一阶段完成标志：租约到手。',
    promise:'父亲还活着。', unfinished:'未竟事项不外泄。', next:'后续承接不外泄。',
  } })
  doc = setStage(doc, { range:{ start:{ season:1, episode:201 }, end:{ season:1, episode:300 } }, name:'寻找父亲', fields:{
    goal:'第二阶段目标：查清父亲下落。', completion:'第二阶段完成标志：与父亲重逢。',
  } })
  doc = setEpisodePlan(doc, { season:1, episode:200, fields:{
    from:'接199集欠条到手。', action:'第200集任务：拿新租约。', result:'租约到手。', defer:'', constraint:'',
  } })
  s.put(mapOf(p), serializeMap(doc, p))
  const base = { project:p, season:1, part:200, kind:'compose', revision:0, prompt:'按集纲写第200集。' }
  const operation = randomUUID()
  s.setReply(async (input, output) => {
    const data = payloadOf(input)
    assert.equal(data.plan.stages.length, 1)
    assert.equal(data.plan.stages[0].name, '失去住处')
    assert.equal(data.plan.stages[0].goal, '第一阶段目标：先拿到新租约。')
    assert.equal(data.plan.stages[0].completion, '第一阶段完成标志：租约到手。')
    const wire = JSON.stringify(data)
    assert.equal(wire.includes('第二阶段'), false)
    assert.equal(wire.includes('未竟事项'), false)
    assert.equal(wire.includes('后续承接'), false)
    assert.equal(wire.includes('第5集交出欠条'), false)
    assert.match(input.messages[0].content, /阶段末集/)
    assert.match(input.messages[0].content, /不是已发生事实/)
    output('第200集正文：妹妹把租约放进铁盒。')
    return { status:'written', usage:{ input:66, output:18 }, reported:'fixture' }
  })
  await s.agent.run({ ...base, operation }, () => {})
  const turn = s.agent.room({ ...base, part:200 }).turns.at(-1)
  assert.ok(turn.dependencies.some(dep => dep.target.document === 'map' && dep.revision.number === 1))
  assert.deepEqual(turn.meta.usage, { input:66, output:18 })
  const accepted = await s.agent.accept({ ...base, part:200, operation, text:turn.body })
  assert.equal(accepted.ok, true)
  assert.equal(s.pageOf(episode(p, 200)).text, '第200集正文：妹妹把租约放进铁盒。')
  assert.equal(s.calls.length, 1)
})

test('无阶段旧稿同一单集路径不出现阶段字段，仍按原集纲写作', async t => {
  const s = await setup(t)
  const p = s.project
  s.put(summaryOf(p), '旧稿约定。')
  let doc = emptyMap(p)
  doc = setField(doc, 'core', '旧稿前提。')
  doc = setField(doc, 'endpoint', '旧稿终点。', { position:{ season:1, episode:9 } })
  doc = setEpisodePlan(doc, { season:1, episode:5, fields:{
    from:'旧稿开头。', action:'第5集旧稿任务。', result:'旧稿结果。', defer:'', constraint:'',
  } })
  s.put(mapOf(p), serializeMap(doc, p))
  const base = { project:p, season:1, part:5, kind:'compose', revision:0, prompt:'照旧集纲写。' }
  s.setReply(async (input, output) => {
    const data = payloadOf(input)
    assert.equal('stages' in data.plan, false)
    assert.equal(data.plan.episode.action, '第5集旧稿任务。')
    assert.equal(JSON.stringify(data).includes('阶段'), false)
    output('旧稿第5集正文。')
    return { status:'written', usage:{ input:30, output:8 }, reported:'fixture' }
  })
  await s.agent.run({ ...base, operation:randomUUID() }, () => {})
  assert.equal(s.agent.room({ ...base, part:5 }).turns.at(-1).body, '旧稿第5集正文。')
})

test('有篇无篇单集写作请求分开取料：明确归属才带篇章边界，非末集不泄结果，末集带当前揭露不带后续答案', async t => {
  const s = await setup(t)
  const p = s.project
  s.put(summaryOf(p), '本季约定：欠条必须有个去处。')
  let doc = emptyMap(p)
  doc = setField(doc, 'core', '妹妹要在月底前保住住处。')
  doc = setField(doc, 'endpoint', '第15集拿到新租约。', { position:{ season:1, episode:15 } })
  doc = setStage(doc, { range:{ start:{ season:1, episode:1 }, end:{ season:1, episode:15 } }, name:'失去住处', fields:{
    goal:'第一阶段目标：先拿到新租约。', completion:'第一阶段完成标志：租约到手。',
  } })
  doc = setArc(doc, { stageId:doc.entries.find(entry => entry.kind === 'stage').id,
    range:{ start:{ season:1, episode:1 }, end:{ season:1, episode:10 } }, name:'住处篇', fields:{
      goal:'先解决今晚住处。', turn:'房东掏出欠条。', result:'拿到能过夜的钥匙。', cost:'欠条转到姐妹名下。',
      promise:'欠条会兑现。', reveal:'房东只是经手人。', later:'父亲把欠条交给谁。',
      impact:'妹妹背着债务。', character:'妹妹从躲事转为交底。', emotion:'紧张里带一点解脱。',
    } })
  const stageId = doc.entries.find(entry => entry.kind === 'stage').id
  doc = setArc(doc, { stageId, range:{ start:{ season:1, episode:11 }, end:{ season:1, episode:15 } }, name:'债务篇', fields:{
    goal:'撑过月底的催债。', result:'债务暂时缓住。', later:'债主背后是谁。',
  } })
  const [homeArc, debtArc] = doc.entries.filter(entry => entry.layer === 'arc')
  doc = setEpisodePlan(doc, { season:1, episode:5, fields:{ action:'第5集独立手写找住处。', result:'先问房东。' } })
  doc = setEpisodePlan(doc, { season:1, episode:10, fields:{ action:'第10集拿钥匙。', result:'钥匙到手。' } })
  doc = setEpisodePlan(doc, { season:1, episode:12, fields:{ action:'第12集被催债。', result:'暂时脱身。' } })
  doc = setEpisodeArc(doc, 1, 10, homeArc.id)
  doc = setEpisodeArc(doc, 1, 12, debtArc.id)
  s.put(mapOf(p), serializeMap(doc, p))

  s.setReply(async (input, output) => {
    const data = payloadOf(input)
    assert.equal('arc' in data.plan, false)
    assert.equal(data.plan.stages.length, 1)
    assert.equal(data.plan.episode.action, '第5集独立手写找住处。')
    const wire = JSON.stringify(data)
    assert.equal(wire.includes('住处篇'), false)
    assert.equal(wire.includes('拿到能过夜的钥匙'), false)
    assert.equal(wire.includes('父亲把欠条交给谁'), false)
    assert.equal(wire.includes('plan.arc'), false)
    output('第5集正文：按独立集纲写。')
    return { status:'written', usage:{ input:60, output:20 }, reported:'fixture' }
  })
  const op5 = randomUUID()
  await s.agent.run({ project:p, season:1, part:5, kind:'compose', revision:0, operation:op5, prompt:'写第5集。' }, () => {})
  assert.equal((await s.agent.accept({ project:p, season:1, part:5, kind:'compose', revision:0,
    operation:op5, text:s.agent.room({ project:p, season:1, part:5 }).turns.at(-1).body })).ok, true)

  s.setReply(async (input, output) => {
    const data = payloadOf(input)
    assert.equal(data.plan.arc.name, '住处篇')
    assert.equal(data.plan.arc.goal, '先解决今晚住处。')
    assert.equal(data.plan.arc.emotion, '紧张里带一点解脱。')
    assert.equal(data.plan.arc.result, '拿到能过夜的钥匙。')
    assert.equal(data.plan.arc.cost, '欠条转到姐妹名下。')
    assert.equal(data.plan.arc.promise, '欠条会兑现。')
    assert.equal(data.plan.arc.reveal, '房东只是经手人。')
    assert.equal(data.plan.arc.turn, '房东掏出欠条。')
    assert.equal(data.plan.arc.impact, '妹妹背着债务。')
    assert.equal(data.plan.arc.character, '妹妹从躲事转为交底。')
    const wire = JSON.stringify(data.plan)
    assert.equal(wire.includes('父亲把欠条交给谁'), false)
    assert.equal(wire.includes('债务篇'), false)
    assert.match(input.messages[0].content, /plan\.arc 是本集明确主要归属篇章的必要边界/)
    assert.match(input.messages[0].content, /不提前揭示留待后续的答案/)
    assert.match(input.messages[0].content, /没有 plan\.arc 时照常/)
    output('第10集正文：按住处篇末集收束。')
    return { status:'written', usage:{ input:61, output:21 }, reported:'fixture' }
  })
  const op10 = randomUUID()
  await s.agent.run({ project:p, season:1, part:10, kind:'compose', revision:0, operation:op10, prompt:'写第10集。' }, () => {})
  assert.equal((await s.agent.accept({ project:p, season:1, part:10, kind:'compose', revision:0,
    operation:op10, text:s.agent.room({ project:p, season:1, part:10 }).turns.at(-1).body })).ok, true)

  s.setReply(async (input, output) => {
    const data = payloadOf(input)
    assert.equal(data.plan.arc.name, '债务篇')
    assert.equal(data.plan.arc.goal, '撑过月底的催债。')
    const wire = JSON.stringify(data.plan)
    assert.equal(wire.includes('债务暂时缓住'), false)
    assert.equal(wire.includes('债主背后是谁'), false)
    assert.equal(wire.includes('住处篇'), false)
    output('第12集正文：按债务篇中段写。')
    return { status:'written', usage:{ input:62, output:22 }, reported:'fixture' }
  })
  await s.agent.run({ project:p, season:1, part:12, kind:'compose', revision:0, operation:randomUUID(), prompt:'写第12集。' }, () => {})
  assert.equal(s.agent.room({ project:p, season:1, part:12 }).turns.at(-1).body, '第12集正文：按债务篇中段写。')
})

test('单集写作请求随篇章目标与阶段边界 A/B 更新，非末集仍不取完成信息', async t => {
  const s = await setup(t)
  const p = s.project
  s.put(summaryOf(p), '本季约定：欠条有个去处。')
  let doc = emptyMap(p)
  doc = setField(doc, 'core', '妹妹要保住住处。')
  doc = setField(doc, 'endpoint', '第15集拿到新租约。', { position:{ season:1, episode:15 } })
  doc = setStage(doc, { range:{ start:{ season:1, episode:1 }, end:{ season:1, episode:10 } },
    name:'失去住处', fields:{
      goal:'阶段目标A', turns:'阶段转折秘密', completion:'阶段完成秘密',
      promise:'阶段承诺秘密', unfinished:'', next:'',
    } })
  const stageId = doc.entries.find(entry => entry.kind === 'stage').id
  const arcFields = {
    goal:'篇章目标A', turn:'篇章转折秘密', result:'结果秘密', cost:'代价秘密', promise:'承诺秘密',
    reveal:'揭露秘密', later:'后续答案秘密', impact:'影响秘密', character:'人物变化秘密', emotion:'紧张',
  }
  doc = setArc(doc, { stageId, range:{ start:{ season:1, episode:1 }, end:{ season:1, episode:6 } },
    name:'住处篇', fields:arcFields })
  const homeArc = doc.entries.find(entry => entry.kind === 'arc')
  doc = setEpisodePlan(doc, { season:1, episode:5, fields:{ action:'第5集去借钥匙。' } })
  doc = setEpisodeArc(doc, 1, 5, homeArc.id)
  s.put(mapOf(p), serializeMap(doc, p))
  let captured = null
  s.setReply(async (input, output) => {
    captured = payloadOf(input)
    output('第5集正文。')
    return { status:'written', usage:{ input:20, output:6 }, reported:'fixture' }
  })
  const request = { project:p, season:1, part:5, kind:'compose', revision:0,
    operation:randomUUID(), prompt:'写第5集。' }
  await s.agent.run(request, () => {})
  const first = captured
  assert.equal(first.plan.arc.goal, '篇章目标A')
  assert.equal(first.plan.arc.emotion, '紧张')
  assert.deepEqual(first.plan.arc.boundary, { start:{ season:1, episode:1 }, end:{ season:1, episode:6 } })
  assert.deepEqual(first.plan.stages[0].boundary, { start:{ season:1, episode:1 }, end:{ season:1, episode:10 } })
  const wireA = JSON.stringify(first)
  for (const hidden of ['篇章转折秘密', '结果秘密', '代价秘密', '承诺秘密', '揭露秘密',
    '后续答案秘密', '影响秘密', '人物变化秘密', '阶段完成秘密', '阶段转折秘密'])
    assert.equal(wireA.includes(hidden), false, hidden)

  const changedArc = { ...arcFields, goal:'篇章目标B' }
  const docB = setStage(setArc(doc, { id:homeArc.id, stageId,
    range:{ start:{ season:1, episode:1 }, end:{ season:1, episode:6 } },
    name:'住处篇', fields:changedArc }),
  { id:stageId, range:{ start:{ season:1, episode:1 }, end:{ season:1, episode:8 } },
    name:'失去住处', fields:{
      goal:'阶段目标A', turns:'阶段转折秘密', completion:'阶段完成秘密',
      promise:'阶段承诺秘密', unfinished:'', next:'',
    } })
  s.put(mapOf(p), serializeMap(docB, p))
  const partRoom = () => s.agent.room({ project:p, season:1, part:5 })
  await s.agent.run({ ...request, operation:randomUUID(),
    after:partRoom().turns.at(-1)?.operation ?? null }, () => {})
  const second = captured
  assert.notEqual(JSON.stringify(second), JSON.stringify(first))
  assert.equal(second.plan.arc.goal, '篇章目标B')
  assert.deepEqual(second.plan.arc.boundary, { start:{ season:1, episode:1 }, end:{ season:1, episode:6 } })
  assert.deepEqual(second.plan.stages[0].boundary, { start:{ season:1, episode:1 }, end:{ season:1, episode:8 } })
  const wireB = JSON.stringify(second)
  assert.equal(wireB.includes('篇章目标A'), false)
  for (const hidden of ['结果秘密', '阶段完成秘密', '后续答案秘密'])
    assert.equal(wireB.includes(hidden), false, hidden)
})

test('写作生成记录明确条目引用，采用时随正式稿保存，重开仍可按版本核对', async t => {
  const s = await setup(t)
  const p = s.project
  s.put(summaryOf(p), '本季约定：欠条决定住处。')
  let doc = emptyMap(p)
  doc = setField(doc, 'core', '欠条决定一家人的住处。')
  doc = setEpisodePlan(doc, { season:1, episode:1, fields:{
    from:'开场。', action:'第1集烧欠条。', result:'债主失去凭据。', defer:'', constraint:'',
  } })
  doc = setEpisodePlan(doc, { season:1, episode:7, fields:{
    from:'第1集烧欠条的结果。', action:'第7集债主上门。', result:'凭据说不清。', defer:'', constraint:'',
  }, dependencies:resolveEpisodeDependencies(doc, 1, [1], 7) })
  const mapText = serializeMap(doc, p)
  s.put(mapOf(p), mapText)
  s.put(episode(p, 1), '第1集正文：欠条烧了。')
  s.setReply(async (input, output) => {
    output('第7集正文：债主拿不出欠条。')
    return { status:'written', usage:{ input:30, output:10 }, reported:'fixture' }
  })
  const base = { project:p, season:1 }
  const op = randomUUID()
  await s.agent.run({ ...base, part:7, kind:'compose', revision:0, operation:op, prompt:'按集纲写第7集。' }, () => {})
  const turn = s.agent.room({ ...base, part:7 }).turns.at(-1)
  const ep1 = episodeEntryAt(doc, 1, 1)
  const ep7 = episodeEntryAt(doc, 1, 7)
  assert.ok(Array.isArray(turn.planReferences) && turn.planReferences.length >= 2)
  const ref1 = turn.planReferences.find(ref => ref.target.entry === ep1.id)
  const ref7 = turn.planReferences.find(ref => ref.target.entry === ep7.id)
  assert.ok(ref1 && ref7)
  assert.equal(ref1.target.project, p)
  assert.equal(ref1.target.season, 1)
  assert.equal(ref1.target.document, 'map')
  assert.equal(ref1.revision.number, ep1.revision)
  assert.equal(typeof ref1.revision.meaning, 'string')
  assert.equal(ref1.revision.meaning.length > 0, true)
  assert.equal(turn.dependencies.some(dep => dep.target?.entry), false,
    '条目引用单列，不能混入正式稿目标依赖')
  assert.equal((await s.agent.accept({ ...base, part:7, operation:op, text:turn.body })).ok, true)
  const saved = s.pageOf(episode(p, 7))
  assert.deepEqual(saved.receipt.references, turn.planReferences)
  const reopened = s.reopen()
  const reread = reopened.room({ ...base, part:7 }).turns.find(one => one.operation === op)
  assert.deepEqual(reread.planReferences, turn.planReferences)
  assert.deepEqual(s.pageOf(episode(p, 7)).receipt.references, turn.planReferences)
})
