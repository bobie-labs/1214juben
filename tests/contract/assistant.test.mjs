import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { stream } from '../../apps/desktop/ui/bridge/assistant.mjs'
import { eventsFor } from '../../apps/desktop/agent/events.mjs'

const project = randomUUID()
const context = { project, season:1 }
const request = (kind, after) => ({ ...context, operation:randomUUID(), kind, after, prompt:'父亲确实已故。' })

function setup(t) {
  const journal = openJournal(':memory:')
  t.after(journal.close)
  const pages = new Map()
  const books = [{ id:project, title:'末班车', market:'CN' }]
  const saved = new Map()
  const sent = []
  const keyOf = target => target.project===project && (target.season??1)===1 && target.episode===undefined
    ? target.document : JSON.stringify([target.project,target.season??null,target.episode??null,target.document??null])
  const blank = target => ({
    revision:{ entry:target.document ?? 'ep'+(target.episode ?? ''),number:0 }, status:'empty', text:'',
  })
  const pageOf = target => pages.get(keyOf(target)) ?? blank(target)
  function put(target, text, { restored_from } = {}) {
    const current = pageOf(target)
    const record = { revision:{ ...current.revision, number:(current.revision?.number ?? 0)+1 }, status:'saved', text,
      receipt:{ operation:randomUUID(), target, ...(restored_from ? { restored_from } : {}) } }
    pages.set(keyOf(target), record)
    return record
  }
  async function shelf({ action, target, operation, base, text, dependencies = [] }) {
    const ok = value => ({ ok:true, value })
    if (action === 'list') return ok(books)
    if (action === 'read') return ok(pageOf(target))
    const prior = saved.get(operation)
    if (prior) {
      if (prior.key === keyOf(target) && prior.text === text && prior.base === base?.number) return ok(prior.page)
      return { ok:false, value:{ code:'operation_conflict' } }
    }
    const current = pageOf(target)
    if (base.number !== current.revision.number) return { ok:false,value:{code:'edited'} }
    const stale = dependencies.some(dep => !dep?.target || dep.target.project !== target.project ||
      (pageOf(dep.target).revision?.number ?? 0) !== dep.revision?.number)
    if (stale) return { ok:false,value:{code:'stale_inputs'} }
    const page = { revision:{ ...base,number:base.number+1 },status:'saved', text, receipt:{operation, target} }
    pages.set(keyOf(target), page)
    saved.set(operation,{ key:keyOf(target), text, base:base.number, page })
    return ok(page)
  }
  const write = async ({messages}, output) => {
    sent.push(messages)
    output('第')
    output('一场')
    return { status:'written',usage:{input:100,output:2} }
  }
  const make = (model=write) => studioAgent({ shelf,journal,write:model,research:market=>({
    boards:[{ id:'hot', status:'current', name:market, day:'2026-12-14', scope:'只热度' }],
    works:[{ title:'样本', tags:['奇幻'], ranks:[{board:'hot',rank:1}] }],
  }) })
  return { agent:make(), make, sent, pages, journal, books, put, pageOf }
}

test('作者先说一句，提案不当事实，重送和重开不再调用，另一季不串', async t => {
  const { agent, make, sent, pages } = setup(t)
  const req = request('ideas')
  const frames = []
  await agent.run(req, event=>frames.push(event))
  assert.deepEqual(frames.map(e=>e.type),['RUN_STARTED','TEXT_MESSAGE_START','TEXT_MESSAGE_CONTENT',
    'TEXT_MESSAGE_CONTENT','TEXT_MESSAGE_END','RUN_FINISHED'])
  assert.match(sent[0][1].content,/样本/)
  await make().run(req, ()=>{})
  await assert.rejects(agent.run({...req,prompt:'另一件事'},()=>{}))
  assert.equal(sent.length,1)
  assert.deepEqual(agent.room({...context,season:2}).turns,[])
  assert.deepEqual(agent.room({...context,project:randomUUID()}).turns,[])
  assert.equal(agent.room(context).turns[0].body,'第一场')
  assert.equal(pages.size,0)
})

test('没有确认的建议不进入简报；已删掉的建议不再进入总结', async t => {
  const { agent, sent } = setup(t)
  const talk = request('talk')
  const brief = request('brief',talk.operation)
  await agent.run(talk,()=>{})
  await agent.run(brief,()=>{})
  assert.ok(sent[1].some(m=>m.content===talk.prompt))
  assert.ok(sent[1].every(m=>m.role!=='assistant'))
  await agent.accept({...brief,text:'码头现在是夜晚。'})
  await agent.run(request('summary',brief.operation),()=>{})
  assert.ok(sent[2].every(m=>m.role!=='assistant'))
  assert.ok(sent[2].some(m=>m.content.includes('码头现在是夜晚。')))
})

test('手改简报保留作者纠正的位置，去掉的猜想不会作为对照材料再发给模型',async t=>{
  const {make}=setup(t)
  const calls=[]
  const agent=make(async ({messages},output)=>{
    calls.push(messages)
    output('姐妹搬家。\n也许在季末揭晓秘密。\n妹妹知道真相。')
    return {status:'written'}
  })
  const brief=request('brief')
  await agent.run(brief,()=>{})
  const text='姐妹搬家。\r\n姐姐始终不知情。\r\n妹妹知道真相。'
  await agent.accept({...brief,text})
  await agent.run(request('summary',brief.operation),()=>{})
  const material=JSON.parse(calls[1][1].content.split('\n').at(-1))
  const edits=JSON.parse(calls[1].at(-1).content.split('\n').at(-1))
  assert.deepEqual(material.brief,[{line:1,text:'姐妹搬家。'},{line:3,text:'妹妹知道真相。'}])
  assert.deepEqual(edits,[{line:2,text:'姐姐始终不知情。'}])
  assert.equal(calls[1].at(-1).role,'user')
  assert.ok(calls[1].at(-1).content.startsWith(request('summary').prompt))
  assert.equal(calls[1].filter(m=>m.content.includes('姐姐始终不知情。')).length,1)
  assert.doesNotMatch(JSON.stringify(calls[1]),/季末揭晓/)
})

test('确认简报后停用原手记，删行、手改和对话中的简报都不会把旧设想带入总结',async t=>{
  for (const [kind,approved] of [['brief','请保留她一直在少年宫上班。'],['talk','给弟弟调琴。'],['brief','开了琴行。']]) {
    const {make,pages}=setup(t)
    const note={revision:{entry:'inspiration',number:1},status:'saved',text:'辞职开了琴行。'}
    pages.set('inspiration',note)
    const calls=[]
    const agent=make(async ({messages},emit)=>{
      calls.push(messages)
      emit('开了琴行。\n给弟弟调琴。')
      return {status:'written'}
    })
    const draft=request(kind)
    await agent.run(draft,()=>{})
    assert.match(JSON.stringify(calls[0]),/辞职开了琴行/)
    await agent.accept({...draft,text:approved,asBrief:kind==='talk'})
    await agent.run(request('summary',draft.operation),()=>{})
    const [proposal,summary]=agent.room(context).turns
    assert.equal(summary.briefOperation,draft.operation)
    assert.equal(proposal.briefOperation,undefined)
    const sent=JSON.stringify(calls[1])
    assert.doesNotMatch(sent,/辞职/)
    assert.equal(sent.includes('琴行'),approved.includes('琴行'))
    assert.ok(sent.includes(approved))
    assert.equal(pages.get('inspiration').text,note.text)
  }
})

test('只删行不把剩下的旧提议当成作者新增的设定',async t=>{
  const {make}=setup(t)
  const calls=[]
  const agent=make(async ({messages},output)=>{
    calls.push(messages)
    output('船长还在等。\n船也许会回来。')
    return {status:'written'}
  })
  const brief=request('brief')
  await agent.run(brief,()=>{})
  await agent.accept({...brief,text:'船长还在等。'})
  const summary=request('summary',brief.operation)
  await agent.run(summary,()=>{})
  assert.equal(calls[1].at(-1).content,summary.prompt)
  assert.match(calls[1][1].content,/船长还在等/)
  assert.doesNotMatch(JSON.stringify(calls[1]),/船也许会回来/)
})

test('自然语言要简报，先看到可编辑候选，重开也不重写，只有确认才能写入简报',async t=>{
  const {make,pages}=setup(t)
  const sent=[]
  const talk={...request('talk'),prompt:'我决定选第二个，改妹妹。总结吧。'}
  const answer='创作简报\n你定下的\n妹妹经营照相馆。'
  const write=async({messages},put)=>{
    sent.push(messages)
    put('创作')
    put('简报\n')
    put(answer.slice(5))
    return {status:'written'}
  }
  await make(write).run(talk,()=>{})
  assert.equal(pages.size,0)
  const agent=make(write)
  await agent.run(talk,()=>{})
  assert.equal(sent.length,1)
  const [candidate]=agent.room(context).turns
  assert.doesNotMatch(sent[0][1].content,/中国|season/)
  assert.match(sent[0][0].content,/目标读者在中国/)
  assert.ok(candidate.meta.offer)
  assert.equal(candidate.body,answer)
  assert.deepEqual(candidate.meta.briefBase,{entry:'brief',number:0})
  await assert.rejects(agent.accept({...talk,text:answer}))
  const saved=await agent.accept({...talk,asBrief:true,text:'妹妹经营照相馆，周一休息。'})
  assert.ok(saved.ok)
  await agent.run(request('summary',talk.operation),()=>{})
  assert.equal(sent.length,2)
  assert.match(sent.at(-1).at(-1).content,/周一休息/)
  assert.equal(pages.has('inspiration'),false)
})

test('作者在整理前选择方案，附上刚才的提案。只讨论不自动采用，并发手改不能覆盖',async t=>{
  const {make,pages}=setup(t)
  const calls=[]
  const write=async({messages},put)=>{
    calls.push(messages)
    put('第二个，暗房洗出陌生人。')
    return {status:'written'}
  }
  const agent=make(write)
  const ideas=request('ideas')
  await agent.run(ideas,()=>{})
  const pick={...request('brief',ideas.operation),prompt:'选第二条，改成妹妹。',responded:true}
  await agent.run(pick,()=>{})
  assert.ok(calls[1].some(m=>m.role==='assistant' && m.content.includes('暗房')))
  const later={...request('talk',pick.operation),prompt:'先别总结，第二条会不会很俗？'}
  await agent.run(later,()=>{})
  assert.ok(calls[2].some(m=>m.role==='user' && m.content===pick.prompt))
  const reply=agent.room(context).turns.at(-1)
  assert.ok(!reply.meta.offer)
  assert.equal(pages.size,0)
  pages.set('brief',{revision:{entry:'brief',number:1},text:'另一窗口的手改'})
  const adopted=await agent.accept({...later,asBrief:true,text:'作者选中这一段'})
  assert.equal(adopted.ok,false)
  assert.equal(pages.get('brief').text,'另一窗口的手改')
})

test('截断的简报不能用作确认，也不能覆盖简报',async t=>{
  const {make,pages}=setup(t)
  const agent=make(async(_req,put)=>{
    put('创作简报\n还没写完')
    return {status:'truncated'}
  })
  const talk=request('talk')
  await agent.run(talk,()=>{})
  assert.ok(!agent.room(context).turns[0].meta.offer)
  await assert.rejects(agent.accept({...talk,asBrief:true,text:'试图采用'}))
  assert.equal(pages.size,0)
})

test('核对简报后才写总结，手改蓝漆真正进入请求。交卷时发现更新保住新稿', async t => {
  const { agent, sent, pages } = setup(t)
  const brief = request('brief')
  const run = req => agent.run(req,()=>{})
  await run(brief)
  const summary = request('summary',brief.operation)
  await assert.rejects(run(summary))
  assert.equal(sent.length,1)
  await agent.accept({...brief,text:'票角有蓝漆'})
  await run(summary)
  assert.match(sent[1].at(-1).content,/票角有蓝漆/)
  assert.equal(pages.has('summary'),false)
  pages.set('summary',{revision:{entry:'summary',number:1},text:'作者抢先写好'})
  const result = await agent.accept({ ...summary, text:'我的总结' })
  assert.equal(result.value.code,'edited')
  assert.equal(pages.get('summary').text,'作者抢先写好')
  assert.equal(agent.room(context).turns.at(-1).body,'第一场')
})

test('中途停止仍能取到作者输入和流过的字，但不能当成完整简报采用', async t => {
  const { make, pages } = setup(t)
  const stop = new AbortController()
  const agent = make(async (_,write) => { write('前半句'); stop.abort(); return { status:'written' } })
  const brief = request('brief')
  await agent.run(brief,()=>{},stop.signal)
  const turn = make().room(context).turns[0]
  assert.equal(turn.prompt,brief.prompt)
  assert.equal(turn.state,'stopped')
  assert.equal(turn.body,'前半句')
  await assert.rejects(agent.accept({...brief,text:turn.body}))
  assert.equal(pages.size,0)
})

test('采用并手改总结后对话与选题按当版资料，旧讨论不复活；同版承接、同字恢复退出且旧历史仍可读可重放', async t => {
  const { make, put, pages } = setup(t)
  const note = { ...context, document:'inspiration' }
  const summary = { ...context, document:'summary' }
  put(note, '手记旧说：姐姐知道号码。')
  const calls = []
  let reply = ''
  const agent = make(async ({messages}, emit) => {
    calls.push(messages)
    emit(reply)
    return { status:'written' }
  })
  const run = req => agent.run(req, ()=>{})

  const oldTalk = { ...request('talk'), prompt:'旧问题：姐姐知道号码吗？' }
  reply = '旧答复：姐姐知道号码。'
  await run(oldTalk)
  const oldBrief = { ...request('brief', oldTalk.operation), prompt:'聊完了，先给我一份简报核对。' }
  reply = '旧提案：姐姐知道号码。\n可以这样补：雨夜。'
  await run(oldBrief)
  assert.equal((await agent.accept({ ...oldBrief, text:'旧版简报：姐姐知道号码。' })).ok, true)
  const oldSummary = { ...request('summary', oldBrief.operation), prompt:'照刚才确认的简报写灵感总结。' }
  reply = '总结一：姐姐知道号码。'
  await run(oldSummary)
  assert.equal((await agent.accept({ ...oldSummary, text:'总结一：姐姐知道号码。' })).ok, true)
  assert.equal(pages.get('summary').text, '总结一：姐姐知道号码。')

  put(summary, '总结二：姐姐始终不知道号码。')
  assert.equal(pages.get('summary').revision.number, 2)
  const talk = { ...request('talk', oldSummary.operation), prompt:'按现在的设定，姐姐到底知不知道号码？' }
  reply = '新答复：姐姐始终不知道号码。'
  await run(talk)
  let sent = JSON.stringify(calls.at(-1))
  assert.ok(sent.includes('总结二：姐姐始终不知道号码。'))
  for (const old of ['手记旧说', '总结一：姐姐知道号码', '旧问题', '旧答复', '旧提案', '旧版简报'])
    assert.equal(sent.includes(old), false, old)

  const ideas = { ...request('ideas', talk.operation), prompt:'按现在的设定帮我推荐方向。' }
  reply = '新选题答复：第一场在雨夜码头。'
  await run(ideas)
  sent = JSON.stringify(calls.at(-1))
  assert.ok(sent.includes('总结二：姐姐始终不知道号码。'))
  assert.ok(sent.includes(talk.prompt) && sent.includes('新答复：姐姐始终不知道号码。'))
  assert.equal(sent.includes('旧答复') || sent.includes('旧问题'), false)

  const pick = { ...request('talk', ideas.operation), prompt:'照第二项，改成妹妹始终不知道。' }
  reply = '改口答复：妹妹始终不知道。'
  await run(pick)
  sent = JSON.stringify(calls.at(-1))
  assert.ok(sent.includes(talk.prompt) && sent.includes('新答复：姐姐始终不知道号码。'))
  assert.ok(sent.includes(ideas.prompt) && sent.includes('新选题答复：第一场在雨夜码头。'))
  assert.equal(sent.includes('旧答复') || sent.includes('旧问题'), false)

  put(summary, '总结二：姐姐始终不知道号码。', { restored_from:2 })
  assert.equal(pages.get('summary').revision.number, 3)
  const restored = { ...request('talk', pick.operation), prompt:'恢复后继续聊。' }
  reply = '恢复后答复：妹妹始终不知道。'
  await run(restored)
  sent = JSON.stringify(calls.at(-1))
  assert.ok(sent.includes('总结二：姐姐始终不知道号码。'))
  for (const old of ['旧答复', '新答复', '新选题答复', '改口答复', '旧问题', '旧提案'])
    assert.equal(sent.includes(old), false, old)

  const history = agent.room(context).turns
  for (const body of ['旧答复：姐姐知道号码。', '旧提案：姐姐知道号码。\n可以这样补：雨夜。',
    '总结一：姐姐知道号码。', '新答复：姐姐始终不知道号码。', '恢复后答复：妹妹始终不知道。'])
    assert.ok(history.some(turn => turn.body === body), body)

  const writes = calls.length
  const frames = []
  await make(async () => { throw new Error('重放不应再调用模型') }).run(restored, event => frames.push(event.type))
  assert.equal(calls.length, writes)
  assert.equal(frames[0], 'RUN_STARTED')
  assert.equal(frames.at(-1), 'RUN_FINISHED')
  assert.equal(frames.includes('RUN_ERROR'), false)
})

test('无总结时手记与原讨论保留，未采纳总结不生效；正式总结出现后旧讨论与候选退出', async t => {
  const { make, journal, put } = setup(t)
  const note = { ...context, document:'inspiration' }
  put(note, '手记：妹妹怕黑。')
  const calls = []
  const agent = make(async ({messages}, emit) => {
    calls.push(messages)
    emit('新聊答复')
    return { status:'written' }
  })
  const legacyOp = randomUUID()
  const legacy = { ...context, operation:legacyOp, kind:'talk', prompt:'旧式讨论：她怕黑吗？', after:null,
    target:note, base:{ entry:'inspiration', number:1 },
    dependencies:[{ target:note, revision:{ entry:'inspiration', number:1 } }] }
  assert.equal(journal.begin({ ...legacy, input:JSON.stringify(legacy) }), null)
  journal.record(legacyOp, 'written', '旧式答复：她怕黑。', {})
  const rejectedOp = randomUUID()
  const rejected = { ...context, operation:rejectedOp, kind:'summary', prompt:'写总结', after:legacyOp,
    target:{ ...context, document:'summary' }, base:{ entry:'summary', number:0 }, dependencies:[] }
  journal.begin({ ...rejected, input:JSON.stringify(rejected) })
  journal.record(rejectedOp, 'written', '未采纳总结：妹妹不怕黑。', {})

  const talk = { ...request('talk', rejectedOp), prompt:'再聊聊她怕什么。' }
  await agent.run(talk, ()=>{})
  let sent = JSON.stringify(calls.at(-1))
  assert.ok(sent.includes('手记：妹妹怕黑。'))
  assert.ok(sent.includes('旧式讨论：她怕黑吗？') && sent.includes('旧式答复：她怕黑。'))
  assert.equal(sent.includes('未采纳总结：妹妹不怕黑。'), false)
  assert.ok(agent.room(context).turns.some(turn => turn.body === '未采纳总结：妹妹不怕黑。'))

  put({ ...context, document:'summary' }, '正式总结：妹妹从未怕黑。')
  const ideas = { ...request('ideas', talk.operation), prompt:'现在帮我找方向。' }
  await agent.run(ideas, ()=>{})
  sent = JSON.stringify(calls.at(-1))
  assert.ok(sent.includes('正式总结：妹妹从未怕黑。'))
  for (const old of ['手记：妹妹怕黑。', '旧式讨论', '旧式答复', '新聊答复', '未采纳总结', '再聊聊她怕什么'])
    assert.equal(sent.includes(old), false, old)
  assert.ok(agent.room(context).turns.some(turn => turn.body === '旧式答复：她怕黑。'))
})

test('旧式答复在总结出现后不能转存为简报，当版提案仍可转简报并展开为总结', async t => {
  const { make, journal, put, pageOf } = setup(t)
  const note = { ...context, document:'inspiration' }
  put(note, '手记：妹妹怕黑。')
  let reply = '新答复：妹妹从未怕黑。'
  const calls = []
  const agent = make(async ({messages}, emit) => {
    calls.push(messages)
    emit(reply)
    return { status:'written' }
  })
  const legacyOp = randomUUID()
  const legacy = { ...context, operation:legacyOp, kind:'talk', prompt:'旧式讨论：她怕黑吗？', after:null,
    target:note, base:{ entry:'inspiration', number:1 },
    dependencies:[{ target:note, revision:{ entry:'inspiration', number:1 } }] }
  journal.begin({ ...legacy, input:JSON.stringify(legacy) })
  journal.record(legacyOp, 'written', '旧式答复：她怕黑。', { briefBase:{ entry:'brief', number:0 }, offer:true })
  put({ ...context, document:'summary' }, '正式总结：妹妹从未怕黑。')
  const rejected = await agent.accept({ ...legacy, asBrief:true, text:'旧式答复：她怕黑。' })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.value.code, 'stale_inputs')
  assert.equal(pageOf({ ...context, document:'brief' }).status, 'empty')

  const facts = { ...request('talk', legacyOp), prompt:'按正式总结再聊一句。' }
  await agent.run(facts, ()=>{})
  let sent = JSON.stringify(calls.at(-1))
  assert.ok(sent.includes('正式总结：妹妹从未怕黑。'))
  assert.equal(sent.includes('旧式答复'), false)
  const accepted = await agent.accept({ ...facts, asBrief:true, text:'新简报：妹妹从未怕黑。' })
  assert.equal(accepted.ok, true)
  assert.equal(pageOf({ ...context, document:'brief' }).text, '新简报：妹妹从未怕黑。')

  reply = '新总结：妹妹从未怕黑。'
  const summary = { ...request('summary', facts.operation), prompt:'照刚才确认的简报写灵感总结。' }
  await agent.run(summary, ()=>{})
  sent = JSON.stringify(calls.at(-1))
  assert.ok(sent.includes('新简报：妹妹从未怕黑。'))
  for (const old of ['手记：妹妹怕黑。', '旧式答复', '正式总结：妹妹从未怕黑。'])
    assert.equal(sent.includes(old), false, old)
  assert.equal((await agent.accept({ ...summary, text:reply })).ok, true)
  assert.equal(pageOf({ ...context, document:'summary' }).text, '新总结：妹妹从未怕黑。')
})

test('手改或同字恢复总结后旧答复与旧简报都不能存为新简报', async t => {
  for (const [kind, text, label] of [['talk', '答复：姐姐知道号码。', '旧答复'], ['brief', '提案：姐姐知道号码。', '旧简报']])
    for (const change of ['手改', '同字恢复']) await t.test(label + change, async t => {
      const { make, put, pageOf } = setup(t)
      const summary = { ...context, document:'summary' }
      put(summary, '总结一：姐姐知道号码。')
      const calls = []
      const agent = make(async ({messages}, emit) => {
        calls.push(messages)
        emit(text)
        return { status:'written' }
      })
      const draft = { ...request(kind), prompt:kind === 'brief' ? '整理简报。' : '按总结聊一句。' }
      await agent.run(draft, ()=>{})
      assert.ok(JSON.stringify(calls.at(-1)).includes('总结一：姐姐知道号码。'))
      if (change === '手改') put(summary, '总结二：姐姐始终不知道号码。')
      else put(summary, '总结一：姐姐知道号码。', { restored_from:1 })
      assert.equal(pageOf(summary).revision.number, 2)
      const rejected = await agent.accept({ ...draft, ...(kind === 'talk' ? { asBrief:true } : {}), text })
      assert.equal(rejected.ok, false)
      assert.equal(rejected.value.code, 'stale_inputs')
      assert.equal(pageOf({ ...context, document:'brief' }).status, 'empty')
      assert.equal(pageOf(summary).text, change === '手改' ? '总结二：姐姐始终不知道号码。' : '总结一：姐姐知道号码。')
    })
})

test('整理简报写总结只展开当次确认的简报，不重发旧总结或旧讨论；受理后改总结不能沿用旧提案', async t => {
  await t.test('当次确认展开', async t => {
    const { make, put, pageOf } = setup(t)
    const summary = { ...context, document:'summary' }
    put({ ...context, document:'inspiration' }, '手记旧设定：姐姐知道号码。')
    put(summary, '早期总结原文：姐姐知道号码。')
    let reply = '提案第一行：姐姐始终不知道号码。\n可以这样补：码头旧建议。\n还没聊到：结局留白。'
    const calls = []
    const agent = make(async ({messages}, emit) => {
      calls.push(messages)
      emit(reply)
      return { status:'written' }
    })
    const brief = { ...request('brief'), prompt:'聊完了，先给我一份简报核对。' }
    await agent.run(brief, ()=>{})
    const approved = await agent.accept({ ...brief, text:'提案第一行：姐姐始终不知道号码。\n可以这样补：改在雨夜。' })
    assert.equal(approved.ok, true)
    reply = '新总结正文：姐姐始终不知道号码。'
    const summaryTurn = { ...request('summary', brief.operation), prompt:'照刚才确认的简报写灵感总结。' }
    await agent.run(summaryTurn, ()=>{})
    const sent = JSON.stringify(calls.at(-1))
    assert.ok(sent.includes('提案第一行：姐姐始终不知道号码。'))
    assert.ok(sent.includes('改在雨夜。'))
    for (const old of ['早期总结原文', '手记旧设定', '码头旧建议', '结局留白'])
      assert.equal(sent.includes(old), false, old)
    assert.ok(calls.at(-1).every(m => m.role !== 'assistant'))
    assert.equal((await agent.accept({ ...summaryTurn, text:reply })).ok, true)
    assert.equal(pageOf(summary).text, '新总结正文：姐姐始终不知道号码。')
    assert.equal(pageOf(summary).revision.number, 2)
  })
  await t.test('简报受理后改总结', async t => {
    const { make, put, pageOf } = setup(t)
    const summary = { ...context, document:'summary' }
    put(summary, '当时总结：姐姐知道号码。')
    const calls = []
    const agent = make(async ({messages}, emit) => {
      calls.push(messages)
      emit('提案：姐姐始终不知道号码。')
      return { status:'written' }
    })
    const brief = { ...request('brief'), prompt:'整理简报。' }
    await agent.run(brief, ()=>{})
    assert.equal((await agent.accept({ ...brief, text:'提案：姐姐始终不知道号码。' })).ok, true)
    put(summary, '改后总结：姐姐始终不知道号码。')
    const summaryTurn = { ...request('summary', brief.operation), prompt:'照刚才确认的简报写灵感总结。' }
    await assert.rejects(agent.run(summaryTurn, ()=>{}), /请先核对这版简报/)
    assert.equal(calls.length, 1)
    assert.equal(pageOf(summary).text, '改后总结：姐姐始终不知道号码。')
  })
})

test('同作品按季取用当版资料，前季总结只随延续带入，别的同名作品不串', async t => {
  const { make, put, books } = setup(t)
  const season1 = { ...context, season:1 }
  const season2 = { ...context, season:2 }
  put({ ...season1, document:'summary' }, '第一季约定：姐姐知道号码。')
  put({ ...season2, document:'inspiration' }, '第二季手记：妹妹回来找票。')
  const other = randomUUID()
  books.push({ id:other, title:'末班车', market:'CN' })
  put({ project:other, season:1, document:'summary' }, '同名另一部：父亲是医生。')
  const calls = []
  const agent = make(async ({messages}, emit) => {
    calls.push(messages)
    emit('第二季答复')
    return { status:'written' }
  })
  const talk = { ...season2, operation:randomUUID(), kind:'talk', prompt:'这一季怎么开场？', after:null }
  await agent.run(talk, ()=>{})
  let sent = JSON.stringify(calls.at(-1))
  assert.ok(sent.includes('第二季手记：妹妹回来找票。'))
  assert.ok(sent.includes('第一季约定：姐姐知道号码。'))
  assert.equal(sent.includes('同名另一部'), false)

  put({ ...season1, document:'summary' }, '第一季改后：姐姐始终不知道号码。')
  const next = { ...season2, operation:randomUUID(), kind:'ideas', prompt:'再给个方向。', after:talk.operation }
  await agent.run(next, ()=>{})
  sent = JSON.stringify(calls.at(-1))
  assert.ok(sent.includes('第一季改后：姐姐始终不知道号码。'))
  assert.equal(sent.includes('第一季约定：姐姐知道号码。'), false)
  assert.equal(sent.includes(talk.prompt) || sent.includes('第二季答复'), false)
})

test('AG-UI 审稿明确没有改动时可正常结束。空正文、缺结果和跨项目仍报错',async()=>{
  const req=request('review')
  const events=[]
  const emit=eventsFor(req,(event,id)=>events.push({id,event}))
  emit.start()
  emit.end('written')
  const read=async input=>stream(input,()=>assert.fail('无正文'),null,async()=>new Response(
    events.map(({id,event})=>'id: '+id+'\ndata: '+JSON.stringify(event)+'\n\n').join('')))
  assert.equal(await read(req),'written')
  await assert.rejects(read({...req,project:randomUUID()}))
  await assert.rejects(read({...req,kind:'compose'}))
  delete events.at(-1).event.result
  await assert.rejects(read(req))
})

test('AG-UI 字节切开、重复帧、漏帧、串项目或缺尾事件分别处理', async () => {
  const req = request('talk')
  const frames = []
  const emit = eventsFor(req,(event,id)=>frames.push('id: '+id+'\ndata: '+JSON.stringify(event)+'\n\n'))
  emit.start()
  emit.append('票角')
  emit.append('有漆')
  emit.end('written')
  async function read(parts) {
    const bytes = new TextEncoder().encode(parts.join(''))
    const response = new Response(new ReadableStream({ start(c) {
      for (const byte of bytes) c.enqueue(Uint8Array.of(byte))
      c.close()
    } }))
    let output = ''
    await stream(req,d=>{ output+=d },null,async ()=>response)
    return output
  }
  assert.equal(await read([ ...frames.slice(0,3), ...frames.slice(2) ]),'票角有漆')
  await assert.rejects(read(frames.filter((_,i)=>i!==3)))
  await assert.rejects(read(frames.slice(0,-1)))
  await assert.rejects(read([frames[0].replace(project,randomUUID()),...frames.slice(1)]))
})
