import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { mkdtempSync, unlinkSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { bindDevice } from '../../apps/gateway/src/activation/device.mjs'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { openGoals } from '../../apps/desktop/agent/goals/engine.mjs'

function fixture(t, run, refuseFirst=false, file=':memory:') {
  const project = randomUUID()
  const request = {project,season:1,id:randomUUID(),action:'start',start:1,end:3,prompt:'从第一集写到第三集。'}
  const journal = openJournal(file)
  const pages = new Map()
  const calls = []
  const shelf = async cmd=>{
    if (cmd.action==='list') return {ok:true,value:[{id:project,title:'末班车',market:'CN'}]}
    if (cmd.action==='episodes') return {ok:true,value:[...pages.values()].map(p=>({
      ...p.receipt,sha256:createHash('sha256').update(p.text).digest('hex')
    }))}
    if (cmd.action==='sources') return {ok:true,value:cmd.operations.map(id=>
      [...pages.values()].find(p=>p.receipt.operation===id))}
    const key = cmd.target.episode
    if (cmd.action==='save') {
      if (refuseFirst) { refuseFirst=false; return {ok:false,value:{code:'verify',message:'未能确认保存'}} }
      assert.equal(pages.has(key),false)
      pages.set(key,{text:cmd.text,status:'saved',revision:{number:1},receipt:{operation:cmd.operation,target:cmd.target}})
    }
    return {ok:true,value:pages.get(key) ?? {status:'empty',revision:{number:0},text:''}}
  }
  const write = async (request,emit)=>{
    calls.push(request)
    const text = await run?.(request,calls.length)
    emit(text ?? '场景'+calls.length)
    return {status:'written',usage:{input:20,output:10}}
  }
  const ledger = openLedger(':memory:')
  const credits = bindDevice(ledger,'b'.repeat(64),write)
  credits.redeem(ledger.issue())
  const create = journal=>{
    const agent = studioAgent({journal,write:credits.write,shelf})
    return openGoals({file,journal,agent,shelf,credits})
  }
  const goals = create(journal)
  t.after(async()=>{await goals.close();journal.close();ledger.close()})
  const status = () => goals.execute({...request,action:'status'})
  return {goals,request,pages,calls,status,create,credits,ledger}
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

test('P10 关掉委托再重开，从磁盘恢复已付费的草稿，跨项目看不到，重复继续不多发',async t=>{
  const dir = mkdtempSync(join(import.meta.dirname,'plan-'))
  const file = join(dir,'trial.sqlite')
  const {goals,request,calls,status,create} = fixture(t,null,true,file)
  t.after(()=>{unlinkSync(file);rmdirSync(dir)})
  goals.execute(request)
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
    assert.equal(end.usage.paid,90)
    assert.equal(calls.length,3)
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
