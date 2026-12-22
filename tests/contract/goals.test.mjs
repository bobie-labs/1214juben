import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { openGoals } from '../../apps/desktop/agent/goals/engine.mjs'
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

test('P10 写完只交原稿，旧开关不再触发构思、查改或预订打磨',async t=>{
  const {goals,request,calls,pages,status} = fixture(t,async (req,n)=>'隔窗报站。第 '+n+' 处')
  pages.set(2,{text:'手写章节',status:'saved',revision:{number:1},receipt:{operation:randomUUID(),target:{project:request.project,season:1,episode:2}}})
  goals.execute({...request,level:'standard',continuity:true,planAhead:true})
  await goals.wait()
  const view = status()
  assert.equal(view.state,'done')
  assert.equal(view.phase,'write')
  assert.equal(view.saved,2)
  assert.equal(view.skipped,1)
  assert.equal(view.usage.paid,60)
  assert.equal(view.modified,undefined)
  assert.equal(calls.length,2)
  assert.equal(pages.get(2).text,'手写章节')
  assert.equal(JSON.stringify(calls).includes('possible'),false)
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

test('P10 第二集途中停止，晚到结果不落正文，重开续做不覆盖第一集',async t=>{
  const dir = createTempDirectory(root, 'plan-')
  const file = join(dir, 'trial.sqlite')
  t.after(()=>removeTempDirectory(root, dir))
  const ready = Promise.withResolvers()
  const delayed = Promise.withResolvers()
  const {goals,request,pages,calls,status,create,journal} = fixture(t,async (_,n)=>{
    if (n===2) {ready.resolve();await delayed.promise}
  },false,file)
  goals.execute(request)
  await ready.promise
  const first = pages.get(1)
  goals.execute({...request,action:'stop'})
  delayed.resolve()
  await goals.wait()
  const paused = status()
  assert.equal(paused.state,'paused')
  assert.equal(paused.cursor,2)
  assert.equal(paused.usage.paid,60)
  assert.equal(pages.size,1)
  await goals.close()
  journal.close()
  const fresh = openJournal(file)
  const reopened = create(fresh)
  try {
    assert.equal(fresh.find(calls[1].operation).turn.state,'stopped')
    reopened.execute({...paused,action:'resume'})
    await reopened.wait()
    const done = reopened.execute({...request,action:'status'})
    assert.equal(done.state,'done')
    assert.equal(pages.size,3)
    assert.equal(pages.get(1),first)
    assert.equal(calls.length,4)
    assert.notEqual(calls[2].operation,calls[1].operation)
    assert.equal(pages.get(2).receipt.operation,calls[2].operation)
    assert.equal(done.usage.paid,120)
  } finally {
    await reopened.close()
    fresh.close()
  }
})

test('P10 重开从磁盘恢复已付费的草稿，跨项目看不到，重复继续不多发',async t=>{
  const dir = createTempDirectory(root, 'plan-')
  const file = join(dir,'trial.sqlite')
  const {goals,request,calls,status,create} = fixture(t,null,true,file)
  t.after(()=>removeTempDirectory(root, dir))
  goals.execute({...request,planAhead:true,continuity:true})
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
    assert.equal(end.arc,undefined)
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

test('P10 原文整篇重复或相近的正文不再被质量规则拦住保存和交稿',async t=>{
  const {goals,request,calls,status,pages} = fixture(t,()=> '重复的样稿')
  goals.execute(request)
  await goals.wait()
  assert.equal(status().state,'done')
  assert.equal(status().saved,3)
  assert.equal(calls.length,3)
  assert.equal(pages.size,3)
  assert.deepEqual([...pages.values()].map(p=>p.text),['重复的样稿','重复的样稿','重复的样稿'])
})

test('P10 空回复仍如实报告并保留进度，不冒充成稿',async t=>{
  const {goals,request,status,calls,pages} = fixture(t,(_,n)=>n===2 ? '   ' : undefined)
  goals.execute(request)
  await goals.wait()
  const view = status()
  assert.equal(view.state,'paused')
  assert.match(view.message,/没有新正文/)
  assert.equal(calls.length,2)
  assert.equal(pages.size,1)
  assert.equal(pages.get(1).text,'场景1')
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

test('首页进度摘要只读且最小，不查用量，不重发，正在写和交卷可辨',async t=>{
  const gate = Promise.withResolvers()
  const ready = Promise.withResolvers()
  const {goals,request,calls,credits} = fixture(t,async (_,n)=>{
    ready.resolve()
    await gate.promise
    return '正文'+n
  })
  let usage = 0
  credits.taskUsage = async()=>{ usage++; return null }
  const balance = credits.balance
  let reads = 0
  credits.balance = async()=>{ reads++; return balance() }
  const run = {...request,end:1}
  try {
    goals.execute(run)
    await ready.promise
    const spent = reads, spentUsage = usage
    const plan = goals.execute({action:'progress'})
    assert.ok(Array.isArray(plan))
    assert.equal(plan.length,1)
    assert.deepEqual(Object.keys(plan[0]).sort(),[
      'began','cursor','end','finished','finishedItems','level','onlyPolish','phase',
      'project','saved','season','skipped','start','state','total',
    ])
    assert.equal(plan[0].state,'running')
    assert.equal(plan[0].project,request.project)
    assert.equal(plan[0].season,1)
    assert.equal('id' in plan[0],false)
    assert.equal(plan[0].cursor,1)
    assert.equal(plan[0].saved,0)
    assert.equal(plan[0].phase,'write')
    assert.match(JSON.stringify(plan),/"state":"running"/)
    assert.doesNotMatch(JSON.stringify(plan),/从第一集写到第三集|正文|"id":|"pid"|"usage"|"prompt"|"text"|"pending"/)
    assert.equal(usage,spentUsage)
    assert.equal(reads,spent)
    assert.equal(calls.length,1)
    assert.equal(goals.execute({action:'progress'})[0].state,'running')
    assert.equal(calls.length,1)
    assert.equal(usage,spentUsage)
    gate.resolve()
    await goals.wait()
    const done = goals.execute({action:'progress'})
    assert.equal(done[0].state,'done')
    assert.equal(done[0].saved,1)
    assert.equal(done[0].cursor,2)
    assert.equal(usage,spentUsage)
    assert.equal(calls.length,1)
  } finally {
    gate.resolve()
    await goals.wait()
  }
})

test('老库、损坏条目和失效进程仍可读：旧计划进度不冒充运行，摘要不改库不碰作品库',async t=>{
  const dir = createTempDirectory(root,'home-goal-')
  const file = join(dir,'writing-plans.sqlite')
  const gone = spawnSync(process.execPath,['-e',''],{windowsHide:true})
  const deadPid = gone.pid
  assert.ok(Number.isSafeInteger(deadPid) && deadPid>0)
  const first = randomUUID(), second = randomUUID()
  const brokenProject = randomUUID(), damagedProject = randomUUID()
  const rows = [
    {id:randomUUID(),project:first,season:1,state:'running',cursor:2,start:1,end:4,saved:1,skipped:0,pid:deadPid,active:1,began:11,prompt:'旧运行秘密'},
    {id:randomUUID(),project:second,season:1,state:'paused',cursor:3,start:1,end:4,saved:2,skipped:0,pid:deadPid,active:1,began:12,prompt:'旧暂停秘密'},
    {id:randomUUID(),project:first,season:2,state:'done',cursor:3,start:1,end:2,saved:2,skipped:0,pid:deadPid,active:0,began:13,finished:63,prompt:'旧交卷秘密'},
    {id:randomUUID(),project:second,season:2,state:'ended',cursor:2,start:1,end:2,saved:1,skipped:0,pid:deadPid,active:0,began:14,finished:64,prompt:'旧结束秘密'},
  ]
  const db = new DatabaseSync(file)
  try {
    db.exec(`CREATE TABLE plans (id TEXT PRIMARY KEY, project TEXT NOT NULL, season INTEGER NOT NULL,
      version INTEGER NOT NULL, body TEXT NOT NULL, active INTEGER NOT NULL);
      CREATE UNIQUE INDEX active_plan ON plans(project,season) WHERE active=1;`)
    const insert = db.prepare('INSERT INTO plans VALUES(?,?,?,?,?,?)')
    for (const row of rows) {
      const {active,...plan} = row
      insert.run(plan.id,plan.project,plan.season,0,JSON.stringify(plan),active)
    }
    const brokenId = randomUUID()
    insert.run(brokenId,brokenProject,1,0,'{',1)
    const damagedId = randomUUID()
    insert.run(damagedId,damagedProject,1,0,JSON.stringify({
      id:damagedId, project:damagedProject, season:1, start:1, end:2, cursor:3,
      state:'running', pid:deadPid, saved:'bad', skipped:0, began:20, prompt:'损坏秘密',
    }),1)
  } finally { db.close() }
  let usage = 0, shelf = 0
  const goals = openGoals({file,journal:{},agent:null,
    shelf:()=>{ shelf++; throw new Error('首页不应读作品库') },
    credits:{taskUsage:()=>{ usage++; throw new Error('首页不应读用量') }},memory:null})
  try {
    const summary = goals.execute({action:'progress'})
    assert.equal(summary.length,4)
    assert.equal(summary.some(plan=>plan.project===brokenProject||plan.project===damagedProject),false)
    const at = (project,season)=>summary.find(p=>p.project===project&&p.season===season)
    assert.equal(at(first,1).state,'interrupted')
    assert.equal(at(first,1).phase,'write')
    assert.equal(at(first,1).level,null)
    assert.equal(at(first,1).onlyPolish,false)
    assert.equal(at(first,1).cursor,2)
    assert.equal(at(first,1).finishedItems,null)
    assert.equal(at(second,1).state,'paused')
    assert.equal(at(first,2).state,'done')
    assert.equal(at(first,2).finished,63)
    assert.equal(at(second,2).state,'ended')
    assert.equal(usage,0)
    assert.equal(shelf,0)
    assert.doesNotMatch(JSON.stringify(summary),/旧运行秘密|旧暂停秘密|旧交卷秘密|旧结束秘密|损坏秘密|"id":|"pid"/)
    assert.equal(goals.execute({action:'progress'}).find(p=>p.project===first&&p.season===1).state,'interrupted')
    assert.equal(usage,0)
    assert.equal(shelf,0)
    const check = new DatabaseSync(file)
    try {
      const row = check.prepare('SELECT version,body FROM plans WHERE project=? AND season=? ORDER BY rowid DESC LIMIT 1').get(first,1)
      const raw = JSON.parse(row.body)
      assert.equal(raw.state,'running')
      assert.equal(row.version,0)
    } finally { check.close() }
  } finally {
    await goals.close()
    removeTempDirectory(root,dir)
  }
})

test('P10 旧写作委托停在构思、查改或预订打磨时，重开和恢复不再派发旧动作',async t=>{
  const dir = createTempDirectory(root,'legacy-plan-')
  const file = join(dir,'plans.sqlite')
  const {goals,journal:original,request,pages,calls,create} = fixture(t,null,false,file)
  await goals.close()
  original.close()
  const scanned=randomUUID(), prepared=randomUUID(), judged=randomUUID()
  const gone = spawnSync(process.execPath,['-e',''],{windowsHide:true})
  const deadPid = gone.pid
  const base = {start:1,end:3,saved:2,skipped:0,pid:deadPid,active:1,began:100,prompt:'旧委托要求',version:0}
  const rows = [
    {...base,id:scanned,project:request.project,season:1,state:'paused',phase:'scan',cursor:3,
      level:'standard',continuity:true,planAhead:true,written:['old-1','old-2'],
      arc:'旧构思内容',arcNotice:'旧构思提示',concern:'旧保留原因',
      pending:{operation:'old-check',episode:3}},
    {...base,id:prepared,project:request.project,season:2,state:'paused',phase:'prepare',cursor:4,
      level:'deep',onlyPolish:false,written:['p1','p2','p3'],modified:[2],retained:'旧保留说明',
      corrections:[{episode:1}],finished:90,pending:{operation:'old-polish',episode:3}},
    {...base,id:judged,project:request.project,season:3,state:'paused',phase:'judge',cursor:4,
      saved:3,continuity:true,written:['j1','j2','j3'],corrections:[{episode:1}]},
  ]
  const db = new DatabaseSync(file)
  try {
    const insert = db.prepare('INSERT INTO plans VALUES(?,?,?,?,?,?)')
    for (const row of rows) {
      const {active,...plan} = row
      insert.run(plan.id,plan.project,plan.season,0,JSON.stringify(plan),active)
    }
  } finally { db.close() }
  pages.set(1,{text:'第一集原稿',status:'saved',revision:{number:1},
    receipt:{operation:randomUUID(),target:{project:request.project,season:1,episode:1}}})
  pages.set(2,{text:'第二集原稿',status:'saved',revision:{number:1},
    receipt:{operation:randomUUID(),target:{project:request.project,season:1,episode:2}}})
  const journal = openJournal(file)
  const reopened = create(journal)
  try {
    const at = (season,id)=>reopened.execute({project:request.project,season,id,action:'status'})
    const first = await at(1,scanned)
    assert.equal(first.state,'paused')
    assert.equal(first.phase,'scan')
    for(const field of ['pending','written','corrections','arc','arcNotice','concern'])
      assert.equal(field in first,false)
    assert.equal(calls.length,0)
    reopened.execute({project:request.project,season:1,id:scanned,action:'resume',version:first.version})
    await reopened.wait()
    const afterScan = await at(1,scanned)
    assert.equal(afterScan.state,'done')
    assert.equal(afterScan.phase,'write')
    assert.equal(calls.length,1)
    assert.equal(pages.get(1).text,'第一集原稿')
    assert.equal(pages.get(2).text,'第二集原稿')
    assert.equal(pages.get(3).text,'场景1')
    assert.equal(afterScan.usage.paid,30)

    const second = await at(2,prepared)
    assert.equal(second.state,'paused')
    reopened.execute({project:request.project,season:2,id:prepared,action:'resume',version:second.version})
    await reopened.wait()
    const afterPolish = await at(2,prepared)
    assert.equal(afterPolish.state,'done')
    assert.equal(afterPolish.phase,'write')
    assert.deepEqual(afterPolish.modified,[2])
    assert.equal(afterPolish.retained,'旧保留说明')
    assert.equal(calls.length,1)

    const third = await at(3,judged)
    reopened.execute({project:request.project,season:3,id:judged,action:'resume',version:third.version})
    await reopened.wait()
    const afterJudge = await at(3,judged)
    assert.equal(afterJudge.state,'done')
    assert.equal(afterJudge.phase,'write')
    assert.equal(calls.length,1)

    const check = new DatabaseSync(file)
    try {
      const raw = JSON.parse(check.prepare('SELECT body FROM plans WHERE id=?').get(prepared).body)
      assert.deepEqual(raw.corrections,[{episode:1}])
      assert.deepEqual(raw.written,['p1','p2','p3'])
      assert.equal(raw.level,'deep')
    } finally { check.close() }
  } finally {
    await reopened.close()
    journal.close()
    removeTempDirectory(root,dir)
  }
})
