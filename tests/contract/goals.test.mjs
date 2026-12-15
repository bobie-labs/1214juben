import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { createTempDirectory, removeTempDirectory } from '../../ops/verify/temp.mjs'
import { fixture } from './goal-book.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))

const pause = () => new Promise(resolve => setTimeout(resolve, 5))
function asyncLedger(credits) {
  const sync = { balance:credits.balance, redeem:credits.redeem, taskUsage:credits.taskUsage }
  credits.balance = async()=>{ await pause(); return sync.balance() }
  credits.redeem = async code=>{ await pause(); return sync.redeem(code) }
  credits.taskUsage = async task=>{ await pause(); return sync.taskUsage(task) }
  return credits
}

test('P10 写完接着打磨，一次交代，不需要再次点击，保存过的手稿排除',async t=>{
  const {goals,request,calls,pages,status} = fixture(t,async (req,n)=>{
    if (n<=2) return '隔窗报站。第 '+n+' 处'
    const material=JSON.parse(req.messages[1].content)
    if (material.本次范围.length===2 && material.本次范围[1].episode===3)
      return '{"items":[]}'
  })
  pages.set(2,{text:'手写章节',status:'saved',revision:{number:1},receipt:{operation:randomUUID(),target:{project:request.project,season:1,episode:2}}})
  goals.execute({...request,level:'standard'})
  await goals.wait()
  assert.equal(status().state,'done')
  assert.equal(status().phase,'complete')
  assert.equal(status().saved,2)
  assert.equal(status().total,2)
  assert.equal(status().usage.paid,90)
  assert.deepEqual(status().modified,[])
  assert.equal(calls.length,3)
  assert.equal(pages.get(2).text,'手写章节')
})

test('P10 同一目标重复提交不多写，已手改集跳过并进入后续上下文',async t=>{
  const {goals,request,pages,calls,status} = fixture(t)
  pages.set(2,{status:'saved',revision:{number:1},text:'作者的 71 号',receipt:{operation:randomUUID()}})
  goals.execute(request)
  goals.execute(request)
  assert.throws(()=>goals.execute({...request,id:randomUUID()}))
  await goals.wait()
  assert.equal(status().state,'done')
  assert.equal(status().usage.paid,60)
  assert.equal(status().skipped,1)
  assert.deepEqual([...pages.keys()],[2,1,3])
  assert.equal(calls.length,2)
  assert.match(calls[1].messages[1].content,/作者的 71 号/)
  assert.equal(calls[1].task,request.id)
  goals.execute(request)
  assert.equal(calls.length,2)
})

test('P10 已经写完而保存没确认，恢复先存同一份，不再发一次',async t=>{
  const {goals,request,pages,calls,status} = fixture(t,null,true)
  goals.execute(request)
  await goals.wait()
  const interrupted = status()
  assert.equal(interrupted.state,'paused')
  assert.equal(interrupted.cursor,1)
  assert.equal(pages.size,0)
  goals.execute({...interrupted,action:'resume'})
  await goals.wait()
  assert.equal(status().state,'done')
  assert.equal(calls.length,3)
  assert.equal(status().usage.tokens,90)
  assert.equal(pages.get(1).receipt.operation,calls[0].operation)
})

test('P10 第二集途中停止，晚到结果不落正文，续做不覆盖第一集',async t=>{
  const ready = Promise.withResolvers()
  const delayed = Promise.withResolvers()
  const {goals,request,pages,calls,status} = fixture(t,async (_,n)=>{
    if (n===2) {ready.resolve();await delayed.promise}
  })
  goals.execute(request)
  await ready.promise
  const first = pages.get(1)
  goals.execute({...request,action:'stop'})
  delayed.resolve()
  await goals.wait()
  assert.equal(status().state,'paused')
  assert.equal(pages.size,1)
  goals.execute({...status(),action:'resume'})
  await goals.wait()
  assert.equal(status().state,'done')
  assert.equal(pages.size,3)
  assert.equal(pages.get(1),first)
  assert.equal(calls.length,4)
  assert.equal(status().usage.paid,120)
})

for (const planAhead of [false,true]) test('P10 重开从磁盘恢复已付费的草稿，跨项目看不到，重复继续不多发 · '+(planAhead?'含构思':'直接写'),async t=>{
  const dir = createTempDirectory(root, 'plan-')
  const file = join(dir,'trial.sqlite')
  const {goals,request,calls,status,create} = fixture(t,null,true,file)
  t.after(()=>removeTempDirectory(root, dir))
  goals.execute({...request,planAhead})
  await goals.wait()
  const interrupted = status()
  await goals.close()
  const journal = openJournal(file)
  const reopened = create(journal)
  try {
    assert.equal(reopened.execute({...request,project:randomUUID(),action:'status'}).state,'idle')
    reopened.execute({...interrupted,action:'resume'})
    assert.throws(()=>reopened.execute({...interrupted,action:'resume'}))
    await reopened.wait()
    const end = reopened.execute({...request,action:'status'})
    assert.equal(end.saved,3)
    assert.equal(end.usage.paid,planAhead?120:90)
    assert.equal(calls.length,planAhead?4:3)
    if (planAhead) {
      assert.equal(end.arc,'场景1')
      assert.equal(JSON.parse(calls[2].messages[1].content.split('\n').at(-1)).possible,end.arc)
    }
  } finally {
    await reopened.close()
    journal.close()
  }
})

test('P10 只剩一集额度时先停，兑换再续。委托变了不能沿用同一编号',async t=>{
  const {goals,request,calls,pages,credits,status,ledger} = fixture(t)
  const owner = 'b'.repeat(64)
  ledger.begin(owner,'previous','primary')
  ledger.finish(owner,'previous',{input:199_999_969,output:1})
  assert.throws(()=>goals.execute({...request,id:null}))
  assert.throws(()=>goals.execute({...request,start:4}))
  goals.execute(request)
  assert.throws(()=>goals.execute({...request,prompt:'其他要求'}))
  await goals.wait()
  assert.equal(status().state,'paused')
  assert.match(status().message,/用完/)
  assert.equal(calls.length,1)
  assert.equal(pages.size,1)
  credits.redeem(ledger.issue())
  goals.execute({...status(),action:'resume'})
  await goals.wait()
  assert.equal(status().saved,3)
  assert.equal(calls.length,3)
})

test('P10 原文整篇重复时停下，留给作者判断，不继续扣费',async t=>{
  const {goals,request,calls,status,pages} = fixture(t,()=> '重复的样稿')
  goals.execute(request)
  await goals.wait()
  assert.equal(status().state,'paused')
  assert.match(status().message,/没有新正文/)
  assert.equal(calls.length,2)
  assert.equal(pages.size,1)
  assert.equal(goals.execute({...status(),action:'end'}).state,'ended')
})

test('P09 异步账本等回150000000余额和350000000充值，Goal 写完再展示任务用量',async t=>{
  const {goals,request,calls,pages,status,credits,ledger} = fixture(t)
  const owner = 'b'.repeat(64)
  ledger.begin(owner,'spent','primary')
  ledger.finish(owner,'spent',{input:49_999_999,output:1})
  assert.equal(credits.balance().balance,150_000_000)
  asyncLedger(credits)
  assert.equal((await credits.balance()).balance,150_000_000)
  const record = await credits.redeem(ledger.issue())
  assert.equal(record.added,200_000_000)
  assert.equal(record.balance,350_000_000)
  let reads = 0
  const tally = credits.taskUsage
  credits.taskUsage = async task=>{ reads++; return tally(task) }
  await goals.execute(request)
  await goals.wait()
  const view = await status()
  assert.equal(view.state,'done')
  assert.equal(view.saved,3)
  assert.equal(view.skipped,0)
  assert.equal(calls.length,3)
  assert.deepEqual({...view.usage},{tokens:90,paid:90,pending:0})
  assert.match(JSON.stringify(view),/"usage":\{"tokens":90,"paid":90,"pending":0\}/)
  assert.equal((await credits.balance()).balance,349_999_910)
  assert.equal(pages.get(1).text,'场景1')
  const seen = reads
  assert.deepEqual(await goals.execute({...request,project:randomUUID(),action:'status'}),{state:'idle'})
  assert.equal(reads,seen)
})

test('P10 等待余额时停止不发下一笔，余额迟到或永不返回都能停下',{timeout:2000},async t=>{
  for (const release of [false,true]) {
    const {goals,request,calls,pages,status,credits} = fixture(t)
    const sync = credits.balance
    const reached = Promise.withResolvers()
    const gate = Promise.withResolvers()
    credits.balance = ()=>{ reached.resolve(); return gate.promise.then(()=>sync()) }
    credits.taskUsage = async()=>({tokens:0,paid:0,pending:0})
    const started = goals.execute(request)
    await reached.promise
    await goals.execute({...request,action:'stop'})
    if (release) gate.resolve()
    await Promise.race([goals.wait(),new Promise((_,reject)=>setTimeout(()=>reject(new Error('停止后一直等待')),500))])
    await started
    const view = await status()
    assert.equal(view.state,'paused')
    assert.match(view.message,/已经停下/)
    assert.equal(calls.length,0)
    assert.equal(pages.size,0)
  }
})

test('P10 网关异常不冒充零和未激活，Goal 暂停后可续',async t=>{
  const {goals,request,calls,status,credits} = fixture(t)
  const sync = credits.balance
  let offline = true
  credits.balance = async()=>{ await pause(); if (offline) throw new Error('gateway offline'); return sync() }
  await goals.execute(request)
  await goals.wait()
  let view = await status()
  assert.equal(view.state,'paused')
  assert.match(view.message,/连接|核对/)
  assert.doesNotMatch(view.message,/兑换|用完/)
  assert.equal(calls.length,0)
  offline = false
  await goals.execute({...view,action:'resume'})
  await goals.wait()
  view = await status()
  assert.equal(view.state,'done')
  assert.equal(calls.length,3)
  assert.equal(view.usage.paid,90)
})

test('P09 异步余额不足先停，等回兑换后再续且不重发',async t=>{
  const {goals,request,calls,status,credits,ledger} = fixture(t)
  const owner = 'b'.repeat(64)
  ledger.begin(owner,'empty','primary')
  ledger.finish(owner,'empty',{input:199_999_999,output:1})
  assert.equal(credits.balance().balance,0)
  asyncLedger(credits)
  await goals.execute(request)
  await goals.wait()
  let view = await status()
  assert.equal(view.state,'paused')
  assert.match(view.message,/用完/)
  assert.equal(calls.length,0)
  const record = await credits.redeem(ledger.issue())
  assert.equal(record.balance,200_000_000)
  await goals.execute({...view,action:'resume'})
  await goals.wait()
  view = await status()
  assert.equal(view.state,'done')
  assert.equal(calls.length,3)
  assert.equal(view.usage.paid,90)
})

test('P10 读用量失败如实报错，不转成零也不重发已完成正文',async t=>{
  const {goals,request,calls,pages,status,credits} = fixture(t)
  await goals.execute(request)
  await goals.wait()
  const before = await status()
  assert.equal(before.state,'done')
  const tally = credits.taskUsage
  let offline = true
  credits.taskUsage = async task=>{ await pause(); if (offline) throw new Error('usage offline'); return tally(task) }
  await assert.rejects(status(),/usage offline/)
  assert.equal(calls.length,3)
  assert.deepEqual([...pages.values()].map(p=>p.text),['场景1','场景2','场景3'])
  offline = false
  const after = await status()
  assert.equal(after.state,'done')
  assert.deepEqual({...after.usage},{tokens:90,paid:90,pending:0})
  assert.equal(calls.length,3)
})
