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
const doc = (document, season = 1, id = project) => ({ project:id, season, document })

function setup(t) {
  const journal = openJournal(':memory:')
  t.after(journal.close)
  const pages = new Map()
  const books = [{ id:project, title:'末班车', market:'CN' }]
  const hooks = {}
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
    hooks.beforeSave?.(target)
    const current = pageOf(target)
    if (base.number !== current.revision.number) return { ok:false,value:{code:'edited'} }
    const stale = dependencies.some(dep => !dep?.target || dep.target.project !== target.project ||
      JSON.stringify(pageOf(dep.target).revision) !== JSON.stringify(dep.revision))
    if (stale) return { ok:false,value:{code:'stale_inputs'} }
    const page = { revision:{ ...base,number:base.number+1 },status:'saved', text, receipt:{operation, target} }
    pages.set(keyOf(target), page)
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
  return { agent:make(), make, sent, pages, journal, books, hooks, put, pageOf }
}

function scripted(t) {
  const store = setup(t)
  const calls = []
  let reply = ''
  const agent = store.make(async ({messages}, emit) => {
    calls.push(messages)
    emit(reply)
    return { status:'written' }
  })
  async function write(kind, prompt, { after = null, body = '', ...extra } = {}) {
    const req = { ...request(kind, after), prompt, ...extra }
    reply = body
    await agent.run(req, ()=>{})
    return req
  }
  const sent = () => JSON.stringify(calls.at(-1))
  const adopt = (req, text, extra = {}) => agent.accept({ ...req, ...extra, text })
  return { ...store, calls, agent, write, sent, adopt }
}

function oldRecord(journal, kind, body, { prompt = '旧记录', meta = {}, dependencies, ...extra } = {}) {
  const operation = randomUUID()
  const target = kind === 'brief' || kind === 'summary' ? doc(kind) : doc('inspiration')
  const record = { ...context, operation, kind, prompt, after:null, target,
    base:{ entry:target.document, number:kind === 'talk' ? 1 : 0 },
    dependencies:dependencies ?? [{ target:doc('inspiration'), revision:{ entry:'inspiration', number:1 } }], ...extra }
  journal.begin({ ...record, input:JSON.stringify(record) })
  journal.record(operation, 'written', body, meta)
  return record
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

test('采用并手改总结后按当版资料聊天与选题，旧讨论不复活；同版承接、同字恢复退出且旧历史仍可读可重放', async t => {
  const { write, adopt, sent, put, pages, agent, calls, make } = scripted(t)
  put(doc('inspiration'), '手记旧说：姐姐知道号码。')
  const oldTalk = await write('talk', '旧问题：姐姐知道号码吗？', { body:'旧答复：姐姐知道号码。' })
  const oldBrief = await write('brief', '聊完了，先给我一份简报核对。', { after:oldTalk.operation,
    body:'旧提案：姐姐知道号码。\n可以这样补：雨夜。' })
  assert.equal((await adopt(oldBrief, '旧版简报：姐姐知道号码。')).ok, true)
  const oldSummary = await write('summary', '照刚才确认的简报写灵感总结。', { after:oldBrief.operation,
    body:'总结一：姐姐知道号码。' })
  assert.equal((await adopt(oldSummary, '总结一：姐姐知道号码。')).ok, true)

  put(doc('summary'), '总结二：姐姐始终不知道号码。')
  assert.equal(pages.get('summary').revision.number, 2)
  const talk = await write('talk', '按现在的设定，姐姐到底知不知道号码？', { after:oldSummary.operation,
    body:'新答复：姐姐始终不知道号码。' })
  assert.ok(sent().includes('总结二：姐姐始终不知道号码。'))
  for (const old of ['手记旧说', '总结一：姐姐知道号码', '旧问题', '旧答复', '旧提案', '旧版简报'])
    assert.equal(sent().includes(old), false, old)

  const ideas = await write('ideas', '按现在的设定帮我推荐方向。', { after:talk.operation,
    body:'新选题答复：第一场在雨夜码头。' })
  assert.ok(sent().includes('总结二：姐姐始终不知道号码。'))
  assert.ok(sent().includes(talk.prompt) && sent().includes('新答复：姐姐始终不知道号码。'))
  assert.equal(sent().includes('旧答复') || sent().includes('旧问题'), false)

  const pick = await write('talk', '照第二项，改成妹妹始终不知道。', { after:ideas.operation,
    body:'改口答复：妹妹始终不知道。' })
  assert.ok(sent().includes(talk.prompt) && sent().includes('新答复：姐姐始终不知道号码。'))
  assert.ok(sent().includes(ideas.prompt) && sent().includes('新选题答复：第一场在雨夜码头。'))
  assert.equal(sent().includes('旧答复') || sent().includes('旧问题'), false)

  put(doc('summary'), '总结二：姐姐始终不知道号码。', { restored_from:2 })
  assert.equal(pages.get('summary').revision.number, 3)
  const restored = await write('talk', '恢复后继续聊。', { after:pick.operation, body:'恢复后答复：妹妹始终不知道。' })
  assert.ok(sent().includes('总结二：姐姐始终不知道号码。'))
  for (const old of ['旧答复', '新答复', '新选题答复', '改口答复', '旧问题', '旧提案'])
    assert.equal(sent().includes(old), false, old)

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
  const { write, sent, journal, put, agent } = scripted(t)
  put(doc('inspiration'), '手记：妹妹怕黑。')
  const legacy = oldRecord(journal, 'talk', '旧式答复：她怕黑。', { prompt:'旧式讨论：她怕黑吗？' })
  const rejected = oldRecord(journal, 'summary', '未采纳总结：妹妹不怕黑。',
    { prompt:'写总结', after:legacy.operation, dependencies:[] })
  const talk = await write('talk', '再聊聊她怕什么。', { after:rejected.operation, body:'新聊答复' })
  assert.ok(sent().includes('手记：妹妹怕黑。'))
  assert.ok(sent().includes('旧式讨论：她怕黑吗？') && sent().includes('旧式答复：她怕黑。'))
  assert.equal(sent().includes('未采纳总结：妹妹不怕黑。'), false)
  assert.ok(agent.room(context).turns.some(turn => turn.body === '未采纳总结：妹妹不怕黑。'))

  put(doc('summary'), '正式总结：妹妹从未怕黑。')
  await write('ideas', '现在帮我找方向。', { after:talk.operation, body:'新选题' })
  assert.ok(sent().includes('正式总结：妹妹从未怕黑。'))
  for (const old of ['手记：妹妹怕黑。', '旧式讨论', '旧式答复', '新聊答复', '未采纳总结', '再聊聊她怕什么'])
    assert.equal(sent().includes(old), false, old)
  assert.ok(agent.room(context).turns.some(turn => turn.body === '旧式答复：她怕黑。'))
})

test('旧式答复在总结出现后不能转存为简报，当版提案仍可转简报并展开为总结', async t => {
  const { write, adopt, sent, journal, put, pageOf } = scripted(t)
  put(doc('inspiration'), '手记：妹妹怕黑。')
  const legacy = oldRecord(journal, 'talk', '旧式答复：她怕黑。', { prompt:'旧式讨论：她怕黑吗？',
    meta:{ briefBase:{ entry:'brief', number:0 }, offer:true } })
  put(doc('summary'), '正式总结：妹妹从未怕黑。')
  const rejected = await adopt(legacy, '旧式答复：她怕黑。', { asBrief:true })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.value.code, 'stale_inputs')
  assert.equal(pageOf(doc('brief')).status, 'empty')

  const facts = await write('talk', '按正式总结再聊一句。', { after:legacy.operation, body:'新答复：妹妹从未怕黑。' })
  assert.ok(sent().includes('正式总结：妹妹从未怕黑。'))
  assert.equal(sent().includes('旧式答复'), false)
  assert.equal((await adopt(facts, '新简报：妹妹从未怕黑。', { asBrief:true })).ok, true)
  assert.equal(pageOf(doc('brief')).text, '新简报：妹妹从未怕黑。')

  const summary = await write('summary', '照刚才确认的简报写灵感总结。', { after:facts.operation,
    body:'新总结：妹妹从未怕黑。' })
  assert.ok(sent().includes('新简报：妹妹从未怕黑。'))
  for (const old of ['手记：妹妹怕黑。', '旧式答复', '正式总结：妹妹从未怕黑。'])
    assert.equal(sent().includes(old), false, old)
  assert.equal((await adopt(summary, '新总结：妹妹从未怕黑。')).ok, true)
  assert.equal(pageOf(doc('summary')).text, '新总结：妹妹从未怕黑。')
})

test('手改或同字恢复总结后旧答复与旧简报不能存为新简报，保存临界区新建总结也由作品库拦下', async t => {
  for (const [kind, text] of [['talk', '答复：姐姐知道号码。'], ['brief', '提案：姐姐知道号码。']])
    for (const change of ['手改', '同字恢复']) await t.test(kind + change, async t => {
      const { write, adopt, sent, put, pageOf } = scripted(t)
      put(doc('summary'), '总结一：姐姐知道号码。')
      const draft = await write(kind, kind === 'brief' ? '整理简报。' : '按总结聊一句。', { body:text })
      assert.ok(sent().includes('总结一：姐姐知道号码。'))
      if (change === '手改') put(doc('summary'), '总结二：姐姐始终不知道号码。')
      else put(doc('summary'), '总结一：姐姐知道号码。', { restored_from:1 })
      const rejected = await adopt(draft, text, kind === 'talk' ? { asBrief:true } : {})
      assert.equal(rejected.ok, false)
      assert.equal(rejected.value.code, 'stale_inputs')
      assert.equal(pageOf(doc('brief')).status, 'empty')
    })
  await t.test('旧记录保存临界区新建总结', async t => {
    for (const kind of ['talk', 'brief']) {
      const { adopt, journal, put, pageOf, hooks } = scripted(t)
      put(doc('inspiration'), '手记：姐姐知道号码。')
      const body = kind === 'talk' ? '旧答复：姐姐知道号码。' : '旧提案：姐姐知道号码。'
      const legacy = oldRecord(journal, kind, body, { prompt:'旧记录',
        meta:kind === 'talk' ? { briefBase:{ entry:'brief', number:0 } } : {} })
      hooks.beforeSave = target => {
        if (target.document !== 'brief') return
        hooks.beforeSave = null
        put(doc('summary'), '刚新建的总结：姐姐知道号码。')
      }
      const result = await adopt(legacy, body, kind === 'talk' ? { asBrief:true } : {})
      assert.equal(result.ok, false)
      assert.equal(result.value.code, 'stale_inputs')
      assert.equal(pageOf(doc('brief')).status, 'empty')
    }
  })
  await t.test('旧记录只适用于总结尚未建立', async t => {
    const { adopt, journal, put, pageOf } = scripted(t)
    put(doc('inspiration'), '手记：姐姐知道号码。')
    const talk = oldRecord(journal, 'talk', '旧答复：姐姐知道号码。',
      { meta:{ briefBase:{ entry:'brief', number:0 } } })
    assert.equal((await adopt(talk, '旧答复：姐姐知道号码。', { asBrief:true })).ok, true)
    assert.equal(pageOf(doc('brief')).text, '旧答复：姐姐知道号码。')

    put(doc('brief'), '旧简报：姐姐知道号码。')
    put(doc('summary'), '新总结：姐姐知道号码。')
    const summary = oldRecord(journal, 'summary', '旧总结', { dependencies:[
      { target:doc('inspiration'), revision:{ entry:'inspiration', number:1 } },
      { target:doc('brief'), revision:{ entry:'brief', number:1 } },
    ] })
    const rejected = await adopt(summary, '旧总结')
    assert.equal(rejected.ok, false)
    assert.equal(pageOf(doc('summary')).text, '新总结：姐姐知道号码。')
  })
})

test('整理简报写总结只展开当次确认的简报，不重发旧总结或旧讨论；受理后改总结不能沿用旧提案', async t => {
  await t.test('当次确认展开', async t => {
    const { write, adopt, sent, calls, put, pageOf } = scripted(t)
    put(doc('inspiration'), '手记旧设定：姐姐知道号码。')
    put(doc('summary'), '早期总结原文：姐姐知道号码。')
    const brief = await write('brief', '聊完了，先给我一份简报核对。',
      { body:'提案第一行：姐姐始终不知道号码。\n可以这样补：码头旧建议。\n还没聊到：结局留白。' })
    assert.equal((await adopt(brief, '提案第一行：姐姐始终不知道号码。\n可以这样补：改在雨夜。')).ok, true)
    const summary = await write('summary', '照刚才确认的简报写灵感总结。', { after:brief.operation,
      body:'新总结正文：姐姐始终不知道号码。' })
    assert.ok(sent().includes('提案第一行：姐姐始终不知道号码。'))
    assert.ok(sent().includes('改在雨夜。'))
    for (const old of ['早期总结原文', '手记旧设定', '码头旧建议', '结局留白'])
      assert.equal(sent().includes(old), false, old)
    assert.ok(calls.at(-1).every(m => m.role !== 'assistant'))
    assert.equal((await adopt(summary, '新总结正文：姐姐始终不知道号码。')).ok, true)
    assert.equal(pageOf(doc('summary')).text, '新总结正文：姐姐始终不知道号码。')
    assert.equal(pageOf(doc('summary')).revision.number, 2)
  })
  await t.test('简报受理后改总结', async t => {
    const { write, adopt, calls, put, pageOf } = scripted(t)
    put(doc('summary'), '当时总结：姐姐知道号码。')
    const brief = await write('brief', '整理简报。', { body:'提案：姐姐始终不知道号码。' })
    assert.equal((await adopt(brief, '提案：姐姐始终不知道号码。')).ok, true)
    put(doc('summary'), '改后总结：姐姐始终不知道号码。')
    await assert.rejects(write('summary', '照刚才确认的简报写灵感总结。',
      { after:brief.operation, body:'不应生成' }), /请先核对这版简报/)
    assert.equal(calls.length, 1)
    assert.equal(pageOf(doc('summary')).text, '改后总结：姐姐始终不知道号码。')
  })
})

test('同作品按季取用当版资料，前季总结只随延续带入，别的同名作品不串', async t => {
  const { write, sent, put, books } = scripted(t)
  put(doc('summary'), '第一季约定：姐姐知道号码。')
  put(doc('inspiration', 2), '第二季手记：妹妹回来找票。')
  const other = randomUUID()
  books.push({ id:other, title:'末班车', market:'CN' })
  put(doc('summary', 1, other), '同名另一部：父亲是医生。')
  const talk = await write('talk', '这一季怎么开场？', { season:2, body:'第二季答复' })
  assert.ok(sent().includes('第二季手记：妹妹回来找票。'))
  assert.ok(sent().includes('第一季约定：姐姐知道号码。'))
  assert.equal(sent().includes('同名另一部'), false)

  put(doc('summary'), '第一季改后：姐姐始终不知道号码。')
  await write('ideas', '再给个方向。', { season:2, after:talk.operation, body:'新选题' })
  assert.ok(sent().includes('第一季改后：姐姐始终不知道号码。'))
  assert.equal(sent().includes('第一季约定：姐姐知道号码。'), false)
  assert.equal(sent().includes(talk.prompt) || sent().includes('第二季答复'), false)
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

test('AG-UI 单集提议可无正文，重放带 replay，非法提议与非对话请求仍拒绝', async () => {
  const op = randomUUID()
  const talk = { ...context, operation:op, kind:'talk', prompt:'按刚才定的写第一集。', after:null }
  const proposal = { episode:2, destination:'sample' }
  const draftOperation = randomUUID()
  const wire = (input, steps) => {
    const frames = []
    const emit = eventsFor(input, (event, id) => frames.push({ id, event }))
    for (const step of steps) step(emit, frames)
    return frames.map(({ id, event }) => 'id: '+id+'\ndata: '+JSON.stringify(event)+'\n\n').join('')
  }
  const read = async (input, body) => {
    let text = '', seen
    const result = await stream(input, delta => { text += delta }, null,
      async () => new Response(body), value => { seen = value })
    return { result, text, seen }
  }

  const live = await read(talk, wire(talk, [
    emit => emit.start(),
    emit => emit.end('proposed', { proposal, draftOperation }),
  ]))
  assert.deepEqual(live, { result:'proposed', text:'',
    seen:{ state:'proposed', proposal:{ ...proposal, operation:draftOperation, replay:false } } })

  const replay = await read(talk, wire(talk, [
    emit => { emit.start(); emit.append('交给稿纸。') },
    emit => emit.end('proposed', { proposal, draftOperation, replay:true }),
  ]))
  assert.equal(replay.result, 'proposed')
  assert.equal(replay.text, '交给稿纸。')
  assert.equal(replay.seen.proposal.replay, true)

  const invalid = [
    [talk, [emit => emit.start(), emit => emit.end('proposed', { proposal, draftOperation }), (_, frames) => {
      frames.at(-1).event.proposal = { ...proposal, season:1 }
    }]],
    [talk, [emit => emit.start(), emit => emit.end('proposed',
      { proposal:{ ...proposal, destination:'paper', episode:0 }, draftOperation })]],
    [talk, [emit => emit.start(), emit => emit.end('proposed',
      { proposal, draftOperation:'not-a-uuid' })]],
    [talk, [emit => emit.start(), emit => emit.end('proposed',
      { proposal, draftOperation }), (_, frames) => { frames.at(-1).event.replay = 'yes' }]],
    [talk, [emit => emit.start(), emit => emit.end('proposed',
      { proposal, draftOperation }), (_, frames) => { delete frames.at(-1).event.draftOperation }]],
    [talk, [emit => emit.end('proposed', { proposal, draftOperation })]],
    [{ ...talk, kind:'ideas' }, [emit => emit.start(), emit => emit.end('proposed', { proposal, draftOperation })]],
  ]
  for (const [index, [input, steps]] of invalid.entries())
    await assert.rejects(read(input, wire(input, steps)), String(index))
})

test('J125-C16 确认总结后对话的单集提议沿 journal 与 AG-UI 流完整到达，重放不重发', async t => {
  const { make, pages, journal } = setup(t)
  pages.set('summary', { revision:{ entry:'summary', number:1 }, status:'saved', text:'本季约定：妹妹知道票号 71。' })
  const calls = []
  const provider = async (input, output) => {
    calls.push(input)
    if (input.episodeDraft === true) {
      assert.match(input.messages[0].content, /写作工作台里与作者协作的编剧/)
      assert.doesNotMatch(input.messages[0].content, /陪第一次写剧的人把想法聊清楚/)
      assert.equal(input.messages.at(-1).content, '听你的，按刚才定的写第一集。')
      assert.match(input.messages[1].content, /妹妹知道票号 71/)
      output('我交给稿纸。')
      return { status:'proposed', proposal:{ episode:1, destination:'paper' }, usage:{ input:37, output:5 }, reported:'fixture' }
    }
    throw new Error('不应请求写稿')
  }
  const agent = make(provider)
  const talk = { ...context, operation:randomUUID(), kind:'talk', after:null, prompt:'听你的，按刚才定的写第一集。' }
  const frames = []
  await agent.run(talk, (event, id) => frames.push({ id, event }))
  const finished = frames.at(-1).event
  assert.equal(finished.type, 'RUN_FINISHED')
  assert.deepEqual(finished.proposal, { episode:1, destination:'paper' })
  assert.match(finished.draftOperation, /^[a-f0-9-]{36}$/)
  const turn = agent.room(context).turns.at(-1)
  assert.equal(turn.state, 'proposed')
  assert.equal(turn.body, '我交给稿纸。')
  assert.deepEqual(turn.meta.proposal, { episode:1, destination:'paper' })
  assert.equal(turn.meta.draftOperation, finished.draftOperation)
  assert.deepEqual(turn.meta.usage, { input:37, output:5 })
  assert.equal(pages.has(1), false)
  const wire = frames.map(({ id, event }) => 'id: '+id+'\ndata: '+JSON.stringify(event)+'\n\n').join('')
  const req = { ...talk, signal:undefined }
  for (const key of Object.keys(req)) if (req[key] === undefined) delete req[key]
  let shown = '', seen
  const result = await stream(req, delta => { shown += delta }, null, async () => new Response(wire), value => { seen = value })
  assert.equal(result, 'proposed')
  assert.equal(shown, '我交给稿纸。')
  assert.deepEqual(seen, { state:'proposed', proposal:{ episode:1, destination:'paper',
    operation:finished.draftOperation, replay:false } })
  const replay = []
  await make(async () => { throw new Error('重放不应再调用模型') }).run(talk, (event, id) => replay.push({ id, event }))
  assert.equal(calls.length, 1)
  assert.equal(replay.at(-1).event.type, 'RUN_FINISHED')
  assert.equal(replay.at(-1).event.replay, true)
  assert.equal(journal.page(context, null).length, 1)
})

test('J125-C16 未确认、普通闲聊、未请求或坏提议都不声明单集工具也不记提议', async t => {
  const { make, pages, put, journal } = setup(t)
  const calls = []
  let reply = async () => ({ status:'written', usage:{ input:8, output:4 }, reported:'fixture' })
  const agent = make(async (input, output) => {
    calls.push(input)
    return reply(input, output)
  })
  const lastConversation = () => journal.page(context, null).at(-1)?.operation ?? null
  const talk = async prompt => {
    const req = { ...context, operation:randomUUID(), kind:'talk', prompt, after:lastConversation() }
    const frames = []
    await agent.run(req, (event, id) => frames.push({ id, event }))
    return { req, frames, turn:agent.room(context).turns.find(turn => turn.operation === req.operation) }
  }
  put(doc('inspiration'), '手记：妹妹拿着 71 号票。')
  reply = async (input, output) => {
    assert.equal(Object.hasOwn(input, 'episodeDraft'), false)
    assert.match(input.messages[0].content, /陪第一次写剧的人把想法聊清楚/)
    output('先聊聊她为什么藏票。')
    return { status:'written', usage:{ input:10, output:5 }, reported:'fixture' }
  }
  const before = await talk('姐姐知道票号吗？')
  assert.equal(before.turn.state, 'written')
  assert.equal(before.turn.meta.proposal, undefined)
  assert.equal(before.turn.meta.draftOperation, undefined)

  reply = async () => ({ status:'proposed', proposal:{ episode:1, destination:'paper' },
    usage:{ input:9, output:3 }, reported:'fixture' })
  const unconfirmed = await talk('按刚才定的写第一集。')
  assert.equal(unconfirmed.turn.state, 'incomplete')
  assert.equal(unconfirmed.turn.meta.proposal, undefined)
  assert.equal(unconfirmed.frames.at(-1).event.type, 'RUN_ERROR')
  assert.equal(calls.at(-1).messages.at(-1).content, '按刚才定的写第一集。')
  assert.equal(journal.page(context, null).some(turn => turn.state === 'proposed'), false)

  put(doc('summary'), '正式总结：妹妹知道票号 71，姐姐不知道。')
  reply = async (input, output) => {
    assert.equal(Object.hasOwn(input, 'episodeDraft'), false)
    output('三个方向。')
    return { status:'written', usage:{ input:7, output:5 }, reported:'fixture' }
  }
  const ideas = { ...context, operation:randomUUID(), kind:'ideas', prompt:'帮我找方向。', after:lastConversation() }
  await agent.run(ideas, () => {})
  assert.equal(agent.room(context).turns.find(turn => turn.operation === ideas.operation).state, 'written')

  reply = async (input, output) => {
    assert.equal(input.episodeDraft, true)
    assert.match(input.messages[0].content, /写作工作台里与作者协作的编剧/)
    assert.doesNotMatch(input.messages[0].content, /陪第一次写剧的人把想法聊清楚|和作者聊故事|收束成简报/)
    output('姐姐会先装作没看见。')
    return { status:'written', usage:{ input:11, output:6 }, reported:'fixture' }
  }
  const chat = await talk('如果第一集这样写呢？姐姐会怎么做？')
  assert.equal(chat.turn.state, 'written')
  assert.equal(chat.turn.body, '姐姐会先装作没看见。')
  assert.equal(chat.turn.meta.proposal, undefined)

  const bad = [
    [{ episode:1, destination:'draft' }, { input:1, output:1 }],
    [{ episode:0, destination:'paper' }, { input:1, output:1 }],
    [{ episode:1, destination:'paper', season:1 }, { input:1, output:1 }],
    [{ episode:1, destination:'paper' }, null],
    [{ episode:1, destination:'paper' }, {}],
    [{ episode:1, destination:'paper' }, { input:-1, output:1 }],
    [{ episode:1, destination:'paper' }, { input:1.5, output:1 }],
    [null, { input:1, output:1 }],
  ]
  for (const [proposal, usage] of bad) {
    reply = async () => ({ status:'proposed', proposal, usage, reported:'fixture' })
    const turn = (await talk('按刚才定的写第一集。')).turn
    assert.equal(turn.state, 'incomplete', JSON.stringify(proposal))
    assert.equal(turn.meta.proposal, undefined)
  }
  reply = async () => ({ status:'truncated', usage:{ input:4, output:2 }, reported:'fixture' })
  assert.equal((await talk('按刚才定的写第一集。')).turn.state, 'truncated')

  const stop = new AbortController()
  reply = async (_, output) => {
    output('只写了半句，')
    stop.abort()
    return { status:'proposed', proposal:{ episode:1, destination:'paper' },
      usage:{ input:12, output:6 }, reported:'fixture' }
  }
  const lateReq = { ...context, operation:randomUUID(), kind:'talk', prompt:'按刚才定的写第一集。', after:lastConversation() }
  const lateFrames = []
  await agent.run(lateReq, (event, id) => lateFrames.push({ id, event }), stop.signal)
  const late = agent.room(context).turns.find(turn => turn.operation === lateReq.operation)
  assert.equal(late.state, 'stopped')
  assert.equal(late.body, '只写了半句，')
  assert.equal(late.meta.proposal, undefined)
  assert.equal(lateFrames.at(-1).event.type, 'RUN_ERROR')
  assert.equal(pages.has(1), false)

  const early = new AbortController()
  early.abort()
  const beforeEarly = calls.length
  const earlyReq = { ...context, operation:randomUUID(), kind:'talk',
    prompt:'按刚才定的写第一集。', after:lastConversation() }
  await assert.rejects(agent.run(earlyReq, () => {}, early.signal))
  const earlyTurn = agent.room(context).turns.find(turn => turn.operation === earlyReq.operation)
  assert.equal(calls.length, beforeEarly)
  assert.equal(earlyTurn.state, 'stopped')
  assert.equal(earlyTurn.meta.proposal, undefined)
  assert.equal(earlyTurn.meta.usage, undefined)
  assert.equal(pages.has(1), false)
})

test('J125-C16 空白页按原话落稿，看稿或已有稿给候选，分记用量，错目标与失效依据被拒', async t => {
  const { make, put, pageOf, journal } = setup(t)
  const summary = put(doc('summary'), '本季约定：妹妹知道票号 71，姐姐不知道。')
  put(doc('inspiration'), '手记旧说：姐姐知道号码。')
  const calls = []
  let reply = async () => { throw new Error('缺少替身答复') }
  const agent = make(async (input, output) => {
    calls.push(input)
    return reply(input, output)
  })
  const ep = episode => ({ project, season:1, episode })
  const other = randomUUID()
  const partTurns = part => agent.room({ ...context, part }).turns
  const conversation = () => journal.page(context, null)
  const talkInputs = []
  const talk = async (prompt, proposal, text) => {
    reply = async (input, output) => {
      talkInputs.push(input)
      assert.equal(input.episodeDraft, true)
      assert.equal(Object.hasOwn(input, 'tools'), false)
      assert.equal(input.messages.at(-1).content, prompt)
      assert.match(input.messages[1].content, /本季约定：妹妹知道票号 71/)
      assert.doesNotMatch(JSON.stringify(input.messages), /手记旧说/)
      if (text) output(text)
      return { status:'proposed', proposal, usage:{ input:11, output:3 }, reported:'fixture' }
    }
    const req = { ...context, operation:randomUUID(), kind:'talk', prompt, after:conversation().at(-1)?.operation ?? null }
    const frames = []
    await agent.run(req, (event, id) => frames.push({ id, event }))
    const turn = agent.room(context).turns.find(turn => turn.operation === req.operation)
    assert.equal(turn.state, 'proposed')
    assert.equal(frames.at(-1).event.type, 'RUN_FINISHED')
    assert.equal(turn.meta.draftOperation, frames.at(-1).event.draftOperation)
    return { req, turn, frames }
  }
  const intentFor = turn => ({ project, season:1, operation:turn.meta.draftOperation,
    kind:'episode', proposal:turn.operation })
  const write = async (intent, body, usage, frames = []) => {
    reply = async (input, output) => {
      assert.equal(Object.hasOwn(input, 'episodeDraft'), false)
      assert.doesNotMatch(JSON.stringify(input.messages), /好，我交给稿纸/)
      output(body)
      return { status:'written', usage, reported:'fixture' }
    }
    await agent.run(intent, (event, id) => frames.push({ id, event }))
    return frames
  }
  const accept = (turn, text) => agent.accept({ ...context, part:turn.target.episode,
    operation:turn.operation, text })

  // Blank episode with an explicit paper request: the original words drive the same compose turn.
  const firstTalk = await talk('听你的，按刚才定的写第一集。', { episode:1, destination:'paper' }, '好，我交给稿纸。')
  assert.equal(firstTalk.turn.body, '好，我交给稿纸。')
  assert.deepEqual(firstTalk.turn.meta.proposal, { episode:1, destination:'paper' })
  assert.deepEqual(firstTalk.turn.meta.usage, { input:11, output:3 })
  const firstIntent = intentFor(firstTalk.turn)
  const beforeWrite = calls.length
  const firstFrames = await write(firstIntent, '第一集正文。', { input:20, output:6 })
  assert.equal(calls.length, beforeWrite + 1)
  const firstContent = JSON.stringify(calls.at(-1).messages)
  assert.equal(calls.at(-1).messages.at(-1).content, firstTalk.req.prompt)
  assert.match(firstContent, /本季约定：妹妹知道票号 71/)
  assert.doesNotMatch(firstContent, /手记旧说|好，我交给稿纸/)
  assert.equal(firstFrames.at(-1).event.type, 'RUN_FINISHED')
  assert.equal(firstFrames.at(-1).event.proposal, undefined)
  const firstTurn = partTurns(1).at(-1)
  assert.equal(firstTurn.operation, firstTalk.turn.meta.draftOperation)
  assert.equal(firstTurn.kind, 'compose')
  assert.equal(firstTurn.state, 'written')
  assert.equal(firstTurn.prompt, firstTalk.req.prompt)
  assert.deepEqual(firstTurn.target, ep(1))
  assert.equal(firstTurn.base.number, 0)
  assert.deepEqual(firstTurn.meta.usage, { input:20, output:6 })
  assert.ok(firstTurn.dependencies.some(dep => dep.target.document === 'summary' &&
    dep.target.season === 1 && dep.revision.number === 1))
  assert.equal(pageOf(ep(1)).status, 'empty')
  const firstSaved = await accept(firstTurn, firstTurn.body)
  assert.equal(firstSaved.ok, true)
  assert.equal(pageOf(ep(1)).revision.number, 1)
  assert.equal(pageOf(ep(1)).text, '第一集正文。')

  // Replaying this proposal's talk turn or draft operation does not call the model or write again.
  reply = async () => { throw new Error('重放不应再次调用模型') }
  const replayFrames = []
  await agent.run({ ...firstIntent, episode:9, destination:'sample', prompt:'改写' }, (event, id) => replayFrames.push({ id, event }))
  assert.equal(replayFrames.at(-1).event.type, 'RUN_FINISHED')
  assert.equal(replayFrames.at(-1).event.replay, undefined)
  const talkReplay = []
  await agent.run(firstTalk.req, (event, id) => talkReplay.push({ id, event }))
  assert.equal(talkReplay.at(-1).event.type, 'RUN_FINISHED')
  assert.equal(talkReplay.at(-1).event.replay, true)
  assert.deepEqual(talkReplay.at(-1).event.proposal, { episode:1, destination:'paper' })
  await assert.rejects(agent.run({ ...firstIntent, project:other }, () => {}))
  await assert.rejects(agent.run({ ...firstIntent, season:2 }, () => {}))
  assert.equal(pageOf(ep(1)).revision.number, 1)
  assert.equal(pageOf(ep(1)).text, '第一集正文。')
  assert.equal(partTurns(1).length, 1)
  assert.equal(conversation().length, 1)

  // A sample request stays a candidate until the author adopts it.
  const sampleTalk = await talk('第二集先起个稿，我先看看。', { episode:2, destination:'sample' })
  assert.equal(sampleTalk.turn.body, '')
  assert.deepEqual(sampleTalk.frames.map(({ event }) => event.type), ['RUN_STARTED','RUN_FINISHED'])
  const sampleFrames = await write(intentFor(sampleTalk.turn), '第二集候选稿。', { input:22, output:8 })
  assert.equal(sampleFrames.at(-1).event.type, 'RUN_FINISHED')
  const sampleTurn = partTurns(2).at(-1)
  assert.equal(sampleTurn.kind, 'preview')
  assert.equal(sampleTurn.state, 'written')
  assert.equal(pageOf(ep(2)).status, 'empty')
  const sampleSaved = await accept(sampleTurn, sampleTurn.body)
  assert.equal(sampleSaved.ok, true)
  assert.equal(pageOf(ep(2)).text, '第二集候选稿。')
  assert.equal(pageOf(ep(2)).revision.number, 1)

  // A paper request on an existing episode becomes a candidate and cannot be retargeted by client fields.
  const reuseTalk = await talk('照定好的把第一集重新写一遍。', { episode:1, destination:'paper' })
  assert.ok(JSON.stringify(talkInputs.at(-1).messages).includes('好，我交给稿纸。'))
  const reuseIntent = intentFor(reuseTalk.turn)
  reply = async (_, output) => {
    output('普通回复。')
    return { status:'written', usage:{ input:6, output:2 }, reported:'fixture' }
  }
  const writtenTalk = { ...context, operation:randomUUID(), kind:'talk', prompt:'先聊一句。',
    after:conversation().at(-1)?.operation ?? null }
  await agent.run(writtenTalk, () => {})
  const callsBeforeBad = calls.length
  for (const bad of [
    { ...reuseIntent, project:other },
    { ...reuseIntent, season:2 },
    { ...reuseIntent, operation:randomUUID() },
    { ...reuseIntent, operation:undefined },
    { ...reuseIntent, proposal:randomUUID() },
    { ...reuseIntent, proposal:undefined },
    { ...reuseIntent, proposal:writtenTalk.operation },
  ]) await assert.rejects(agent.run(bad, () => {}))
  assert.equal(calls.length, callsBeforeBad)
  await assert.rejects(agent.accept({ ...context, part:1, operation:sampleTurn.operation,
    text:'把候选当成正式写入' }))
  const tampered = { ...reuseIntent, episode:2, part:2, revision:0, destination:'sample', prompt:'改写原话',
    after:null, target:ep(2), typed:true }
  await write(tampered, '第一集改稿候选。', { input:24, output:9 })
  const reuseTurn = partTurns(1).at(-1)
  assert.equal(reuseTurn.operation, reuseIntent.operation)
  assert.equal(reuseTurn.kind, 'preview')
  assert.equal(reuseTurn.prompt, reuseTalk.req.prompt)
  assert.deepEqual(reuseTurn.target, ep(1))
  assert.equal(pageOf(ep(1)).revision.number, 1)
  assert.equal(pageOf(ep(1)).text, '第一集正文。')

  // An unsaved hand edit after the candidate keeps the newest revision; the old candidate cannot overwrite it.
  put(ep(1), '作者刚手改的正文。')
  assert.equal(pageOf(ep(1)).revision.number, 2)
  const staleCandidate = await accept(reuseTurn, reuseTurn.body)
  assert.equal(staleCandidate.ok, false)
  assert.equal(staleCandidate.value.code, 'edited')
  assert.equal(pageOf(ep(1)).text, '作者刚手改的正文。')
  assert.equal(pageOf(ep(1)).revision.number, 2)

  // A forged journal proposal without a saved positive summary revision cannot start drafting.
  const forgedTalk = randomUUID(), forgedDraft = randomUUID()
  const forgedRecord = { ...context, operation:forgedTalk, kind:'talk', prompt:'没有依据的写稿提议',
    after:null, target:{ ...context, document:'inspiration' }, base:{ entry:'summary', number:1 },
    dependencies:[{ target:doc('summary'), revision:{ entry:'summary', number:0 } }] }
  journal.begin({ ...forgedRecord, input:JSON.stringify(forgedRecord) })
  journal.record(forgedTalk, 'proposed', '', { proposal:{ episode:3, destination:'paper' },
    draftOperation:forgedDraft, usage:{ input:1, output:1 } })
  const callsBeforeForged = calls.length
  await assert.rejects(agent.run({ project, season:1, operation:forgedDraft, kind:'episode',
    proposal:forgedTalk }, () => {}))
  assert.equal(calls.length, callsBeforeForged)

  // A proposal bound to the old summary revision cannot execute after the summary changes.
  const staleTalk = await talk('那就按现在这版把第四集写出来。', { episode:4, destination:'paper' })
  const staleIntent = intentFor(staleTalk.turn)
  put(doc('summary'), '改后的总结：姐姐已经知道票号。')
  const callsBeforeStale = calls.length
  await assert.rejects(agent.run(staleIntent, () => {}))
  assert.equal(calls.length, callsBeforeStale)
  assert.equal(partTurns(4).length, 0)
  assert.equal(pageOf(ep(4)).status, 'empty')
})

test('J125-C16 停止保留半句不落稿，重放同操作不重发', async t => {
  const { make, put, pageOf, journal } = setup(t)
  put(doc('summary'), '本季约定：妹妹知道票号 71。')
  const calls = []
  let reply = async (input, output) => {
    assert.equal(input.episodeDraft, true)
    output('我先交给稿纸。')
    return { status:'proposed', proposal:{ episode:1, destination:'paper' },
      usage:{ input:13, output:4 }, reported:'fixture' }
  }
  const agent = make(async (input, output) => {
    calls.push(input)
    return reply(input, output)
  })
  const talk = { ...context, operation:randomUUID(), kind:'talk', prompt:'听你的，按刚才定的写第一集。', after:null }
  await agent.run(talk, () => {})
  const proposed = agent.room(context).turns.at(-1)
  const intent = { project, season:1, operation:proposed.meta.draftOperation, kind:'episode', proposal:talk.operation }
  const stop = new AbortController()
  reply = async (_, output) => {
    output('第一集写到一半，')
    stop.abort()
    return { status:'written', usage:{ input:18, output:5 }, reported:'fixture' }
  }
  const frames = []
  await agent.run(intent, (event, id) => frames.push({ id, event }), stop.signal)
  assert.equal(frames.at(-1).event.type, 'RUN_ERROR')
  const stopped = agent.room({ ...context, part:1 }).turns.at(-1)
  assert.equal(stopped.state, 'stopped')
  assert.equal(stopped.body, '第一集写到一半，')
  assert.equal(stopped.meta.fragment, undefined)
  assert.deepEqual(stopped.meta.usage, { input:18, output:5 })
  assert.equal(pageOf({ project, season:1, episode:1 }).status, 'empty')
  await assert.rejects(agent.accept({ ...context, part:1, operation:stopped.operation, text:stopped.body }))
  const count = calls.length
  reply = async () => { throw new Error('停止后重放不应再调用') }
  const replay = []
  await agent.run(intent, (event, id) => replay.push({ id, event }))
  assert.equal(calls.length, count)
  assert.equal(replay.at(-1).event.type, 'RUN_ERROR')
  assert.equal(replay.at(-1).event.code, 'stopped')
  assert.equal(journal.page({ ...context, part:1 }, 1).length, 1)
  assert.equal(pageOf({ project, season:1, episode:1 }).status, 'empty')
})
