import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { linkDesk } from '../../apps/desktop/agent/goals/linked.mjs'
import { readLinks, splitPages } from '../../apps/desktop/agent/goals/linked-pages.mjs'

function book(t,answer) {
  const project=randomUUID()
  const text=['父亲留了17号票。','她乘17路车。','她把17号票带回家。']
  const pages=text.map((text,i)=>({text,status:'saved',revision:{number:2},
    receipt:{operation:randomUUID(),target:i?{project,season:i,episode:1}:{project,document:'characters'}}}))
  const commits=[],calls=[],journal=openJournal(':memory:')
  t.after(()=>journal.close())
  const credits={balance:()=>({activated:true,balance:20000}),write:async(req,send)=>{
    calls.push(req)
    const payload=JSON.parse(req.messages[1].content)
    const reply=answer?await answer(payload,calls.length):{edits:payload.稿件.flatMap(p=>p.原稿.includes('17号票')?[{
      page:p.page,before:'17号票',after:'71号票',reason:'只改票号',target:{project:randomUUID()},
    }]:[])}
    send(JSON.stringify(reply))
    return {status:'written'}
  }}
  const shelf=async q=>{
    assert.equal(q.project,project)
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
  const request={project,operation:randomUUID(),action:'propose',basis:pages.at(-1).receipt.operation,
    prompt:'票号从17改为71，车次不变。'}
  return {request,open,pages,commits,calls}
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
