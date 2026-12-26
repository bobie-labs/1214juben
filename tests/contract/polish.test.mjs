import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openGoals } from '../../apps/desktop/agent/goals/engine.mjs'
import { readDecision, direction, applyExcerpts } from '../../apps/desktop/agent/goals/editing.mjs'

const pause = () => new Promise(resolve => setTimeout(resolve, 5))

function book(t,count=50) {
  const project=randomUUID(),season=1
  const key={project,season}, list=[], iterations=[]
  const plan={...key,id:randomUUID(),action:'start',onlyPolish:true,start:1,end:count,
    level:'deep',prompt:'把解释性的情绪改成镜头。'}
  for (let episode=1;episode<=count;episode++) {
    const target={...key,episode}
    const revision={project,entry:'ep'+episode,season:'s1',number:1}
    list.push({revision,receipt:{target,operation:randomUUID(),base:0},text:'第'+episode+'场。她很难过。'})
  }
  const opts={approve:true}
  const shelf=async cmd=>{
    switch(cmd.action) {
      case 'episodes': return {ok:true,value:list.map(p=>p.receipt)}
      case 'read':return {ok:true,value:{text:'',revision:{number:0}}}
      case 'sources':return {ok:true,value:cmd.operations.map(id=>list.find(p=>p.receipt.operation===id))}
      case 'revise':{
        iterations.push(cmd.edits)
        if (opts.stale) return {ok:false,value:{code:'stale_inputs'}}
        return {ok:true,value:cmd.edits.map(e=>({operation:e.operation,target:e.target}))}
      }
      default:throw new Error(cmd.action)
    }
  }
  const calls=[]
  const handoffRecords={
    outline:{handoffId:randomUUID(),handoffRevision:1,authority:'episode-edit',role:'episode-editor',decisionRef:'episode-edit-1'},
    edit:{handoffId:randomUUID(),handoffRevision:1,authority:'arc-merge',role:'arc-editor',decisionRef:'arc-merge-1'},
    audit:{handoffId:randomUUID(),handoffRevision:1,authority:'chief-edit',role:'chief',decisionRef:'chief-edit-1'},
  }
  const agent={
    readHandoff:async ({handoffId,handoffRevision})=>{
      const record=Object.values(handoffRecords).find(item=>item.handoffId===handoffId)
      return record && record.handoffRevision===handoffRevision ? {ok:true,value:record} : {ok:false,code:'STALE_HANDOFF'}
    },
  }
  const credits={
    balance:()=>({balance:50000}),
    taskUsage:()=>({paid:calls.length*75}),
    async write(request,output) {
      const data=JSON.parse(request.messages[1].content)
      const {episode}=data.本次范围[0]
      calls.push({episode,request})
      const reply=data.拟改? {keep:opts.approve,reason:'保留了此前的知情范围。',more:'再改一百次'} :
        data.清单? {edits:[{episode,before:'她很难过。',after:'她把信揉平，一遍又一遍。'}]} :
        {items:[{episode,work:'把直说的难过换成动作。'}]}
      if (opts.onCall) await opts.onCall(calls.length)
      output(JSON.stringify(reply))
      return {status:'written',usage:{input:50,output:25}}
    },
  }
  const app=openGoals({file:':memory:',shelf,credits,agent})
  t.after(()=>app.close())
  const status=()=>app.execute({...key,action:'status'})
  plan.handoffRefs=Object.fromEntries(Object.entries(handoffRecords).map(([phase,record])=>
    [phase,{handoffId:record.handoffId,handoffRevision:record.handoffRevision}]))
  return {app,calls,iterations,plan,opts,status,credits}
}

test('P11 五十集分段列计划，三档各做一遍。审读追加意见不续费，整批可恢复',async t=>{
  for (const level of ['light','standard','deep']) {
    const {app,calls,iterations,plan,status}=book(t)
    app.execute({...plan,level})
    await app.wait()
    assert.equal(status().state,'done')
    assert.equal(status().finishedItems,50)
    assert.equal(calls.length,7*3)
    assert.equal(status().usage.paid,7*3*75)
    assert.equal(iterations.length,1)
    assert.ok(iterations[0].every(e=>e.replacement.text.includes('信揉平')))
    assert.deepEqual([...new Set(calls.map(call=>call.request.authority))].sort(),
      ['arc-merge','chief-edit','episode-edit'])
    assert.ok(calls.every(call => call.request.inputBoundary.source === 'goal-selected-material' &&
      call.request.inputBoundary.callerPrompt === true && call.request.outputBoundary.scope === 'batch' &&
      Array.isArray(call.request.outputBoundary.kinds)))
    app.execute({...status(),action:'restore'})
    await app.wait()
    assert.equal(status().phase,'restored')
    assert.ok(iterations[1].every(e=>e.replacement.restore===1))
    assert.equal(calls.length,21)
    assert.throws(()=>app.execute({...status(),action:'restore'}))
  }
})

test('停止时记下本次已返回的清单，再续不重做，审读拒绝时不写新稿',async t=>{
  const {app,calls,iterations,plan,status,opts}=book(t,3)
  opts.onCall=n=>{if (n===1) app.execute({...plan,action:'stop'})}
  opts.approve=false
  app.execute(plan)
  await app.wait()
  assert.equal(status().state,'paused')
  assert.equal(status().phase,'edit')
  app.execute({...status(),action:'resume'})
  await app.wait()
  assert.equal(calls.length,3)
  assert.equal(status().state,'done')
  assert.equal(iterations.length,0)
  assert.match(status().message,/没有通过复核/)
  assert.equal(status().retained,'保留了此前的知情范围。')
})

test('手改发生在打磨途中，整组不能误报交稿',async t=>{
  const {app,plan,status,opts}=book(t,2)
  opts.stale=true
  app.execute(plan)
  await app.wait()
  assert.equal(status().state,'paused')
  assert.equal(status().phase,'publish')
})

test('无清单、越界、重复引文与格式不明确的复核均不能替换正文',()=>{
  const raw=[{episode:1,text:'她走了。她走了。'}]
  const change={episode:1,before:'她走了。',after:'她推开门。'}
  const parse=(episode,before)=>readDecision('edit',JSON.stringify({edits:[{...change,episode,before}]}),raw,[{episode:1}])
  assert.throws(()=>parse(1,'她走了。'))
  assert.throws(()=>parse(2,'她走了。她走了。'))
  assert.throws(()=>readDecision('outline','{}',raw))
  assert.throws(()=>readDecision('audit','{"keep":"true"}',raw))
})

test('分散的镜头按原文位置一次拼合。复核读到整集和参照，编剧的改稿理由不进入判断',()=>{
  const old=[{episode:3,text:'还攥着考勤本。灯晃了一下。她把考勤本塞回去。'}]
  const edits=[{episode:3,before:'她把考勤本塞回去。',after:'她把票塞回去。'},
    {episode:3,before:'还攥着考勤本。',after:'还攥着票。'}]
  const items=[{episode:3,work:'认为一定更好。'}]
  const checked=readDecision('edit',JSON.stringify({edits}),old,items)
  const material={本次范围:old,前后参照:[{episode:2,text:'她把考勤本还了。'}]}
  const messages=direction({level:'deep',season:1,prompt:'检查道具。'},{stage:'audit',edits:checked,items},material)
  const data=JSON.parse(messages[1].content)
  assert.equal(data.清单,undefined)
  assert.deepEqual(data.本次范围,old)
  assert.deepEqual(data.前后参照,material.前后参照)
  assert.deepEqual(data.拟改,[{episode:3,text:'还攥着票。灯晃了一下。她把票塞回去。'}])
  const overlap=[...edits,{episode:3,before:'考勤本塞回去。',after:'另一个动作。'}]
  assert.throws(()=>applyExcerpts(overlap,old))
  assert.throws(()=>readDecision('edit',JSON.stringify({edits:overlap}),old,items))
})

test('旧卡片的追加指令不能覆盖最新交卷或恢复结果',async t=>{
  const {app,calls,plan,status}=book(t,1)
  app.execute(plan)
  await app.wait()
  const done=status()
  const add={...plan,id:randomUUID(),from:done.id,fromVersion:done.version}
  app.execute({...done,action:'restore'})
  await app.wait()
  assert.throws(()=>app.execute(add))
  assert.equal(calls.length,3)
})

test('打磨复用异步账本，等回余额与任务用量',async t=>{
  const {app,calls,plan,status,credits}=book(t,3)
  const sync={balance:credits.balance,taskUsage:credits.taskUsage}
  credits.balance=async()=>{await pause();return sync.balance()}
  credits.taskUsage=async task=>{await pause();return sync.taskUsage(task)}
  await app.execute(plan)
  await app.wait()
  const view=await status()
  assert.equal(view.state,'done')
  assert.equal(calls.length,3)
  assert.deepEqual({...view.usage},{paid:225})
})
