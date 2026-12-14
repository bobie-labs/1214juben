import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openGoals } from '../../apps/desktop/agent/goals/engine.mjs'
import { readDecision } from '../../apps/desktop/agent/goals/editing.mjs'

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
        return {ok:true,value:cmd.edits.map(e=>({operation:e.operation}))}
      }
      default:throw new Error(cmd.action)
    }
  }
  const calls=[]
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
  const app=openGoals({file:':memory:',shelf,credits})
  t.after(()=>app.close())
  const status=()=>app.execute({...key,action:'status'})
  return {app,calls,iterations,plan,opts,status}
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
