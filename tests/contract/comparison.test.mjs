import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { selectMethods } from '../../apps/research/knowledge/select.mjs'
import { stream } from '../../apps/desktop/ui/bridge/assistant.mjs'

function stage(t,reply,options={}) {
  const journal=openJournal(':memory:')
  t.after(journal.close)
  const project=randomUUID()
  const key={project,season:1,part:4}
  const target={project,season:1,episode:4}
  const revision=number=>({project,season:'s1',entry:'ep4',number})
  const {id,version}=selectMethods({market:'CN',task:'episode',experiment:true}).find(m=>m.id==='K02')
  const req={...key,kind:'compare',operation:randomUUID(),prompt:'别让她把秘密说破。',revision:1,method:{id,version}}
  const page={status:'saved',text:'她藏起船票。',revision:revision(1),
    receipt:{operation:randomUUID(),target,base:0,project_version:1}}
  const calls=options.calls ?? [],saves=[]
  const write=options.write ?? (async (input,emit)=>{
    calls.push(input)
    if(reply) return reply(input,emit,calls.length)
    emit('试稿');emit(String(calls.length))
    return {status:'written',usage:{input:30,output:4},reported:'fixture'}
  })
  const open=()=>studioAgent({journal,methods:selectMethods,taskUsage:options.taskUsage,shelf:async cmd=>{
    if(cmd.action==='list')return {ok:true,value:[{id:project,market:'CN',title:'渡口'}]}
    assert.equal(cmd.target.project,project)
    if(cmd.action==='save'){
      if(cmd.operation!==page.receipt?.operation) {
        if (cmd.base.number !== page.revision.number)
          return {ok:false,value:{code:'edited',message:'原稿已经更新。本次文字另存为待对照副本，当前正式稿未被覆盖。'}}
        assert.deepEqual(cmd.dependencies.map(({target})=>target.document ?? target.episode),
          ['summary','inspiration','world','characters','outline',1,2,3])
        saves.push(cmd)
        page.status='saved'
        page.receipt={operation:cmd.operation,target:cmd.target,base:cmd.base.number,project_version:2}
        page.revision=revision(cmd.base.number+1)
        page.text=cmd.text
      }
      return {ok:true,value:structuredClone(page)}
    }
    if(cmd.action==='read' && cmd.target.episode===4 && saves.length===1 && options.afterSaveRead)
      return options.afterSaveRead(structuredClone(page),cmd)
    return {ok:true,value:cmd.target.episode===4?structuredClone(page):{status:'empty',text:cmd.target.episode===3?'刚上一班船。':'',revision:{number:0},receipt:null}}
  },write})
  const agent=open()
  const control=(action,fields={})=>open().comparison({...key,operation:req.operation,action,...fields})
  return {req,agent,calls,saves,control,page,target,revision,offline:()=>studioAgent({journal,shelf:async()=>({ok:true,value:page})})}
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
  const first=await control('adopt',{text:'不要信这个字段'})
  assert.equal(first.text,'试稿2')
  assert.equal(first.adoption.state,'saved')
  const replay=await control('adopt')
  assert.equal(replay.text,'试稿2')
  assert.equal(replay.adoption.state,'replayed')
  assert.equal(saves.length,1)
  assert.equal(calls.length,2)
})

test('对比采用沿用同一入口拒绝同操作不同正文、基准已变与读回不一致',async t=>{
  {
    const {req,agent,control,page,saves,target,revision}=stage(t)
    await agent.run(req,()=>{})
    await control('decide',{choice:1})
    page.status='saved'
    page.revision=revision(2)
    page.text='同一操作的另一段。'
    page.receipt={operation:req.operation,target,base:1,project_version:2}
    await assert.rejects(control('adopt'),error=>{
      assert.equal(error.code,'operation_conflict')
      assert.match(error.message,/不同正文/)
      return true
    })
    assert.equal(saves.length,0)
    assert.equal(page.text,'同一操作的另一段。')
  }
  {
    const {req,agent,control,page,saves,target,revision}=stage(t)
    await agent.run(req,()=>{})
    await control('decide',{choice:1})
    page.revision=revision(2)
    page.text='作者新改的稿。'
    page.receipt={operation:randomUUID(),target,base:1,project_version:2}
    await assert.rejects(control('adopt'),error=>{
      assert.equal(error.code,'edited')
      assert.match(error.message,/原稿已经更新/)
      return true
    })
    assert.equal(saves.length,0)
    assert.equal(page.text,'作者新改的稿。')
  }
  {
    const {req,agent,control,page,saves}=stage(t)
    await agent.run(req,()=>{})
    await control('decide',{choice:1})
    page.text='试稿2'
    await assert.rejects(control('adopt'),error=>{
      assert.equal(error.code,'same')
      assert.match(error.message,/相同/)
      return true
    })
    assert.equal(saves.length,0)
  }
  {
    const {req,agent,control,page,saves,revision}=stage(t,undefined,{
      afterSaveRead:saved=>({ok:true,value:{...saved,revision:revision(1)}}),
    })
    await agent.run(req,()=>{})
    await control('decide',{choice:1})
    await assert.rejects(control('adopt'),error=>{
      assert.equal(error.code,'readback_mismatch')
      assert.match(error.message,/不一致/)
      return true
    })
    assert.equal(saves.length,1)
    assert.equal(saves[0].text,'试稿2')
    assert.equal(page.text,'试稿2')
  }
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

test('先选后记，每组体验与观众信号各自保留。原稿更新后只能查看旧试写和补充反馈',async t=>{
  const {req,agent,control,page,calls,saves,offline}=stage(t)
  await agent.run(req,()=>{})
  const sample={platform:'放映室',hours:24,variants:[
    {plays:2000,likes:200,comments:1,note:'有人夸的是配乐'},
    {plays:1000,likes:100,comments:23,note:'一直追问第二张船票给了谁'}
  ],next:'换成同一首配乐再看'}
  const first={report:sample,position:0}
  await assert.rejects(control('observe',first))
  await control('decide',{choice:0})
  const saved=await control('observe',first)
  assert.equal(saved.decision.choice,0)
  assert.equal(saved.audience.length,1)
  assert.equal((await control('observe',first)).audience.length,1)
  const data=structuredClone(sample)
  data.variants[1].plays=4000
  await assert.rejects(control('observe',{...first,report:data}))
  await control('adopt')
  const second=randomUUID()
  await agent.run({...req,revision:2,operation:second},()=>{})
  const latest=await control('status',{operation:undefined})
  assert.equal(latest.operation,second)
  assert.equal(latest.older,req.operation)
  assert.equal(latest.audience,undefined)
  assert.doesNotMatch(JSON.stringify(latest),/第二张船票|放映室|配乐/)
  const older=await control('status')
  assert.equal(older.newer,second)
  await assert.rejects(control('adopt'))
  const now=await control('observe',{report:data,position:1})
  assert.equal(now.audience.length,2)
  assert.equal(now.audience[1].variants[1].plays,4000)
  assert.equal(now.audience[0].variants[1].plays,1000)
  const disconnected=offline()
  assert.equal(disconnected.room(req).archiveOnly,true)
  assert.equal(disconnected.room({...req,season:2}).archiveOnly,false)
  assert.equal((await disconnected.comparison({...req,action:'status'})).audience.length,2)
  assert.equal(page.text,'试稿1')
  assert.equal(calls.length,4)
  assert.equal(saves.length,1)
})

test('未知、实测零、错误季集和错误输入不混用',async t=>{
  const {req,agent,control}=stage(t)
  await agent.run(req,()=>{})
  await control('decide',{choice:'tie'})
  const report={platform:'首映',hours:12,variants:[{plays:0,likes:0},{}]}
  for (const fields of [{season:3},{part:3},{project:randomUUID()},{operation:randomUUID()}]) {
    await assert.rejects(control('status',fields))
    await assert.rejects(control('observe',{...fields,report,position:0}))
  }
  for(const invalid of [{platform:'　'},{hours:0},{variants:[{},{}]},{variants:[{likes:-1},{}]},
    {variants:[{plays:'150'},{}]},{variants:[{comments:2.5},{}]},{variants:[{}, {likes:2**54}]}])
    await assert.rejects(control('observe',{position:0,report:{...report,...invalid}}))
  const updated=await control('observe',{position:0,report})
  assert.equal(updated.audience[0].variants[0].plays,0)
  assert.equal(updated.audience[0].variants[1].plays,null)
})
