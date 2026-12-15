import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { selectMethods } from '../../apps/research/knowledge/select.mjs'
import { stream } from '../../apps/desktop/ui/bridge/assistant.mjs'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { bindDevice } from '../../apps/gateway/src/activation/device.mjs'

function stage(t,reply,options={}) {
  const journal=openJournal(':memory:')
  t.after(journal.close)
  const project=randomUUID()
  const key={project,season:1,part:4}
  const {id,version}=selectMethods({market:'CN',task:'episode',experiment:true}).find(m=>m.id==='K02')
  const req={...key,kind:'compare',operation:randomUUID(),prompt:'别让她把秘密说破。',revision:1,method:{id,version}}
  const page={text:'她藏起船票。',revision:{number:1}}
  const calls=options.calls ?? [],saves=[]
  const write=options.write ?? (async (input,emit)=>{
    calls.push(input)
    if(reply) return reply(input,emit,calls.length)
    emit('试稿');emit(String(calls.length))
    return {status:'written',usage:{input:30,output:4},reported:'fixture'}
  })
  const open=()=>studioAgent({journal,methods:selectMethods,credits:options.credits,shelf:async cmd=>{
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
  },write})
  const agent=open()
  const control=(action,fields={})=>open().comparison({...key,operation:req.operation,action,...fields})
  return {req,agent,calls,saves,control,page,offline:()=>studioAgent({journal,shelf:async()=>({ok:true,value:page})})}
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

function ledgerFor(t,{owner='a'.repeat(64),balance=200_000_000,provider}={}) {
  const ledger=openLedger(':memory:')
  t.after(()=>ledger.close())
  const calls=[]
  const device=bindDevice(ledger,owner,provider && ((input,emit)=>{
    calls.push(input)
    return provider(input,emit,calls)
  }))
  device.redeem(ledger.issue())
  const drain=200_000_000-balance
  if(drain>0) {
    assert.equal(ledger.begin(owner,'seed','primary','seed').send,true)
    ledger.finish(owner,'seed',{input:drain,output:0},'seed')
  }
  assert.equal(ledger.status(owner).balance,balance)
  return {ledger,owner,device,calls}
}

test('S5 触底试写两栏各报原始 Token，整组实扣取服务端已确认 paid',async t=>{
  const {ledger,owner,device,calls}=ledgerFor(t,{balance:39,provider:(input,emit,calls)=>{
    emit('试稿');emit(String(calls.length))
    return {status:'written',usage:{input:24,output:2},reported:'fixture'}
  }})
  let reads=0
  const tally=device.taskUsage
  const credits={taskUsage:task=>{reads++;return tally(task)},write:device.write}
  const {req,agent,control,page,saves}=stage(t,undefined,{credits,write:device.write,calls})
  await agent.run(req,()=>{})
  assert.equal(calls.length,2)
  assert.deepEqual({...ledger.taskUsage(owner,req.operation)},{tokens:52,paid:39,pending:0})
  assert.equal(ledger.status(owner).balance,0)
  const blind=await control('status')
  assert.equal(blind.versions.length,2)
  assert.deepEqual(blind.versions,[{text:'试稿1'},{text:'试稿2'}])
  assert.equal(Object.hasOwn(blind,'charge'),false)
  assert.equal(reads,0)
  const chosen=await control('decide',{choice:1,note:'喜欢 B。'})
  assert.deepEqual({...chosen.charge},{tokens:52,paid:39,pending:0})
  assert.deepEqual(chosen.versions.map(({usage})=>usage),[{input:24,output:2},{input:24,output:2}])
  assert.ok(chosen.versions.every(({elapsed})=>Number.isFinite(elapsed)))
  assert.equal(chosen.versions.some(({paid})=>paid!==undefined),false)
  assert.equal(chosen.decision.note,'喜欢 B。')
  assert.equal(reads,1)
  assert.equal(page.text,'她藏起船票。')
  assert.equal(saves.length,0)
  const reopened=await control('status')
  assert.equal(reopened.state,'decided')
  assert.deepEqual({...reopened.charge},{tokens:52,paid:39,pending:0})
  assert.deepEqual(reopened.versions.map(({text})=>text),['试稿1','试稿2'])
  await agent.run(req,()=>{})
  assert.equal(calls.length,2)
  assert.equal(ledger.status(owner).balance,0)
  assert.equal(page.text,'她藏起船票。')
  assert.equal(saves.length,0)
})

test('S5 正常实扣和历史不同操作号各按记录自己的 operation 读取整组 paid',async t=>{
  const amounts=new Map()
  const {ledger,owner,device,calls}=ledgerFor(t,{provider:(input,emit,calls)=>{
    const usage=amounts.get(input.task) ?? {input:24,output:2}
    emit('试稿');emit(String(calls.length))
    return {status:'written',usage,reported:'fixture'}
  }})
  const credits={taskUsage:device.taskUsage,write:device.write}
  const {req,agent,control,page,saves}=stage(t,undefined,{credits,write:device.write,calls})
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
  assert.equal(calls.length,4)
  assert.equal(page.text,'她藏起船票。')
  assert.equal(saves.length,0)
})

test('S5 试写读不到用量时保留选择与两稿，重新查看可核回且不重发',async t=>{
  let tally=null,offline=true
  const credits={taskUsage:async()=>{
    if(offline) throw new Error('offline')
    return tally
  }}
  const {req,agent,control,page,saves,calls}=stage(t,undefined,{credits})
  await agent.run(req,()=>{})
  tally=null
  offline=false
  const first=await control('decide',{choice:0,note:'先留 A。'})
  assert.equal(first.state,'decided')
  assert.equal(first.charge,null)
  assert.equal(first.decision.choice,0)
  assert.equal(first.versions[1].text,'试稿2')
  assert.equal(page.text,'她藏起船票。')
  assert.equal(saves.length,0)
  offline=true
  const down=await control('status')
  assert.equal(down.state,'decided')
  assert.equal(down.charge,null)
  assert.equal(down.decision.note,'先留 A。')
  assert.deepEqual(down.versions.map(({text})=>text),['试稿1','试稿2'])
  assert.equal(calls.length,2)
  offline=false
  tally={tokens:68,paid:39,pending:0}
  const back=await control('status')
  assert.equal(back.state,'decided')
  assert.deepEqual({...back.charge},{tokens:68,paid:39,pending:0})
  assert.equal(back.decision.note,'先留 A。')
  assert.deepEqual(back.versions.map(({text})=>text),['试稿1','试稿2'])
  assert.equal(calls.length,2)
  assert.equal(saves.length,0)
  assert.equal(page.text,'她藏起船票。')
})

test('S5 用量没有匹配记录、未结清或未发出时都不能报已结或零扣',async t=>{
  const missing=ledgerFor(t,{owner:'c'.repeat(64)})
  const empty=stage(t,undefined,{credits:{taskUsage:missing.device.taskUsage}})
  await empty.agent.run(empty.req,()=>{})
  const noRecord=await empty.control('decide',{choice:'tie'})
  assert.equal(noRecord.state,'decided')
  assert.equal(noRecord.charge,null)
  assert.deepEqual({...missing.ledger.taskUsage(missing.owner,empty.req.operation)},{tokens:0,paid:0,pending:0})
  assert.equal(empty.page.text,'她藏起船票。')
  assert.equal(empty.saves.length,0)
  let unresolvedReads=0
  const pending=ledgerFor(t,{owner:'d'.repeat(64),provider:(input,emit,calls)=>{
    if(calls.length===1) {
      emit('前稿')
      return {status:'written',usage:{input:24,output:2},reported:'fixture'}
    }
    emit('半句')
    return {status:'truncated'}
  }})
  const pendingCredits={write:pending.device.write,taskUsage:task=>{
    unresolvedReads++
    return pending.device.taskUsage(task)
  }}
  const partial=stage(t,undefined,{credits:pendingCredits,write:pending.device.write,calls:pending.calls})
  await partial.agent.run(partial.req,()=>{})
  assert.equal(pending.calls.length,2)
  const unsettled=await partial.control('status')
  assert.equal(unsettled.state,'unfinished')
  assert.equal(unsettled.charge,null)
  assert.deepEqual(unsettled.versions.map(({text})=>text),['前稿','半句'])
  assert.deepEqual({...pending.ledger.taskUsage(pending.owner,partial.req.operation)},{tokens:26,paid:26,pending:1})
  await assert.rejects(partial.control('decide',{choice:0}))
  assert.equal(partial.page.text,'她藏起船票。')
  assert.equal(partial.saves.length,0)
  pending.ledger.reconcile(pending.calls[1].operation,{input:24,output:2},'fixture')
  assert.deepEqual({...pending.ledger.taskUsage(pending.owner,partial.req.operation)},{tokens:52,paid:52,pending:0})
  const settled=await partial.control('status')
  assert.equal(settled.state,'unfinished')
  assert.deepEqual({...settled.charge},{tokens:52,paid:52,pending:0})
  assert.deepEqual(settled.versions.map(({text})=>text),['前稿','半句'])
  assert.equal(pending.calls.length,2)
  assert.equal(partial.saves.length,0)
  assert.ok(unresolvedReads>=2)
  let unsentReads=0
  const broke=ledgerFor(t,{owner:'e'.repeat(64),balance:0,provider:()=>{
    throw new Error('余额为零不应发出模型请求')
  }})
  const brokeCredits={write:broke.device.write,taskUsage:task=>{
    unsentReads++
    return broke.device.taskUsage(task)
  }}
  const never=stage(t,undefined,{credits:brokeCredits,write:broke.device.write,calls:broke.calls})
  await never.agent.run(never.req,()=>{})
  assert.equal(broke.calls.length,0)
  const untouched=await never.control('status')
  assert.equal(untouched.state,'unfinished')
  assert.equal(untouched.charge,null)
  assert.equal(untouched.versions.length,1)
  assert.equal(untouched.versions[0].notSent,true)
  assert.equal(untouched.versions[0].usage,undefined)
  assert.equal(unsentReads,0)
  assert.deepEqual({...broke.ledger.taskUsage(broke.owner,never.req.operation)},{tokens:0,paid:0,pending:0})
  assert.equal(never.page.text,'她藏起船票。')
  assert.equal(never.saves.length,0)
})

test('S5 两栏显示原始 Token、耗时与整组实扣，缺失待核、未发出不冒充零',async()=>{
  globalThis.document ??= {querySelector:()=>null}
  const {details,chargeSummary}=await import('../../apps/desktop/ui/conversation/comparison.mjs')
  const capped=details({text:'A',usage:{input:24,output:2},elapsed:1200})
  assert.match(capped,/26/)
  assert.match(capped,/Token/)
  assert.match(capped,/2\s*秒/)
  assert.doesNotMatch(capped,/0\.00026|积分/)
  const normal=details({text:'A',usage:{input:24,output:2},elapsed:0})
  assert.match(normal,/26/)
  assert.match(normal,/0\s*秒/)
  const versions=[{text:'A',usage:{input:24,output:2},elapsed:1200},{text:'B',usage:{input:24,output:2},elapsed:900}]
  const paid=chargeSummary({versions,charge:{tokens:52,paid:39,pending:0}})
  assert.match(paid,/0\.00039/)
  assert.match(paid,/积分/)
  assert.doesNotMatch(paid,/0\.00026|0\.00052/)
  assert.match(chargeSummary({versions,charge:{tokens:52,paid:52,pending:0}}),/0\.00052/)
  for(const charge of [null,{tokens:26,paid:0,pending:1},{tokens:0,paid:0,pending:0}]) {
    const unknown=chargeSummary({versions,charge})
    assert.match(unknown,/待核/)
    assert.doesNotMatch(unknown,/0\.000|积分/)
  }
  assert.match(details({text:'',usage:null,elapsed:undefined}),/待核/)
  assert.doesNotMatch(details({text:'',usage:null,elapsed:undefined}),/0\s*(Token|秒)|积分/)
  for(const item of [undefined,{text:'',notSent:true,elapsed:0},{text:'',notSent:true,usage:{input:0,output:0},elapsed:0}]) {
    const unsent=details(item)
    assert.match(unsent,/发出/)
    assert.doesNotMatch(unsent,/0\s*(Token|秒)|待核|积分/)
  }
  const none=chargeSummary({versions:[{notSent:true},{notSent:true}],charge:null})
  assert.doesNotMatch(none,/0\.000|积分|待核/)
})
