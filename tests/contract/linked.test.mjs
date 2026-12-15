import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { linkDesk } from '../../apps/desktop/agent/goals/linked.mjs'
import { readLinks, splitPages } from '../../apps/desktop/agent/goals/linked-pages.mjs'

const pause = () => new Promise(resolve => setTimeout(resolve, 5))

function book(t,answer) {
  const projects=new Map()
  const commits=[],calls=[],journal=openJournal(':memory:')
  t.after(()=>journal.close())
  const credits={balance:()=>({activated:true,balance:20000}),taskUsage:()=>({paid:calls.length*75,pending:0}),write:async(req,send)=>{
    calls.push(req)
    const payload=JSON.parse(req.messages[1].content)
    const reply=answer?await answer(payload,calls.length):{edits:payload.稿件.flatMap(p=>p.原稿.includes('17号票')?[{
      page:p.page,before:'17号票',after:'71号票',reason:'只改票号',target:{project:randomUUID()},
    }]:[])}
    send(JSON.stringify(reply))
    return {status:'written'}
  }}
  const shelf=async q=>{
    const entry=projects.get(q.project)
    assert.ok(entry,'unknown project')
    const {text,pages}=entry
    if(q.action==='manuscripts') return {ok:true,value:pages.map(p=>p.receipt).reverse()}
    if(q.action==='sources') return {ok:true,value:q.operations.map(op=>pages.find(p=>p.receipt.operation===op))}
    assert.equal(q.action,'revise')
    if (q.basis!==pages.at(-1).receipt.operation) return {ok:false,value:{code:'stale_inputs'}}
    commits.push(q)
    for(const edit of q.edits) {
      const page=pages.find(p=>JSON.stringify(p.receipt.target)===JSON.stringify(edit.target))
      assert.equal(page.revision.number, edit.base.number)
      page.receipt={...page.receipt,operation:edit.operation}
      page.revision={number:page.revision.number+1}
      page.text=edit.replacement.text ?? text[pages.indexOf(page)]
    }
    return {ok:true,value:q.edits}
  }
  const open=()=>linkDesk({shelf,journal,credits})
  const addProject=(project=randomUUID())=>{
    const text=['父亲留了17号票。','她乘17路车。','她把17号票带回家。']
    const pages=text.map((text,i)=>({text,status:'saved',revision:{number:2},
      receipt:{operation:randomUUID(),target:i?{project,season:i,episode:1}:{project,document:'characters'}}}))
    projects.set(project,{text,pages})
    return {project,pages,request:{project,operation:randomUUID(),action:'propose',basis:pages.at(-1).receipt.operation,
      prompt:'票号从17改为71，车次不变。'}}
  }
  const first=addProject()
  return {request:first.request,open,pages:first.pages,commits,calls,credits,journal,addProject}
}

test('同号分集和人物只改票号，预览不改稿，重开复用提案，整组采用与撤回不调模型',async t=>{
  const {open,request,pages,commits,calls}=book(t)
  const desk=open()
  const scope=await desk({...request,action:'scope',query:'号票'})
  assert.deepEqual([scope.selected,scope.total,scope.requests,calls.length],[2,3,1,0])
  const first=await desk(request)
  assert.deepEqual(first.changes.map(r=>r.target),[pages[0].receipt.target,pages[2].receipt.target])
  assert.equal(first.state,'proposed')
  assert.equal(commits.length,0)
  assert.equal((await open()(request)).state,'proposed')
  await assert.rejects(desk({...request,prompt:'另一个故事'}))
  await assert.rejects(desk({...request,project:randomUUID(),action:'apply'}))
  assert.equal((await desk({...request,action:'apply'})).state,'applied')
  assert.equal(commits[0].edits.length,2)
  assert.deepEqual(pages.map(p=>p.text),['父亲留了71号票。','她乘17路车。','她把71号票带回家。'])
  assert.equal((await open()({...request,action:'status'})).state,'applied')
  assert.equal((await open()({...request,action:'undo'})).state,'restored')
  assert.deepEqual(pages.map(p=>p.text),['父亲留了17号票。','她乘17路车。','她把17号票带回家。'])
  assert.equal(calls.length,1)
})

test('预览里夹带的新目标无效，改过手稿或换作品整组不可采用',async t=>{
  const {open,request,pages,commits}=book(t)
  const desk=open()
  await desk(request)
  pages.at(-1).receipt.operation=randomUUID()
  assert.equal((await desk({...request,action:'status'})).state,'stale')
  await assert.rejects(desk({...request,action:'apply'}),/未覆盖/)
  assert.equal(commits.length,0)
})

test('同一句出现两次、页码越界、假原句都不允许批量替换',()=>{
  const group=[{text:'周晴说周晴',receipt:{},revision:{}}]
  for (const [page,before] of [[1,'周晴'],[1,'无此句'],[2,'周晴说']]) {
    assert.throws(()=>readLinks(group,JSON.stringify({edits:[{page,before,after:'阿晴',reason:'姓名'}]})))
  }
})

test('停止只结已发部分，不动原稿。后批失败不能提交半份提案',async t=>{
  for(const stop of [true,false]) {
    const abort=new AbortController()
    const {request,open,pages,calls,commits}=book(t,(_,n)=>{
      if(stop) abort.abort()
      return n===1?{edits:[{page:1,before:'票号',after:'新号',reason:'提案'}]}:{}
    })
    pages[0].text='票号'+'甲'.repeat(14998)
    assert.equal(splitPages(pages).length,2)
    const desk=open()
    const result=await desk(request,abort.signal)
    assert.equal(result.state,'failed')
    await assert.rejects(desk({...request,action:'apply'}))
    assert.equal(calls.length,stop?1:2)
    assert.equal(commits.length,0)
  }
})

test('联动提案复用异步账本，等回余额与任务用量，读用量失败不重发',async t=>{
  const {open,request,credits,calls,commits}=book(t)
  const sync={balance:credits.balance,taskUsage:credits.taskUsage}
  let reads=0,fail=false
  credits.balance=async()=>{await pause();return sync.balance()}
  credits.taskUsage=async operation=>{
    reads++
    await pause()
    if (fail) throw new Error('usage offline')
    return sync.taskUsage(operation)
  }
  const desk=open()
  const view=await desk(request)
  assert.equal(view.state,'proposed')
  assert.deepEqual({...view.usage},{paid:75,pending:0})
  assert.match(JSON.stringify(view),/"usage":\{"paid":75,"pending":0\}/)
  assert.equal(reads,1)
  assert.deepEqual(await desk({...request,project:randomUUID(),action:'status'}),{state:'idle'})
  assert.equal(reads,1)
  fail=true
  await assert.rejects(desk({...request,action:'status'}),/usage offline/)
  fail=false
  const status=await desk({...request,action:'status'})
  assert.equal(status.state,'proposed')
  assert.deepEqual({...status.usage},{paid:75,pending:0})
  assert.equal(calls.length,1)
  assert.equal(commits.length,0)
})

test('联动本地结果保留用量未核实，恢复后不重发', async t => {
  const { open, request, credits, calls, commits } = book(t)
  const desk = open()
  assert.equal((await desk(request)).state, 'proposed')
  const tally = credits.taskUsage
  credits.taskUsage = async () => null
  const down = await desk({ ...request, action: 'status' })
  assert.equal(down.state, 'proposed')
  assert.equal(down.usage, null)
  assert.equal(down.changes.length, 2)
  assert.equal(JSON.stringify(down).includes('usage":null'), true)
  assert.equal(calls.length, 1)
  credits.taskUsage = tally
  const back = await desk({ ...request, action: 'status' })
  assert.equal(back.state, 'proposed')
  assert.deepEqual({ ...back.usage }, { paid: 75, pending: 0 })
  assert.equal(calls.length, 1)
  assert.equal(commits.length, 0)
})

test('联动等下一批余额时停止不发下一批，余额不回也能结束',{timeout:2000},async t=>{
  const abort=new AbortController()
  const {open,request,pages,calls,commits,credits}=book(t)
  pages[0].text='票号'+'甲'.repeat(14998)
  const sync=credits.balance
  const reached=Promise.withResolvers()
  const gate=Promise.withResolvers()
  let reads=0
  credits.balance=()=>{
    reads++
    if (reads<=2) return Promise.resolve(sync())
    reached.resolve()
    return gate.promise.then(()=>sync())
  }
  credits.taskUsage=async()=>({paid:75,pending:0})
  const desk=open()
  const pending=desk(request,abort.signal)
  await reached.promise
  abort.abort()
  const view=await Promise.race([pending,new Promise((_,reject)=>setTimeout(()=>reject(new Error('停止后一直等待')),500))])
  assert.equal(view.state,'failed')
  assert.match(view.message,/已停止/)
  assert.equal(calls.length,1)
  assert.equal(commits.length,0)
})

test('联动异步余额不足先停，网关异常如实报出，不冒充未激活',async t=>{
  for (const mode of ['empty','offline']) {
    const {open,request,calls,credits}=book(t)
    const sync=credits.balance
    credits.balance=async()=>{
      await pause()
      if (mode==='offline') throw new Error('gateway offline')
      return {...sync(),balance:0}
    }
    const desk=open()
    if (mode==='offline') await assert.rejects(desk(request),/gateway offline/)
    else {
      const view=await desk(request)
      assert.equal(view.state,'failed')
      assert.match(view.message,/请核对积分/)
    }
    assert.equal(calls.length,0)
  }
})

test('同项目同时提案只占一次，等余额时重入被拒，放行后只登记和调用一次',{timeout:2000},async t=>{
  const {open,request,credits,calls,commits,journal}=book(t)
  const sync=credits.balance
  const reached=Promise.withResolvers()
  const gate=Promise.withResolvers()
  let balanceCalls=0
  credits.balance=()=>{
    balanceCalls++
    reached.resolve()
    return gate.promise.then(()=>sync())
  }
  const desk=open()
  const first=desk(request)
  await reached.promise
  const second=desk({...request,operation:randomUUID()})
  const settled=Promise.allSettled([first,second])
  gate.resolve()
  const [a,b]=await settled
  const turns=journal.page({project:request.project,season:1},'linked')
  assert.deepEqual(
    {balanceCalls,calls:calls.length,turns:turns.length,writes:commits.length,second:b.status},
    {balanceCalls:2,calls:1,turns:1,writes:0,second:'rejected'})
  assert.match(b.reason?.message ?? '',/正在准备修改建议/)
  assert.equal(a.status,'fulfilled')
  assert.equal(a.value.state,'proposed')
  assert.equal(a.value.changes.length,2)
})

test('等待余额时其他项目不受占用影响',async t=>{
  const {open,request,addProject,credits,calls,commits,journal}=book(t)
  const other=addProject()
  const sync=credits.balance
  const reached=Promise.withResolvers()
  const gate=Promise.withResolvers()
  let balanceCalls=0
  credits.balance=()=>{
    balanceCalls++
    if (balanceCalls===1) {
      reached.resolve()
      return gate.promise.then(()=>sync())
    }
    return Promise.resolve(sync())
  }
  const desk=open()
  const pending=desk(request)
  await reached.promise
  const parallel=await desk(other.request)
  assert.equal(parallel.state,'proposed')
  assert.equal(calls.length,1)
  gate.resolve()
  const view=await pending
  assert.equal(view.state,'proposed')
  assert.equal(calls.length,2)
  assert.equal(commits.length,0)
  assert.equal(journal.page({project:request.project,season:1},'linked').length,1)
  assert.equal(journal.page({project:other.project,season:1},'linked').length,1)
})

test('早停、余额异常、未激活和正常结束都释放项目占用',{timeout:2000},async t=>{
  for (const mode of ['stop','error','inactive','done']) {
    const {open,request,credits,calls,commits,journal}=book(t)
    const sync=credits.balance
    let reads=0
    const desk=open()
    if (mode==='stop') {
      const abort=new AbortController()
      const gate=Promise.withResolvers()
      credits.balance=()=>{
        reads++
        return reads===1?gate.promise.then(()=>sync()):Promise.resolve(sync())
      }
      const first=desk(request,abort.signal)
      assert.equal(reads,1)
      abort.abort()
      assert.deepEqual(await first,{state:'stopped'})
      const view=await desk({...request,operation:randomUUID()})
      assert.equal(view.state,'proposed')
      assert.equal(calls.length,1)
      assert.equal(journal.page({project:request.project,season:1},'linked').length,1)
    } else if (mode==='done') {
      credits.balance=async()=>{reads++;await pause();return sync()}
      assert.equal((await desk(request)).state,'proposed')
      assert.equal((await desk({...request,operation:randomUUID()})).state,'proposed')
      assert.equal(calls.length,2)
      assert.equal(commits.length,0)
      assert.equal(journal.page({project:request.project,season:1},'linked').length,2)
    } else {
      credits.balance=async()=>{
        reads++
        if (reads===1) {
          if (mode==='error') throw new Error('gateway offline')
          return {activated:false,balance:0}
        }
        return sync()
      }
      await assert.rejects(desk(request),mode==='error'?/gateway offline/:/请先连接编剧/)
      const view=await desk({...request,operation:randomUUID()})
      assert.equal(view.state,'proposed')
      assert.equal(calls.length,1)
      assert.equal(journal.page({project:request.project,season:1},'linked').length,1)
    }
  }
})
