import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { stream } from '../../apps/desktop/ui/bridge/assistant.mjs'
import { serveAssistant } from '../../ops/preview/assistant.mjs'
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
  const actions = []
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
  async function shelf({ action, target, operation, base, text, project:projectId, dependencies = [] }) {
    actions.push(action)
    const ok = value => ({ ok:true, value })
    if (action === 'list') return ok(books)
    if (action === 'catalog') return ok(books.map(book => ({
      project:{ ...book }, updated_ms:0,
      entries:[...pages.values()].flatMap(page => page.receipt?.target?.project === book.id ? [page.receipt.target] : []),
    })))
    if (action === 'read') return ok(pageOf(target))
    if (action === 'episodes') {
      if (hooks.episodes) return await hooks.episodes(projectId)
      return ok([...pages.values()].flatMap(page => {
        const target = page.receipt?.target
        return target?.project === projectId && target.episode !== undefined ? [page.receipt] : []
      }))
    }
    hooks.beforeSave?.(target)
    const current = pageOf(target)
    if (base.number !== current.revision.number) return { ok:false,value:{code:'edited'} }
    const ending = dep => {
      const episodes = [...pages.values()].flatMap(page => {
        const entry = page.receipt?.target
        return entry?.project === dep.target.project && entry.season === dep.target.season &&
          entry.episode !== undefined ? [entry.episode] : []
      })
      return episodes.length ? Math.max(...episodes) : null
    }
    const stale = dependencies.some(dep => {
      if (!dep?.target || dep.target.project !== target.project) return true
      if (dep.season_end) {
        if (dep.target.document !== undefined || !Number.isSafeInteger(dep.target.episode) || dep.target.episode < 1) return true
        if (ending(dep) !== (dep.revision?.number !== 0 ? dep.target.episode : null)) return true
      }
      return JSON.stringify(pageOf(dep.target).revision) !== JSON.stringify(dep.revision)
    })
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
  return { agent:make(), make, sent, actions, pages, journal, books, hooks, put, pageOf }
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

function dialogue(t) {
  const store = setup(t)
  const calls = []
  let reply = async () => { throw new Error('缺少替身答复') }
  const agent = store.make(async (input, output) => {
    calls.push(input)
    return reply(input, output)
  })
  const talk = async (prompt, handler) => {
    reply = async (input, output) => {
      assert.equal(input.episodeDraft, true)
      return handler(input, output)
    }
    const req = { project, season:1, operation:randomUUID(), kind:'talk', prompt,
      after:store.journal.page(context, null).at(-1)?.operation ?? null }
    await agent.run(req, () => {})
    return { req, turn:store.journal.page(context, null).at(-1) }
  }
  return { ...store, agent, calls, talk, reply: handler => { reply = handler } }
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

const wire = frames => frames.map(({ id, event }) => 'id: '+id+'\ndata: '+JSON.stringify(event)+'\n\n').join('')

function record(input, build) {
  const frames = []
  const emit = eventsFor(input, (event, id) => frames.push({ id, event }))
  build(emit)
  return frames
}

async function readStream(input, frames) {
  let text = ''
  const result = await stream(input, delta => { text += delta }, null, async () => new Response(wire(frames)))
  return { result, text }
}

test('AG-UI 单集提议只走 RUN_FINISHED.result，完整流才交付且重放不可执行', async () => {
  const talk = { ...context, operation:randomUUID(), kind:'talk', prompt:'按刚才定的写第一集。', after:null }
  const proposal = { episode:2, destination:'sample' }
  const draftOperation = randomUUID()
  const live = record(talk, emit => { emit.start(); emit.end('proposed', { proposal, draftOperation }) })
  const finished = live.at(-1).event
  assert.equal(finished.type, 'RUN_FINISHED')
  assert.deepEqual(finished.result, { proposal, draftOperation })
  for (const key of ['proposal', 'draftOperation', 'replay'])
    assert.equal(Object.hasOwn(finished, key), false, key)
  const read = await readStream(talk, live)
  assert.equal(read.text, '')
  assert.deepEqual(read.result, { state:'proposed', proposal:{ ...proposal, operation:draftOperation } })

  const replayFrames = record(talk, emit => {
    emit.start(); emit.append('交给稿纸。'); emit.end('proposed', { proposal, replay:true })
  })
  assert.equal(Object.hasOwn(replayFrames.at(-1).event.result, 'draftOperation'), false)
  const replay = await readStream(talk, replayFrames)
  assert.equal(replay.text, '交给稿纸。')
  assert.deepEqual(replay.result, { state:'proposed', replay:true })

  await assert.rejects(readStream(talk, live.slice(0, -1)))
  const legacy = structuredClone(live)
  legacy.at(-1).event.proposal = proposal
  await assert.rejects(readStream(talk, legacy))
  const missing = structuredClone(live)
  delete missing.at(-1).event.result.draftOperation
  await assert.rejects(readStream(talk, missing))
})

test('J125-C16 对话提议走原稿纸请求，同版选项进入编剧，提议回复不入稿，完成稿可重放', async t => {
  const { make, journal, put, pageOf } = setup(t)
  put(doc('summary'), '本季约定：妹妹知道票号 71，姐姐不知道。')
  put(doc('inspiration'), '手记旧说：姐姐知道号码。')
  const calls = []
  let reply = async () => { throw new Error('缺少替身答复') }
  const agent = make(async (input, output) => {
    calls.push(input)
    return reply(input, output)
  })
  const ep = episode => ({ project, season:1, episode })
  const talkHistory = () => journal.page(context, null)
  const sendTalk = async (prompt, handler) => {
    reply = async (input, output) => {
      assert.equal(input.episodeDraft, true)
      assert.equal(input.messages.at(-1).content, prompt)
      return handler(input, output)
    }
    const req = { ...context, operation:randomUUID(), kind:'talk', prompt, after:talkHistory().at(-1)?.operation ?? null }
    const frames = []
    await agent.run(req, (event, id) => frames.push({ id, event }))
    return { req, turn:agent.room(context).turns.find(turn => turn.operation === req.operation), frames }
  }
  const proposed = (episode, destination, input, output) => ({
    status:'proposed', proposal:{ episode, destination }, usage:{ input, output }, reported:'fixture',
  })
  const written = (input, output) => ({ status:'written', usage:{ input, output }, reported:'fixture' })

  const ask = '给两个开场，姐妹手里的是 17 号寄存票。'
  const options = '一是妹妹想撕票。二是姐姐把 17 号寄存票摊在车窗上。'
  const askTurn = await sendTalk(ask, async (input, output) => {
    assert.ok(JSON.stringify(input.messages).includes('妹妹知道票号 71'))
    assert.equal(JSON.stringify(input.messages).includes('手记旧说'), false)
    output(options)
    return written(10, 4)
  })

  const authorWords = '照第二种写第一集。'
  const proposalReply = '好，按第二种。顺带说，让父亲来接班。'
  const proposalTurn = await sendTalk(authorWords, async (input, output) => {
    assert.ok(JSON.stringify(input.messages).includes('姐姐把 17 号寄存票摊在车窗上'))
    assert.equal(input.messages.at(-1).content, authorWords)
    output(proposalReply)
    return proposed(1, 'paper', 30, 5)
  })
  assert.equal(proposalTurn.turn.state, 'proposed')
  assert.deepEqual(proposalTurn.turn.meta.proposal, { episode:1, destination:'paper' })
  assert.deepEqual(proposalTurn.turn.meta.usage, { input:30, output:5 })
  assert.deepEqual(proposalTurn.turn.meta.discussion, [askTurn.turn.operation])
  const operation = proposalTurn.frames.at(-1).event.result.draftOperation
  assert.equal(proposalTurn.turn.meta.draftOperation, operation)
  const pageAsk = '第一集旁边只聊想法：开场还能怎么起？'
  const pageOld = '另一种开场：姐姐朝门口挥手。'
  reply = async (input, output) => {
    assert.equal(input.messages.at(-1).content, pageAsk)
    output(pageOld)
    return written(5, 2)
  }
  const pageTurn = { ...context, part:1, operation:randomUUID(), kind:'discuss', revision:0, prompt:pageAsk, after:null }
  await agent.run(pageTurn, () => {})

  let draftInput
  reply = async (input, output) => {
    draftInput = input
    assert.equal(Object.hasOwn(input, 'episodeDraft'), false)
    output('姐姐把 17 号寄存票摊在车窗上。')
    return written(20, 6)
  }
  const draftIntent = { ...context, part:1, operation, kind:'compose', revision:0, after:pageTurn.operation,
    prompt:authorWords, proposal:proposalTurn.req.operation }
  await agent.run(draftIntent, () => {})
  const payload = JSON.stringify(draftInput.messages)
  assert.ok(payload.includes('妹妹知道票号 71'))
  assert.ok(payload.includes(options))
  assert.equal(payload.includes(pageAsk), false)
  assert.equal(payload.includes(pageOld), false)
  assert.deepEqual(draftInput.messages.filter(message => message.role === 'assistant').map(message => message.content), [options])
  assert.equal(payload.includes('让父亲来接班'), false)
  assert.equal(payload.includes('手记旧说'), false)
  assert.equal(draftInput.messages.at(-1).content, authorWords)
  const draftTurn = agent.room({ ...context, part:1 }).turns.at(-1)
  assert.equal(draftTurn.state, 'written')
  assert.deepEqual(draftTurn.meta.usage, { input:20, output:6 })
  const saved = await agent.accept({ ...context, part:1, operation, text:draftTurn.body })
  assert.equal(saved.ok, true)
  assert.equal(pageOf(ep(1)).text, '姐姐把 17 号寄存票摊在车窗上。')

  const edited = draftTurn.body.replace('17', '71')
  put(ep(1), edited)
  const nextWords = '按现在改好的第一集续写第 2 集。'
  const nextProposal = await sendTalk(nextWords, async (input, output) => {
    const talkPayload = JSON.stringify(input.messages)
    assert.ok(talkPayload.includes('妹妹知道票号 71'))
    for (const old of [ask, options, authorWords, proposalReply, '17 号寄存票'])
      assert.equal(talkPayload.includes(old), false, old)
    assert.deepEqual(input.messages.map(message => message.role), ['system', 'user', 'user'])
    output('交给稿纸。')
    return proposed(2, 'paper', 23, 7)
  })
  assert.equal(nextProposal.turn.state, 'proposed')
  assert.deepEqual(nextProposal.turn.meta.discussion, [])
  let nextInput
  reply = async (input, output) => {
    nextInput = input
    assert.equal(Object.hasOwn(input, 'episodeDraft'), false)
    output('妹妹把 71 号票按在掌心。')
    return written(24, 8)
  }
  const nextIntent = { ...context, part:2, operation:nextProposal.turn.meta.draftOperation,
    kind:'compose', revision:0, after:null, prompt:nextWords, proposal:nextProposal.req.operation }
  await agent.run(nextIntent, () => {})
  const nextPayload = JSON.stringify(nextInput.messages)
  assert.ok(nextPayload.includes(edited))
  assert.ok(nextPayload.includes('妹妹知道票号 71'))
  assert.equal(nextPayload.includes('17 号寄存票'), false)
  assert.equal(nextPayload.includes(ask), false)
  assert.equal(nextPayload.includes(options), false)
  assert.equal(nextPayload.includes(authorWords), false)
  assert.equal(nextPayload.includes('让父亲来接班'), false)
  assert.equal(nextInput.messages.at(-1).content, nextWords)
  assert.deepEqual(nextInput.messages.map(message => message.role), ['system', 'user', 'user'])
  const nextTurn = agent.room({ ...context, part:2 }).turns.at(-1)
  assert.equal(nextTurn.state, 'written')
  assert.deepEqual(nextTurn.meta.usage, { input:24, output:8 })
  assert.equal((await agent.accept({ ...context, part:2, operation:nextIntent.operation, text:nextTurn.body })).ok, true)
  assert.equal(pageOf(ep(2)).text, '妹妹把 71 号票按在掌心。')

  let reviewInput
  reply = async (input, output) => {
    assert.equal(input.slot, 'primary')
    reviewInput = input
    output('[]')
    return written(18, 4)
  }
  const beforeReview = calls.length
  const reviewIntent = { ...context, part:2, revision:1, kind:'review', operation:randomUUID(),
    prompt:'对照前文，检查本集有无穿帮。', after:nextIntent.operation }
  await agent.run(reviewIntent, () => {})
  assert.equal(calls.length, beforeReview + 1)
  const reviewRequest = JSON.parse(reviewInput.messages[1].content)
  const requirements = reviewRequest.本集及参考原文.filter(page => page.part === '写这版时的作者要求')
  assert.equal(requirements.length, 1)
  assert.equal(requirements[0].season, 1)
  assert.equal(requirements[0].text.replace(/^【[^】]+】/u, ''), nextWords)
  const reviewPayload = JSON.stringify(reviewInput.messages)
  assert.ok(reviewPayload.includes(nextWords))
  assert.equal(reviewPayload.includes(nextProposal.turn.body), false)
  assert.equal(reviewPayload.includes('让父亲来接班'), false)

  const thirdAsk = '再给第三集两个开场办法。'
  const thirdOptions = '第一种先关灯。第二种让妹妹把 71 号票折成纸船。'
  const thirdAskTurn = await sendTalk(thirdAsk, async (input, output) => {
    const talkPayload = JSON.stringify(input.messages)
    assert.ok(talkPayload.includes('妹妹知道票号 71'))
    for (const old of [ask, options, authorWords, proposalReply, nextWords, nextProposal.turn.body])
      assert.equal(talkPayload.includes(old), false, old)
    assert.deepEqual(input.messages.map(message => message.role), ['system', 'user', 'user'])
    output(thirdOptions)
    return written(9, 3)
  })
  const thirdWords = '照第二种写第 3 集。'
  const thirdProposal = await sendTalk(thirdWords, async (input, output) => {
    const talkPayload = JSON.stringify(input.messages)
    assert.ok(talkPayload.includes('妹妹知道票号 71'))
    assert.ok(talkPayload.includes(thirdAsk))
    assert.ok(talkPayload.includes(thirdOptions))
    for (const old of [ask, options, authorWords, proposalReply, nextWords, nextProposal.turn.body, '17 号寄存票'])
      assert.equal(talkPayload.includes(old), false, old)
    assert.deepEqual(input.messages.map(message => message.role), ['system', 'user', 'user', 'assistant', 'user'])
    output('交给稿纸。')
    return proposed(3, 'sample', 26, 7)
  })
  assert.deepEqual(thirdProposal.turn.meta.discussion, [thirdAskTurn.turn.operation])
  let thirdInput
  reply = async (input, output) => {
    thirdInput = input
    output('妹妹把 71 号票折成纸船。')
    return written(28, 9)
  }
  await agent.run({ ...context, part:3, operation:thirdProposal.turn.meta.draftOperation, kind:'preview',
    revision:0, after:null, prompt:thirdWords, proposal:thirdProposal.req.operation }, () => {})
  const thirdPayload = JSON.stringify(thirdInput.messages)
  assert.ok(thirdPayload.includes(thirdAsk))
  assert.ok(thirdPayload.includes(thirdOptions))
  assert.ok(thirdPayload.includes(edited))
  for (const old of [ask, options, authorWords, proposalReply, nextWords, nextProposal.turn.body, '17 号寄存票'])
    assert.equal(thirdPayload.includes(old), false, old)
  assert.equal(thirdInput.messages.at(-1).content, thirdWords)
  assert.deepEqual(thirdInput.messages.map(message => message.role), ['system', 'user', 'user', 'assistant', 'user'])

  const visible = agent.room(context).turns
  assert.ok(visible.some(turn => turn.operation === askTurn.turn.operation && turn.prompt === ask && turn.body === options))
  assert.ok(visible.some(turn => turn.operation === proposalTurn.req.operation && turn.prompt === authorWords && turn.body === proposalReply))
  assert.ok(visible.some(turn => turn.operation === nextProposal.req.operation && turn.prompt === nextWords && turn.body === '交给稿纸。'))
  assert.ok(visible.some(turn => turn.operation === thirdAskTurn.turn.operation && turn.prompt === thirdAsk && turn.body === thirdOptions))
  assert.ok(visible.some(turn => turn.operation === thirdProposal.req.operation && turn.prompt === thirdWords))
  const beforeReplay = calls.length
  reply = async () => { throw new Error('重放不应再调用模型') }
  const draftReplay = []
  await agent.run(draftIntent, (event, id) => draftReplay.push({ id, event }))
  assert.equal(calls.length, beforeReplay)
  assert.equal(draftReplay.at(-1).event.type, 'RUN_FINISHED')
  assert.equal(agent.room({ ...context, part:1 }).turns.length, 2)
  assert.equal(pageOf(ep(1)).text, edited)
  assert.ok(journal.page(context, 1).some(turn => turn.kind === 'discuss' && turn.body === pageOld))
  const talkReplay = []
  await agent.run(proposalTurn.req, (event, id) => talkReplay.push({ id, event }))
  assert.equal(calls.length, beforeReplay)
  assert.equal(talkReplay.at(-1).event.type, 'RUN_FINISHED')
  assert.equal(talkReplay.at(-1).event.result.replay, true)
  assert.equal(Object.hasOwn(talkReplay.at(-1).event.result, 'draftOperation'), false)
  assert.ok(agent.room(context).turns.some(turn => turn.body === proposalReply))
  assert.equal(calls.length, 10)
})

test('J125-C16 手改总结后旧选项退出，新提议只承接同版选项', async t => {
  const { make, put, pageOf } = setup(t)
  const calls = []
  let reply = async () => { throw new Error('缺少替身答复') }
  const agent = make(async (input, output) => {
    calls.push(input)
    return reply(input, output)
  })
  const sendTalk = async (prompt, handler) => {
    reply = async (input, output) => {
      assert.equal(input.episodeDraft, true)
      return handler(input, output)
    }
    const req = { ...context, operation:randomUUID(), kind:'talk', prompt, after:agent.room(context).turns.at(-1)?.operation ?? null }
    const frames = []
    await agent.run(req, (event, id) => frames.push({ id, event }))
    return { req, turn:agent.room(context).turns.find(turn => turn.operation === req.operation), frames }
  }
  const written = (input, output) => ({ status:'written', usage:{ input, output }, reported:'fixture' })
  const proposed = (episode, destination, input, output) => ({
    status:'proposed', proposal:{ episode, destination }, usage:{ input, output }, reported:'fixture',
  })

  put(doc('summary'), '旧总结：妹妹不知道票号。')
  const oldOptions = await sendTalk('给两个开场办法。', async (_, output) => {
    output('旧选项：先让父亲来接班。')
    return written(7, 3)
  })
  assert.equal(oldOptions.turn.state, 'written')
  const oldProposal = await sendTalk('照第二种写第一集。', async (input, output) => {
    assert.ok(JSON.stringify(input.messages).includes('让父亲来接班'))
    output('照旧选项交给稿纸。')
    return proposed(1, 'paper', 11, 3)
  })
  assert.equal(oldProposal.turn.state, 'proposed')
  const oldDraft = { ...context, part:1, operation:oldProposal.turn.meta.draftOperation,
    kind:'compose', revision:0, after:null, prompt:oldProposal.req.prompt, proposal:oldProposal.req.operation }
  put(doc('summary'), '新总结：妹妹自己擦车窗。')
  const beforeOld = calls.length
  await assert.rejects(agent.run(oldDraft, () => {}))
  assert.equal(calls.length, beforeOld)
  assert.equal(pageOf({ project, season:1, episode:1 }).status, 'empty')

  const newOptions = await sendTalk('再给两个开场办法。', async (input, output) => {
    const payload = JSON.stringify(input.messages)
    assert.ok(payload.includes('新总结：妹妹自己擦车窗。'))
    assert.equal(payload.includes('让父亲来接班'), false)
    output('新选项：先让妹妹把车窗上的雾擦掉。')
    return written(8, 4)
  })
  assert.equal(newOptions.turn.state, 'written')
  const newProposal = await sendTalk('照第二种写第一集。', async (input, output) => {
    assert.ok(JSON.stringify(input.messages).includes('先让妹妹把车窗上的雾擦掉'))
    output('照新选项交给稿纸。')
    return proposed(1, 'paper', 12, 4)
  })
  assert.equal(newProposal.turn.state, 'proposed')
  let draftInput
  reply = async (input, output) => {
    draftInput = input
    assert.equal(Object.hasOwn(input, 'episodeDraft'), false)
    output('新第一集正文。')
    return written(15, 5)
  }
  const intent = { ...context, part:1, operation:newProposal.turn.meta.draftOperation,
    kind:'compose', revision:0, after:null, prompt:newProposal.req.prompt, proposal:newProposal.req.operation }
  await agent.run(intent, () => {})
  const payload = JSON.stringify(draftInput.messages)
  assert.ok(payload.includes('新总结：妹妹自己擦车窗。'))
  assert.ok(payload.includes('先让妹妹把车窗上的雾擦掉'))
  assert.equal(payload.includes('让父亲来接班'), false)
  const draftTurn = agent.room({ ...context, part:1 }).turns.at(-1)
  assert.equal(draftTurn.kind, 'compose')
  assert.equal(draftTurn.operation, intent.operation)
  assert.equal((await agent.accept({ ...context, part:1, operation:intent.operation, text:draftTurn.body })).ok, true)
  assert.equal(pageOf({ project, season:1, episode:1 }).text, '新第一集正文。')
  assert.equal(calls.length, 5)
})

test('J125-C16 改口后未启动旧委托不能再动笔，新委托停写保留片段且同操作重放不重发', async t => {
  const { make, journal, put, pageOf } = setup(t)
  put(doc('summary'), '本季约定：妹妹知道票号 71。')
  const calls = []
  let reply = async () => { throw new Error('缺少替身答复') }
  const agent = make(async (input, output) => {
    calls.push(input)
    return reply(input, output)
  })
  const ep = episode => ({ project, season:1, episode })
  const talk = async (prompt, after, handler) => {
    reply = async (input, output) => {
      assert.equal(input.episodeDraft, true)
      return handler(input, output)
    }
    const req = { ...context, operation:randomUUID(), kind:'talk', prompt, after }
    await agent.run(req, () => {})
    return { ...req, turn:agent.room(context).turns.find(turn => turn.operation === req.operation) }
  }

  const first = await talk('按刚才定的写第一集。', null, async (_, output) => {
    output('我交给稿纸。')
    return { status:'proposed', proposal:{ episode:1, destination:'paper' }, usage:{ input:11, output:3 }, reported:'fixture' }
  })
  const oldDraft = { ...context, part:1, operation:first.turn.meta.draftOperation, kind:'compose',
    revision:0, after:null, prompt:first.prompt, proposal:first.operation }
  const cancel = await talk('我改主意了，先别写第一集，刚才那个想法取消。', first.operation, async (_, output) => {
    output('好，先不写。')
    return { status:'written', usage:{ input:5, output:2 }, reported:'fixture' }
  })
  assert.equal(cancel.turn.state, 'written')
  const callsBeforeOld = calls.length
  const oldIntent = { ...oldDraft }
  await assert.rejects(agent.run(oldIntent, () => {}))
  assert.equal(calls.length, callsBeforeOld)
  assert.equal(journal.page(context, 1).length, 0)
  assert.equal(pageOf(ep(1)).status, 'empty')
  assert.deepEqual(agent.room(context).turns.map(turn => turn.body), ['我交给稿纸。', '好，先不写。'])

  const second = await talk('那就现在写第 2 集。', cancel.operation, async (_, output) => {
    output('好。')
    return { status:'proposed', proposal:{ episode:2, destination:'paper' }, usage:{ input:13, output:4 }, reported:'fixture' }
  })
  const stop = new AbortController()
  reply = async (_, output) => {
    output('第二集写到一半，')
    stop.abort()
    return { status:'written', usage:{ input:18, output:5 }, reported:'fixture' }
  }
  const secondDraft = { ...context, part:2, operation:second.turn.meta.draftOperation, kind:'compose',
    revision:0, after:null, prompt:second.prompt, proposal:second.operation }
  const stopFrames = []
  await agent.run(secondDraft, (event, id) => stopFrames.push({ id, event }), stop.signal)
  assert.equal(stopFrames.at(-1).event.type, 'RUN_ERROR')
  const stopped = journal.page(context, 2).at(-1)
  assert.equal(stopped.state, 'stopped')
  assert.equal(stopped.body, '第二集写到一半，')
  assert.equal(stopped.meta.fragment, undefined)
  assert.deepEqual(stopped.meta.usage, { input:18, output:5 })
  assert.equal(pageOf(ep(2)).status, 'empty')
  await assert.rejects(agent.accept({ ...context, part:2, operation:secondDraft.operation, text:stopped.body }))

  const beforeReplay = calls.length
  reply = async () => { throw new Error('停止后重放不应再调用') }
  const replayFrames = []
  await agent.run(secondDraft, (event, id) => replayFrames.push({ id, event }))
  assert.equal(calls.length, beforeReplay)
  assert.equal(replayFrames.at(-1).event.type, 'RUN_ERROR')
  assert.equal(replayFrames.at(-1).event.code, 'stopped')
  assert.equal(journal.page(context, 2).length, 1)
  assert.equal(pageOf(ep(2)).status, 'empty')
})

test('J125-F16 停写后的本笔读回等落定，普通和其他读不拦，迟到文字不存也不重发', async t => {
  const { make, journal, pageOf } = setup(t)
  const key = { project, season:1, part:2 }
  const operation = randomUUID()
  const partial = '第二集写到一半，'
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  let writes = 0
  let late
  const agent = make(async (input, output) => {
    writes++
    assert.equal(Object.hasOwn(input, 'episodeDraft'), false)
    late = output
    output(partial)
    started.resolve()
    return await release.promise
  })
  const stop = new AbortController()
  const draft = { ...key, part:2, operation, kind:'compose', revision:0, after:null, prompt:'那就现在写第 2 集。' }
  const running = agent.run(draft, () => {}, stop.signal)
  await started.promise
  stop.abort()
  late('取消后迟到的文字。')
  assert.equal(typeof agent.room(key).then, 'undefined')
  assert.equal(agent.room(key).turns.at(-1).state, 'running')
  assert.equal(agent.room(key).turns.at(-1).body, '')
  const otherSeason = agent.room({ ...key, season:2, operation })
  assert.equal(typeof otherSeason.then, 'undefined')
  assert.deepEqual(otherSeason.turns, [])
  const otherOperation = agent.room({ ...key, operation:randomUUID() })
  assert.equal(typeof otherOperation.then, 'undefined')
  assert.equal(otherOperation.turns.at(-1).state, 'running')
  assert.equal(typeof agent.room({ ...key, project:randomUUID(), operation }).then, 'undefined')

  const replies = []
  let early = false
  const readback = serveAssistant('/api/room', { ...key, operation }, agent, {}, (res, status, data) => {
    replies.push({ status, data })
  }).then(() => { early = true })
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(early, false)
  assert.equal(replies.length, 0)

  release.resolve({ status:'written', usage:{ input:9, output:3 }, reported:'fixture' })
  await running
  await readback
  assert.equal(replies.length, 1)
  assert.equal(replies[0].status, 200)
  const stopped = replies[0].data.turns.at(-1)
  assert.equal(stopped.operation, operation)
  assert.equal(stopped.state, 'stopped')
  assert.equal(stopped.body, partial)
  assert.deepEqual(stopped.meta.usage, { input:9, output:3 })
  assert.equal(journal.page(key, 2).length, 1)
  assert.equal(pageOf({ project, season:1, episode:2 }).status, 'empty')
  assert.equal(writes, 1)

  const replay = []
  await agent.run(draft, event => replay.push(event))
  assert.equal(writes, 1)
  assert.equal(replay.at(-1).type, 'RUN_ERROR')
  assert.equal(replay.at(-1).code, 'stopped')
  assert.equal(journal.page(key, 2).length, 1)
  assert.equal(pageOf({ project, season:1, episode:2 }).status, 'empty')
})

test('J125-C16 单集委托不能改写目标、原话、去向或版本，已有稿只给候选并保护手改', async t => {
  const { make, journal, put, pageOf } = setup(t)
  put(doc('summary'), '本季约定：妹妹知道票号 71。')
  const calls = []
  let reply = async () => { throw new Error('缺少替身答复') }
  const agent = make(async (input, output) => {
    calls.push(input)
    return reply(input, output)
  })
  const ep = episode => ({ project, season:1, episode })
  const talk = async (prompt, after, handler) => {
    reply = async (input, output) => {
      assert.equal(input.episodeDraft, true)
      return handler(input, output)
    }
    const req = { ...context, operation:randomUUID(), kind:'talk', prompt, after }
    await agent.run(req, () => {})
    return { req, turn:agent.room(context).turns.find(turn => turn.operation === req.operation) }
  }
  const other = randomUUID()

  const first = await talk('按刚才定的写第 2 集。', null, async (_, output) => {
    output('交给稿纸。')
    return { status:'proposed', proposal:{ episode:2, destination:'paper' }, usage:{ input:11, output:3 }, reported:'fixture' }
  })
  const operation = first.turn.meta.draftOperation
  const intent = { ...context, part:2, operation, kind:'compose', revision:0, after:null,
    prompt:first.req.prompt, proposal:first.req.operation }
  const beforeInvalid = calls.length
  for (const bad of [
    { ...intent, project:other },
    { ...intent, season:2 },
    { ...intent, part:3 },
    { ...intent, prompt:'改写原话' },
    { ...intent, operation:randomUUID() },
    { ...intent, operation:undefined },
    { ...intent, proposal:randomUUID() },
    { ...intent, proposal:undefined },
    { ...intent, kind:'preview' },
    { ...intent, after:randomUUID() },
    { ...intent, kind:'preview', revision:1 },
  ]) await assert.rejects(agent.run(bad, () => {}), JSON.stringify(bad))
  assert.equal(calls.length, beforeInvalid)
  assert.equal(journal.page(context, 2).length, 0)
  assert.equal(pageOf(ep(2)).status, 'empty')

  put(ep(1), '已有第一集正文。')
  const second = await talk('把第一集重写一版。', first.req.operation, async (_, output) => {
    output('交给稿纸。')
    return { status:'proposed', proposal:{ episode:1, destination:'paper' }, usage:{ input:12, output:4 }, reported:'fixture' }
  })
  const existing = { ...context, part:1, operation:second.turn.meta.draftOperation, kind:'compose',
    revision:1, after:null, prompt:second.req.prompt, proposal:second.req.operation }
  await assert.rejects(agent.run(existing, () => {}))
  assert.equal(calls.length, beforeInvalid + 1)
  let draftInput
  reply = async (input, output) => {
    draftInput = input
    assert.equal(Object.hasOwn(input, 'episodeDraft'), false)
    output('第一集候选稿。')
    return { status:'written', usage:{ input:22, output:8 }, reported:'fixture' }
  }
  await agent.run({ ...existing, kind:'preview' }, () => {})
  const candidate = journal.page(context, 1).at(-1)
  assert.equal(candidate.kind, 'preview')
  assert.equal(candidate.state, 'written')
  assert.equal(candidate.prompt, second.req.prompt)
  assert.equal(pageOf(ep(1)).text, '已有第一集正文。')
  assert.equal(pageOf(ep(1)).revision.number, 1)
  put(ep(1), '作者刚手改的正文。')
  const stale = await agent.accept({ ...context, part:1, operation:candidate.operation, text:candidate.body })
  assert.equal(stale.ok, false)
  assert.equal(stale.value.code, 'edited')
  assert.equal(pageOf(ep(1)).text, '作者刚手改的正文。')
  assert.equal(pageOf(ep(1)).revision.number, 2)

  const sample = await talk('第三集先起稿，我先看看。', second.req.operation, async (_, output) => {
    output('先给候选。')
    return { status:'proposed', proposal:{ episode:3, destination:'sample' }, usage:{ input:9, output:2 }, reported:'fixture' }
  })
  const beforeSample = calls.length
  await assert.rejects(agent.run({ ...context, part:3, operation:sample.turn.meta.draftOperation,
    kind:'compose', revision:0, after:null, prompt:sample.req.prompt, proposal:sample.req.operation }, () => {}))
  assert.equal(calls.length, beforeSample)
})

test('J125-C16 无正式总结的旧或伪造提议不能启动写稿', async t => {
  const { make, journal } = setup(t)
  const calls = []
  const agent = make(async input => { calls.push(input); throw new Error('不应调用模型') })
  const talk = randomUUID(), draft = randomUUID()
  const prompt = '按刚才定的写第一集。'
  const recordInput = { ...context, operation:talk, kind:'talk', prompt, after:null,
    target:doc('inspiration'), base:{ entry:'inspiration', number:0 },
    dependencies:[{ target:doc('summary'), revision:{ entry:'summary', number:0 } }] }
  journal.begin({ ...recordInput, input:JSON.stringify(recordInput) })
  journal.record(talk, 'proposed', '', { proposal:{ episode:1, destination:'paper' }, draftOperation:draft,
    usage:{ input:1, output:1 } })
  await assert.rejects(agent.run({ ...context, part:1, operation:draft, kind:'compose', revision:0,
    after:null, prompt, proposal:talk }, () => {}))
  await assert.rejects(agent.run({ ...context, part:1, operation:draft, kind:'compose', revision:0,
    after:null, prompt }, () => {}))
  assert.equal(calls.length, 0)
})

test('J133 下一集按本作品本季已存最大集号加一，明确数字不读也不重算', async t => {
  const { make, journal, put, actions, books } = setup(t)
  put(doc('summary'), '本季约定：妹妹知道票号 71。')
  const other = randomUUID()
  books.push({ id: other, title: '末班车', market: 'CN' })
  put(doc('summary', 1, other), '另一部同名作品。')
  const ep = (episode, season = 1, projectId = project) => ({ project: projectId, season, episode })
  const otherContext = { project: other, season: 1 }
  put(ep(4), '甲第四集。')
  put(ep(1, 1, other), '乙第一集。')
  put(ep(9, 2), '甲第二季第九集。')
  const calls = []
  let reply
  const agent = make(async (input, output) => {
    calls.push(input)
    return reply(input, output)
  })
  const nextWords = '现在接着写下一集。'
  const proposalUsage = { input: 9, output: 2 }
  const sendTalk = async (key, prompt, episode, destination) => {
    const req = { ...key, operation: randomUUID(), kind: 'talk', prompt,
      after: journal.page(key, null).at(-1)?.operation ?? null }
    const frames = []
    reply = async (input, output) => {
      assert.equal(input.episodeDraft, true)
      output('交给稿纸。')
      return { status: 'proposed', proposal: { episode, destination },
        usage: { ...proposalUsage }, reported: 'fixture' }
    }
    await agent.run(req, (event, id) => frames.push({ id, event }))
    return { req, frames, turn: journal.page(key, null).at(-1) }
  }

  const numeric = await sendTalk(context, '填空白第 2 集。', 2, 'paper')
  assert.equal(actions.filter(action => action === 'episodes').length, 0)
  assert.equal(numeric.turn.state, 'proposed')
  assert.deepEqual(numeric.turn.meta.proposal, { episode: 2, destination: 'paper' })
  assert.deepEqual(numeric.turn.meta.usage, proposalUsage)
  assert.deepEqual(numeric.frames.at(-1).event.result.proposal, { episode: 2, destination: 'paper' })

  const nextA = await sendTalk(context, nextWords, 'next', 'paper')
  assert.equal(actions.filter(action => action === 'episodes').length, 1)
  assert.equal(nextA.turn.state, 'proposed')
  assert.deepEqual(nextA.turn.meta.proposal, { episode: 5, destination: 'paper' })
  assert.deepEqual(nextA.turn.meta.usage, proposalUsage)
  const nextAOperation = nextA.turn.meta.draftOperation
  assert.deepEqual(nextA.frames.at(-1).event.result,
    { proposal: { episode: 5, destination: 'paper' }, draftOperation: nextAOperation })

  put(ep(10), '甲第十集。')
  const replayFrames = []
  const beforeReplay = calls.length
  await agent.run(nextA.req, (event, id) => replayFrames.push({ id, event }))
  assert.equal(calls.length, beforeReplay)
  assert.equal(actions.filter(action => action === 'episodes').length, 1)
  assert.equal(replayFrames.at(-1).event.result.replay, true)
  assert.equal(Object.hasOwn(replayFrames.at(-1).event.result, 'draftOperation'), false)
  assert.deepEqual(journal.page(context, null).at(-1).meta.proposal, { episode: 5, destination: 'paper' })

  let draftInput
  reply = async (input, output) => {
    draftInput = input
    assert.equal(Object.hasOwn(input, 'episodeDraft'), false)
    output('第五集正文。')
    return { status: 'written', usage: { input: 20, output: 6 }, reported: 'fixture' }
  }
  const draftRequest = { ...context, part: 5, operation: nextAOperation, kind: 'compose', revision: 0,
    after: null, prompt: nextA.req.prompt, proposal: nextA.req.operation }
  await agent.run(draftRequest, () => {})
  assert.ok(JSON.stringify(draftInput.messages).includes('甲第四集。'))
  assert.equal(journal.page(context, 5).at(-1).state, 'written')
  assert.equal((await agent.accept({ ...context, part: 5, operation: nextAOperation, text: '第五集正文。' })).ok, true)

  const nextB = await sendTalk(otherContext, nextWords, 'next', 'sample')
  assert.equal(nextB.turn.state, 'proposed')
  assert.deepEqual(nextB.turn.meta.proposal, { episode: 2, destination: 'sample' })
  assert.deepEqual(nextB.turn.meta.usage, proposalUsage)

  put(doc('summary', 2), '甲第二季约定。')
  const nextSeason = await sendTalk({ ...context, season: 2 }, nextWords, 'next', 'paper')
  assert.deepEqual(nextSeason.turn.meta.proposal, { episode: 10, destination: 'paper' })

  put(doc('summary', 2, other), '乙第二季约定。')
  const emptySeason = await sendTalk({ ...otherContext, season: 2 }, nextWords, 'next', 'paper')
  assert.deepEqual(emptySeason.turn.meta.proposal, { episode: 1, destination: 'paper' })
})

test('J133 下一集读取失败与达到集号上限保留用量且不打开稿纸', async t => {
  const { make, journal, put, hooks } = setup(t)
  put(doc('summary'), '本季约定：妹妹知道票号 71。')
  const calls = []
  const usage = { input: 13, output: 4 }
  const agent = make(async input => {
    calls.push(input)
    return { status: 'proposed', proposal: { episode: 'next', destination: 'paper' }, usage, reported: 'fixture' }
  })

  hooks.episodes = async () => ({ ok: false, value: { code: 'format' } })
  const failedRequest = { ...request('talk', null), prompt: '接着写下一集。' }
  await assert.rejects(agent.run(failedRequest, () => {}), /作品库读取失败/)
  assert.equal(calls.length, 1)
  const failed = journal.page(context, null).at(-1)
  assert.equal(failed.operation, failedRequest.operation)
  assert.equal(failed.state, 'interrupted')
  assert.deepEqual(failed.meta.usage, usage)
  assert.equal(Object.hasOwn(failed.meta, 'proposal'), false)
  assert.equal(Object.hasOwn(failed.meta, 'draftOperation'), false)
  assert.equal(agent.room(context).turns.at(-1).state, 'interrupted')
  const replay = []
  await agent.run(failedRequest, event => replay.push(event))
  assert.equal(calls.length, 1)
  assert.equal(replay.at(-1).type, 'RUN_ERROR')
  assert.equal(replay.at(-1).code, 'interrupted')

  hooks.episodes = undefined
  put({ project, season: 1, episode: 4294967295 }, '最大集。')
  const cappedFrames = []
  const cappedRequest = { ...request('talk', failedRequest.operation), prompt: '接着写下一集。' }
  await agent.run(cappedRequest, (event, id) => cappedFrames.push({ id, event }))
  const capped = journal.page(context, null).at(-1)
  assert.equal(capped.state, 'incomplete')
  assert.deepEqual(capped.meta.usage, usage)
  assert.equal(Object.hasOwn(capped.meta, 'proposal'), false)
  assert.equal(Object.hasOwn(capped.meta, 'draftOperation'), false)
  assert.equal(cappedFrames.at(-1).event.type, 'RUN_ERROR')
  assert.equal(cappedFrames.at(-1).event.code, 'incomplete')
  assert.equal(agent.room(context).turns.at(-1).state, 'incomplete')
  assert.equal(calls.length, 2)
})

test('J133 下一集读取等待时停写保留用量，迟到回包不生成提议', async t => {
  const { make, journal, put, hooks, actions } = setup(t)
  put(doc('summary'), '本季约定：妹妹知道票号 71。')
  const stop = new AbortController()
  hooks.episodes = async projectId => {
    assert.equal(projectId, project)
    stop.abort()
    return { ok: true, value: [] }
  }
  const calls = []
  const usage = { input: 15, output: 4 }
  const agent = make(async (input, output) => {
    calls.push(input)
    output('交给稿纸。')
    return { status: 'proposed', proposal: { episode: 'next', destination: 'paper' }, usage, reported: 'fixture' }
  })
  const stoppedRequest = { ...request('talk', null), prompt: '接着写下一集。' }
  const frames = []
  await agent.run(stoppedRequest, (event, id) => frames.push({ id, event }), stop.signal)
  const stopped = journal.page(context, null).at(-1)
  assert.equal(calls.length, 1)
  assert.equal(stopped.operation, stoppedRequest.operation)
  assert.equal(stopped.state, 'stopped')
  assert.equal(stopped.body, '交给稿纸。')
  assert.deepEqual(stopped.meta.usage, usage)
  assert.equal(Object.hasOwn(stopped.meta, 'proposal'), false)
  assert.equal(Object.hasOwn(stopped.meta, 'draftOperation'), false)
  assert.equal(frames.at(-1).event.type, 'RUN_ERROR')
  assert.equal(frames.at(-1).event.code, 'stopped')
  assert.equal(agent.room(context).turns.at(-1).state, 'stopped')
  assert.equal(actions.filter(action => action === 'episodes').length, 1)
})

test('J45-AM16 灵感对话带本季当前末场的完整末段和真实季集版，改稿、同文恢复或新增末集后旧答退出', async t => {
  const { make, journal, put, pages, books, pageOf } = setup(t)
  const other = randomUUID()
  const a = project
  books.push({ id: other, title: '末班车', market: 'CN' })
  const summary = '同名作品相同总结：末场里谁读了相片，要照本季已存原稿。'
  put(doc('summary'), summary)
  put(doc('summary', 1, other), summary)
  const longLead = '长'.repeat(3000) + '前一句也完整。'
  const aText = longLead + '弟弟翻过 71 号相片，读完背后的字。姐姐隔着落地的卷帘门等他。'
  put({ project: a, season: 1, episode: 1 }, '甲旧稿一。')
  put({ project: a, season: 1, episode: 1 }, '甲旧稿二。')
  put({ project: a, season: 1, episode: 1 }, aText)
  put({ project: a, season: 2, episode: 91 }, '另季第九十一集：妹妹在月台。')
  const bText = longLead + '姐姐翻过 17 号相片，读完背后的字。弟弟隔着落地的卷帘门等她。'
  put({ project: other, season: 1, episode: 4 }, '乙旧第四集。')
  put({ project: other, season: 1, episode: 4 }, bText)
  put({ project: other, season: 1, episode: 2 }, '最近才改的较小集：弟弟在厨房。')
  put({ project: other, season: 2, episode: 4 }, '另季同号：妹妹在雪地。')
  put({ project: other, season: 2, episode: 9 }, '另季更大的第九集：妹妹在码头。')
  const operations = [...pages.values()].flatMap(page => page.receipt?.operation ? [page.receipt.operation] : [])
  const asked = '先别写。翻看本季末集的最后一场。只说谁亲眼读过相片背后的字、相片几号。'
  const replies = []
  let spoken = ''
  let current
  const model = async (input, output) => {
    replies.push(input)
    output(spoken)
    return { status: 'written', usage: { input: 1, output: 1 }, reported: 'fixture' }
  }
  current = make((input, output) => model(input, output))
  const send = async (key, prompt, body) => {
    spoken = body
    const req = { ...key, operation: randomUUID(), kind: 'talk', prompt,
      after: journal.page(key, null).at(-1)?.operation ?? null }
    await current.run(req, () => {})
    const input = replies.at(-1)
    const payload = JSON.stringify(input.messages)
    const context = JSON.parse(input.messages[1].content.slice(input.messages[1].content.indexOf('\n') + 1))
    return { req, input, payload, context, turn: journal.page(key, null).at(-1) }
  }
  const aTurn = await send({ project: a, season: 1 }, asked, '只有弟弟读过，是 71 号。')
  assert.deepEqual(aTurn.context.本季末场, { season: 1, episode: 1, revision: 3,
    text: '弟弟翻过 71 号相片，读完背后的字。姐姐隔着落地的卷帘门等他。' })
  const aEnd = aTurn.turn.dependencies.find(dep => dep.season_end)
  assert.deepEqual(aEnd.target, { project: a, season: 1, episode: 1 })
  assert.equal(aEnd.revision.number, 3)
  for (const absent of ['长'.repeat(8), '前一句也完整', '姐姐翻过 17 号相片', '另季第九十一集', '最近才改的较小集', other])
    assert.equal(aTurn.payload.includes(absent), false, absent)
  assert.equal(aTurn.payload.includes(a), false)
  for (const op of operations) assert.equal(aTurn.payload.includes(op), false, op)

  const bTurn = await send({ project: other, season: 1 }, asked, '只有姐姐读过，是 17 号。')
  assert.deepEqual(bTurn.context.本季末场, { season: 1, episode: 4, revision: 2,
    text: '姐姐翻过 17 号相片，读完背后的字。弟弟隔着落地的卷帘门等她。' })
  const bEnd = bTurn.turn.dependencies.find(dep => dep.season_end)
  assert.deepEqual(bEnd.target, { project: other, season: 1, episode: 4 })
  assert.equal(bEnd.revision.number, 2)
  for (const absent of ['弟弟翻过 71 号相片', '另季第', '最近才改的较小集', '另季同号', '另季更大的第九集', a])
    assert.equal(bTurn.payload.includes(absent), false, absent)
  assert.equal(aTurn.input.messages[0].content, bTurn.input.messages[0].content)
  assert.notEqual(aTurn.payload, bTurn.payload)

  put({ project: a, season: 1, episode: 1 }, longLead + '姐姐翻过 72 号相片，读完背后的字。弟弟隔着落地的卷帘门等她。')
  current = make((input, output) => model(input, output))
  const edited = await send({ project: a, season: 1 }, asked, '手改后只有姐姐读过，是 72 号。')
  assert.equal(edited.context.本季末场.revision, 4)
  assert.equal(edited.context.本季末场.text, '姐姐翻过 72 号相片，读完背后的字。弟弟隔着落地的卷帘门等她。')
  assert.equal(edited.turn.dependencies.find(dep => dep.season_end).revision.number, 4)
  assert.equal(edited.payload.includes('只有弟弟读过，是 71 号。'), false)
  assert.equal(edited.payload.includes('弟弟翻过 71 号相片'), false)
  assert.ok(journal.page({ project: a, season: 1 }, null).some(turn => turn.body === '只有弟弟读过，是 71 号。'))

  const editedPage = pageOf({ project: a, season: 1, episode: 1 })
  put({ project: a, season: 1, episode: 1 }, editedPage.text, { restored_from: 4 })
  const restored = await send({ project: a, season: 1 }, asked, '同文恢复后姐姐读过，是 72 号。')
  assert.equal(restored.context.本季末场.revision, 5)
  assert.equal(restored.turn.dependencies.find(dep => dep.season_end).revision.number, 5)
  assert.equal(restored.payload.includes('手改后只有姐姐读过，是 72 号。'), false)
  assert.equal(restored.payload.includes('只有弟弟读过，是 71 号。'), false)

  put({ project: a, season: 1, episode: 2 }, '新末场：妹妹翻过 88 号相片，读完背后的字。')
  put({ project: a, season: 1, episode: 1 }, '又改的较小集：弟弟在门口。')
  const added = await send({ project: a, season: 1 }, asked, '新增末集后妹妹读过，是 88 号。')
  assert.deepEqual(added.context.本季末场, { season: 1, episode: 2, revision: 1,
    text: '新末场：妹妹翻过 88 号相片，读完背后的字。' })
  const addedEnds = added.turn.dependencies.filter(dep => dep.season_end)
  assert.deepEqual(addedEnds.map(dep => dep.target), [{ project: a, season: 1, episode: 2 }])
  assert.equal(addedEnds[0].revision.number, 1)
  for (const old of ['同文恢复后姐姐读过，是 72 号。', '手改后只有姐姐读过，是 72 号。', '只有弟弟读过，是 71 号。', '又改的较小集'])
    assert.equal(added.payload.includes(old), false, old)
  assert.ok(journal.page({ project: a, season: 1 }, null).some(turn => turn.body === '同文恢复后姐姐读过，是 72 号。'))

  put(doc('summary', 2), '第二季约定：照当前末场接。')
  put({ project: a, season: 2, episode: 91 }, '第二季末场：第九十一集，姐姐在车站。')
  const nextSeason = await send({ project: a, season: 2 }, '这一季接着怎么聊？', '第二季答复。')
  assert.deepEqual(nextSeason.context.本季末场, { season: 2, episode: 91, revision: 2,
    text: '第二季末场：第九十一集，姐姐在车站。' })
  assert.equal(nextSeason.context.continuation.summary, summary)
  assert.equal(nextSeason.payload.includes('新末场：妹妹翻过 88 号相片'), false)
  const nextEnds = nextSeason.turn.dependencies.filter(dep => dep.season_end)
  assert.deepEqual(nextEnds.map(dep => dep.target), [{ project: a, season: 2, episode: 91 }])

  put(doc('summary', 3), '第三季约定：还没有稿。')
  const emptySeason = await send({ project: a, season: 3 }, '第三季怎么开场？', '第三季答复。')
  assert.equal(Object.hasOwn(emptySeason.context, '本季末场'), false)
  assert.equal(emptySeason.turn.dependencies.some(dep => dep.season_end), false)
  assert.equal(emptySeason.context.continuation.summary, '第二季约定：照当前末场接。')
})

test('J45-AM16 无总结、选题、直接简报和总结不自动扩大原文范围', async t => {
  const { put, agent, journal, calls, reply: answerWith } = dialogue(t)
  put(doc('inspiration'), '手记：姐姐知道号码。')
  put({ project, season: 1, episode: 1 }, '末场：弟弟读了 71 号相片。')
  const send = async (kind, prompt, after = null) => {
    await agent.run({ project, season: 1, operation: randomUUID(), kind, prompt, after }, () => {})
    const input = calls.at(-1)
    const payload = JSON.stringify(input.messages)
    const data = JSON.parse(input.messages[1].content.slice(input.messages[1].content.indexOf('\n') + 1))
    return { req: journal.page(context, null).at(-1), input, payload, data }
  }
  answerWith(async (_, output) => {
    output('无总结时只按手记答复。')
    return { status: 'written', usage: { input: 1, output: 1 }, reported: 'fixture' }
  })
  const noSummary = await send('talk', '没有总结时先聊末场。')
  assert.equal(Object.hasOwn(noSummary.data, '本季末场'), false)
  assert.ok(noSummary.payload.includes('手记：姐姐知道号码。'))
  assert.equal(noSummary.payload.includes('末场：弟弟读了 71 号相片。'), false)
  assert.equal(noSummary.req.dependencies.some(dep => dep.target.episode !== undefined), false)

  put(doc('summary'), '正式总结：姐姐知道号码。')
  answerWith(async (_, output) => {
    output('选题答复：雨夜码头。')
    return { status: 'written', usage: { input: 1, output: 1 }, reported: 'fixture' }
  })
  const ideas = await send('ideas', '给几个方向。', noSummary.req.operation)
  assert.equal(Object.hasOwn(ideas.data, '本季末场'), false)
  assert.ok(ideas.payload.includes('正式总结：姐姐知道号码。'))
  assert.equal(ideas.payload.includes('末场：弟弟读了 71 号相片。'), false)
  assert.equal(ideas.req.dependencies.some(dep => dep.target.episode !== undefined), false)

  answerWith(async (_, output) => {
    output('提案：姐姐知道号码。')
    return { status: 'written', usage: { input: 1, output: 1 }, reported: 'fixture' }
  })
  const brief = await send('brief', '聊完了，先给我一份简报核对。', ideas.req.operation)
  assert.equal(Object.hasOwn(brief.data, '本季末场'), false)
  assert.equal(brief.req.dependencies.some(dep => dep.target.episode !== undefined), false)
  const accepted = await agent.accept({ project, season: 1, operation: brief.req.operation, text: '提案：姐姐知道号码。' })
  assert.equal(accepted.ok, true)

  answerWith(async (_, output) => {
    output('总结答复：姐姐知道号码。')
    return { status: 'written', usage: { input: 1, output: 1 }, reported: 'fixture' }
  })
  const summary = await send('summary', '照刚才确认的简报写灵感总结。', brief.req.operation)
  assert.equal(Object.hasOwn(summary.data, '本季末场'), false)
  assert.ok(summary.payload.includes('提案：姐姐知道号码。'))
  assert.equal(summary.payload.includes('末场：弟弟读了 71 号相片。'), false)
  assert.equal(summary.req.dependencies.some(dep => dep.target.episode !== undefined), false)
})

test('J45-AM16 只提出动笔时稿纸不带聊天末场，未选问答与较小集号不挡直接补集', async t => {
  const ep = episode => ({ project, season: 1, episode })
  const directWords = '现在直接补写第 2 集，弟弟先开口问客人姓名，交给稿纸。'
  await t.test('直接提议补第 2 集', async t => {
    const { make, journal, put, pageOf } = setup(t)
    put(doc('summary'), '本季约定：姐弟在照相馆等人。')
    put(doc('inspiration'), '手记旧说：不随本票带入。')
    put(ep(1), '第一集正文：弟弟在门口等。')
    put(ep(4), '末场：姐姐翻过 17 号相片，读完背后的字。')
    put(ep(4), '末场当前：姐姐翻过 18 号相片，读完背后的字。')
    const calls = []
    let reply = async () => { throw new Error('缺少替身答复') }
    const agent = make(async (input, output) => { calls.push(input); return reply(input, output) })
    const sendTalk = async (prompt, handler) => {
      reply = async (input, output) => {
        assert.equal(input.episodeDraft, true)
        return handler(input, output)
      }
      const req = { project, season: 1, operation: randomUUID(), kind: 'talk', prompt,
        after: journal.page(context, null).at(-1)?.operation ?? null }
      await agent.run(req, () => {})
      return { req, turn: journal.page(context, null).at(-1) }
    }
    const proposalReply = '好，我交给稿纸。'
    const proposal = await sendTalk(directWords, async (input, output) => {
      assert.ok(JSON.stringify(input.messages).includes('末场当前：姐姐翻过 18 号相片'))
      output(proposalReply)
      return { status: 'proposed', proposal: { episode: 2, destination: 'paper' },
        usage: { input: 30, output: 5 }, reported: 'fixture' }
    })
    assert.equal(proposal.turn.state, 'proposed')
    assert.deepEqual(proposal.turn.meta.discussion, [])
    assert.deepEqual(proposal.turn.meta.proposal, { episode: 2, destination: 'paper' })
    let draftInput
    reply = async (input, output) => {
      draftInput = input
      assert.equal(Object.hasOwn(input, 'episodeDraft'), false)
      output('第二集正文：弟弟问：“您贵姓？”')
      return { status: 'written', usage: { input: 20, output: 6 }, reported: 'fixture' }
    }
    const operation = proposal.turn.meta.draftOperation
    const intent = { project, season: 1, part: 2, operation, kind: 'compose', revision: 0,
      after: null, prompt: directWords, proposal: proposal.req.operation }
    await agent.run(intent, () => {})
    const payload = JSON.stringify(draftInput.messages)
    assert.ok(payload.includes('本季约定：姐弟在照相馆等人。'))
    assert.ok(payload.includes('第一集正文：弟弟在门口等。'))
    assert.ok(payload.includes(directWords))
    for (const absent of ['末场当前：姐姐翻过 18 号相片', '末场：姐姐翻过 17 号相片', '手记旧说', proposalReply])
      assert.equal(payload.includes(absent), false, absent)
    const draftTurn = journal.page({ project, season: 1 }, 2).at(-1)
    assert.equal(draftTurn.state, 'written')
    assert.equal(draftTurn.dependencies.some(dep => dep.target?.episode === 4), false)
    assert.equal(draftTurn.dependencies.some(dep => dep.season_end), false)
    put(ep(4), '末场又改：妹妹翻过 88 号相片。')
    const saved = await agent.accept({ project, season: 1, part: 2, operation, text: draftTurn.body })
    assert.equal(saved.ok, true)
    assert.equal(pageOf(ep(2)).text, draftTurn.body)
  })
  await t.test('交过稿的旧讨论不随新提议进稿纸', async t => {
    const { make, journal, put, pageOf } = setup(t)
    put(doc('summary'), '本季约定：姐弟在照相馆等人。')
    put(ep(4), '末场：姐姐翻过 17 号相片，读完背后的字。')
    const calls = []
    let reply = async () => { throw new Error('缺少替身答复') }
    const agent = make(async (input, output) => { calls.push(input); return reply(input, output) })
    const sendTalk = async (prompt, handler) => {
      reply = async (input, output) => {
        assert.equal(input.episodeDraft, true)
        return handler(input, output)
      }
      const req = { project, season: 1, operation: randomUUID(), kind: 'talk', prompt,
        after: journal.page(context, null).at(-1)?.operation ?? null }
      await agent.run(req, () => {})
      return { req, turn: journal.page(context, null).at(-1) }
    }
    const oldQuestion = '先别写。翻看本季末集的最后一场。谁读过相片？'
    const oldAsk = await sendTalk(oldQuestion, async (_, output) => {
      output('旧答：只有姐姐读过 17 号。')
      return { status: 'written', usage: { input: 8, output: 4 }, reported: 'fixture' }
    })
    assert.ok(oldAsk.turn.dependencies.some(dep => dep.season_end && dep.target?.episode === 4))
    const oldWords = '照刚才说的先写第 1 集。'
    const oldProposal = await sendTalk(oldWords, async (input, output) => {
      assert.ok(JSON.stringify(input.messages).includes('旧答：只有姐姐读过 17 号。'))
      output('旧提议回复：好，交给稿纸。')
      return { status: 'proposed', proposal: { episode: 1, destination: 'sample' },
        usage: { input: 12, output: 4 }, reported: 'fixture' }
    })
    assert.equal(oldProposal.turn.state, 'proposed')
    const newWords = '现在改补第 2 集，弟弟先开口问客人姓名，交给稿纸。'
    const newProposal = await sendTalk(newWords, async (input, output) => {
      assert.ok(JSON.stringify(input.messages).includes('末场：姐姐翻过 17 号相片'))
      output('新提议回复：照办。')
      return { status: 'proposed', proposal: { episode: 2, destination: 'paper' },
        usage: { input: 15, output: 5 }, reported: 'fixture' }
    })
    assert.deepEqual(newProposal.turn.meta.discussion, [])
    let draftInput
    reply = async (input, output) => {
      draftInput = input
      assert.equal(Object.hasOwn(input, 'episodeDraft'), false)
      output('第二集正文：弟弟先问姓氏。')
      return { status: 'written', usage: { input: 20, output: 6 }, reported: 'fixture' }
    }
    const operation = newProposal.turn.meta.draftOperation
    const intent = { project, season: 1, part: 2, operation, kind: 'compose', revision: 0,
      after: null, prompt: newWords, proposal: newProposal.req.operation }
    await agent.run(intent, () => {})
    const payload = JSON.stringify(draftInput.messages)
    for (const absent of ['旧答：只有姐姐读过 17 号。', oldQuestion, oldWords, '旧提议回复', '新提议回复', '末场：姐姐翻过 17 号相片'])
      assert.equal(payload.includes(absent), false, absent)
    const draftTurn = journal.page({ project, season: 1 }, 2).at(-1)
    assert.equal(draftTurn.dependencies.some(dep => dep.target?.episode === 4), false)
    assert.equal(draftTurn.dependencies.some(dep => dep.season_end), false)
    put(ep(4), '末场改版：妹妹翻过 88 号相片。')
    const saved = await agent.accept({ project, season: 1, part: 2, operation, text: draftTurn.body })
    assert.equal(saved.ok, true)
    assert.equal(pageOf(ep(2)).text, '第二集正文：弟弟先问姓氏。')
  })
})

test('J45-AM16 确实选了依据末场的问答时，改稿、同文恢复或新增末集使旧候选失效', async t => {
  const ep = episode => ({ project, season: 1, episode })
  const question = '先别写。翻看本季末集的最后一场。只说谁亲眼读过相片背后的字、相片几号。'
  const words = '照刚才说的写第 2 集，先看一版。'
  const answer = '只有姐姐读过，是 17 号。'
  for (const change of ['手改末场', '同文恢复', '新增末集']) await t.test(change, async t => {
    const { make, journal, put, pageOf } = setup(t)
    put(doc('summary'), '本季约定：姐弟在照相馆等人。')
    put(ep(4), '末场：姐姐翻过 17 号相片，读完背后的字。')
    const calls = []
    let reply = async () => { throw new Error('缺少替身答复') }
    const agent = make(async (input, output) => { calls.push(input); return reply(input, output) })
    const sendTalk = async (prompt, handler) => {
      reply = async (input, output) => {
        assert.equal(input.episodeDraft, true)
        return handler(input, output)
      }
      const req = { project, season: 1, operation: randomUUID(), kind: 'talk', prompt,
        after: journal.page(context, null).at(-1)?.operation ?? null }
      await agent.run(req, () => {})
      return { req, turn: journal.page(context, null).at(-1) }
    }
    const asked = await sendTalk(question, async (input, output) => {
      assert.ok(JSON.stringify(input.messages).includes('末场：姐姐翻过 17 号相片'))
      output(answer)
      return { status: 'written', usage: { input: 10, output: 4 }, reported: 'fixture' }
    })
    assert.ok(asked.turn.dependencies.some(dep => dep.season_end && dep.target?.episode === 4 &&
      dep.revision?.number === 1))
    const proposalReply = '好，我交给稿纸。'
    const proposal = await sendTalk(words, async (input, output) => {
      assert.ok(JSON.stringify(input.messages).includes(answer))
      output(proposalReply)
      return { status: 'proposed', proposal: { episode: 2, destination: 'sample' },
        usage: { input: 30, output: 5 }, reported: 'fixture' }
    })
    assert.equal(proposal.turn.state, 'proposed')
    assert.deepEqual(proposal.turn.meta.discussion, [asked.turn.operation])
    let draftInput
    reply = async (input, output) => {
      draftInput = input
      assert.equal(Object.hasOwn(input, 'episodeDraft'), false)
      output('第二集候选：弟弟问起相片。')
      return { status: 'written', usage: { input: 20, output: 6 }, reported: 'fixture' }
    }
    const operation = proposal.turn.meta.draftOperation
    const intent = { project, season: 1, part: 2, operation, kind: 'preview', revision: 0,
      after: null, prompt: words, proposal: proposal.req.operation }
    await agent.run(intent, () => {})
    const payload = JSON.stringify(draftInput.messages)
    assert.ok(payload.includes('本季约定：姐弟在照相馆等人。'))
    assert.ok(payload.includes(answer))
    assert.ok(payload.includes(words))
    assert.ok(payload.includes('姐姐翻过 17 号相片'))
    assert.equal(payload.includes(proposalReply), false)
    const draftContext = JSON.parse(draftInput.messages[1].content.slice(draftInput.messages[1].content.indexOf('\n') + 1))
    assert.ok(draftContext.material.some(item => item.episode === 4 && item.text.includes('姐姐翻过 17 号相片')))
    const draftTurn = journal.page({ project, season: 1 }, 2).at(-1)
    const edge = draftTurn.dependencies.find(dep => dep.target?.episode === 4)
    assert.ok(edge)
    assert.equal(edge.revision.number, 1)
    assert.equal(edge.season_end, true)
    if (change === '手改末场') put(ep(4), '末场改版：弟弟翻过 71 号相片，读完背后的字。')
    else if (change === '同文恢复') put(ep(4), pageOf(ep(4)).text, { restored_from: 1 })
    else put(ep(5), '新末集：妹妹翻过 99 号相片，读完背后的字。')
    const saved = await agent.accept({ project, season: 1, part: 2, operation, text: draftTurn.body })
    assert.equal(saved.ok, false)
    assert.equal(saved.value.code, 'stale_inputs')
    assert.equal(pageOf(ep(2)).status, 'empty')
  })
  await t.test('草稿开始前依据已改也拒绝', async t => {
    const { make, journal, put, pageOf } = setup(t)
    put(doc('summary'), '本季约定：姐弟在照相馆等人。')
    put(ep(4), '末场：姐姐翻过 17 号相片，读完背后的字。')
    const calls = []
    let reply = async () => { throw new Error('缺少替身答复') }
    const agent = make(async (input, output) => { calls.push(input); return reply(input, output) })
    const sendTalk = async (prompt, handler) => {
      reply = async (input, output) => {
        assert.equal(input.episodeDraft, true)
        return handler(input, output)
      }
      const req = { project, season: 1, operation: randomUUID(), kind: 'talk', prompt,
        after: journal.page(context, null).at(-1)?.operation ?? null }
      await agent.run(req, () => {})
      return { req, turn: journal.page(context, null).at(-1) }
    }
    const asked = await sendTalk(question, async (_, output) => {
      output(answer)
      return { status: 'written', usage: { input: 10, output: 4 }, reported: 'fixture' }
    })
    const proposal = await sendTalk(words, async (_, output) => {
      output('好，交给稿纸。')
      return { status: 'proposed', proposal: { episode: 2, destination: 'sample' },
        usage: { input: 30, output: 5 }, reported: 'fixture' }
    })
    assert.deepEqual(proposal.turn.meta.discussion, [asked.turn.operation])
    put(ep(4), '末场改版：弟弟翻过 71 号相片，读完背后的字。')
    reply = async () => { throw new Error('依据已改不应调用模型') }
    const before = calls.length
    const operation = proposal.turn.meta.draftOperation
    await assert.rejects(agent.run({ project, season: 1, part: 2, operation, kind: 'preview', revision: 0,
      after: null, prompt: words, proposal: proposal.req.operation }, () => {}), /这次对话的依据已有改动/)
    assert.equal(calls.length, before)
    assert.equal(journal.page({ project, season: 1 }, 2).length, 0)
    assert.equal(pageOf(ep(2)).status, 'empty')
  })
})
