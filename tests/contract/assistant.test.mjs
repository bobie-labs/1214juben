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
  const sent = []
  async function shelf({ action, target, operation, base, text }) {
    const ok = value => ({ ok:true, value })
    if (action === 'list') return ok([{ id:project, title:'末班车', market:'CN' }])
    const current = pages.get(target.document) ?? {
      revision:{ entry:target.document,number:0 }, status:'empty', text:'',
    }
    if (action === 'read') return ok(current)
    if (base.number !== current.revision.number) return { ok:false,value:{code:'edited'} }
    pages.set(target.document,{ revision:{ ...base,number:base.number+1 },status:'saved', text, receipt:{operation} })
    return ok(pages.get(target.document))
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
  return { agent:make(), make, sent, pages }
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
