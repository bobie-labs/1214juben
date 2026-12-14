import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from './goal-book.mjs'

const pause = () => new Promise(resolve => setTimeout(resolve, 5))

function existing(project,episode,text,number=1) {
  return {status:'saved',text,revision:{number},receipt:{operation:randomUUID(),target:{project,season:1,episode}}}
}

test('只有需要续写多集时才付费构思一次，保留手稿，未来安排和事实分开',async t=>{
  const sketch='老人认出旧车铃。只有季末才让弟弟带回车票。'
  const {goals,request,calls,pages,status}=fixture(t,async(_req,n)=>n===1?sketch:undefined)
  pages.set(1,existing(request.project,1,'末班车要报废了。'))
  const ask={...request,planAhead:true}
  goals.execute(ask)
  goals.execute(ask)
  assert.throws(()=>goals.execute(request))
  await goals.wait()
  assert.equal(status().state,'done')
  assert.equal(status().saved,2)
  assert.equal(status().skipped,1)
  assert.equal(status().usage.tokens,90)
  assert.equal(status().arc,sketch)
  assert.equal(calls[0].direct,true)
  assert.match(JSON.stringify(calls[0].messages),/末班车要报废了/)
  for (const req of calls.slice(1)) {
    const ctx=JSON.parse(req.messages[1].content.split('\n').at(-1))
    assert.equal(ctx.possible,sketch)
    assert.equal(JSON.stringify(ctx.material).includes(sketch),false)
    assert.equal(req.task,request.id)
    assert.ok(!req.messages.at(-1).content.includes(sketch))
  }
  assert.equal(pages.get(1).text,'末班车要报废了。')
  assert.ok(!pages.has(undefined))
})

test('没有两集空白稿就直接写，已写完、续单集均不花构思费',async t=>{
  const {goals,request,calls,pages,status}=fixture(t)
  pages.set(1,existing(request.project,1,'今天是冬至。'))
  pages.set(3,existing(request.project,3,'最后一碗。'))
  goals.execute({...request,planAhead:true})
  await goals.wait()
  assert.equal(status().saved,1)
  assert.equal(calls.length,1)
  goals.execute({...request,planAhead:true,id:randomUUID()})
  await goals.wait()
  assert.equal(status().skipped,3)
  assert.equal(calls.length,1)
})

test('构思时暂停不动原稿，继续复用已经收到的构思，手改使过时走向退出',async t=>{
  const ready=Promise.withResolvers()
  const release=Promise.withResolvers()
  const {goals,request,calls,pages,status}=fixture(t,async (_req,n)=>{
    if(n===1){ready.resolve();await release.promise;return '从废车内找到钥匙。'}
    if (n===2) pages.set(1,existing(request.project,1,'车已经卖了。',2))
  })
  pages.set(1,existing(request.project,1,'车里好像有东西。'))
  goals.execute({...request,planAhead:true})
  await ready.promise
  try {
    assert.equal(status().phase,'sketch')
    goals.execute({...request,action:'stop'})
  } finally { release.resolve() }
  await goals.wait()
  assert.equal(status().state,'paused')
  assert.equal(pages.size,1)
  goals.execute({...status(),action:'resume'})
  await goals.wait()
  assert.equal(calls.length,3)
  assert.match(calls[1].messages[1].content,/从废车内找到钥匙/)
  assert.doesNotMatch(calls[2].messages[1].content,/从废车内找到钥匙/)
  assert.match(calls[2].messages[1].content,/车已经卖了/)
  assert.equal(status().state,'done')
  assert.equal(status().usage.tokens,90)
})

test('构思空白时如实说明，并继续按作者要求写，不自动重试或填充',async t=>{
  const {goals,request,calls,status}=fixture(t,async(_req,n)=>n===1?'  ':undefined)
  goals.execute({...request,planAhead:true})
  await goals.wait()
  assert.equal(status().state,'done')
  assert.equal(calls.length,4)
  assert.match(status().arcNotice,/构思/)
  assert.equal(status().arc,undefined)
})

test('只有思考消耗、未交完整构思时不把残稿喂给作者的分集，不再扣一份构思费',async t=>{
  const {goals,request,calls,status,credits}=fixture(t,async(_,n)=>n===1?'缺结尾的构思':undefined)
  const write=credits.write
  credits.write=async(req,send)=>({...await write(req,send),status:'truncated'})
  goals.execute({...request,planAhead:true})
  await goals.wait()
  assert.equal(status().state,'done')
  assert.equal(status().saved,3)
  assert.equal(status().usage.paid,120)
  assert.match(status().arcNotice,/没收到完整构思/)
  for (const req of calls.slice(1)) assert.doesNotMatch(JSON.stringify(req.messages),/缺结尾的构思/)
})

test('构思复用异步账本，等回余额与任务用量',async t=>{
  const sketch='老人认出旧车铃。只有季末才让弟弟带回车票。'
  const {goals,request,calls,pages,status,credits}=fixture(t,async(_req,n)=>n===1?sketch:undefined)
  const sync={balance:credits.balance,taskUsage:credits.taskUsage}
  credits.balance=async()=>{await pause();return sync.balance()}
  credits.taskUsage=async task=>{await pause();return sync.taskUsage(task)}
  pages.set(1,existing(request.project,1,'末班车要报废了。'))
  const ask={...request,planAhead:true}
  await goals.execute(ask)
  await goals.wait()
  const view=await status()
  assert.equal(view.state,'done')
  assert.equal(view.arc,sketch)
  assert.equal(calls.length,3)
  assert.equal(view.usage.paid,90)
  assert.equal(pages.get(1).text,'末班车要报废了。')
})

test('构思遇到网关异常暂停在连接提示，不冒充未激活',async t=>{
  const {goals,request,calls,status,credits}=fixture(t,async(_req,n)=>n===1?'从废车内找到钥匙。':undefined)
  credits.balance=async()=>{await pause();throw new Error('gateway offline')}
  await goals.execute({...request,planAhead:true})
  await goals.wait()
  const view=await status()
  assert.equal(view.state,'paused')
  assert.match(view.message,/连接|核对/)
  assert.doesNotMatch(view.message,/兑换|用完/)
  assert.equal(calls.length,0)
})
