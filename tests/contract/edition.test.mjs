import { test } from 'node:test'
import { createHash,randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { selectEpisodes,gaps,assemble,filename } from '../../apps/desktop/ui/board/edition.mjs'

const project=randomUUID()
const scope={project,season:1}
const signal=new AbortController().signal
const accepted=(season,episode,text='海浪拍在木窗上。',id=project)=>{
  const target={project:id,season,episode}
  const receipt={target,operation:randomUUID(),sha256:createHash('sha256').update(text).digest('hex')}
  return {receipt,revision:{number:3},text,status:'saved'}
}
function reader(pages,final=pages) {
  return async (action,request)=>{
    assert.equal(request.project,project)
    if (action==='episodes') return final.map(p=>p.receipt)
    assert.equal(action,'sources')
    assert.ok(request.operations.length<=32)
    return request.operations.map(id=>pages.find(p=>p.receipt.operation===id))
  }
}

test('同名作品隔离，集数按数字排序，列空档且不补正文，只交付正式稿和校验值',async()=>{
  const pages=[accepted(1,10),accepted(2,1),accepted(1,2,'十七\r\n号。'),
               accepted(1,1,'另一部作品',randomUUID()),accepted(1,1)]
  const heads=pages.map(p=>p.receipt)
  const all=selectEpisodes(heads,{project})
  assert.deepEqual(gaps(all),['第 1 季 · 第 3 至 9 集'])
  const book=await assemble(reader(pages),heads,{project},signal)
  assert.deepEqual(book.map(p=>[p.season,p.episode]),[[1,1],[1,2],[1,10],[2,1]])
  assert.equal(book[1].text,'十七\r\n号。')
  assert.equal(book[1].hash,pages[2].receipt.sha256)
  assert.equal(book[1].version,3)
  assert.ok(!JSON.stringify(book).includes(project))
  const single=await assemble(reader(pages),heads,{...scope,episode:10},signal)
  assert.deepEqual(single,[book[2]])
  assert.equal(filename('寄信:他/她?','第1季','html'),'《寄信_他_她_》第1季.html')
})

test('读回时换稿、新增一集或批次错位，不得交出拼在一起的稿件',async()=>{
  const pages=Array.from({length:38},(_,i)=>accepted(1,i+1))
  const heads=pages.map(p=>p.receipt)
  for(const changed of [[accepted(1,1),...pages.slice(1)],[...pages,accepted(1,39)]])
    await assert.rejects(assemble(reader(pages,changed),heads,scope,signal),/新稿/)
  const opposite=async(...args)=>(await reader(pages)(...args)).reverse()
  await assert.rejects(assemble(opposite,heads,scope,signal),/新稿/)
  pages[31].text='被替换'
  await assert.rejects(assemble(reader(pages),heads,scope,signal),/不符/)
  const cancel=new AbortController()
  cancel.abort()
  await assert.rejects(assemble(reader(pages),heads,scope,cancel.signal),{name:'AbortError'})
})

test('千集按批取稿，第二季并行改稿不影响选定的第一季',async()=>{
  const pages=Array.from({length:1000},(_,i)=>accepted(1,i+1,'第 '+(i+1)+' 场。'))
  const heads=pages.map(p=>p.receipt)
  const book=await assemble(reader(pages,[...pages,accepted(2,1)]),heads,scope,signal)
  assert.equal(book.length,1000)
  assert.equal(book.at(-1).episode,1000)
  await assert.rejects(assemble(reader([]),[],scope,signal),/还没有/)
})
