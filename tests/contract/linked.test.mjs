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
  const addProject=(project=randomUUID(),texts=['父亲留了17号票。','她乘17路车。','她把17号票带回家。'],targets)=>{
    const text=texts
    const pages=text.map((text,i)=>({text,status:'saved',revision:{number:2},
      receipt:{operation:randomUUID(),target:targets?.[i] ?? (i?{project,season:i,episode:1}:{project,document:'characters'})}}))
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

test('选定的已保存原句作为每批共同依据，依据页只读且不改原文',async t=>{
  const pid=randomUUID()
  const sentence='姐姐留下的寄存票是 71 号。'
  const {open,addProject,commits,calls}=book(t,payload=>{
    assert.deepEqual(Object.keys(payload),['本次决定','作者选定的只读依据','稿件'])
    assert.equal(payload.本次决定,'票号从17改为71，车次不变。')
    assert.deepEqual(payload.作者选定的只读依据,{季:1,位置:'第1集',原文:sentence})
    assert.deepEqual(payload.稿件.map(p=>[p.page,p.季,p.位置]),[[1,1,'第17集'],[2,1,'第2集']])
    assert.equal(JSON.stringify(payload.稿件).includes('站台只剩一盏灯'),false)
    assert.equal(JSON.stringify(payload.稿件).includes(sentence),false)
    return {edits:[{page:2,before:'17 号寄存票',after:'71 号寄存票',reason:'同一张寄存票'}]}
  })
  const {pages,request}=addProject(pid,[
    sentence+'站台只剩一盏灯。',
    '17 路公交的第十七集预告。',
    '妹妹坐上 17 路公交。她把姐姐留下的 17 号寄存票夹进书里。',
  ],[
    {project:pid,season:1,episode:1},
    {project:pid,season:1,episode:17},
    {project:pid,season:1,episode:2},
  ])
  const source={operation:pages[0].receipt.operation,start:0,end:sentence.length,原文:'伪造的依据',位置:'第9集',季:9}
  const desk=open()
  const scope=await desk({...request,action:'scope',source})
  assert.deepEqual([scope.selected,scope.total,scope.requests,scope.citation,calls.length],[2,3,1,{季:1,位置:'第1集',原文:sentence},0])
  const view=await desk({...request,source})
  assert.equal(view.state,'proposed')
  assert.deepEqual(view.changes.map(c=>c.target),[pages[2].receipt.target])
  assert.deepEqual(view.scope.citation,{季:1,位置:'第1集',原文:sentence})
  assert.equal(calls.length,1)
  assert.equal(commits.length,0)
  assert.equal(pages[0].text,sentence+'站台只剩一盏灯。')
  const replayed=await open()({...request,source})
  assert.equal(replayed.state,'proposed')
  assert.equal(calls.length,1)
  await assert.rejects(desk({...request,source:{...source,start:1}}))
  assert.equal(calls.length,1)
  assert.equal((await desk({...request,source,action:'apply'})).state,'applied')
  assert.deepEqual(pages.map(p=>p.text),[
    sentence+'站台只剩一盏灯。',
    '17 路公交的第十七集预告。',
    '妹妹坐上 17 路公交。她把姐姐留下的 71 号寄存票夹进书里。',
  ])
  assert.equal((await open()({...request,source,action:'undo'})).state,'restored')
  assert.deepEqual(pages.map(p=>p.text),[
    sentence+'站台只剩一盏灯。',
    '17 路公交的第十七集预告。',
    '妹妹坐上 17 路公交。她把姐姐留下的 17 号寄存票夹进书里。',
  ])
  assert.equal(calls.length,1)
})

test('带依据的整书提案每批都收到同一原句，依据页不占可改名单，停止不写不加调用',async t=>{
  const sentence='姐姐留下的寄存票是 72 号。'
  for (const stop of [false,true]) {
    const abort=new AbortController()
    const pid=randomUUID()
    const texts=[sentence+'别带这段。',...Array.from({length:25},(_,i)=>`第${i+1}页仍写 17 号寄存票。`)]
    const targets=texts.map((_,i)=>i===0?{project:pid,season:1,episode:1}:{project:pid,season:1,episode:i+1})
    const seen=[]
    const {open,addProject,pages,calls,commits}=book(t,(payload,n)=>{
      seen.push(structuredClone(payload))
      assert.deepEqual(Object.keys(payload),['本次决定','作者选定的只读依据','稿件'])
      assert.deepEqual(payload.作者选定的只读依据,{季:1,位置:'第1集',原文:sentence})
      assert.ok(payload.稿件.every(p=>p.位置!=='第1集'))
      if (stop&&n===1) abort.abort()
      return {edits:[]}
    })
    const {pages:current,request}=addProject(pid,texts,targets)
    const source={operation:current[0].receipt.operation,start:0,end:sentence.length}
    const desk=open()
    const scope=await desk({...request,action:'scope',query:'寄存票',source})
    assert.deepEqual([scope.selected,scope.total,scope.requests,scope.citation.原文,calls.length],[25,26,2,sentence,0])
    const view=await desk({...request,query:'寄存票',source},abort.signal)
    assert.equal(view.state,stop?'failed':'unchanged')
    assert.equal(calls.length,stop?1:2)
    assert.equal(commits.length,0)
    assert.deepEqual(seen.map(p=>p.稿件.length),stop?[24]:[24,1])
    assert.equal(JSON.stringify(seen).includes('别带这段'),false)
    assert.equal(JSON.stringify(seen).split(sentence).length-1,stop?1:2)
    assert.deepEqual(current.map(p=>p.text),texts)
  }
})

test('依据只认本作品当前保存的那一版，手改、同文恢复、串作品与越界位置不能沿用',async t=>{
  const {open,addProject,calls,commits}=book(t,()=>({edits:[]}))
  const desk=open()
  const sentence='姐姐留下的寄存票是 71 号。'
  for (const mode of ['edit','restore']) {
    const pid=randomUUID()
    const {pages,request}=addProject(pid,[sentence+'站台只剩一盏灯。','妹妹坐上 17 路公交。','她把 17 号寄存票夹进书里。'],[
      {project:pid,season:1,episode:1},{project:pid,season:1,episode:2},{project:pid,season:1,episode:3},
    ])
    const source={operation:pages[0].receipt.operation,start:0,end:sentence.length}
    if (mode==='edit') pages[0].text='姐姐亲手把寄存票改成了 71 号。'
    pages[0].receipt.operation=randomUUID()
    pages[0].revision.number++
    await assert.rejects(desk({...request,action:'scope',source}),/依据|重新/)
    await assert.rejects(desk({...request,source}),/依据|重新/)
  }
  const own=addProject()
  const other=addProject()
  await assert.rejects(desk({...own.request,source:{operation:other.pages[0].receipt.operation,start:0,end:2}}),/依据|重新/)
  await assert.rejects(desk({...own.request,source:{operation:other.pages[2].receipt.operation,start:0,end:2}}),/依据|重新/)
  const operation=own.pages[0].receipt.operation
  for (const range of [{start:-1,end:2},{start:0,end:999},{start:2,end:2},{start:3,end:2},{start:1.5,end:3}]) {
    await assert.rejects(desk({...own.request,source:{operation,...range}}))
    await assert.rejects(desk({...own.request,action:'scope',source:{operation,...range}}))
  }
  for (const bad of [{},'x',{operation:'not-an-id',start:0,end:1}]) {
    await assert.rejects(desk({...own.request,source:bad}))
  }
  assert.equal(calls.length,0)
  assert.equal(commits.length,0)
})

test('已有提议之后手改依据页，旧提议失效且整组不落稿，同操作重放不增调用',async t=>{
  const pid=randomUUID()
  const sentence='姐姐留下的寄存票是 71 号。'
  let received=0
  const {open,addProject,calls,commits}=book(t,payload=>{
    received++
    assert.deepEqual(Object.keys(payload),['本次决定','作者选定的只读依据','稿件'])
    assert.deepEqual(payload.作者选定的只读依据,{季:1,位置:'第1集',原文:sentence})
    assert.deepEqual(payload.稿件.map(p=>p.位置),['第2集','第3集'])
    return {edits:[{page:1,before:'17号票',after:'71号票',reason:'按依据改票号'}]}
  })
  const {pages:current,request}=addProject(pid,['她把17号票带回家。','父亲留了17号票。',sentence],[
    {project:pid,season:1,episode:2},{project:pid,season:1,episode:3},{project:pid,season:1,episode:1},
  ])
  const desk=open()
  const source={operation:current[2].receipt.operation,start:0,end:sentence.length}
  const view=await desk({...request,source})
  assert.equal(view.state,'proposed')
  assert.deepEqual(view.changes.map(c=>c.target),[current[0].receipt.target])
  assert.deepEqual(view.scope.citation,{季:1,位置:'第1集',原文:sentence})
  assert.equal(calls.length,1)
  const replay=await open()({...request,source})
  assert.equal(replay.state,'proposed')
  assert.equal(replay.scope.citation.原文,sentence)
  assert.equal(calls.length,1)
  current[2].text='姐姐把寄存票改成了 71 号。'
  current[2].receipt.operation=randomUUID()
  current[2].revision.number++
  assert.equal((await desk({...request,action:'status'})).state,'stale')
  await assert.rejects(desk({...request,source,action:'apply'}),/已有更新|未覆盖/)
  assert.deepEqual(current.map(p=>p.text),['她把17号票带回家。','父亲留了17号票。','姐姐把寄存票改成了 71 号。'])
  assert.equal(commits.length,0)
  assert.equal(calls.length,1)
  assert.equal(received,1)
})

test('未选原句时请求保持原来的决定和稿件，不带只读依据',async t=>{
  const payloads=[]
  const {open,request,journal,calls,commits}=book(t,payload=>{payloads.push(payload);return {edits:[]}})
  const desk=open()
  assert.equal((await desk(request)).state,'unchanged')
  const secondOp=randomUUID()
  assert.equal((await desk({...request,operation:secondOp,source:null})).state,'unchanged')
  assert.equal(payloads.length,2)
  for (const payload of payloads) {
    assert.deepEqual(Object.keys(payload),['本次决定','稿件'])
    assert.equal('作者选定的只读依据' in payload,false)
  }
  assert.equal(journal.find(request.operation).input,JSON.stringify([request.basis,request.prompt,'']))
  assert.equal(journal.find(secondOp).input,JSON.stringify([request.basis,request.prompt,'']))
  assert.equal(calls.length,2)
  assert.equal(commits.length,0)
})

test('同名另一部只用自己的当前依据，选中的跨行原文按原稿位置逐字取出',async t=>{
  const line1='第一行。\r\n'
  const sentence='姐姐留下的寄存票是 71 号。'
  const text=line1+sentence+'\r\n第三行。'
  const seen=[]
  const {open,addProject,calls}=book(t,payload=>{seen.push(payload);return {edits:[]}})
  const firstId=randomUUID(),secondId=randomUUID()
  const first=addProject(firstId,[text,'妹妹坐上 17 路公交。她把 17 号寄存票夹进书里。'],[
    {project:firstId,season:1,episode:1},{project:firstId,season:1,episode:2},
  ])
  const second=addProject(secondId,[text.replace('71','38'),'妹妹坐上 17 路公交。她把 17 号寄存票夹进书里。'],[
    {project:secondId,season:1,episode:1},{project:secondId,season:1,episode:2},
  ])
  const source={operation:first.pages[0].receipt.operation,start:line1.length,end:line1.length+sentence.length}
  const desk=open()
  await desk({...first.request,query:'寄存票',source})
  assert.equal(seen.length,1)
  assert.deepEqual(seen[0].作者选定的只读依据,{季:1,位置:'第1集',原文:sentence})
  assert.equal(seen[0].稿件.length,1)
  assert.equal(seen[0].稿件[0].位置,'第2集')
  await assert.rejects(desk({...first.request,project:secondId,source}))
  const secondRequest={...first.request,project:secondId,operation:randomUUID(),basis:second.pages[1].receipt.operation}
  await desk({...secondRequest,query:'寄存票',source:{operation:second.pages[0].receipt.operation,start:line1.length,end:line1.length+sentence.length}})
  assert.equal(seen.length,2)
  assert.deepEqual(seen[1].作者选定的只读依据,{季:1,位置:'第1集',原文:'姐姐留下的寄存票是 38 号。'})
  assert.deepEqual([first.pages[0].text,second.pages[0].text],[text,text.replace('71','38')])
  assert.equal(calls.length,2)
})
