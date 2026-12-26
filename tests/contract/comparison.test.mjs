import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { selectMethods } from '../../apps/research/knowledge/select.mjs'
import { stream } from '../../apps/desktop/ui/bridge/assistant.mjs'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { bindDevice } from '../../apps/gateway/src/activation/device.mjs'
import { deviceKeyFromCredential } from '../../apps/gateway/src/activation/device-key.mjs'
import { openDeviceClient } from '../../apps/gateway/src/activation/device-client.mjs'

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

const written=usage=>(input,emit,calls)=>{
  emit('试稿');emit(String(calls.length))
  return {status:'written',usage,reported:'fixture'}
}

function ledgerFor(t,{owner='a'.repeat(64),balance=100_000_000,provider}={}) {
  const ledger=openLedger(':memory:')
  t.after(()=>ledger.close())
  const calls=[]
  const session=bindDevice(ledger,owner,provider && ((input,emit)=>{
    calls.push(input)
    return provider(input,emit,calls)
  }))
  const credential=createHash('sha256').update(owner).digest('hex')
  const device=openDeviceClient(session,deviceKeyFromCredential(credential),credential)
  device.redeem(ledger.issue(1,'test'))
  const drain=100_000_000-balance
  if(drain>0) {
    assert.equal(ledger.begin(owner,'seed','primary','seed').send,true)
    ledger.finish(owner,'seed',{input:drain,output:0},'seed')
  }
  assert.equal(ledger.balance(owner).balance_tokens,balance)
  return {ledger,owner,device,calls}
}

test('S5 触底试写按整组实扣显示，原始 Token 与耗时逐版保留',async t=>{
  const {ledger,owner,device,calls}=ledgerFor(t,{balance:39,provider:written({input:24,output:2})})
  let reads=0
  const taskUsage=task=>{reads++;return device.taskUsage(task)}
  const {req,agent,control,page,saves}=stage(t,undefined,{taskUsage,write:device.write,calls})
  await agent.run(req,()=>{})
  assert.equal(calls.length,2)
  assert.deepEqual({...ledger.taskUsage(owner,req.operation)},{tokens:52,paid:39,pending:0})
  assert.equal(ledger.balance(owner).balance_tokens,0)
  const blind=await control('status')
  assert.deepEqual(blind.versions,[{text:'试稿1'},{text:'试稿2'}])
  assert.equal(Object.hasOwn(blind,'charge'),false)
  assert.equal(reads,0)
  const chosen=await control('decide',{choice:1,note:'喜欢 B。'})
  assert.deepEqual({...chosen.charge},{tokens:52,paid:39,pending:0})
  assert.deepEqual(chosen.versions.map(({usage})=>usage),[{input:24,output:2},{input:24,output:2}])
  assert.ok(chosen.versions.every(({elapsed})=>Number.isFinite(elapsed)))
  assert.equal(chosen.versions.some(({paid})=>paid!==undefined),false)
  assert.equal(reads,1)
  assert.equal(page.text,'她藏起船票。')
  assert.equal(saves.length,0)
  const reopened=await control('status')
  assert.equal(reopened.state,'decided')
  assert.deepEqual({...reopened.charge},{tokens:52,paid:39,pending:0})
  assert.deepEqual(reopened.versions.map(({text})=>text),['试稿1','试稿2'])
  await agent.run(req,()=>{})
  assert.deepEqual([calls.length,ledger.balance(owner).balance_tokens,page.text,saves.length],[2,0,'她藏起船票。',0])
})

test('S5 正常实扣和历史不同操作号各按记录自己的 operation 读取整组 paid',async t=>{
  const amounts=new Map()
  const {ledger,owner,device,calls}=ledgerFor(t,{provider:(input,emit,calls)=>{
    emit('试稿');emit(String(calls.length))
    return {status:'written',usage:amounts.get(input.task) ?? {input:24,output:2},reported:'fixture'}
  }})
  const {req,agent,control,page,saves}=stage(t,undefined,{taskUsage:device.taskUsage,write:device.write,calls})
  amounts.set(req.operation,{input:24,output:2})
  await agent.run(req,()=>{})
  const first=await control('decide',{choice:0})
  assert.deepEqual({...first.charge},{tokens:52,paid:52,pending:0})
  const second={...req,operation:randomUUID()}
  amounts.set(second.operation,{input:10,output:1})
  await agent.run(second,()=>{})
  const blindLatest=await control('status',{operation:undefined})
  assert.equal(blindLatest.operation,second.operation)
  assert.equal(Object.hasOwn(blindLatest,'charge'),false)
  const latest=await control('decide',{operation:second.operation,choice:1})
  assert.deepEqual({...latest.charge},{tokens:22,paid:22,pending:0})
  const older=await control('status')
  assert.equal(older.operation,req.operation)
  assert.equal(older.newer,second.operation)
  assert.deepEqual({...older.charge},{tokens:52,paid:52,pending:0})
  assert.deepEqual({...ledger.taskUsage(owner,req.operation)},{tokens:52,paid:52,pending:0})
  assert.deepEqual({...ledger.taskUsage(owner,second.operation)},{tokens:22,paid:22,pending:0})
  assert.deepEqual([calls.length,page.text,saves.length],[4,'她藏起船票。',0])
})

test('S5 用量读取失败不破坏决定与两稿，重新查看可核回且不重发',async t=>{
  let broken=true,tally=null
  const taskUsage=async()=>{
    if(broken) throw new Error('usage offline')
    return tally
  }
  const {req,agent,control,page,saves,calls}=stage(t,undefined,{taskUsage})
  await agent.run(req,()=>{})
  const first=await control('decide',{choice:0,note:'先留 A。'})
  assert.equal(first.state,'decided')
  assert.equal(first.charge,null)
  assert.equal(first.decision.choice,0)
  assert.equal(first.versions[1].text,'试稿2')
  assert.deepEqual([page.text,saves.length],[ '她藏起船票。',0])
  broken=false
  const down=await control('status')
  assert.equal(down.state,'decided')
  assert.equal(down.charge,null)
  assert.equal(down.decision.note,'先留 A。')
  assert.deepEqual(down.versions.map(({text})=>text),['试稿1','试稿2'])
  tally={tokens:68,paid:39,pending:0}
  const back=await control('status')
  assert.equal(back.state,'decided')
  assert.deepEqual({...back.charge},{tokens:68,paid:39,pending:0})
  assert.equal(back.decision.note,'先留 A。')
  assert.deepEqual([calls.length,saves.length,page.text],[2,0,'她藏起船票。'])
})

test('S5 首次发送前停止时 versions 为空且不读取账本',async t=>{
  const stop=new AbortController()
  let reads=0
  const taskUsage=async()=>{
    reads++
    return {tokens:52,paid:39,pending:0}
  }
  const {req,agent,control,page,saves,calls}=stage(t,undefined,{taskUsage})
  stop.abort()
  await agent.run(req,()=>{},stop.signal)
  const view=await control('status')
  assert.equal(view.state,'stopped')
  assert.deepEqual(view.versions,[])
  assert.equal(view.charge,null)
  assert.equal(reads,0)
  assert.deepEqual([calls.length,saves.length,page.text],[0,0,'她藏起船票。'])
})

test('S5 无匹配记录、未结清或未发出都不能报已结或零扣',async t=>{
  const missing=ledgerFor(t,{owner:'c'.repeat(64)})
  const empty=stage(t,undefined,{taskUsage:missing.device.taskUsage})
  await empty.agent.run(empty.req,()=>{})
  const noRecord=await empty.control('decide',{choice:'tie'})
  assert.equal(noRecord.charge,null)
  assert.deepEqual({...missing.ledger.taskUsage(missing.owner,empty.req.operation)},{tokens:0,paid:0,pending:0})
  assert.deepEqual([empty.page.text,empty.saves.length],['她藏起船票。',0])
  const pending=ledgerFor(t,{owner:'d'.repeat(64),provider:(input,emit,calls)=>{
    if(calls.length===1) {
      emit('前稿')
      return {status:'written',usage:{input:24,output:2},reported:'fixture'}
    }
    emit('半句')
    return {status:'truncated'}
  }})
  const partial=stage(t,undefined,{taskUsage:pending.device.taskUsage,write:pending.device.write,calls:pending.calls})
  await partial.agent.run(partial.req,()=>{})
  const unsettled=await partial.control('status')
  assert.equal(unsettled.state,'unfinished')
  assert.equal(unsettled.charge,null)
  assert.deepEqual(unsettled.versions.map(({text})=>text),['前稿','半句'])
  assert.deepEqual({...pending.ledger.taskUsage(pending.owner,partial.req.operation)},{tokens:null,paid:null,pending:1})
  await assert.rejects(partial.control('decide',{choice:0}))
  assert.deepEqual([partial.page.text,partial.saves.length],['她藏起船票。',0])
  pending.ledger.reconcile(pending.calls[1].operation,{input:24,output:2},'fixture')
  const settled=await partial.control('status')
  assert.deepEqual({...settled.charge},{tokens:52,paid:52,pending:0})
  assert.deepEqual(settled.versions.map(({text})=>text),['前稿','半句'])
  assert.deepEqual([pending.calls.length,partial.saves.length],[2,0])
  const broke=ledgerFor(t,{owner:'e'.repeat(64),balance:0,provider:()=>{
    throw new Error('余额为零不应发出模型请求')
  }})
  let unsentReads=0
  const never=stage(t,undefined,{taskUsage:task=>{unsentReads++;return broke.device.taskUsage(task)},write:broke.device.write,calls:broke.calls})
  await never.agent.run(never.req,()=>{})
  const untouched=await never.control('status')
  assert.equal(broke.calls.length,0)
  assert.equal(untouched.state,'unfinished')
  assert.equal(untouched.charge,null)
  assert.equal(untouched.versions[0].notSent,true)
  assert.equal(untouched.versions[0].usage,undefined)
  assert.equal(unsentReads,0)
  assert.deepEqual([never.page.text,never.saves.length],['她藏起船票。',0])
})
