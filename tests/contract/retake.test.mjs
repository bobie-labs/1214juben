import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { paperText, paperRange, markedRange } from '../../apps/desktop/ui/board/selection.mjs'

const head='  拍了拍窗。🍃\r\n　'
const old='小妹背对他，却读出了他的唇语。'
const tail=' \r\n拍了拍窗。  '
const page=head+old+tail
const cut={start:head.length,end:head.length+old.length}
const prompt='让小妹继续等。'
test('审稿定位和选段另写往返保留同句位置、表情与不同换行，拒绝过期坐标',()=>{
  const prefix=old+'\r'+head
  const source=prefix+old+tail
  const mark={at:prefix.length,before:old}
  const {start,end}=markedRange(source,mark)
  assert.equal(paperText(source).slice(start,end),old)
  assert.equal(start,paperText(prefix).length)
  assert.deepEqual(paperRange({selectionStart:start,selectionEnd:end},source),
    {start:prefix.length,end:prefix.length+old.length})
  assert.equal(markedRange('改过了。'+source,mark),null)
  for(const at of [null,-1,1.5,undefined,source.length]) assert.equal(markedRange(source,{...mark,at}),null)
})

function desk(t,text=page,replacement='她还在等。',status='written',memory) {
  const journal=openJournal(':memory:')
  t.after(journal.close)
  const request={project:randomUUID(),season:1,part:3,kind:'retake',operation:randomUUID(),prompt,revision:4,cut}
  const calls=[],saves=[],recalled=[]
  const agent=studioAgent({journal,
    async write(settings,emit) {
      calls.push(settings.messages)
      emit(replacement)
      return {status,usage:{input:13,output:15}}
    },
    memory:memory ?? {context(input){recalled.push(input)}},
    async shelf(cmd) {
      if (cmd.action==='list') return {ok:true,value:[{id:request.project,title:'风铃',market:'CN'}]}
      if (cmd.action==='save') {saves.push(cmd);return {ok:false,value:{code:'stale_inputs'}}}
      const body=cmd.target.episode===3?text:cmd.target.document==='characters'?'小妹背对窗。':''
      return {ok:true,value:{revision:{number:body?4:0},text:body}}
    },
  })
  return {agent,request,calls,saves,recalled,last:()=>agent.room(request).turns.at(-1)}
}

test('选段另写只发缺口两端、已定素材和要求，重放不再调用，采用时保护整份原稿',async t=>{
  const {agent,request,calls,saves,last,recalled}=desk(t)
  for (let i=0;i<2;i++) {
    let live=''
    await agent.run(request,e=>{if(e.delta)live+=e.delta})
    assert.equal(live,'她还在等。')
  }
  assert.equal(calls.length,1)
  assert.equal(recalled.length,1)
  assert.equal(recalled[0].prompt,prompt)
  assert.equal(recalled[0].recent,'')
  assert.ok(recalled[0].current.includes('拍了拍窗'))
  assert.ok(!JSON.stringify(recalled).includes('唇语'))
  const sent=JSON.stringify(calls)
  assert.doesNotMatch(sent,/唇语/)
  for (const s of ['小妹背对窗。','🍃',prompt]) assert.ok(sent.includes(s))
  assert.equal(last().body,head+'她还在等。'+tail)
  assert.equal(saves.length,0)
  await assert.rejects(agent.run({...request,cut:{...cut,start:0}},()=>{}))
  await assert.rejects(agent.accept({...request,text:'丢掉其余段落。'}))
  await assert.rejects(agent.accept({...request,part:4,text:last().body}))
  assert.equal((await agent.accept({...request,text:last().body})).value.code,'stale_inputs')
  assert.equal(saves.length,1)
  assert.equal(saves[0].base.number,4)
  assert.ok(saves[0].dependencies.some(d=>d.target.document==='characters' && d.revision.number===4))
})

test('重复句只改指定那一处，保留缩进与换行',async t=>{
  const {agent,request,last}=desk(t,page+old,'\n她摇头。 \n')
  await agent.run({...request,cut:{start:cut.start-3,end:cut.end+3}},()=>{})
  assert.equal(last().body,head+'她摇头。'+tail+old)
})

test('跨过半个字符或换行、过期稿、错文档与空选区都不发请求',async t=>{
  const {agent,request,calls}=desk(t)
  for (const [start,end] of [[-1,2],[1.5,8],[4,3],[0,0],[0,2],[5,page.length+1],
    [head.indexOf('🍃')+1,cut.end],[0,head.indexOf('\n')]]) {
    await assert.rejects(agent.run({...request,cut:{start,end}},()=>{}))
  }
  for (const patch of [{revision:3},{part:'characters'},{cut:null}]) {
    await assert.rejects(agent.run({...request,...patch},()=>{}))
  }
  assert.equal(calls.length,0)
})

test('空回复、超限和截断只留片段，不能采用',async t=>{
  for (const [fragment,status] of [['　','written'],['字'.repeat(48_000),'written'],['未完','truncated']]) {
    const {agent,request,last,saves}=desk(t,page,fragment,status)
    await agent.run(request,()=>{})
    assert.notEqual(last().state,'written')
    await assert.rejects(agent.accept({...request,text:last().body}))
    assert.equal(saves.length,0)
  }
})

test('J61 前文索引校验失败时选段另写报错，不吞错也不调用模型',async t=>{
  const journal=openJournal(':memory:')
  t.after(journal.close)
  const request={project:randomUUID(),season:1,part:3,kind:'retake',operation:randomUUID(),prompt,revision:4,cut}
  let called=0,written=0
  const agent=studioAgent({journal,
    write:async()=>{called++;return {status:'written',usage:{input:1,output:1}}},
    memory:{async context(){written++;throw new Error('前文与版本不符，不能作为创作依据')}},
    async shelf(cmd) {
      if (cmd.action==='list') return {ok:true,value:[{id:request.project,title:'风铃',market:'CN'}]}
      const body=cmd.target.episode===3?page:''
      return {ok:true,value:{revision:{number:body?4:0},text:body}}
    },
  })
  await assert.rejects(agent.run(request,()=>{}),/前文与版本不符/)
  assert.equal(written,1)
  assert.equal(called,0)
  assert.deepEqual(journal.page({project:request.project,season:1},3),[])
})
