import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { selectMethods } from '../../apps/research/knowledge/select.mjs'
import { stream } from '../../apps/desktop/ui/bridge/assistant.mjs'

function stage(t,reply) {
  const journal=openJournal(':memory:')
  t.after(journal.close)
  const project=randomUUID()
  const key={project,season:1,part:4}
  const {id,version}=selectMethods({market:'CN',task:'episode',experiment:true}).find(m=>m.id==='K02')
  const req={...key,kind:'compare',operation:randomUUID(),prompt:'别让她把秘密说破。',revision:1,method:{id,version}}
  const page={text:'她藏起船票。',revision:{number:1}}
  const calls=[],saves=[]
  const open=()=>studioAgent({journal,methods:selectMethods,shelf:async cmd=>{
    if(cmd.action==='list')return {ok:true,value:[{id:project,market:'CN',title:'渡口'}]}
    assert.equal(cmd.target.project,project)
    if(cmd.action==='save'){
      if(cmd.operation!==page.receipt?.operation) {
        assert.equal(cmd.base.number,page.revision.number)
        assert.deepEqual(cmd.dependencies.map(({target})=>target.document ?? target.episode),
          ['summary','inspiration','world','characters','outline',1,2,3])
        saves.push(cmd)
        page.receipt={operation:cmd.operation}
        page.revision={number:2}
        page.text=cmd.text
      }
      return {ok:true}
    }
    return {ok:true,value:cmd.target.episode===4?page:{text:cmd.target.episode===3?'刚上一班船。':'',revision:{number:0}}}
  },write:async (input,emit)=>{
    calls.push(input)
    if(reply) return reply(input,emit,calls.length)
    emit('试稿');emit(String(calls.length))
    return {status:'written',usage:{input:30,output:4},reported:'fixture'}
  }})
  const agent=open()
  const control=(action,fields={})=>open().comparison({...key,operation:req.operation,action,...fields})
  return {req,agent,calls,saves,control,page}
}

test('同题两版只变手法，盲选前没有来源、顺序和成本，确认不等于改稿',async t=>{
  const {req,agent,control,calls,saves,page}=stage(t)
  const output=['','']
  const send=async()=>{
    const frames=[]
    await agent.run(req,(event,id)=>frames.push('id: '+id+'\ndata: '+JSON.stringify(event)+'\n\n'))
    return new Response(frames.join(''))
  }
  assert.equal(await stream(req,(s,n)=>{output[n]+=s},undefined,send),'written')
  assert.deepEqual(output,['试稿1','试稿2'])
  await agent.run(req,()=>{})
  assert.equal(calls.length,2)
  assert.equal(calls[0].task,calls[1].task)
  assert.notEqual(calls[0].operation,calls[1].operation)
  const bases=calls.map(c=>JSON.parse(c.messages[1].content.split('\n').at(-1)))
  const withMethod=bases.findIndex(b=>b.optional.length)
  assert.deepEqual(bases.map(b=>b.optional.length).sort(),[0,1])
  assert.match(bases[withMethod].optional[0].technique,/旁观者/)
  for(const b of bases) delete b.optional
  assert.deepEqual(bases[0],bases[1])
  assert.doesNotMatch(JSON.stringify(calls[1].messages),/试稿1|钱包/)
  assert.match(JSON.stringify(calls[0].messages),/刚上一班船/)
  const view=await control('status')
  assert.deepEqual(view.versions,[{text:'试稿1'},{text:'试稿2'}])
  assert.doesNotMatch(JSON.stringify(view),/K02|versionWithMethod|usage|model|elapsed/)
  assert.equal(agent.room(req).turns.length,0)
  await assert.rejects(control('adopt'))
  await assert.rejects(control('decide',{choice:1,project:randomUUID()}))
  const chosen=await control('decide',{choice:1,note:'喜欢末句。'})
  assert.equal(chosen.method.id,'K02')
  assert.equal(chosen.versionWithMethod,withMethod)
  assert.equal(chosen.versions[1].usage.output,4)
  assert.equal(page.text,'她藏起船票。')
  await assert.rejects(control('decide',{choice:0}))
  assert.equal((await control('status')).decision.note,'喜欢末句。')
  assert.equal((await control('adopt',{text:'不要信这个字段'})).text,'试稿2')
  assert.equal((await control('adopt')).text,'试稿2')
  assert.equal(saves.length,1)
  assert.equal(calls.length,2)
})

test('只选不采用、已经手改和失效卡片，不允许覆盖原文',async t=>{
  for(const choice of ['tie','skip',0]){
    const {req,agent,control,page,saves,calls}=stage(t)
    await assert.rejects(agent.run({...req,method:{id:'K02',version:0}},()=>{}))
    assert.equal(calls.length,0)
    await agent.run(req,()=>{})
    await control('decide',{choice})
    if(choice===0) {
      page.revision={number:2}
      assert.equal((await control('status')).stale,true)
    }
    await assert.rejects(control('adopt'))
    assert.equal(saves.length,0)
  }
})

test('一版中止不启动第二次收费，第二版截断不能当作完整对照',async t=>{
  for(const cancel of [true,false]) {
    const stop=new AbortController()
    const {req,agent,control,calls}=stage(t,(_,send,n)=>{
      send('保留的片段。')
      if(cancel)stop.abort()
      return {status:n===1?'written':'truncated'}
    })
    await agent.run(req,()=>{},stop.signal)
    assert.equal(calls.length,cancel?1:2)
    const current=await control('status')
    assert.equal(current.state,cancel?'stopped':'unfinished')
    assert.equal(current.versions[0].text,'保留的片段。')
    await assert.rejects(control('decide',{choice:0}))
    await assert.rejects(control('adopt'))
  }
})
